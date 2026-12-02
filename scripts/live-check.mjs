// Live smoke test against the real CoinGecko + Jupiter APIs (no key needed). Run: npm run build && node scripts/live-check.mjs
import { CoinGecko, Jupiter, KNOWN_TOKENS, checkSwap } from "../dist/index.js";
const cg = new CoinGecko({ apiKey: process.env.COINGECKO_API_KEY, plan: process.env.COINGECKO_PLAN === "demo" ? "demo" : "pro" });
let bad = 0;
for (const [sym, t] of Object.entries(KNOWN_TOKENS)) {
  const fresh = new CoinGecko({ apiKey: process.env.COINGECKO_API_KEY });
  // bypass the built-in cache by asking CoinGecko directly
  const r = await fetch(`https://api.coingecko.com/api/v3/coins/solana/contract/${t.mint}?localization=false&tickers=false&community_data=false&developer_data=false&market_data=false`);
  const d = (await r.json())?.detail_platforms?.solana?.decimal_place;
  const ok = d === t.decimals; if (!ok) bad++;
  console.log(`${ok ? "ok " : "BAD"} ${sym} decimals built-in=${t.decimals} coingecko=${d}`);
  await new Promise((r) => setTimeout(r, 7000));
}
const { report } = await checkSwap({ inputMint: "SOL", outputMint: "USDC", amount: "1" });
console.log("SOL->USDC verdict:", report.verdict, "gap bps:", report.market?.gapBps?.toFixed(1));
if (bad || report.verdict === "BLOCK") process.exit(1);
