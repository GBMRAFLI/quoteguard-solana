export const KNOWN_TOKENS: Record<string, { mint: string; decimals: number }> = {
  SOL: { mint: "So11111111111111111111111111111111111111112", decimals: 9 },
  USDC: { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
  USDT: { mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6 },
  JUP: { mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", decimals: 6 },
  BONK: { mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", decimals: 5 },
  WIF: { mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", decimals: 6 },
};

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function resolveMint(input: string): { mint: string; symbol?: string; decimals?: number } {
  const t = input.trim();
  const sym = KNOWN_TOKENS[t.toUpperCase()];
  if (sym) return { mint: sym.mint, symbol: t.toUpperCase(), decimals: sym.decimals };
  if (!BASE58.test(t)) throw new Error(`"${input}" is neither a known symbol (${Object.keys(KNOWN_TOKENS).join(", ")}) nor a Solana mint address`);
  for (const [s, v] of Object.entries(KNOWN_TOKENS)) if (v.mint === t) return { mint: t, symbol: s, decimals: v.decimals };
  return { mint: t };
}

/** Parse a decimal UI amount into raw integer units without float error. */
export function uiToRaw(amount: string, decimals: number): string {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!m) throw new Error(`Invalid amount "${amount}": use a positive decimal like 1.5`);
  const frac = (m[2] ?? "").padEnd(decimals, "0");
  if ((m[2] ?? "").length > decimals) throw new Error(`Amount "${amount}" has more than ${decimals} decimals`);
  const raw = (BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac || "0")).toString();
  if (BigInt(raw) === 0n) throw new Error("Amount must be greater than zero");
  return raw;
}

export function rawToUi(raw: string, decimals: number): number {
  const s = raw.padStart(decimals + 1, "0");
  return Number(`${s.slice(0, s.length - decimals)}.${s.slice(s.length - decimals) || "0"}`);
}
