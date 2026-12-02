import { getJson, FetchLike } from "./http.js";
import { QuoteInfo } from "./types.js";
import { rawToUi } from "./tokens.js";

export interface JupiterConfig { baseUrl?: string; apiKey?: string; fetch?: FetchLike }

export function jupiterConfigFromEnv(env: NodeJS.ProcessEnv = process.env): JupiterConfig {
  return { baseUrl: env.JUPITER_API_URL || undefined, apiKey: env.JUPITER_API_KEY || undefined };
}

export class Jupiter {
  private f: FetchLike;
  private base: string;
  constructor(private cfg: JupiterConfig = {}) {
    this.f = cfg.fetch ?? fetch;
    this.base = (cfg.baseUrl ?? "https://lite-api.jup.ag/swap/v1").replace(/\/$/, "");
  }
  private headers(): Record<string, string> { return this.cfg.apiKey ? { "x-api-key": this.cfg.apiKey } : {}; }

  async quote(inputMint: string, outputMint: string, amountRaw: string, slippageBps: number, inDecimals: number, outDecimals: number): Promise<{ info: QuoteInfo; raw: any }> {
    const url = `${this.base}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amountRaw}&slippageBps=${slippageBps}`;
    const { status, body } = await getJson(this.f, url, { headers: this.headers() });
    if (status !== 200 || !body?.outAmount) throw new Error(`Jupiter quote failed (HTTP ${status}): ${typeof body === "string" ? body.slice(0, 120) : body?.error ?? body?.message ?? "no route"}`);
    const labels: string[] = (body.routePlan ?? []).map((r: any) => r?.swapInfo?.label).filter(Boolean);
    const info: QuoteInfo = {
      inAmountRaw: body.inAmount,
      outAmountRaw: body.outAmount,
      inAmountUi: rawToUi(body.inAmount, inDecimals),
      outAmountUi: rawToUi(body.outAmount, outDecimals),
      priceImpactBps: Math.abs(Number(body.priceImpactPct ?? 0)) * 10_000,
      route: labels,
      url: `${this.base}/quote`,
    };
    return { info, raw: body };
  }

  /** Build an UNSIGNED versioned transaction (base64). This package never signs or sends. */
  async buildUnsignedSwap(quoteResponse: any, userPublicKey: string): Promise<{ swapTransaction: string; lastValidBlockHeight?: number }> {
    const { status, body } = await getJson(this.f, `${this.base}/swap`, {
      method: "POST",
      headers: { "content-type": "application/json", ...this.headers() },
      body: JSON.stringify({ quoteResponse, userPublicKey, dynamicComputeUnitLimit: true }),
    });
    if (status !== 200 || !body?.swapTransaction) throw new Error(`Jupiter swap build failed (HTTP ${status}): ${typeof body === "string" ? body.slice(0, 120) : body?.error ?? body?.message ?? "unknown"}`);
    return { swapTransaction: body.swapTransaction, lastValidBlockHeight: body.lastValidBlockHeight };
  }
}
