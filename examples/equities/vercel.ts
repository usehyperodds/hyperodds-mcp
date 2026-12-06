import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";
import { generateText, isStepCount } from "ai";
import { BRIEF, MCP_URL, READ_TOOLS } from "./mcp.js";

if (!process.env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY before running this example.");
const client = await createMCPClient({ transport: { type: "http", url: MCP_URL } });
try {
  const available = await client.tools();
  const tools = Object.fromEntries(
    READ_TOOLS.map((name) => {
      if (!available[name]) throw new Error(`The server does not expose ${name}.`);
      return [name, available[name]];
    }),
  );
  const result = await generateText({
    model: anthropic(process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-6"),
    instructions: BRIEF,
    prompt:
      process.argv.slice(2).join(" ") ||
      "Screen NVDA and SPY. Explain one research opportunity and a theoretical hedge for 100 Yes shares if the data supports it.",
    tools,
    stopWhen: isStepCount(8),
  });
  console.log(
    result.text ||
      "The step limit was reached before a final report. Review the tool results and rerun with a narrower question.",
  );
} finally {
  await client.close();
}
