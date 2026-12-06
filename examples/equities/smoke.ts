import { call, connect, READ_TOOLS } from "./mcp.js";

const client = await connect();
try {
  const { tools } = await client.listTools();
  const names = new Set(tools.map((tool) => tool.name));
  const missing = [...READ_TOOLS, "odds_equity_forecast"].filter((name) => !names.has(name));
  if (missing.length) throw new Error(`Missing equity tools: ${missing.join(", ")}`);
  const symbol = process.argv[2] ?? "NVDA";
  console.log(
    JSON.stringify(
      {
        tools: [...READ_TOOLS, "odds_equity_forecast"],
        snapshots: await call(client, "odds_lighter_snapshot", { symbol }),
        outcomes: await call(client, "odds_equity_outcomes", { symbol }),
        leaderboard: await call(client, "odds_equity_leaderboard"),
      },
      null,
      2,
    ),
  );
} finally {
  await client.close();
}
