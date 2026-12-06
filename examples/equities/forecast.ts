import { call, connect } from "./mcp.js";

const args = process.argv.slice(2);
const submit = args.includes("--submit");
const values = args.filter((arg) => arg !== "--submit");
const [contractId, probability] = values;
const probabilityBps = Number(probability);
if (
  values.length !== 2 ||
  !contractId ||
  !Number.isInteger(probabilityBps) ||
  probabilityBps < 1 ||
  probabilityBps > 9999
)
  throw new Error("Usage: npm run forecast -- <contractId> <probabilityBps:1..9999> [--submit]");

const client = await connect(submit);
try {
  const result = await call(client, "odds_equity_forecast", { contractId, probabilityBps });
  const status = (result as { status?: string }).status;
  if (status !== (submit ? "recorded" : "draft"))
    throw new Error(
      `Expected ${submit ? "recorded forecast" : "unsigned draft"}, received ${JSON.stringify(result)}`,
    );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await client.close();
}
