import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const MCP_URL = process.env.HYPERODDS_MCP_URL ?? "https://api.usehyperodds.com/mcp";
export const READ_TOOLS = ["odds_markets", "odds_fair", "fetch"] as const;

export type Call = (name: (typeof READ_TOOLS)[number], args: Record<string, unknown>) => Promise<unknown>;

export async function connect(): Promise<{ call: Call; client: Client }> {
  const client = new Client({ name: "hyperodds-outcome-kit", version: "0.3.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL)));
  const call: Call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError)
      throw new Error(`${name}: ${JSON.stringify(result.structuredContent ?? result.content)}`);
    return result.structuredContent ?? result.content;
  };
  return { call, client };
}
