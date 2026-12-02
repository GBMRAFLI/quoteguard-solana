#!/usr/bin/env node
import { checkSwap, defaultDeps, formatReport, prepareGuardedSwap } from "./guard.js";
import { logDecision } from "./log.js";

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}
const cmd = process.argv[2];
const usage = `quoteguard check   --in SOL --out USDC --amount 1 [--max-gap-bps 150] [--json]
quoteguard prepare --in SOL --out USDC --amount 1 --user <pubkey>   (unsigned tx only; never signs)
env: COINGECKO_API_KEY (optional), COINGECKO_PLAN=pro|demo, JUPITER_API_KEY, SOLANA_RPC_URL, QUOTEGUARD_LOG`;

async function main() {
  if (cmd !== "check" && cmd !== "prepare") { console.log(usage); process.exit(cmd ? 2 : 0); }
  const inputMint = arg("in"), outputMint = arg("out"), amount = arg("amount");
  if (!inputMint || !outputMint || !amount) { console.log(usage); process.exit(2); }
  const policy = arg("max-gap-bps") ? { maxGapBps: Number(arg("max-gap-bps")) } : undefined;
  const deps = defaultDeps();
  if (cmd === "check") {
    const { report } = await checkSwap({ inputMint, outputMint, amount, policy }, deps);
    logDecision(report);
    console.log(process.argv.includes("--json") ? JSON.stringify(report, null, 2) : formatReport(report));
    process.exit(report.verdict === "BLOCK" ? 3 : 0);
  }
  const user = arg("user");
  if (!user) { console.log(usage); process.exit(2); }
  const r = await prepareGuardedSwap({ inputMint, outputMint, amount, policy, userPublicKey: user }, deps);
  logDecision(r.report);
  console.log(formatReport(r.report));
  console.log(r.blocked ? "\nNOT PREPARED: blocked by policy." : `\nUnsigned transaction (base64, ${r.swapTransaction!.length} chars): fee payer ${r.tx!.feePayer} (matches wallet: ${r.tx!.feePayerMatchesUser}), ${r.tx!.instructionCount} instructions, ${r.tx!.signersRequired} signer(s) needed. Nothing was signed or sent.\n${r.swapTransaction!.slice(0, 60)}…`);
  process.exit(r.blocked ? 3 : 0);
}
main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
