import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { checkSwap, defaultDeps, Deps } from "./guard.js";
import { CheckReport } from "./types.js";

/**
 * Solana Agent Kit plugin (structural: matches the kit's Plugin shape
 * { name, methods, actions, initialize } without importing it).
 *
 * `guardedTrade` wraps the kit's own `trade` method: it runs the CoinGecko price check first
 * and only calls the real trade when the verdict allows it. The kit's trade() takes PublicKey objects, so mints are converted with @solana/web3.js.
 */
export interface AgentLike { methods?: Record<string, any>; [k: string]: any }

export const checkSwapSchema = z.object({
  inputMint: z.string().describe("Input token mint or symbol (SOL, USDC, ...)"),
  outputMint: z.string().describe("Output token mint or symbol"),
  amount: z.string().describe("Amount of input token in UI units, e.g. '1.5'"),
  maxGapBps: z.number().optional().describe("Block if quote is worse than market by more than this many bps (default 150)"),
});

export function createQuoteGuardPlugin(deps: Deps = defaultDeps(), toPublicKey: (mint: string) => unknown = (m) => new PublicKey(m)) {
  const methods = {
    async checkSwap(_agent: AgentLike, p: z.infer<typeof checkSwapSchema>): Promise<CheckReport> {
      return (await checkSwap({ ...p, policy: p.maxGapBps ? { maxGapBps: p.maxGapBps } : undefined }, deps)).report;
    },
    /** Runs the check and then the kit's trade(agent, outputMint, inputAmount, inputMint, slippageBps) if allowed. */
    async guardedTrade(agent: AgentLike, p: z.infer<typeof checkSwapSchema> & { slippageBps?: number; allowWarn?: boolean }) {
      const report = await methods.checkSwap(agent, p);
      const stop = report.verdict === "BLOCK" || (report.verdict === "WARN" && p.allowWarn === false);
      if (stop) return { executed: false, report };
      const trade = agent.methods?.trade;
      if (typeof trade !== "function") return { executed: false, report, error: "agent has no trade method" };
      const signature = await trade(agent, toPublicKey(report.output.mint), Number(p.amount), toPublicKey(report.input.mint), p.slippageBps);
      return { executed: true, signature, report };
    },
  };
  return {
    name: "quoteguard",
    methods,
    actions: [
      {
        name: "CHECK_SWAP_PRICE",
        similes: ["check swap price", "verify quote", "is this swap price fair"],
        description: "Compare a Jupiter swap quote with CoinGecko's market price and return ALLOW, WARN or BLOCK with the figures behind it.",
        examples: [[{ input: { inputMint: "SOL", outputMint: "USDC", amount: "1" }, output: { verdict: "ALLOW" }, explanation: "Quote is within policy of CoinGecko's price" }]],
        schema: checkSwapSchema,
        handler: (agent: AgentLike, input: z.infer<typeof checkSwapSchema>) => methods.checkSwap(agent, input),
      },
    ],
    initialize(_agent: AgentLike) { /* no state */ },
  };
}
