import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SOL, USDC, fakeTx, USER } from "./helpers.js";

// Local stand-ins for CoinGecko and Jupiter so the real MCP server binary can be driven end to end offline.
function serve(handler: http.RequestListener) {
  return new Promise<http.Server>((res) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => res(s)); });
}

test("MCP server over stdio: lists tools, check_swap ALLOW and BLOCK, prepare_guarded_swap", async () => {
  let jupOut = "71950000";
  const now = Math.floor(Date.now() / 1000);
  const cg = await serve((req, res) => {
    const u = new URL(req.url!, "http://x");
    const mint = u.searchParams.get("contract_addresses")!;
    const usd = mint === SOL ? 72 : 1;
    res.end(JSON.stringify({ [mint]: { usd, usd_24h_vol: 1e9, last_updated_at: now } }));
  });
  const jup = await serve((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url!.startsWith("/swap/v1/quote")) {
        const amt = new URL(req.url!, "http://x").searchParams.get("amount");
        res.end(JSON.stringify({ inAmount: amt, outAmount: jupOut, priceImpactPct: "0.0001", routePlan: [{ swapInfo: { label: "Mock" } }] }));
      } else res.end(JSON.stringify({ swapTransaction: fakeTx(USER) }));
    });
  });
  const env = {
    ...process.env,
    COINGECKO_BASE_URL: `http://127.0.0.1:${(cg.address() as AddressInfo).port}`,
    JUPITER_API_URL: `http://127.0.0.1:${(jup.address() as AddressInfo).port}/swap/v1`,
  } as Record<string, string>;
  delete env.COINGECKO_API_KEY;
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/mcp.js"], env }));
  try {
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, ["check_swap", "market_price", "prepare_guarded_swap"]);
    const txt = (r: any) => r.content[0].text as string;
    const a = txt(await client.callTool({ name: "check_swap", arguments: { inputMint: "SOL", outputMint: "USDC", amount: "1" } }));
    assert.match(a, /VERDICT: ALLOW/);
    assert.match(a, /CoinGecko API/);
    jupOut = "60000000";
    const b = txt(await client.callTool({ name: "check_swap", arguments: { inputMint: SOL, outputMint: USDC, amount: "1" } }));
    assert.match(b, /VERDICT: BLOCK/);
    const c = txt(await client.callTool({ name: "prepare_guarded_swap", arguments: { inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER } }));
    assert.match(c, /NOT PREPARED/);
    assert.ok(!c.includes("swapTransaction"));
    jupOut = "71950000";
    const d = txt(await client.callTool({ name: "prepare_guarded_swap", arguments: { inputMint: "SOL", outputMint: "USDC", amount: "1", userPublicKey: USER } }));
    assert.match(d, /PREPARED \(unsigned\)/);
    assert.ok(d.includes("swapTransaction"));
    assert.ok(d.includes('"feePayerMatchesUser": true'));
    const p = txt(await client.callTool({ name: "market_price", arguments: { token: "SOL" } }));
    assert.match(p, /SOL: \$72/);
  } finally {
    await client.close(); cg.close(); jup.close();
  }
});
