import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { equityQuestion, equityTermsHash } from "../../dist/equity.js";
import { equityDraft, TERMS } from "../../test/equity-fixture.js";
import { TEST_KEY } from "../../test/vectors.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "hyperodds-example-test-"));
const tools = [
  "odds_lighter_snapshot",
  "odds_equity_outcomes",
  "odds_equity_hedge",
  "odds_equity_record",
  "odds_equity_leaderboard",
  "odds_equity_forecast",
];
const calls = [];
let server;
let url;
let missing = false;
const ok = (data) => ({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data });

before(async () => {
  server = createServer((req, res) => {
    if (req.method !== "POST") return res.writeHead(405).end();
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const request = JSON.parse(raw);
      if (request.id === undefined) return res.writeHead(202).end();
      let result;
      if (request.method === "initialize")
        result = {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "equity-fixture", version: "1" },
        };
      else if (request.method === "tools/list")
        result = {
          tools: tools
            .filter((name) => !missing || name !== "odds_equity_forecast")
            .map((name) => ({ name, inputSchema: { type: "object", properties: {} } })),
        };
      else {
        const { name, arguments: args } = request.params;
        calls.push({ name, args });
        if (name !== "odds_equity_forecast")
          result = ok({ enabled: true, templates: [], snapshots: [], rows: [] });
        else if (args.signed)
          result = ok({ status: "recorded", id: 1, contractId: args.signed.message.contractId });
        else {
          const now = Date.now();
          const draft = equityDraft(args, args.forecaster ?? null, now);
          draft.contract.createdAt = now - 60_000;
          draft.contract.anchor.sourceAt = now - 61_000;
          draft.contract.anchor.observedAt = now - 60_000;
          draft.contract.contract.settleAt = now + 9 * 3_600_000;
          draft.termsHash = equityTermsHash(draft.contract);
          draft.market = equityQuestion(draft.contract);
          draft.closesAt = new Date(draft.contract.contract.settleAt - 3_600_000).toISOString();
          result = ok(draft);
        }
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${server.address().port}/mcp`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(work, { recursive: true, force: true });
});

function run(script, args = [], env = {}) {
  return promisify(execFile)(
    process.execPath,
    [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, script), ...args],
    {
      cwd: root,
      timeout: 15_000,
      env: {
        ...process.env,
        HYPERODDS_MCP_URL: url,
        HYPERODDS_FORECAST_KEY: TEST_KEY,
        HYPERODDS_FORECAST_KEY_FILE: "",
        XDG_CONFIG_HOME: join(work, "config"),
        ...env,
      },
    },
  );
}

test("the smoke command connects with the SDK and only reads equity data", async () => {
  calls.length = 0;
  const { stdout } = await run("smoke.ts", ["NVDA"]);
  assert.equal(JSON.parse(stdout).tools.length, 6);
  assert.deepEqual(
    calls.map((entry) => entry.name),
    ["odds_lighter_snapshot", "odds_equity_outcomes", "odds_equity_leaderboard"],
  );
});

test("smoke fails if the forecast capability is missing", async () => {
  missing = true;
  try {
    await assert.rejects(run("smoke.ts"), /Missing equity tools: odds_equity_forecast/);
  } finally {
    missing = false;
  }
});

test("forecast defaults to an unsigned hosted draft", async () => {
  calls.length = 0;
  const { stdout } = await run("forecast.ts", [TERMS.contract.id, "6200"]);
  assert.equal(JSON.parse(stdout).status, "draft");
  assert.deepEqual(calls, [
    { name: "odds_equity_forecast", args: { contractId: TERMS.contract.id, probabilityBps: 6200 } },
  ]);
});

test("--submit starts the local bridge and sends only a signed forecast after its draft read", async () => {
  calls.length = 0;
  const { stdout } = await run("forecast.ts", [TERMS.contract.id, "6200", "--submit"]);
  assert.equal(JSON.parse(stdout).status, "recorded");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.probabilityBps, 6200);
  assert.ok(calls[0].args.forecaster);
  assert.equal(calls[1].args.signed.type, "EquityForecast");
  assert.ok(calls[1].args.signed.signature);
  assert.ok(!JSON.stringify(calls).includes(TEST_KEY));
});

test("--submit reuses the forecaster key in the selected config directory", async () => {
  calls.length = 0;
  const config = join(work, "pilot-config");
  const env = { HYPERODDS_FORECAST_KEY: "", XDG_CONFIG_HOME: config };
  await run("forecast.ts", [TERMS.contract.id, "6200", "--submit"], env);
  assert.ok(existsSync(join(config, "hyperodds", "forecaster.key")));
  const forecaster = calls[0].args.forecaster;
  calls.length = 0;
  await run("forecast.ts", [TERMS.contract.id, "6300", "--submit"], env);
  assert.equal(calls[0].args.forecaster, forecaster);
});

test("invalid CLI probability fails before connecting", async () => {
  calls.length = 0;
  await assert.rejects(run("forecast.ts", [TERMS.contract.id, "10000", "--submit"]), /Usage:/);
  assert.equal(calls.length, 0);
});

test("model-backed examples fail clearly without credentials", async () => {
  calls.length = 0;
  await assert.rejects(run("vercel.ts", [], { ANTHROPIC_API_KEY: "" }), /Set ANTHROPIC_API_KEY/);
  await assert.rejects(run("virtuals.ts", [], { GAME_API_KEY: "" }), /Set GAME_API_KEY/);
  assert.equal(calls.length, 0);
});
