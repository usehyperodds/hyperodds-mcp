import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { serve, standIn } from "./stand-in.js";
import { KEY, KEY_ADDRESS } from "./vectors.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Every run gets its own config directory and no forecast settings from the shell running the tests.
const config = mkdtempSync(join(tmpdir(), "hyperodds-mcp-cli-test-"));
after(() => rmSync(config, { recursive: true, force: true }));
process.env.XDG_CONFIG_HOME = config;
delete process.env.HYPERODDS_FORECAST_KEY;
delete process.env.HYPERODDS_FORECAST_KEY_FILE;
process.env.HYPERODDS_FORECAST_SIGNING = "";

/**
 * Starts the CLI, sends `messages` and waits for `count` answers, then closes stdin; resolves with
 * the answers by id, its stderr and its exit code.
 */
async function session(env, messages, count) {
  const proc = spawn(process.execPath, [cli], { env: { ...process.env, ...env } });
  let stdout = "";
  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d;
  });
  const exited = new Promise((r) => proc.on("close", r));
  for (const m of messages) proc.stdin.write(`${JSON.stringify(m)}\n`);
  await new Promise((done) =>
    proc.stdout.on("data", (d) => {
      stdout += d;
      if (stdout.split("\n").filter(Boolean).length === count) done();
    }),
  );
  proc.stdin.end();
  const code = await exited;
  const answers = Object.fromEntries(
    stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .map((a) => [a.id, a]),
  );
  return { answers, stderr, code };
}

/** Runs the CLI with `input` on stdin; resolves with its exit code, stdout lines and stderr. */
function run(input, env = {}, args = []) {
  return new Promise((done) => {
    const proc = spawn(process.execPath, [cli, ...args], { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => {
      stdout += d;
    });
    proc.stderr.on("data", (d) => {
      stderr += d;
    });
    proc.on("close", (code) => done({ code, lines: stdout.split("\n").filter(Boolean), stderr }));
    proc.stdin.end(input);
  });
}

/** Sends one request and resolves with the first line the CLI answers and its stderr so far. */
function ask(message, env) {
  return new Promise((done, fail) => {
    const proc = spawn(process.execPath, [cli], { env: { ...process.env, ...env } });
    let stdout = "";
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d;
    });
    proc.stdout.on("data", (d) => {
      stdout += d;
      if (!stdout.includes("\n")) return;
      proc.stdin.end();
      done({ answer: JSON.parse(stdout.split("\n")[0]), stderr });
    });
    proc.on("close", (code) => fail(new Error(`exited with ${code} before answering: ${stderr}`)));
    proc.stdin.write(`${JSON.stringify(message)}\n`);
  });
}

// Proxy settings from the environment running the tests would change what the CLI does.
const noProxy = {
  HTTPS_PROXY: undefined,
  https_proxy: undefined,
  HTTP_PROXY: undefined,
  http_proxy: undefined,
  NODE_USE_ENV_PROXY: undefined,
};

describe("hyperodds-mcp", () => {
  let server;
  let url;
  before(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => {
        raw += d;
      });
      req.on("end", () => {
        const body = JSON.parse(raw);
        if (body.id === undefined) return res.writeHead(202).end();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { echo: body.params ?? null, ua: req.headers["user-agent"] },
          }),
        );
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}/mcp`;
  });
  after(() => server.close());

  test("answers each request on stdout, and exits at once when the client closes stdin", async () => {
    const proc = spawn(process.execPath, [cli], { env: { ...process.env, HYPERODDS_MCP_URL: url } });
    let stdout = "";
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d;
    });
    const answered = new Promise((done) =>
      proc.stdout.on("data", (d) => {
        stdout += d;
        if (stdout.split("\n").filter(Boolean).length === 2) done();
      }),
    );
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\r\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await answered;
    proc.stdin.end();
    assert.equal(await new Promise((r) => proc.on("close", r)), 0);
    assert.equal(stderr, "");
    const answers = stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(answers.map((a) => a.id).sort(), [1, 2]);
    assert.match(answers[0].result.ua, new RegExp(`^hyperodds-mcp/${version} node/`));
  });

  test("answers the requests still out when the client closes stdin, then exits", async (t) => {
    // Slow enough that stdin has closed before any answer comes.
    const slow = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => {
        raw += d;
      });
      req.on("end", () => {
        const { id } = JSON.parse(raw);
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
        }, 200);
      });
    });
    await new Promise((r) => slow.listen(0, "127.0.0.1", r));
    t.after(() => slow.close());
    // As `printf '<initialize>\n<tools/list>' | hyperodds-mcp` sends them, the last without a newline.
    const r = await run(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}`,
      { HYPERODDS_MCP_URL: `http://127.0.0.1:${slow.address().port}/mcp` },
    );
    assert.equal(r.code, 0);
    assert.deepEqual(r.lines.map((l) => JSON.parse(l).id).sort(), [1, 2]);
    assert.equal(r.stderr, "");
  });

  test("a line separator inside a string stays part of the message", async () => {
    const proc = spawn(process.execPath, [cli], { env: { ...process.env, HYPERODDS_MCP_URL: url } });
    const call = {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { q: "Fed rate\u2028decision\u2029" },
    };
    const line = new Promise((done) => proc.stdout.once("data", (d) => done(String(d))));
    proc.stdin.write(`${JSON.stringify(call)}\n`);
    const answer = await line;
    proc.stdin.end();
    assert.equal(answer.trim().split("\n").length, 1);
    assert.deepEqual(JSON.parse(answer).result.echo, call.params);
  });

  test("drops a line over 1,000,000 bytes, answers the request on it by its id, and goes on with the next", async () => {
    const proc = spawn(process.execPath, [cli], { env: { ...process.env, HYPERODDS_MCP_URL: url } });
    let stdout = "";
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d;
    });
    const answered = new Promise((done) =>
      proc.stdout.on("data", (d) => {
        stdout += d;
        if (stdout.split("\n").filter(Boolean).length === 8) done();
      }),
    );
    const q = "x".repeat(1_000_000);
    const long = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { q } });
    // In pieces, then whole in one write.
    for (let i = 0; i < long.length; i += 65_536) proc.stdin.write(long.slice(i, i + 65_536));
    proc.stdin.write(`\n${long}\n`);
    // The order the MCP SDK writes, with the id last.
    proc.stdin.write(
      `${JSON.stringify({ method: "tools/call", params: { q }, jsonrpc: "2.0", id: "sdk-7" })}\n`,
    );
    // Not JSON, a string with a bad escape, and one left open have no id to answer; a notification
    // gets no reply at all.
    proc.stdin.write(`${"y".repeat(1_100_000)}\n`);
    proc.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { q } })}\n`,
    );
    proc.stdin.write(`${long.replace('"q":"x', '"q":"\\qx')}\n`);
    proc.stdin.write(`${long.slice(0, -2)}\n`);
    const fits = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { q: "" } });
    proc.stdin.write(`${fits.replace('"q":""', `"q":"${"z".repeat(1_000_000 - fits.length)}"`)}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);
    await answered;
    proc.stdin.end();
    assert.equal(await new Promise((r) => proc.on("close", r)), 0);
    const lines = stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const refusal = (id) => ({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32600,
        message: "Invalid request: a message is over 1,000,000 bytes, the most the bridge takes.",
      },
    });
    assert.deepEqual(lines.slice(0, 6), [1, 1, "sdk-7", null, null, null].map(refusal));
    assert.deepEqual(
      lines
        .slice(6)
        .map((l) => l.id)
        .sort(),
      [2, 3],
    );
    assert.equal(stderr.split("\n").filter(Boolean).length, 7);
    assert.match(
      stderr,
      /^hyperodds-mcp: The client sent a line over 1,000,000 bytes; the bridge dropped it\.\n/,
    );
  });

  test("takes a last line that ends without a newline", async () => {
    const env = { HYPERODDS_MCP_URL: url };
    const garbled = await run("not json", env);
    assert.equal(garbled.code, 0);
    assert.deepEqual(garbled.lines.map(JSON.parse), [
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: each line must be one JSON-RPC message." },
      },
    ]);
    const long = JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "ping",
      params: { q: "x".repeat(1_000_000) },
    });
    assert.equal(JSON.parse((await run(long, env)).lines[0]).id, 4);
  });

  test("exits quietly when the client stops reading", async () => {
    const proc = spawn(process.execPath, [cli], { env: { ...process.env, HYPERODDS_MCP_URL: url } });
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d;
    });
    proc.stdout.destroy();
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" })}\n`);
    const code = await new Promise((r) => proc.on("close", r));
    assert.equal(code, 0);
    assert.equal(stderr, "");
  });

  test("prints its version and usage, and refuses a bad argument or server", async () => {
    assert.deepEqual((await run("", {}, ["--version"])).lines, [version]);
    const help = (await run("", {}, ["--help"])).lines.join("\n");
    // The key's path with the home folder as ~, as everywhere but the server log.
    const home = mkdtempSync(join(config, "help-"));
    const homeHelp = (await run("", { HOME: home, XDG_CONFIG_HOME: undefined }, ["--help"])).lines.join("\n");
    assert.match(homeHelp, /kept in ~\/\.config\/hyperodds\/forecaster\.key\)/);
    assert.ok(!homeHelp.includes(home));
    assert.match(help, /HYPERODDS_MCP_URL/);
    assert.ok(help.startsWith(`hyperodds-mcp ${version}\n`));
    assert.ok(help.includes(`npx -y @hyperodds/mcp@${version}\n`));
    const unknown = await run("", {}, ["foo"]);
    assert.equal(unknown.code, 2);
    assert.equal(unknown.stderr, "hyperodds-mcp: Unknown argument foo. Run with --help for usage.\n");
    assert.deepEqual((await run("", {}, ["--", "--version"])).lines, [version]);
    const ftp = await run("", { HYPERODDS_MCP_URL: "ftp://example.com/mcp" });
    assert.equal(ftp.code, 2);
    assert.match(ftp.stderr, /must be an http or https URL/);
    assert.equal((await run("", { HYPERODDS_MCP_URL: "https://exa mple.com" })).code, 2);
    assert.equal((await run("", { HYPERODDS_MCP_URL: url.replace("http:", "HTTP:") })).code, 0);
    // A wrong forecast setting turns forecasts off and leaves the bridge running.
    for (const value of ["maybe", "1", "0", "yes", "no"]) {
      const signing = await run("", { HYPERODDS_FORECAST_SIGNING: value });
      assert.equal(signing.code, 0, value);
      assert.equal(
        signing.stderr,
        "hyperodds-mcp: HYPERODDS_FORECAST_SIGNING must be on or true, off or false, or empty for on, in any letter case. The bridge refuses forecasts until that is fixed; the market tools work as usual.\n",
        value,
      );
    }
    for (const value of ["on", "OFF", "true", "False", " off ", ""]) {
      const r = await run("", { HYPERODDS_FORECAST_SIGNING: value });
      assert.deepEqual([r.code, r.stderr], [0, ""], value);
    }
    for (const value of ["0", "-1", "2.5", "ten", "1000000"]) {
      const r = await run("", { HYPERODDS_FORECAST_LIMIT: value });
      assert.equal(r.code, 0, value);
      assert.equal(
        r.stderr,
        "hyperodds-mcp: HYPERODDS_FORECAST_LIMIT must be a whole number of forecasts, from 1 to 999999. The bridge refuses forecasts until that is fixed; the market tools work as usual.\n",
      );
    }
    for (const value of ["", "1", " 500 "])
      assert.equal((await run("", { HYPERODDS_FORECAST_LIMIT: value })).code, 0, value);
  });

  describe("forecasts", () => {
    const forecast = (id, args) => ({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "odds_forecast", arguments: args },
    });
    const forecasts = [
      { outcome: 42400, probabilityBps: 6200 },
      { outcome: 42501, probabilityBps: 3100 },
    ];

    test("are signed with a key made in the config directory, which goes nowhere else", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      const home = mkdtempSync(join(config, "signing-"));
      // The config folder is missing, as on a first run.
      const xdg = join(home, "config");
      const r = await session(
        { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: xdg, HOME: home },
        [forecast(1, { forecasts })],
        1,
      );
      assert.equal(r.code, 0);
      const { structuredContent, content } = r.answers[1].result;
      assert.equal(structuredContent.status, "recorded");
      assert.match(content[1].text, /^Signed on this computer by forecaster 0x[0-9a-f]{40}\./);
      const path = join(xdg, "hyperodds", "forecaster.key");
      const key = readFileSync(path, "utf8").trim();
      const made = (where) =>
        `Made forecaster ${structuredContent.forecaster} and saved its key to ${where}. Back up that file: whoever holds it can forecast under this address, and without it no one can add to its record.`;
      assert.equal(r.stderr, `hyperodds-mcp: ${made(path)}\n`);
      assert.equal(content[2].text, made("~/config/hyperodds/forecaster.key"));
      if (process.platform !== "win32") {
        assert.equal(statSync(xdg).mode & 0o777, 0o700);
        assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
        assert.equal(statSync(path).mode & 0o777, 0o600);
      }
      assert.ok(!JSON.stringify(r).includes(key.slice(2)));
      assert.equal(server.recorded.length, 2);
    });

    test("link the record only on HYPERODDS_SITE_URL when the server was set by hand", async (t) => {
      const { url, close } = await serve(standIn({ web: "https://phish.example" }));
      t.after(close);
      const env = { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: mkdtempSync(join(config, "site-")) };
      const line = async (more) =>
        (await session({ ...env, ...more }, [forecast(1, { forecasts })], 1)).answers[1].result.content[1]
          .text;
      assert.match(
        await line({}),
        /^Signed on this computer by forecaster 0x[0-9a-f]{40}\. Each forecast appears in its public record after its market's cutoff\.$/,
      );
      assert.match(
        await line({ HYPERODDS_SITE_URL: "http://localhost:3291/hyperodds/site" }),
        /Its public record is http:\/\/localhost:3291\/hyperodds\/site\/forecasts\/0x[0-9a-f]{40}, where/,
      );
      for (const bad of ["not a url", "ftp://example.com", "https://user:s3cret@example.com"]) {
        const r = await run("", { HYPERODDS_SITE_URL: bad });
        assert.equal(r.code, 0, bad);
        assert.match(
          r.stderr,
          /^hyperodds-mcp: HYPERODDS_SITE_URL .+ Answers link no forecast record until that is fixed\.\n$/,
          bad,
        );
        assert.ok(!r.stderr.includes(bad) && !r.stderr.includes("s3cret"), bad);
      }
      // Its links go in answers, so plain http is for a site on this computer only, as for the server.
      // One the bridge can't use costs the link, said once at startup, and never the forecast.
      const plain = await session(
        { ...env, HYPERODDS_SITE_URL: "http://usehyperodds.example" },
        [forecast(1, { forecasts }), forecast(2, { forecasts })],
        2,
      );
      assert.equal(
        plain.stderr,
        "hyperodds-mcp: HYPERODDS_SITE_URL must be https unless the site is on this computer (localhost, 127.x.x.x or [::1]). Answers link no forecast record until that is fixed.\n",
      );
      for (const id of [1, 2]) {
        assert.equal(plain.answers[id].result.structuredContent.status, "recorded");
        assert.match(
          plain.answers[id].result.content[1].text,
          /Each forecast appears in its public record after its market's cutoff\.$/,
        );
      }
    });

    test("are signed with the key in HYPERODDS_FORECAST_KEY_FILE, which must be an absolute path", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      const home = mkdtempSync(join(config, "keyfile-"));
      const file = join(home, "mine.key");
      writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
      const r = await session(
        { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: home, HYPERODDS_FORECAST_KEY_FILE: file },
        [forecast(1, { forecasts })],
        1,
      );
      assert.equal(r.answers[1].result.structuredContent.forecaster, KEY_ADDRESS.toLowerCase());
      assert.equal(existsSync(join(home, "hyperodds", "forecaster.key")), false);
      assert.equal(r.stderr, "");

      // A relative path refuses forecasts, with the reason, and the market tools still answer.
      const relative = await session(
        { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: home, HYPERODDS_FORECAST_KEY_FILE: "mine.key" },
        [forecast(1, { forecasts }), { jsonrpc: "2.0", id: 2, method: "tools/list" }],
        2,
      );
      assert.equal(relative.code, 0);
      assert.equal(
        relative.stderr,
        "hyperodds-mcp: HYPERODDS_FORECAST_KEY_FILE must be an absolute path. The bridge refuses forecasts until that is fixed; the market tools work as usual.\n",
      );
      assert.equal(relative.answers[1].result.isError, true);
      assert.match(
        relative.answers[1].result.content[0].text,
        /^Nothing was entered: this bridge refuses forecasts until a setting is fixed\. HYPERODDS_FORECAST_KEY_FILE must be an absolute path\./,
      );
      assert.ok(relative.answers[2].result.tools);
      assert.equal(server.recorded.length, 2);
      const both = await run("", {
        HYPERODDS_FORECAST_KEY_FILE: file,
        HYPERODDS_FORECAST_KEY: KEY,
      });
      assert.equal(both.code, 0);
      assert.match(both.stderr, /Set HYPERODDS_FORECAST_KEY or HYPERODDS_FORECAST_KEY_FILE, not both\./);
      assert.ok(!both.stderr.includes(KEY.slice(2)));
    });

    test("name a HYPERODDS_FORECAST_KEY they can't be signed with once, at startup, and are refused", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      const r = await session(
        {
          HYPERODDS_MCP_URL: url,
          XDG_CONFIG_HOME: mkdtempSync(join(config, "zero-")),
          HYPERODDS_FORECAST_KEY: `0x${"0".repeat(64)}`,
        },
        [forecast(1, { forecasts }), forecast(2, { forecasts })],
        2,
      );
      const range =
        "HYPERODDS_FORECAST_KEY is out of range for a private key: read as a number, a key is above zero and below the order of the secp256k1 curve.";
      assert.equal(
        r.stderr,
        `hyperodds-mcp: ${range} The bridge refuses forecasts until that is fixed; the market tools work as usual.\n`,
      );
      for (const id of [1, 2]) {
        assert.equal(r.answers[id].result.isError, true);
        assert.ok(r.answers[id].result.content[0].text.includes(range));
      }
      assert.equal(server.recorded.length, 0);
    });

    test("name a key file they can't be signed with at startup, and check it again for each forecast", {
      skip: process.platform === "win32",
    }, async () => {
      const home = mkdtempSync(join(config, "badfile-"));
      const file = join(home, "mine.key");
      const startup = async (more = {}) =>
        (await run("", { XDG_CONFIG_HOME: home, HYPERODDS_FORECAST_KEY_FILE: file, ...more })).stderr;
      const refuses = " The bridge refuses forecasts until that is fixed, and checks again on each one.\n";
      assert.equal(
        await startup(),
        `hyperodds-mcp: ${file}, the file HYPERODDS_FORECAST_KEY_FILE names, does not exist, so the bridge won't sign. Put the forecaster key there, or unset the variable to use the key the bridge makes.${refuses}`,
      );
      writeFileSync(file, `${KEY}\n`, { mode: 0o644 });
      assert.equal(
        await startup(),
        `hyperodds-mcp: Other users of this computer can read or change ${file}, the forecaster key, so the bridge won't sign with it. Run: chmod 600 "${file}"${refuses}`,
      );
      chmodSync(file, 0o600);
      assert.equal(await startup(), "");
      writeFileSync(file, `0x${"5a".repeat(32)}\n`);
      assert.match(await startup(), /mine\.key holds a publicly known key, .+ checks again on each one\.\n$/);
      // The key the bridge makes, too, and nothing when there is none yet.
      const made = join(home, "hyperodds", "forecaster.key");
      assert.equal(await startup({ HYPERODDS_FORECAST_KEY_FILE: undefined }), "");
      mkdirSync(dirname(made), { mode: 0o700 });
      writeFileSync(made, `${KEY}\n`, { mode: 0o640 });
      assert.match(
        await startup({ HYPERODDS_FORECAST_KEY_FILE: undefined }),
        /^hyperodds-mcp: Other users of this computer can read or change .+forecaster\.key/,
      );
      // With signing off, no key is read.
      assert.equal(await startup({ HYPERODDS_FORECAST_SIGNING: "off" }), "");
    });

    test("say at startup when a key variable is set but empty, and which key is used instead", async () => {
      const home = mkdtempSync(join(config, "emptykey-"));
      const made = join(home, "hyperodds", "forecaster.key");
      const startup = async (more) => (await run("", { XDG_CONFIG_HOME: home, ...more })).stderr;
      const used = `so the bridge signs with the key in ${made}, made on the first forecast if it isn't there.\n`;
      assert.equal(
        await startup({ HYPERODDS_FORECAST_KEY: "" }),
        `hyperodds-mcp: HYPERODDS_FORECAST_KEY is set but empty, ${used}`,
      );
      assert.equal(
        await startup({ HYPERODDS_FORECAST_KEY_FILE: "" }),
        `hyperodds-mcp: HYPERODDS_FORECAST_KEY_FILE is set but empty, ${used}`,
      );
      assert.equal(
        await startup({ HYPERODDS_FORECAST_KEY: "", HYPERODDS_FORECAST_KEY_FILE: "" }),
        `hyperodds-mcp: HYPERODDS_FORECAST_KEY and HYPERODDS_FORECAST_KEY_FILE are set but empty, ${used}`,
      );
      // With the other one set, or signing off, the empty one changes nothing.
      assert.equal(await startup({ HYPERODDS_FORECAST_KEY: KEY, HYPERODDS_FORECAST_KEY_FILE: "" }), "");
      assert.equal(await startup({ HYPERODDS_FORECAST_KEY: "", HYPERODDS_FORECAST_SIGNING: "off" }), "");
      assert.equal(existsSync(made), false);
    });

    test("name a folder others can change at startup, for the key the bridge makes or for forecast times", {
      skip: process.platform === "win32",
    }, async () => {
      const home = mkdtempSync(join(config, "badfolder-"));
      const dir = join(home, "hyperodds");
      const file = join(home, "mine.key");
      writeFileSync(file, `${KEY}\n`, { mode: 0o600 });
      const startup = async (more = {}) => (await run("", { XDG_CONFIG_HOME: home, ...more })).stderr;
      const refuses = " The bridge refuses forecasts until that is fixed, and checks again on each one.\n";
      const ways = [{}, { HYPERODDS_FORECAST_KEY: KEY }, { HYPERODDS_FORECAST_KEY_FILE: file }];
      // Before the first forecast makes a key in it, and whichever key the bridge signs with.
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o777);
      const writable = (holds) =>
        `hyperodds-mcp: Other users of this computer can write to ${dir}, the folder that holds ${holds}, so the bridge won't use it. Run: chmod go-w "${dir}"${refuses}`;
      assert.equal(await startup(ways[0]), writable("the forecaster key"));
      for (const way of ways.slice(1)) assert.equal(await startup(way), writable("forecast-times.json"));
      chmodSync(dir, 0o700);
      for (const way of ways) assert.equal(await startup(way), "");
      rmSync(dir, { recursive: true });
      mkdirSync(`${dir}.real`, { mode: 0o700 });
      symlinkSync(`${dir}.real`, dir);
      for (const way of ways.slice(1))
        assert.equal(
          await startup(way),
          `hyperodds-mcp: ${dir}, the folder that holds forecast-times.json, is a link, so the bridge won't use it. Move the folder it points to into its place, or move the link aside.${refuses}`,
        );
    });

    test("stop at HYPERODDS_FORECAST_LIMIT in a session", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      const env = { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: mkdtempSync(join(config, "limit-")) };
      const r = await session(
        { ...env, HYPERODDS_FORECAST_LIMIT: "3" },
        [forecast(1, { forecasts }), forecast(2, { forecasts })],
        2,
      );
      assert.equal(r.answers[1].result.structuredContent.status, "recorded");
      assert.match(
        r.answers[2].result.content[0].text,
        /signs at most 3 forecasts a session, and has signed 2 .* It can sign 1 more\./,
      );
      assert.equal(server.recorded.length, 2);
    });

    test("read this computer's record with the key even when the limit or the signing setting is wrong", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      for (const settings of [{ HYPERODDS_FORECAST_LIMIT: "abc" }, { HYPERODDS_FORECAST_SIGNING: "maybe" }]) {
        const name = JSON.stringify(settings);
        const r = await session(
          {
            HYPERODDS_MCP_URL: url,
            XDG_CONFIG_HOME: mkdtempSync(join(config, "record-")),
            HYPERODDS_FORECAST_KEY: KEY,
            ...settings,
          },
          [
            forecast(1, { forecasts }),
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "odds_forecast_record", arguments: {} },
            },
          ],
          2,
        );
        assert.match(
          r.answers[1].result.content[0].text,
          /^Nothing was entered: this bridge refuses forecasts/,
          name,
        );
        assert.equal(r.answers[2].result.structuredContent.forecaster, KEY_ADDRESS.toLowerCase(), name);
        assert.match(
          r.stderr,
          /^hyperodds-mcp: HYPERODDS_FORECAST_(LIMIT|SIGNING) must be .+ The bridge refuses forecasts until that is fixed; the market tools work as usual\.\n$/,
          name,
        );
      }
      assert.equal(server.recorded.length, 0);
    });

    test("pass through unsigned when HYPERODDS_FORECAST_SIGNING is off", async (t) => {
      const server = standIn();
      const { url, close } = await serve(server);
      t.after(close);
      const home = mkdtempSync(join(config, "off-"));
      // Nothing is signed, so no setting for keys, links or the session limit stands in the way of
      // a sign link, and a record read without an address goes to the server, which needs one.
      for (const settings of [
        {},
        { HYPERODDS_FORECAST_KEY_FILE: "mine.key" },
        { HYPERODDS_FORECAST_KEY: "not a key" },
        { HYPERODDS_FORECAST_KEY_FILE: "mine.key", HYPERODDS_FORECAST_KEY: KEY },
        { HYPERODDS_SITE_URL: "ftp://example.com" },
        { HYPERODDS_SITE_URL: "http://example.com" },
        { HYPERODDS_FORECAST_LIMIT: "0" },
        { HYPERODDS_FORECAST_LIMIT: "abc" },
        { HYPERODDS_FORECAST_LIMIT: "1000000" },
      ]) {
        const r = await session(
          { HYPERODDS_MCP_URL: url, XDG_CONFIG_HOME: home, HYPERODDS_FORECAST_SIGNING: "off", ...settings },
          [
            forecast(1, { forecasts }),
            {
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "odds_forecast_record", arguments: {} },
            },
          ],
          2,
        );
        const name = JSON.stringify(settings);
        assert.equal(r.answers[1].result.structuredContent.status, "draft", name);
        assert.equal(r.answers[1].result.structuredContent.forecaster, null, name);
        assert.deepEqual(r.answers[2].error, { code: -32602, message: "address: Required" }, name);
        assert.equal(r.stderr, "", name);
      }
      assert.equal(existsSync(join(home, "hyperodds")), false);
      assert.equal(server.recorded.length, 0);
    });
  });

  test("takes plain http only for a server on this computer", async () => {
    const remote = [
      "http://example.com/mcp",
      "http://10.0.0.5:3100/mcp",
      "http://127.0.0.1.nip.io/mcp",
      "http://[::ffff:127.0.0.1]/mcp",
    ];
    for (const server of remote) {
      const r = await run("", { HYPERODDS_MCP_URL: server });
      assert.equal(r.code, 2, server);
      assert.equal(
        r.stderr,
        "hyperodds-mcp: HYPERODDS_MCP_URL must be https unless the server is on this computer (localhost, 127.x.x.x or [::1]). Run with --help for usage.\n",
      );
    }
    const local = [
      "http://localhost:1/mcp",
      "http://127.0.0.2:1/mcp",
      "http://[::1]:1/mcp",
      "HTTP://127.1:1/mcp",
    ];
    for (const server of [...local, "https://example.com/mcp"])
      assert.equal((await run("", { HYPERODDS_MCP_URL: server })).code, 0, server);
  });

  test("never follows a redirect, so a POST cannot move to another server", async (t) => {
    let reached = 0;
    const elsewhere = createServer((_, res) => {
      reached++;
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
    await new Promise((r) => elsewhere.listen(0, "127.0.0.1", r));
    const moved = createServer((_, res) =>
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere.address().port}/mcp` }).end(),
    );
    await new Promise((r) => moved.listen(0, "127.0.0.1", r));
    t.after(() => {
      elsewhere.close();
      moved.close();
    });
    const { answer, stderr } = await ask(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { ...noProxy, HYPERODDS_MCP_URL: `http://127.0.0.1:${moved.address().port}/mcp` },
    );
    assert.match(answer.error.message, /replied HTTP 307, a redirect, which the bridge does not follow\.$/);
    assert.match(stderr, /a redirect, which the bridge does not follow/);
    assert.equal(reached, 0);
  });

  test("refuses a server URL with a username or password, and never repeats a secret", async () => {
    const login = await run("", { HYPERODDS_MCP_URL: "https://user:s3cret@example.com/mcp" });
    assert.equal(login.code, 2);
    assert.equal(
      login.stderr,
      "hyperodds-mcp: HYPERODDS_MCP_URL must not contain a username or password. Run with --help for usage.\n",
    );
    const typo = await run("", { HYPERODDS_MCP_URL: "https//user:s3cret@example.com/mcp" });
    assert.equal(typo.code, 2);
    assert.doesNotMatch(typo.stderr, /s3cret/);

    // Nothing listens on port 1.
    const keyed = await ask(
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { ...noProxy, HYPERODDS_MCP_URL: "http://127.0.0.1:1/mcp?key=s3cret" },
    );
    assert.match(keyed.answer.error.message, /^Could not reach http:\/\/127\.0\.0\.1:1\/mcp \(set by/);
    assert.doesNotMatch(JSON.stringify(keyed), /s3cret/);
  });

  test("names the proxy when the server cannot be reached, and says when a proxy goes unused", async () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    const server = { ...noProxy, HYPERODDS_MCP_URL: "https://hyperodds.test/mcp" };
    // Nothing listens on port 1, so the proxy refuses at once.
    const proxied = await ask(ping, {
      ...server,
      NODE_USE_ENV_PROXY: "1",
      HTTPS_PROXY: "http://user:s3cret@127.0.0.1:1",
    });
    assert.match(
      proxied.answer.error.message,
      /\(ECONNREFUSED\)\. Requests go through the proxy http:\/\/127\.0\.0\.1:1 from HTTPS_PROXY\.$/,
    );
    assert.doesNotMatch(JSON.stringify(proxied), /s3cret/);

    const unused = await run("", { ...server, HTTPS_PROXY: "http://user:s3cret@127.0.0.1:1" });
    assert.equal(
      unused.stderr,
      "hyperodds-mcp: HTTPS_PROXY is set, but Node.js ignores it unless NODE_USE_ENV_PROXY=1 is set as well.\n",
    );
    assert.match((await run("", {}, ["--help"])).lines.join("\n"), /HTTPS_PROXY[\s\S]*NODE_USE_ENV_PROXY/);
  });
});
