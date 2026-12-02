export type Verdict = "ALLOW" | "WARN" | "BLOCK";
export type Severity = "info" | "warn" | "block";

export interface Reason {
  code: string;
  severity: Severity;
  message: string;
}

export interface Policy {
  /** Block when the quote is worse than the CoinGecko market price by more than this (bps). */
  maxGapBps: number;
  /** Block when Jupiter's reported price impact is above this (bps). */
  maxPriceImpactBps: number;
  /** Warn when the reference price is older than this many seconds. */
  maxPriceAgeSec: number;
  /** Warn when the output token's 24h volume is below this (USD). */
  minVolume24hUsd: number;
  /** Warn when the trade is larger than this fraction of 24h volume. */
  maxTradeToVolume: number;
  /** Warn when two CoinGecko sources disagree by more than this (bps). */
  maxSourceDisagreeBps: number;
}

export const DEFAULT_POLICY: Policy = {
  maxGapBps: 150,
  maxPriceImpactBps: 100,
  maxPriceAgeSec: 600,
  minVolume24hUsd: 100_000,
  maxTradeToVolume: 0.01,
  maxSourceDisagreeBps: 100,
};

export interface TokenPrice {
  mint: string;
  usd: number;
  /** Where the number came from, so every figure is traceable. */
  source: "coingecko:onchain" | "coingecko:simple_token_price";
  url: string;
  lastUpdatedAt?: number; // unix seconds
  volume24hUsd?: number;
}

export interface SwapParams {
  inputMint: string; // mint or known symbol
  outputMint: string;
  amount: string; // UI units, e.g. "1.5"
  slippageBps?: number;
  policy?: Partial<Policy>;
}

export interface QuoteInfo {
  inAmountRaw: string;
  outAmountRaw: string;
  inAmountUi: number;
  outAmountUi: number;
  priceImpactBps: number;
  route: string[];
  url: string;
}

export interface CheckReport {
  verdict: Verdict;
  reasons: Reason[];
  input: { mint: string; symbol?: string; decimals?: number };
  output: { mint: string; symbol?: string; decimals?: number };
  quote?: QuoteInfo;
  market?: {
    inputUsd?: number;
    outputUsd?: number;
    fairOutUi?: number;
    /** Positive: quote is worse than market. Negative: quote is better than market. */
    gapBps?: number;
    tradeUsd?: number;
    prices: TokenPrice[];
  };
  policy: Policy;
  checkedAt: string;
  attribution: string;
}

export const ATTRIBUTION = "Price data powered by CoinGecko API (https://www.coingecko.com/en/api)";
