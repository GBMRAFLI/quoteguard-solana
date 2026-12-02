import test from "node:test";
process.env.QUOTEGUARD_RETRY_BASE_MS = "1";
import assert from "node:assert/strict";
import { checkSwap, prepareGuardedSwap } from "../src/guard.js";
import { uiToRaw, rawToUi, resolveMint } from "../src/tokens.js";
import { createQuoteGuardPlugin } from "../src/plugin.js";
import { calls, deps, fresh, SOL, USDC, TAIL, USER, fakeTx } from "./helpers.js";

const base = { simple: { [SOL]: { usd: 72, usd_24h_vol: 5e9, last_updated_at: fresh }, [USDC]: { usd: 1, usd_24h_vol: 9e9, last_updated_at: fresh } } };
const codes = (r: any) => r.reasons.map((x: any) => x.code);

test("amount math is exact", () => {
  assert.equal(uiToRaw("1.5", 9), "1500000000");
  assert.equal(uiToRaw("0.000001", 6), "1");
  assert.throws(() => uiToRaw("0", 6));
  assert.throws(() => uiToRaw("1.0000001", 6));
  assert.throws(() => uiToRaw("-1", 6));
  assert.equal(rawToUi("72000000", 6), 72);
  assert.equal(rawToUi("1", 9), 1e-9);
});

test("resolveMint accepts symbols and mints, rejects junk", () => {
  assert.equal(resolveMint("sol").mint, SOL);
  assert.equal(resolveMint(USDC).symbol, "USDC");
  assert.throws(() => resolveMint("not a mint"));
});

test("ALLOW when quote is within policy of market", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, jupOutAmount: "71950000" })); // fair 72.00, gap ~6.9bps
  assert.equal(report.verdict, "ALLOW");
  assert.deepEqual(codes(report), ["WITHIN_POLICY"]);
  assert.ok(Math.abs(report.market!.gapBps! - 6.94) < 0.1);
  assert.match(report.attribution, /CoinGecko/);
  assert.ok(report.market!.prices.every((p) => p.url.startsWith("https://")));
});

test("BLOCK when quote is much worse than market", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, jupOutAmount: "70000000" })); // 277 bps worse
  assert.equal(report.verdict, "BLOCK");
  assert.ok(codes(report).includes("PRICE_GAP_TOO_WIDE"));
});

test("WARN on elevated gap, custom policy flips it to BLOCK", async () => {
  const m = { ...base, jupOutAmount: "71000000" }; // 138 bps
  assert.equal((await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps(m))).report.verdict, "WARN");
  assert.equal((await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", policy: { maxGapBps: 100 } }, deps(m))).report.verdict, "BLOCK");
});

test("WARN when quote is suspiciously better than market", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, jupOutAmount: "80000000" }));
  assert.equal(report.verdict, "WARN");
  assert.ok(codes(report).includes("QUOTE_TOO_GOOD"));
});

test("BLOCK on high price impact even if gap is small", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, jupOutAmount: "72000000", jupImpact: "0.05" }));
  assert.equal(report.verdict, "BLOCK");
  assert.ok(codes(report).includes("PRICE_IMPACT_HIGH"));
});

test("fails closed when CoinGecko is down", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, cgStatus: 500 }));
  assert.equal(report.verdict, "BLOCK");
  assert.ok(codes(report).includes("REFERENCE_UNAVAILABLE"));
});

test("fails closed when token has no CoinGecko price (keyless)", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: TAIL, amount: "1" }, deps({ ...base, contractDecimals: { [TAIL]: 6 } }));
  assert.equal(report.verdict, "BLOCK");
  assert.ok(codes(report).includes("NO_REFERENCE_PRICE"));
  assert.match(report.reasons[0].message, /COINGECKO_API_KEY/);
});

test("fails closed when Jupiter has no route", async () => {
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base, jupStatus: 400 }));
  assert.equal(report.verdict, "BLOCK");
  assert.ok(codes(report).includes("NO_QUOTE"));
});

test("warns on stale price, low volume and large trade vs volume", async () => {
  const m = { simple: { [SOL]: { usd: 72, usd_24h_vol: 5e9, last_updated_at: fresh - 5000 }, [USDC]: { usd: 1, usd_24h_vol: 5_000, last_updated_at: fresh } }, jupOutAmount: "71950000" };
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps(m));
  assert.equal(report.verdict, "WARN");
  for (const c of ["STALE_REFERENCE", "LOW_VOLUME", "LARGE_VS_VOLUME"]) assert.ok(codes(report).includes(c), c);
});

test("key mode: pro endpoint + header, onchain price covers long-tail token, decimals from CoinGecko contract", async () => {
  calls.length = 0;
  const m = { ...base, onchain: { [TAIL]: 0.5, [SOL]: 72.05 }, contractDecimals: { [TAIL]: 9 }, jupOutAmount: "143000000000" }; // 1 SOL -> 143 TAIL (fair 72.05/0.5=144.1)
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: TAIL, amount: "1" }, deps(m, "TESTKEY"));
  assert.notEqual(report.verdict, "BLOCK");
  assert.equal(report.output.decimals, 9);
  assert.ok(report.market!.prices.some((p) => p.source === "coingecko:onchain" && p.mint === TAIL));
  const cg = calls.filter((c) => c.url.includes("coingecko") || c.url.includes("pro-api"));
  assert.ok(cg.length > 0 && cg.every((c) => c.url.startsWith("https://pro-api.coingecko.com")));
  assert.ok(cg.every((c) => c.headers["x-cg-pro-api-key"] === "TESTKEY"));
});

test("demo plan uses public host with demo header", async () => {
  calls.length = 0;
  await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps({ ...base }, "DEMOKEY", "demo"));
  const cg = calls.filter((c) => c.url.includes("coingecko"));
  assert.ok(cg.every((c) => c.url.startsWith("https://api.coingecko.com") && c.headers["x-cg-demo-api-key"] === "DEMOKEY"));
});

test("warns when onchain and aggregated prices disagree", async () => {
  const m = { simple: { ...base.simple, [SOL]: { usd: 72, usd_24h_vol: 5e9, last_updated_at: fresh } }, onchain: { [SOL]: 75 }, jupOutAmount: "74900000" };
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" }, deps(m, "K"));
  assert.ok(codes(report).includes("SOURCES_DISAGREE"));
});

test("decimals fall back to Solana RPC", async () => {
  const m = { ...base, simple: { ...base.simple, [TAIL]: { usd: 1, usd_24h_vol: 1e6, last_updated_at: fresh } }, rpcDecimals: { [TAIL]: 4 }, jupOutAmount: "720000" };
  const { report } = await checkSwap({ inputMint: "SOL", outputMint: TAIL, amount: "1" }, deps(m));
  assert.equal(report.output.decimals, 4);
});

test("prepareGuardedSwap: builds unsigned tx only when not blocked", async () => {
  calls.length = 0;
  const bad = await prepareGuardedSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER }, deps({ ...base, jupOutAmount: "60000000" }));
  assert.equal(bad.blocked, true);
  assert.equal(bad.swapTransaction, undefined);
  assert.ok(!calls.some((c) => c.url.endsWith("/swap")), "must not call swap builder when blocked");
  const ok = await prepareGuardedSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER }, deps({ ...base, jupOutAmount: "71950000" }));
  assert.equal(ok.blocked, false);
  assert.ok(ok.swapTransaction && ok.swapTransaction.length > 50);
  assert.equal(ok.tx!.feePayer, USER);
  assert.equal(ok.tx!.feePayerMatchesUser, true);
  assert.equal(ok.tx!.instructionCount, 1);
});

test("discards a built tx whose fee payer is not the requested wallet", async () => {
  const other = "11111111111111111111111111111111";
  const r = await prepareGuardedSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER }, deps({ ...base, jupOutAmount: "71950000", swapPayer: other }));
  assert.equal(r.blocked, true);
  assert.equal(r.swapTransaction, undefined);
  assert.ok(codes(r.report).includes("TX_WALLET_MISMATCH"));
});

test("invalid wallet address is rejected before any network call", async () => {
  calls.length = 0;
  await assert.rejects(prepareGuardedSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: "nope" }, deps(base)));
  assert.equal(calls.length, 0);
});

test("allowWarn=false stops on WARN", async () => {
  const r = await prepareGuardedSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER, allowWarn: false }, deps({ ...base, jupOutAmount: "71000000" }));
  assert.equal(r.report.verdict, "WARN");
  assert.equal(r.blocked, true);
});

test("Agent Kit plugin: guardedTrade calls kit trade only when allowed", async () => {
  let traded: any[] | null = null;
  const agent: any = { methods: { trade: async (...a: any[]) => { traded = a; return "SIG123"; } } };
  const plugin = createQuoteGuardPlugin(deps({ ...base, jupOutAmount: "60000000" }), (m) => m);
  const blocked: any = await plugin.methods.guardedTrade(agent, { inputMint: "SOL", outputMint: "USDC", amount: "1" });
  assert.equal(blocked.executed, false);
  assert.equal(traded, null);
  const plugin2 = createQuoteGuardPlugin(deps({ ...base, jupOutAmount: "71950000" }), (m) => ({ pk: m }));
  const ok: any = await plugin2.methods.guardedTrade(agent, { inputMint: "SOL", outputMint: "USDC", amount: "1", slippageBps: 50 });
  assert.equal(ok.executed, true);
  assert.equal(ok.signature, "SIG123");
  assert.deepEqual(traded!.slice(1), [{ pk: USDC }, 1, { pk: SOL }, 50]);
  assert.equal(plugin2.name, "quoteguard");
  assert.equal(plugin2.actions[0].name, "CHECK_SWAP_PRICE");
});
