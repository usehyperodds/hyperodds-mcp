import { loadConfig, render, research } from "./kit.js";
import { connect } from "./mcp.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const values = args.filter((arg) => arg !== "--json");
try {
  if (values.length > 1) throw new Error('Usage: npm run research -- [outcome id | "words"] [--json]');
  const config = loadConfig();
  const { call, client } = await connect();
  try {
    const report = await research(call, config, values[0]);
    console.log(json ? JSON.stringify(report, null, 2) : render(report, config));
  } finally {
    await client.close();
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
