import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import { CoinGecko, configFromEnv } from "./coingecko.js";
import { Jupiter, jupiterConfigFromEnv } from "./jupiter.js";
import { KNOWN_TOKENS, resolveMint, uiToRaw } from "./tokens.js";
import { ATTRIBUTION, CheckReport, DEFAULT_POLICY, Policy, Reason, SwapParams, TokenPrice, Verdict } from "./types.js";

export interface Deps {
  coingecko: CoinGecko;
  jupiter: Jupiter;
  now?: () => number; // ms
}

export function defaultDeps(env: NodeJS.ProcessEnv = process.env): Deps {
  return { coingecko: new CoinGecko(configFromEnv(env)), jupiter: new Jupiter(jupiterConfigFromEnv(env)) };
}

const bps = (x: number) => `${x.toFixed(1)} bps (${(x / 100).toFixed(2)}%)`;

/** Primary reference = onchain price when a key is configured, else CoinGecko's aggregated price. */
function pickReference(prices: TokenPrice[]): TokenPrice | undefined {
  return prices.find((p) => p.source === "coingecko:onchain") ?? prices[0];
}

export interface CheckResult { report: CheckReport; quoteResponse?: any }

export async function checkSwap(params: SwapParams, deps: Deps = defaultDeps()): Promise<CheckResult> {
  const policy: Policy = { ...DEFAULT_POLICY, ...(params.policy ?? {}) };
  const now = deps.now?.() ?? Date.now();
  const reasons: Reason[] = [];
  const inTok = resolveMint(params.inputMint);
  const outTok = resolveMint(params.outputMint);
  if (inTok.mint === outTok.mint) throw new Error("Input and output mint are the same");

  const report: CheckReport = {
    verdict: "ALLOW",
    reasons,
    input: { ...inTok },
    output: { ...outTok },
    policy,
    checkedAt: new Date(now).toISOString(),
    attribution: ATTRIBUTION,
  };
  const finish = (): CheckResult => {
    report.verdict = reasons.some((r) => r.severity === "block") ? "BLOCK" : reasons.some((r) => r.severity === "warn") ? "WARN" : "ALLOW";
    return { report, quoteResponse };
  };
  let quoteResponse: any;

  // 1. decimals + reference prices (CoinGecko). Fail closed if we cannot verify.
  let inPrices: TokenPrice[] = [], outPrices: TokenPrice[] = [];
  try {
    const [inDec, outDec, ip, op] = await Promise.all([
      deps.coingecko.decimals(inTok.mint), deps.coingecko.decimals(outTok.mint),
      deps.coingecko.prices(inTok.mint), deps.coingecko.prices(outTok.mint),
    ]);
    report.input.decimals = inDec; report.output.decimals = outDec;
    inPrices = ip; outPrices = op;
  } catch (e) {
    reasons.push({ code: "REFERENCE_UNAVAILABLE", severity: "block", message: `Could not load CoinGecko reference data, failing closed: ${(e as Error).message}` });
    return finish();
  }
  const inRef = pickReference(inPrices), outRef = pickReference(outPrices);
  report.market = { prices: [...inPrices, ...outPrices] };
  if (!inRef || !outRef) {
    const missing = [!inRef && (inTok.symbol ?? inTok.mint), !outRef && (outTok.symbol ?? outTok.mint)].filter(Boolean).join(", ");
    reasons.push({ code: "NO_REFERENCE_PRICE", severity: "block", message: `CoinGecko has no price for ${missing}${deps.coingecko.hasKey ? "" : " (keyless mode only covers CoinGecko-listed tokens; set COINGECKO_API_KEY to use onchain prices for the long tail)"}. Cannot verify the quote, so it is blocked.` });
    return finish();
  }

  // 2. quote
  let q;
  try {
    q = await deps.jupiter.quote(inTok.mint, outTok.mint, uiToRaw(params.amount, report.input.decimals!), params.slippageBps ?? 50, report.input.decimals!, report.output.decimals!);
  } catch (e) {
    reasons.push({ code: "NO_QUOTE", severity: "block", message: (e as Error).message });
    return finish();
  }
  report.quote = q.info; quoteResponse = q.raw;

  // 3. compare
  const fairOutUi = (q.info.inAmountUi * inRef.usd) / outRef.usd;
  const gapBps = ((fairOutUi - q.info.outAmountUi) / fairOutUi) * 10_000;
  const tradeUsd = q.info.inAmountUi * inRef.usd;
  Object.assign(report.market, { inputUsd: inRef.usd, outputUsd: outRef.usd, fairOutUi, gapBps, tradeUsd });

  if (gapBps > policy.maxGapBps) reasons.push({ code: "PRICE_GAP_TOO_WIDE", severity: "block", message: `Quote gives ${q.info.outAmountUi.toPrecision(6)} but CoinGecko market price implies ${fairOutUi.toPrecision(6)}: ${bps(gapBps)} worse than market (limit ${bps(policy.maxGapBps)}).` });
  else if (gapBps > policy.maxGapBps / 2) reasons.push({ code: "PRICE_GAP_ELEVATED", severity: "warn", message: `Quote is ${bps(gapBps)} worse than CoinGecko market price (warn above ${bps(policy.maxGapBps / 2)}).` });
  else if (gapBps < -policy.maxGapBps) reasons.push({ code: "QUOTE_TOO_GOOD", severity: "warn", message: `Quote is ${bps(-gapBps)} BETTER than market. That usually means a stale or wrong reference price, or a wrong/trap token. Verify the mint before trading.` });

  if (q.info.priceImpactBps > policy.maxPriceImpactBps) reasons.push({ code: "PRICE_IMPACT_HIGH", severity: "block", message: `Jupiter reports ${bps(q.info.priceImpactBps)} price impact (limit ${bps(policy.maxPriceImpactBps)}).` });

  // 4. reference quality
  for (const [tok, ref] of [[inTok, inRef], [outTok, outRef]] as const) {
    const label = tok.symbol ?? tok.mint.slice(0, 6);
    if (ref.lastUpdatedAt && now / 1000 - ref.lastUpdatedAt > policy.maxPriceAgeSec) reasons.push({ code: "STALE_REFERENCE", severity: "warn", message: `${label} reference price is ${Math.round(now / 1000 - ref.lastUpdatedAt)}s old (limit ${policy.maxPriceAgeSec}s).` });
  }
  for (const set of [inPrices, outPrices]) {
    if (set.length > 1) {
      const d = (Math.abs(set[0].usd - set[1].usd) / Math.min(set[0].usd, set[1].usd)) * 10_000;
      if (d > policy.maxSourceDisagreeBps) reasons.push({ code: "SOURCES_DISAGREE", severity: "warn", message: `CoinGecko onchain and aggregated prices differ by ${bps(d)} for ${set[0].mint.slice(0, 6)}.` });
    }
  }
  const vol = outRef.volume24hUsd;
  if (vol !== undefined) {
    if (vol < policy.minVolume24hUsd) reasons.push({ code: "LOW_VOLUME", severity: "warn", message: `Output token 24h volume is only $${Math.round(vol).toLocaleString("en-US")} (min $${policy.minVolume24hUsd.toLocaleString("en-US")}).` });
    if (tradeUsd / vol > policy.maxTradeToVolume) reasons.push({ code: "LARGE_VS_VOLUME", severity: "warn", message: `Trade is ${(100 * tradeUsd / vol).toFixed(2)}% of the output token's 24h volume (limit ${(100 * policy.maxTradeToVolume).toFixed(1)}%).` });
  }
  if (reasons.length === 0) reasons.push({ code: "WITHIN_POLICY", severity: "info", message: `Quote is within ${bps(policy.maxGapBps)} of CoinGecko market price (actual gap ${bps(gapBps)}).` });
  return finish();
}

export interface GuardedSwapResult {
  report: CheckReport;
  swapTransaction?: string;
  lastValidBlockHeight?: number;
  blocked: boolean;
  /** Decoded from the unsigned transaction so the caller can see what the wallet will be asked to sign. */
  tx?: { feePayer: string; instructionCount: number; signersRequired: number; feePayerMatchesUser: boolean };
}

/** Decode an unsigned Solana versioned transaction (base64) and report who pays and signs. */
export function inspectUnsignedTx(base64: string, userPublicKey: string) {
  const tx = VersionedTransaction.deserialize(Buffer.from(base64, "base64"));
  const keys = tx.message.staticAccountKeys;
  const feePayer = keys[0].toBase58();
  return {
    feePayer,
    instructionCount: tx.message.compiledInstructions.length,
    signersRequired: tx.message.header.numRequiredSignatures,
    feePayerMatchesUser: feePayer === new PublicKey(userPublicKey).toBase58(),
  };
}

/** Check, then build an unsigned swap tx only when the verdict is not BLOCK. Never signs. Also verifies the tx is for the caller's wallet. */
export async function prepareGuardedSwap(params: SwapParams & { userPublicKey: string; allowWarn?: boolean }, deps: Deps = defaultDeps()): Promise<GuardedSwapResult> {
  new PublicKey(params.userPublicKey); // throws on an invalid wallet address before any network call
  const { report, quoteResponse } = await checkSwap(params, deps);
  const stop = report.verdict === "BLOCK" || (report.verdict === "WARN" && params.allowWarn === false);
  if (stop || !quoteResponse) return { report, blocked: true };
  const built = await deps.jupiter.buildUnsignedSwap(quoteResponse, params.userPublicKey);
  const tx = inspectUnsignedTx(built.swapTransaction, params.userPublicKey);
  if (!tx.feePayerMatchesUser) {
    report.reasons.push({ code: "TX_WALLET_MISMATCH", severity: "block", message: `Built transaction fee payer ${tx.feePayer} is not the requested wallet. Discarded.` });
    report.verdict = "BLOCK";
    return { report, blocked: true, tx };
  }
  return { report, ...built, blocked: false, tx };
}

export function formatReport(r: CheckReport): string {
  const L: string[] = [];
  const sym = (t: { symbol?: string; mint: string }) => t.symbol ?? t.mint.slice(0, 8) + "…";
  L.push(`VERDICT: ${r.verdict}   ${sym(r.input)} -> ${sym(r.output)}`);
  if (r.quote) L.push(`quote   : ${r.quote.inAmountUi} ${sym(r.input)} -> ${r.quote.outAmountUi} ${sym(r.output)}  via ${r.quote.route.join(" > ") || "n/a"}  (impact ${r.quote.priceImpactBps.toFixed(1)} bps)`);
  if (r.market?.fairOutUi !== undefined) L.push(`market  : ${sym(r.input)} $${r.market.inputUsd}  ${sym(r.output)} $${r.market.outputUsd}  => fair out ${r.market.fairOutUi.toPrecision(6)}  gap ${r.market.gapBps!.toFixed(1)} bps`);
  for (const p of r.market?.prices ?? []) L.push(`source  : ${p.source.replace("coingecko:", "CoinGecko ")} ${(sym({ mint: p.mint, symbol: Object.entries(KNOWN_TOKENS).find(([, v]) => v.mint === p.mint)?.[0] }))} $${p.usd}  ${p.url.replace("https://", "").replace(p.mint, p.mint.slice(0, 6) + "…")}`);
  for (const x of r.reasons) L.push(`${x.severity.toUpperCase().padEnd(5)} ${x.code}: ${x.message}`);
  L.push(r.attribution);
  return L.join("\n");
}
