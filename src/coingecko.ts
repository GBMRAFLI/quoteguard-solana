import { getJson, FetchLike } from "./http.js";
import { KNOWN_TOKENS } from "./tokens.js";
import { TokenPrice } from "./types.js";

export interface CoinGeckoConfig {
  apiKey?: string;
  /** "pro" for paid/Analyst hackathon keys, "demo" for the free Demo key. */
  plan?: "pro" | "demo";
  fetch?: FetchLike;
  solanaRpcUrl?: string;
  /** Override for tests / proxies. */
  baseUrl?: string;
  /** Price cache TTL in ms (default 20s; CoinGecko itself caches 30-60s). 0 disables. */
  cacheMs?: number;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): CoinGeckoConfig {
  return {
    apiKey: env.COINGECKO_API_KEY || undefined,
    plan: env.COINGECKO_PLAN === "demo" ? "demo" : "pro",
    solanaRpcUrl: env.SOLANA_RPC_URL || undefined,
    baseUrl: env.COINGECKO_BASE_URL || undefined,
  };
}

export class CoinGecko {
  private f: FetchLike;
  private decimalsCache = new Map<string, number>();
  private priceCache = new Map<string, { at: number; value: TokenPrice[] }>();
  constructor(private cfg: CoinGeckoConfig = {}) {
    this.f = cfg.fetch ?? fetch;
    for (const t of Object.values(KNOWN_TOKENS)) this.decimalsCache.set(t.mint, t.decimals);
  }

  get hasKey() { return !!this.cfg.apiKey; }

  private base() {
    if (this.cfg.baseUrl) return this.cfg.baseUrl.replace(/\/$/, "");
    return this.cfg.apiKey && this.cfg.plan !== "demo" ? "https://pro-api.coingecko.com/api/v3" : "https://api.coingecko.com/api/v3";
  }
  private headers(): Record<string, string> {
    if (!this.cfg.apiKey) return {};
    return this.cfg.plan === "demo" ? { "x-cg-demo-api-key": this.cfg.apiKey } : { "x-cg-pro-api-key": this.cfg.apiKey };
  }

  /** Keyless: /simple/token_price/solana (CoinGecko-listed tokens). */
  async simpleTokenPrice(mint: string): Promise<TokenPrice | null> {
    const url = `${this.base()}/simple/token_price/solana?contract_addresses=${mint}&vs_currencies=usd&include_24hr_vol=true&include_last_updated_at=true&precision=full`;
    const { status, body } = await getJson(this.f, url, { headers: this.headers() });
    if (status !== 200) throw new Error(`CoinGecko simple/token_price HTTP ${status}${status === 429 ? " (rate limited: keyless access is heavily limited, set COINGECKO_API_KEY)" : ""}`);
    const row = body?.[mint] ?? body?.[mint.toLowerCase()];
    if (!row || typeof row.usd !== "number") return null;
    return { mint, usd: row.usd, source: "coingecko:simple_token_price", url: url.replace(/\?.*/, `?contract_addresses=${mint}`), lastUpdatedAt: row.last_updated_at, volume24hUsd: row.usd_24h_vol };
  }

  /** Needs a key: onchain (GeckoTerminal-backed) price, covers tokens CoinGecko does not list. */
  async onchainTokenPrice(mint: string): Promise<TokenPrice | null> {
    if (!this.cfg.apiKey) return null;
    const url = `${this.base()}/onchain/simple/networks/solana/token_price/${mint}?include_24hr_vol=true`;
    const { status, body } = await getJson(this.f, url, { headers: this.headers() });
    if (status !== 200) throw new Error(`CoinGecko onchain token_price HTTP ${status}`);
    const attrs = body?.data?.attributes;
    const p = attrs?.token_prices?.[mint];
    if (p == null) return null;
    const vol = attrs?.h24_volume_usd?.[mint];
    return { mint, usd: Number(p), source: "coingecko:onchain", url: url.replace(/\?.*/, ""), volume24hUsd: vol != null ? Number(vol) : undefined, lastUpdatedAt: Math.floor(Date.now() / 1000) };
  }

  /** Decimals: known list -> CoinGecko coin contract -> Solana RPC. */
  async decimals(mint: string): Promise<number> {
    const c = this.decimalsCache.get(mint);
    if (c !== undefined) return c;
    try {
      const { status, body } = await getJson(this.f, `${this.base()}/coins/solana/contract/${mint}?localization=false&tickers=false&community_data=false&developer_data=false&market_data=false`, { headers: this.headers() }, 1);
      const d = body?.detail_platforms?.solana?.decimal_place;
      if (status === 200 && typeof d === "number") { this.decimalsCache.set(mint, d); return d; }
    } catch { /* fall through to RPC */ }
    const rpc = this.cfg.solanaRpcUrl ?? "https://api.mainnet-beta.solana.com";
    const { body } = await getJson(this.f, rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenSupply", params: [mint] }) }, 1);
    const d = body?.result?.value?.decimals;
    if (typeof d !== "number") throw new Error(`Could not determine decimals for ${mint}`);
    this.decimalsCache.set(mint, d);
    return d;
  }

  /** All reference prices we can get for a mint (1 keyless, up to 2 with a key). Throws only if nothing could be fetched because of errors. */
  async prices(mint: string): Promise<TokenPrice[]> {
    const ttl = this.cfg.cacheMs ?? 20_000;
    const hit = this.priceCache.get(mint);
    if (ttl > 0 && hit && Date.now() - hit.at < ttl) return hit.value;
    const out: TokenPrice[] = [];
    const errors: string[] = [];
    const settled = await Promise.allSettled([this.simpleTokenPrice(mint), this.onchainTokenPrice(mint)]);
    for (const s of settled) {
      if (s.status === "fulfilled") { if (s.value) out.push(s.value); }
      else errors.push(String(s.reason?.message ?? s.reason));
    }
    if (out.length === 0 && errors.length > 0) throw new Error(errors.join("; "));
    if (ttl > 0) this.priceCache.set(mint, { at: Date.now(), value: out });
    return out;
  }
}
