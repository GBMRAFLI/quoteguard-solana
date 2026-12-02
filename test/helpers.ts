import { Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { CoinGecko } from "../src/coingecko.js";
import { Jupiter } from "../src/jupiter.js";
import { Deps } from "../src/guard.js";

export const SOL = "So11111111111111111111111111111111111111112";
export const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const TAIL = "TaiLTokenMint111111111111111111111111111111"; // 42 chars base58-looking, not a real token

export interface Mock {
  /** usd price + vol per mint for /simple/token_price */
  simple?: Record<string, { usd: number; usd_24h_vol?: number; last_updated_at?: number }>;
  onchain?: Record<string, number>;
  cgStatus?: number;
  jupOutAmount?: string;
  jupImpact?: string;
  jupStatus?: number;
  contractDecimals?: Record<string, number>;
  rpcDecimals?: Record<string, number>;
  swapPayer?: string;
}
export const calls: { url: string; headers?: any; method?: string }[] = [];

export function mockFetch(m: Mock): typeof fetch {
  return (async (input: any, init: any = {}) => {
    const url = String(input);
    calls.push({ url, headers: init.headers, method: init.method });
    const json = (status: number, body: any) => new Response(JSON.stringify(body), { status });
    if (url.includes("/simple/token_price/solana")) {
      if (m.cgStatus && m.cgStatus !== 200) return json(m.cgStatus, { status: { error_code: m.cgStatus } });
      const mint = /contract_addresses=([^&]+)/.exec(url)![1];
      return json(200, m.simple?.[mint] ? { [mint]: m.simple[mint] } : {});
    }
    if (url.includes("/onchain/simple/networks/solana/token_price/")) {
      const mint = url.split("/token_price/")[1].split("?")[0];
      return json(200, { data: { attributes: { token_prices: m.onchain?.[mint] != null ? { [mint]: String(m.onchain[mint]) } : {} } } });
    }
    if (url.includes("/coins/solana/contract/")) {
      const mint = url.split("/contract/")[1].split("?")[0];
      return m.contractDecimals?.[mint] != null ? json(200, { detail_platforms: { solana: { decimal_place: m.contractDecimals[mint] } } }) : json(404, {});
    }
    if (url.includes("/quote?")) {
      if (m.jupStatus && m.jupStatus !== 200) return json(m.jupStatus, { error: "no route" });
      const amt = /amount=(\d+)/.exec(url)![1];
      return json(200, { inAmount: amt, outAmount: m.jupOutAmount ?? "72000000", priceImpactPct: m.jupImpact ?? "0.0001", routePlan: [{ swapInfo: { label: "TestDEX" } }] });
    }
    if (url.endsWith("/swap")) return json(200, { swapTransaction: fakeTx(m.swapPayer ?? USER), lastValidBlockHeight: 1 });
    if (init.method === "POST" && url.includes("rpc")) {
      const mint = JSON.parse(init.body).params[0];
      return json(200, { result: { value: { decimals: m.rpcDecimals?.[mint] ?? 6 } } });
    }
    return json(404, {});
  }) as any;
}

export function deps(m: Mock, key?: string, plan: "pro" | "demo" = "pro"): Deps {
  const f = mockFetch(m);
  return { coingecko: new CoinGecko({ fetch: f, apiKey: key, plan, solanaRpcUrl: "https://rpc.test" }), jupiter: new Jupiter({ fetch: f, baseUrl: "https://jup.test/swap/v1" }), now: () => 1_800_000_000_000 };
}
export const USER = "1nc1nerator11111111111111111111111111111111";
export function fakeTx(payer: string): string {
  const msg = new TransactionMessage({ payerKey: new PublicKey(payer), recentBlockhash: "11111111111111111111111111111111", instructions: [SystemProgram.transfer({ fromPubkey: new PublicKey(payer), toPubkey: Keypair.generate().publicKey, lamports: 1 })] }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(msg).serialize()).toString("base64");
}
export const fresh = 1_800_000_000 - 30;
