// Tiny MCP client: starts the QuoteGuard MCP server over stdio, lists its tools and calls check_swap,
// exactly as an agent runtime would. Run after `npm run build`.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "demo-agent", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/mcp.js"], env: process.env }));
const tools = (await client.listTools()).tools;
console.log("tools exposed to the agent:");
for (const t of tools) console.log(`  - ${t.name}`);
const args = { inputMint: process.argv[2] ?? "SOL", outputMint: process.argv[3] ?? "USDC", amount: process.argv[4] ?? "10" };
console.log(`\nagent calls check_swap ${JSON.stringify(args)}\n`);
const r = await client.callTool({ name: "check_swap", arguments: args });
console.log(r.content[0].text.split("\n\n")[0]);
await client.close();
