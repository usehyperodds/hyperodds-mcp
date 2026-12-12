#!/usr/bin/env node
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { Bridge, FORECAST_LIMIT, withoutHome } from "./bridge.js";
import { HlClient } from "./hyperliquid.js";
import { envKeyProblem, keyPath, keyProblem, takeKey } from "./key.js";
import { Lines } from "./lines.js";
import { proxyNote } from "./proxy.js";
import { TRADING_USAGE, trading, UsageError } from "./setup.js";
import { tradingPath } from "./trading.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
const DEFAULT_URL = "https://api.usehyperodds.com/mcp";

const USAGE = `hyperodds-mcp ${version}

Connects an MCP client on stdio to Hyperodds: data on Hyperliquid HIP-4 outcome markets, and
forecasts for Hyperodds' public record, signed on this computer. Add it to your client with the
command: npx -y @hyperodds/mcp@${version}

Options:
  -h, --help                  show this help
  -v, --version               show the version

Trading on Hyperliquid, off until you turn it on in a terminal:
  trading on                  read the risks, set your limits and turn trading on for this computer
  trading status              show this computer's API wallet, the account it trades for and its limits
  trading off                 delete this computer's API wallet key, so the bridge can't place orders
  The API wallet's key and your limits are kept in ${withoutHome(tradingPath(keyPath()), homedir())}.

Environment:
  HYPERODDS_MCP_URL           server to forward to, https or on this computer
                              (default ${DEFAULT_URL})
  HYPERODDS_FORECAST_KEY      private key made for forecasts, 64 hex digits (default: the key
                              made on the first forecast, kept in ${withoutHome(keyPath(), homedir())})
  HYPERODDS_FORECAST_KEY_FILE absolute path of a file that holds that key, instead
  HYPERODDS_FORECAST_SIGNING  off or false to leave forecasts unsigned, for a sign link; on, true
                              or empty to sign them here (default on), in any letter case
  HYPERODDS_FORECAST_LIMIT    most forecasts signed in a session, from start to exit
                              (default ${FORECAST_LIMIT})
  HYPERODDS_SITE_URL          site that publishes the server's forecast records, for links to
                              them, https or on this computer (default https://usehyperodds.com
                              with the hosted server)
  HTTPS_PROXY                 proxy for an https server
  HTTP_PROXY                  proxy for an http server
  NO_PROXY                    hosts to reach without the proxy
  NODE_USE_ENV_PROXY          1 turns on the three above (Node.js 22.21, 24.5 or later)
  The proxy variables also work in lowercase, which takes precedence.

Docs: https://usehyperodds.com/docs/mcp`;

function fail(message: string): never {
  console.error(`hyperodds-mcp: ${message} Run with --help for usage.`);
  process.exit(2);
}

const [arg, extra, more] = process.argv.slice(2).filter((a) => a !== "--");
if (arg === "trading") {
  if (more === "--help" || more === "-h") {
    console.log(TRADING_USAGE);
    process.exit(0);
  }
  if (more !== undefined) {
    console.error(`hyperodds-mcp: Unknown argument ${more}.\n\n${TRADING_USAGE}`);
    process.exit(2);
  }
  const code = await trading(extra, {
    input: process.stdin,
    output: process.stdout,
    errors: process.stderr,
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    file: tradingPath(keyPath()),
    hl: new HlClient({ userAgent: `hyperodds-mcp/${version} node/${process.versions.node}` }),
  }).catch((error: Error) => {
    console.error(`hyperodds-mcp: ${withoutHome(error.message, homedir())}`);
    if (!(error instanceof UsageError)) return 1;
    console.error(`\n${TRADING_USAGE}`);
    return 2;
  });
  process.exit(code);
}
if (arg === "--help" || arg === "-h") {
  console.log(USAGE);
  process.exit(0);
}
if (arg === "--version" || arg === "-v") {
  console.log(version);
  process.exit(0);
}
if (arg !== undefined || extra !== undefined) fail(`Unknown argument ${arg ?? extra}.`);

/**
 * What is wrong with a URL setting, if anything. Over plain http anyone on the path could read
 * signed forecasts before their market's cutoff, rewrite the answers the agent acts on, or the links
 * in them. The message never repeats the value: it could carry a secret.
 */
function urlProblem(name: string, value: string, what: string): string | undefined {
  if (!URL.canParse(value)) return `${name} is not a URL.`;
  const { protocol, hostname, username, password } = new URL(value);
  if (username || password) return `${name} must not contain a username or password.`;
  if (protocol !== "https:" && protocol !== "http:")
    return `${name} must be an http or https URL, not "${protocol.slice(0, -1)}".`;
  // URL has already turned 127.1 and [0::1] into their usual form.
  if (protocol === "http:" && !/^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(hostname))
    return `${name} must be https unless the ${what} is on this computer (localhost, 127.x.x.x or [::1]).`;
}

const url = process.env.HYPERODDS_MCP_URL || DEFAULT_URL;
const urlFault = urlProblem("HYPERODDS_MCP_URL", url, "server");
if (urlFault) fail(urlFault);
const target = new URL(url);
// The query string could carry a secret too, so errors and logs leave it out.
const shown = `${target.origin}${target.pathname}`;

const log = (line: string) => process.stderr.write(`hyperodds-mcp: ${line}\n`);
const flags = [...process.execArgv, ...(process.env.NODE_OPTIONS ?? "").split(/\s+/)];
const proxy = proxyNote(target, process.env, process.versions.node, flags);
if (proxy?.ignored) log(proxy.text);

// A bad forecast setting turns forecasts off, not the bridge: the market tools still work.
const problems: string[] = [];
const signing = process.env.HYPERODDS_FORECAST_SIGNING ?? "";
if (!["", "on", "off", "true", "false"].includes(signing.trim().toLowerCase()))
  problems.push(
    "HYPERODDS_FORECAST_SIGNING must be on or true, off or false, or empty for on, in any letter case.",
  );
const signs = !["off", "false"].includes(signing.trim().toLowerCase());
// Taken out of the environment either way. With signing off the bridge signs nothing, so it reads no
// key and links no record, and none of the settings for those can stand in the way of a sign link.
const envKey = takeKey();
const keyFile = process.env.HYPERODDS_FORECAST_KEY_FILE || undefined;
const limit = process.env.HYPERODDS_FORECAST_LIMIT?.trim() || String(FORECAST_LIMIT);
let site: string | undefined;
// Without a key the bridge can't tell which forecaster is this computer's, so a bad key setting costs
// the record tools that, where the other settings cost only forecasts.
const keyFaults: string[] = [];
if (signs) {
  if (keyFile && !isAbsolute(keyFile))
    keyFaults.push("HYPERODDS_FORECAST_KEY_FILE must be an absolute path.");
  if (keyFile && envKey)
    keyFaults.push("Set HYPERODDS_FORECAST_KEY or HYPERODDS_FORECAST_KEY_FILE, not both.");
  const envFault = envKey && envKeyProblem(envKey);
  if (envFault) keyFaults.push(envFault);
  problems.push(...keyFaults);
  if (!/^\d{1,6}$/.test(limit) || Number(limit) < 1)
    problems.push("HYPERODDS_FORECAST_LIMIT must be a whole number of forecasts, from 1 to 999999.");
  // Answers link a forecaster's public record only on a site known to publish it. A link is no
  // reason to refuse a forecast, so a site the bridge can't use only goes unlinked.
  const siteSetting = process.env.HYPERODDS_SITE_URL;
  const siteFault = siteSetting && urlProblem("HYPERODDS_SITE_URL", siteSetting, "site");
  if (siteFault) log(`${siteFault} Answers link no forecast record until that is fixed.`);
  else if (siteSetting) site = new URL(siteSetting).href;
  else if (target.hostname === "api.usehyperodds.com") site = "https://usehyperodds.com/";
}
const forecastsOff = problems[0];
if (forecastsOff)
  log(`${forecastsOff} The bridge refuses forecasts until that is fixed; the market tools work as usual.`);
const keys =
  signs && keyFaults.length === 0 ? { env: envKey, file: keyFile, path: keyPath(), log } : undefined;
// The key file is read again for each forecast, so a problem with it can be fixed without a restart.
const keyFault = keys && keyProblem(keys);
if (keyFault)
  log(`${keyFault} The bridge refuses forecasts until that is fixed, and checks again on each one.`);
// The client went away: nothing is left to answer.
process.stdout.on("error", () => process.exit(0));
const write = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
// Market pages, which the trading tools link whether or not forecasts are signed here: on the site
// HYPERODDS_SITE_URL names when the bridge can use it, none when it can't, else on Hyperodds' own.
const siteSetting = process.env.HYPERODDS_SITE_URL;
const pages = siteSetting
  ? urlProblem("HYPERODDS_SITE_URL", siteSetting, "site")
    ? undefined
    : new URL(siteSetting).href
  : target.hostname === "api.usehyperodds.com"
    ? "https://usehyperodds.com/"
    : undefined;
const bridge = new Bridge({
  trading: { file: tradingPath(keyPath()), siteUrl: pages },
  url: target.href,
  label: target.href === DEFAULT_URL ? "Hyperodds" : `${shown} (set by HYPERODDS_MCP_URL)`,
  write,
  log,
  userAgent: `hyperodds-mcp/${version} node/${process.versions.node}`,
  networkNote: proxy?.text,
  keys,
  forecastsOff,
  siteUrl: site,
  forecastLimit: Number(limit),
});

if (process.stdin.isTTY)
  log(`Waiting for an MCP client on stdin, forwarding to ${shown}. Run with --help for usage.`);

const lines = new Lines(
  (line) => bridge.receive(line),
  (id) => {
    log("The client sent a line over 1,000,000 bytes; the bridge dropped it.");
    if (id === undefined) return;
    write({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32600,
        message: "Invalid request: a message is over 1,000,000 bytes, the most the bridge takes.",
      },
    });
  },
);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => lines.push(chunk));
// The client closing stdin is how MCP asks a server to stop. Like the SDK's own servers, the bridge
// lets what it already sent finish and writes the answers, so a piped test gets every one.
process.stdin.on("end", async () => {
  lines.end();
  await bridge.finish();
  process.stdout.write("", () => process.exit(0));
});
