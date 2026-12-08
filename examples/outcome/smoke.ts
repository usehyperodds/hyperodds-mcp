import { readMarket } from "./kit.js";
import { connect, READ_TOOLS, serverError } from "./mcp.js";

try {
  const { call, client } = await connect();
  try {
    const { tools } = await client.listTools().catch((error) => {
      throw serverError(error);
    });
    const names = new Set(tools.map((tool) => tool.name));
    const missing = READ_TOOLS.filter((name) => !names.has(name));
    if (missing.length) throw new Error(`Missing tools: ${missing.join(", ")}`);
    const list = (await call("odds_markets", { deployer: "out", limit: 1 })) as {
      markets: { outcome: number }[];
    };
    const first = list.markets[0];
    if (!first) throw new Error("odds_markets lists no Outcome market.");
    const market = await readMarket(call, first.outcome);
    if (market.deployer !== "out") throw new Error(`Market ${market.outcome} is not listed by Outcome.`);
    console.log(JSON.stringify({ tools: READ_TOOLS, market }, null, 2));
  } finally {
    await client.close();
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
