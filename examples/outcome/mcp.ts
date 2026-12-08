import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export const MCP_URL = process.env.HYPERODDS_MCP_URL ?? "https://api.usehyperodds.com/mcp";
export const READ_TOOLS = ["odds_markets", "odds_fair", "fetch"] as const;

export type Call = (name: (typeof READ_TOOLS)[number], args: Record<string, unknown>) => Promise<unknown>;

/** Says what went wrong with the server in a sentence, in place of the transport's raw output. */
export function serverError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const code = (error as { cause?: { code?: string } }).cause?.code;
  // Hyperodds answers a rate-limited call with HTTP 429 and JSON-RPC error -32028.
  if (/Too many requests|-32028|\b429\b/.test(message))
    return new Error("The Hyperodds MCP server is limiting requests. Wait a minute and run it again.");
  if (code || message === "fetch failed")
    return new Error(
      `Could not reach the Hyperodds MCP server at ${MCP_URL}${code ? ` (${code})` : ""}. Check your connection, or HYPERODDS_MCP_URL if you set it.`,
    );
  // The SDK's transport words an HTTP error as "Error POSTing to endpoint: <response body>".
  const body = message.match(/Error POSTing to endpoint: (.*)$/s)?.[1];
  const reason = body === undefined ? message : rpcMessage(body);
  return new Error(`The Hyperodds MCP server returned an error: ${reason}`.replace(/\p{Cc}/gu, " "));
}

function rpcMessage(body: string): string {
  try {
    return JSON.parse(body).error?.message ?? body;
  } catch {
    return body;
  }
}

export async function connect(): Promise<{ call: Call; client: Client }> {
  const client = new Client({ name: "hyperodds-outcome-kit", version: "0.3.0" });
  if (!URL.canParse(MCP_URL))
    throw new Error(
      `HYPERODDS_MCP_URL is not a URL: ${MCP_URL}. Leave it unset to use Hyperodds' own server.`,
    );
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL))).catch((error) => {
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
      const reason =
        text ||
        (result.structuredContent
          ? JSON.stringify(result.structuredContent)
          : `Hyperodds' ${name} tool failed without a reason.`);
      // Server text is untrusted: drop control characters so it cannot drive the terminal.
      throw new Error(reason.replace(/\p{Cc}/gu, " "));
    }
    return result.structuredContent ?? result.content;
  };
  return { call, client };
}
