import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const mcpUrl = () => process.env.HYPERODDS_MCP_URL || "https://api.usehyperodds.com/mcp";
export const READ_TOOLS = ["odds_combo_ideas", "odds_combo_legs", "odds_combo_link"] as const;

export type Call = (name: (typeof READ_TOOLS)[number], args: Record<string, unknown>) => Promise<unknown>;

/** Server text is untrusted: drop control characters so it cannot drive the terminal. */
export const plain = (text: string) => text.replace(/\p{Cc}/gu, " ");

/** Says what went wrong with the server in a sentence, in place of the transport's raw output. */
export function serverError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { cause?: { code?: string } }).cause?.code;
  // Hyperodds answers a rate-limited call with HTTP 429 and JSON-RPC error -32028.
  if (/Too many requests|-32028|\b429\b/.test(message))
    return new Error("The Hyperodds MCP server is limiting requests. Wait a minute and run it again.");
  if (code || message === "fetch failed")
    return new Error(
      `Could not reach the Hyperodds MCP server at ${mcpUrl()}${code ? ` (${code})` : ""}. Check your connection, or HYPERODDS_MCP_URL if you set it.`,
    );
  // The SDK's transport words an HTTP error as "Error POSTing to endpoint: <response body>".
  const body = message.match(/Error POSTing to endpoint: (.*)$/s)?.[1];
  const reason = body === undefined ? message : rpcMessage(body);
  return new Error(plain(`The Hyperodds MCP server returned an error: ${reason}`));
}

function rpcMessage(body: string): string {
  try {
    return JSON.parse(body).error?.message ?? body;
  } catch {
    return body;
  }
}

export async function connect(): Promise<{ call: Call; client: Client }> {
  const client = new Client({ name: "hyperodds-totalis-combo-kit", version: "0.1.0" });
  const url = mcpUrl();
  if (!URL.canParse(url))
    throw new Error(`HYPERODDS_MCP_URL is not a URL: ${url}. Leave it unset to use Hyperodds' own server.`);
  await client.connect(new StreamableHTTPClientTransport(new URL(url))).catch((error) => {
    throw serverError(error);
  });
  const call: Call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args }).catch((error) => {
      throw serverError(error);
    });
    if (result.isError) {
      const text = (result.content as { type: string; text?: string }[])
        .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
        .join(" ");
      throw new Error(plain(text || `Hyperodds' ${name} tool failed without a reason.`));
    }
    return result.structuredContent ?? result.content;
  };
  return { call, client };
}
