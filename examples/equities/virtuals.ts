import {
  ExecutableGameFunctionResponse,
  ExecutableGameFunctionStatus,
  GameAgent,
  GameFunction,
  GameWorker,
} from "@virtuals-protocol/game";
import { BRIEF, call, connect, READ_TOOLS } from "./mcp.js";

const apiKey = process.env.GAME_API_KEY;
if (!apiKey) throw new Error("Set GAME_API_KEY from the Virtuals GAME console before running this example.");
const client = await connect();
let finished = false;
try {
  const research = new GameFunction({
    name: "read_equity_research",
    description: `Read Hyperodds equity research. Allowed tools: ${READ_TOOLS.join(", ")}. Snapshot/outcomes accept optional symbol. Hedge accepts id, shares, side. Record accepts contractId. Leaderboard accepts no arguments.`,
    args: [
      { name: "tool", description: "One allowed Hyperodds tool name." },
      { name: "arguments", description: "A JSON object containing that tool's arguments." },
    ] as const,
    executable: async (args) => {
      try {
        if (!READ_TOOLS.some((name) => name === args.tool))
          throw new Error("This worker only exposes equity research reads.");
        const parameters: unknown = JSON.parse(args.arguments ?? "{}");
        if (typeof parameters !== "object" || parameters === null || Array.isArray(parameters))
          throw new Error("arguments must be a JSON object.");
        const result = await call(client, args.tool!, parameters as Record<string, unknown>);
        return new ExecutableGameFunctionResponse(ExecutableGameFunctionStatus.Done, JSON.stringify(result));
      } catch (error) {
        return new ExecutableGameFunctionResponse(ExecutableGameFunctionStatus.Failed, String(error));
      }
    },
  });
  const report = new GameFunction({
    name: "finish_research_report",
    description:
      "Finish with an evidence-based equity research report and optional forecast draft JSON. This prints locally and ends the run.",
    args: [
      {
        name: "report",
        description:
          "The final report with sources, timestamps, limitations and a proposed forecast only if supported.",
      },
    ] as const,
    executable: async (args) => {
      if (!args.report?.trim())
        return new ExecutableGameFunctionResponse(
          ExecutableGameFunctionStatus.Failed,
          "A report is required.",
        );
      console.log(args.report);
      finished = true;
      return new ExecutableGameFunctionResponse(
        ExecutableGameFunctionStatus.Done,
        "Report printed locally. Research is complete.",
      );
    },
  });
  const worker = new GameWorker({
    id: "equity_research",
    name: "Equity researcher",
    description: BRIEF,
    functions: [research, report],
  });
  const agent = new GameAgent(apiKey, {
    name: "Hyperodds equity researcher",
    goal:
      process.argv.slice(2).join(" ") ||
      "Research NVDA. Read its snapshot and templates, inspect one durable contract, and finish a concise report with one theoretical hedge if supported.",
    description: BRIEF,
    workers: [worker],
  });
  await agent.init();
  for (let step = 0; step < 12 && !finished; step++) await agent.step({ verbose: false });
  if (!finished) throw new Error("The 12-step limit was reached. Rerun with a narrower research question.");
} finally {
  await client.close();
}
