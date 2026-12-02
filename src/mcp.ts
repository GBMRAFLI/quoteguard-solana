#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { checkSwap, defaultDeps, formatReport, prepareGuardedSwap } from "./guard.js";
import { logDecision } from "./log.js";
import { resolveMint } from "./tokens.js";
import { ATTRIBUTION } from "./types.js";

const deps = defaultDeps();
const server = new McpServer({ name: "quoteguard", version: "0.1.0" });

const common = {
  inputMint: z.string().describe("Input token: mint address or SOL/USDC/USDT/JUP/BONK/WIF"),
  outputMint: z.string().describe("Output token: mint address or symbol"),
  amount: z.string().describe("Input amount in UI units, e.g. '2.5'"),
  slippageBps: z.number().int().min(1).max(5000).optional(),
  maxGapBps: z.number().min(1).max(5000).optional().describe("Block if quote is worse than CoinGecko market price by more than this (default 150)"),
  maxPriceImpactBps: z.number().min(1).max(5000).optional(),
};
const policyOf = (a: { maxGapBps?: number; maxPriceImpactBps?: number }) => ({ ...(a.maxGapBps ? { maxGapBps: a.maxGapBps } : {}), ...(a.maxPriceImpactBps ? { maxPriceImpactBps: a.maxPriceImpactBps } : {}) });
const text = (o: unknown, summary: string) => ({ content: [{ type: "text" as const, text: `${summary}\n\n${JSON.stringify(o, null, 2)}` }] });

server.tool("check_swap", "Pre-trade price check. Gets a Jupiter swap quote and compares it with CoinGecko's market price. Returns ALLOW, WARN or BLOCK with every figure and its source. Call before any swap.", common, async (a) => {
  const { report } = await checkSwap({ ...a, policy: policyOf(a) }, deps);
  logDecision(report);
  return text(report, formatReport(report));
});

server.tool("prepare_guarded_swap", "Runs check_swap and, only if the verdict is not BLOCK (and not WARN when allow_warn is false), returns an UNSIGNED Jupiter swap transaction (base64) for the user's wallet to sign. Never signs or sends.", { ...common, userPublicKey: z.string().describe("Solana wallet address that will sign"), allowWarn: z.boolean().optional().describe("Default true. Set false to treat WARN as a stop.") }, async (a) => {
  const r = await prepareGuardedSwap({ ...a, policy: policyOf(a) }, deps);
  logDecision(r.report);
  return text(r, `${r.blocked ? "NOT PREPARED" : "PREPARED (unsigned)"}\n${formatReport(r.report)}`);
});

server.tool("market_price", "CoinGecko USD price for a Solana token, with source URLs, 24h volume and timestamp.", { token: z.string() }, async ({ token }) => {
  const t = resolveMint(token);
  const prices = await deps.coingecko.prices(t.mint);
  if (!prices.length) return text({ token: t, prices }, `No CoinGecko price for ${token}${deps.coingecko.hasKey ? "" : " in keyless mode"}.\n${ATTRIBUTION}`);
  return text({ token: t, prices, attribution: ATTRIBUTION }, `${t.symbol ?? t.mint}: $${prices[0].usd}\n${ATTRIBUTION}`);
});

await server.connect(new StdioServerTransport());
