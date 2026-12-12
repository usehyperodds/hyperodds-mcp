/**
 * `hyperodds-mcp trading on | status | off`, run by the person in a terminal. Turning trading on
 * shows the risks, takes their limits and their typed yes, and keeps an API wallet key on this
 * computer for them to approve on Hyperliquid. Nothing here runs from an MCP client.
 */
import { existsSync, lstatSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { withoutHome } from "./bridge.js";
import { API_WALLET_PAGE, BUILDER, BUILDER_FEE, type HlClient, MIN_ORDER_USD } from "./hyperliquid.js";
import { checkFolder, signer } from "./key.js";
import {
  DEFAULT_MAX_DAY_USD,
  DEFAULT_MAX_ORDER_USD,
  describeTrading,
  type EarlierSettings,
  MAX_LIMIT_USD,
  newTradingKey,
  readEarlier,
  readTrading,
  removeTrading,
  Spend,
  TRADING_OFF,
  TRADING_ON,
  TRADING_STATUS,
  type TradingSettings,
  writeTrading,
} from "./trading.js";

export interface SetupIo {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** Where errors go; the output when left out. */
  errors?: NodeJS.WritableStream;
  /** Whether a person is at the terminal; `trading on` needs one. */
  interactive: boolean;
  file: string;
  hl: HlClient;
  now?: () => Date;
}

export const TRADING_USAGE = `Usage: npx @hyperodds/mcp trading <on | status | off>

  on      read the risks, set your limits and turn trading on for this computer
  status  show this computer's API wallet, the account it trades for and its limits
  off     delete this computer's API wallet key, so the bridge can't place orders`;

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

function risks(file: string): string {
  return `Trading with Hyperodds MCP

When trading is on, the AI app you connect to Hyperodds MCP can place and cancel orders on
Hyperliquid's HIP-4 outcome markets for your account. Orders are signed on this computer by an
API wallet that you approve on Hyperliquid. An API wallet can trade, but it can't withdraw or
transfer your funds.

Before you turn it on:

  - These are real orders with your money. A share pays $1 if its side wins and nothing if it
    loses, so you can lose everything you put into a market.
  - An AI can misread a market, its rules or what you asked for, and prices can move before an
    order fills. Hyperodds' fair lines are estimates, not advice.
  - Once an order fills, it can't be undone. Hyperodds never holds your funds or your keys and
    can't reverse a trade.
  - The API wallet's key is kept on this computer, in ${file}. Anyone who gets that file can trade
    for your account until you remove the API wallet on Hyperliquid or it expires.
  - Your limits apply to buys made through Hyperodds MCP on this computer. Sells don't count
    against them, so a limit never keeps you in a position. An AI app that can also run commands
    or edit files on this computer could change these settings, as it could any of your files.
  - Hyperliquid's own fees apply. Sells carry Hyperodds' 0.1% builder fee only if your account
    has approved it, for example by trading in the Hyperodds console. Buys never carry one.
  - Prediction markets are restricted in some countries. Make sure you're allowed to trade them
    where you live.
`;
}

/** A terminal session that ends every open question when the person presses Ctrl-D. */
function prompter(io: SetupIo) {
  const rl = createInterface({ input: io.input, output: io.output, terminal: false });
  const closed = new AbortController();
  rl.on("close", () => closed.abort());
  const ask = (question: string) =>
    closed.signal.aborted
      ? Promise.resolve(null)
      : rl.question(question, { signal: closed.signal }).catch(() => null);
  return { ask, close: () => rl.close() };
}

export async function trading(command: string | undefined, io: SetupIo): Promise<number> {
  const say = (text = "") => io.output.write(`${text}\n`);
  const fail = (text: string) =>
    (io.errors ?? io.output).write(`hyperodds-mcp: ${withoutHome(text, homedir())}\n`);
  const shown = withoutHome(io.file, homedir());
  if (command === "status") return status(io, say, fail, shown);
  if (command === "off") return off(io, say, shown);
  if (command === undefined || command === "--help" || command === "-h") {
    say(TRADING_USAGE);
    return 0;
  }
  if (command !== "on") throw new UsageError(`Unknown command trading ${command}.`);
  if (!io.interactive) {
    fail(
      `\`${TRADING_ON}\` asks you to read the risks and type yes, so it needs a terminal for both its input and its output. Run it without redirecting either.`,
    );
    return 2;
  }
  // Problems with the folder or a key others could read stop here, before any question, and a key
  // that may have leaked is never kept or quietly replaced. The folder is made only on saving.
  let earlier: EarlierSettings | null;
  try {
    const dir = dirname(io.file);
    if (existsSync(dir)) checkFolder(dir, undefined, "trading");
    earlier = readEarlier(io.file);
  } catch (error) {
    fail((error as Error).message);
    return 1;
  }
  if (earlier?.newer) {
    fail(
      `${shown} was written by a newer version of Hyperodds MCP, so this one won't overwrite it. Run the newer version: npx @hyperodds/mcp@latest trading on`,
    );
    return 1;
  }
  if (earlier && !earlier.key)
    say(
      `${shown} holds no API wallet key the bridge can use, so this sets up a new API wallet. ${earlier.wallet ? `If you approved the old one, ${earlier.wallet}, on Hyperliquid, remove it at ${API_WALLET_PAGE}.` : `If you approved an earlier one on Hyperliquid, remove it at ${API_WALLET_PAGE}.`}\n`,
    );
  const { ask, close } = prompter(io);
  try {
    say(risks(shown));
    const maxOrderUsd = await askLimit(
      ask,
      say,
      "Limit for a single buy, in USDC",
      earlier?.maxOrderUsd ?? DEFAULT_MAX_ORDER_USD,
    );
    if (maxOrderUsd === null) return cancelled(say);
    let maxDayUsd: number | null = null;
    while (maxDayUsd === null) {
      const day = await askLimit(
        ask,
        say,
        "Limit for all buys in one day (UTC), in USDC",
        Math.max(earlier?.maxDayUsd ?? DEFAULT_MAX_DAY_USD, maxOrderUsd),
      );
      if (day === null) return cancelled(say);
      if (day < maxOrderUsd)
        say(`The daily limit can't be below the limit for one buy, ${usd(maxOrderUsd)}.`);
      else maxDayUsd = day;
    }
    const confirmEach = await askYesNo(
      ask,
      say,
      "Confirm every order in your AI app before it's sent? Apps that can't show a confirmation won't be able to place orders, and you can change this later.",
      earlier?.confirmEach ?? true,
    );
    if (confirmEach === null) return cancelled(say);
    say();
    say(
      `A buy can cost up to ${usd(maxOrderUsd)}, and all buys up to ${usd(maxDayUsd)} a day. ${confirm(confirmEach)}`,
    );
    const typed = await ask(earlier ? "Type yes to save these settings: " : "Type yes to turn trading on: ");
    if (typed === null) return cancelled(say);
    if (typed.trim().toLowerCase() !== "yes") {
      say("Trading stays as it was. Nothing was saved. To go ahead, type the whole word yes.");
      return 1;
    }
    const key = earlier?.key ?? newTradingKey();
    writeTrading(io.file, { key, maxOrderUsd, maxDayUsd, confirmEach, now: io.now?.() ?? new Date() });
    const wallet = signer(key).address;
    say();
    say(`Trading is on. Your settings are in ${shown}.`);
    let approved: string | null | undefined;
    try {
      approved = await approvedBy(io.hl, wallet);
    } catch {
      approved = undefined;
    }
    if (approved) say(`Your API wallet ${wallet} is approved for account ${approved}.`);
    else {
      say();
      say(
        approved === undefined
          ? "Hyperliquid couldn't be reached to check the API wallet. If you haven't approved it yet:"
          : "One step left: approve this computer's API wallet on Hyperliquid.",
      );
      say();
      say(`  1. Open ${API_WALLET_PAGE} with the wallet you trade from.`);
      say("  2. Enter a name, such as hyperodds-mcp, and paste this address:");
      say(`       ${wallet}`);
      say("  3. Choose how long it stays valid, then authorize it and sign in your wallet.");
      say();
      say(`\`${TRADING_STATUS}\` shows when Hyperliquid has approved it.`);
    }
    say("Restart your AI app, or have it reload its tools, so it lists the order tools.");
    return 0;
  } finally {
    close();
  }
}

/** A trading command the CLI doesn't know: it prints the usage to stderr. */
export class UsageError extends Error {}

function confirm(confirmEach: boolean): string {
  return confirmEach
    ? "You'll confirm each order in your AI app, and an app that can't ask you can't place orders."
    : "Approving the tool call in your AI app is the only confirmation.";
}

function cancelled(say: (t?: string) => void): number {
  say();
  say("Stopped. Nothing was saved.");
  return 1;
}

type Ask = (question: string) => Promise<string | null>;

async function askLimit(ask: Ask, say: (t: string) => void, question: string, fallback: number) {
  for (;;) {
    const answer = await ask(`${question} [${fallback}]: `);
    if (answer === null) return null;
    const text = answer.trim().replace(/^\$/, "").replace(/,/g, "");
    if (text === "") return fallback;
    const n = Number(text);
    if (/^\d+(\.\d{1,2})?$/.test(text) && n >= MIN_ORDER_USD && n <= MAX_LIMIT_USD) return n;
    say(
      `Enter an amount in USDC from ${usd(MIN_ORDER_USD)}, Hyperliquid's smallest order, to ${usd(MAX_LIMIT_USD)}, such as 25 or 12.50.`,
    );
  }
}

async function askYesNo(ask: Ask, say: (t: string) => void, question: string, fallback: boolean) {
  for (;;) {
    const answer = await ask(`${question} [${fallback ? "Y/n" : "y/N"}]: `);
    if (answer === null) return null;
    const text = answer.trim().toLowerCase();
    if (text === "") return fallback;
    if (text === "y" || text === "yes") return true;
    if (text === "n" || text === "no") return false;
    say("Answer y or n.");
  }
}

/** The account that approved this API wallet, as Hyperliquid lists it, or null. */
async function approvedBy(hl: HlClient, wallet: string): Promise<string | null> {
  const role = (await hl.info({ type: "userRole", user: wallet })) as {
    role?: unknown;
    data?: { user?: unknown };
  } | null;
  const user = role?.role === "agent" ? role.data?.user : null;
  return typeof user === "string" ? user.toLowerCase() : null;
}

function off(io: SetupIo, say: (t?: string) => void, shown: string): number {
  const found = describeTrading(io.file);
  const link = lstatSync(io.file, { throwIfNoEntry: false })?.isSymbolicLink()
    ? resolve(dirname(io.file), readlinkSync(io.file))
    : null;
  if (!removeTrading(io.file)) {
    say(`Trading was already off on this computer: there is no ${shown}.`);
    return 0;
  }
  if (link) {
    say(
      `Trading is off. ${shown} was a link, and the link is deleted, but the file it pointed to is not: ${withoutHome(link, homedir())}. If that file holds an API wallet key, delete it too.`,
    );
    say(`To remove the API wallet from your Hyperliquid account, open ${API_WALLET_PAGE}.`);
    return 0;
  }
  say(`Trading is off. ${shown}, which held this computer's API wallet key, is deleted.`);
  if (found && found.links > 1)
    say(
      "That file was a hard link, so the key also lives under another name on this computer. Delete that copy too.",
    );
  say(
    found?.wallet
      ? `To remove the API wallet from your Hyperliquid account as well, open ${API_WALLET_PAGE} and remove ${found.wallet}.`
      : `To remove its API wallet from your Hyperliquid account as well, open ${API_WALLET_PAGE}.`,
  );
  return 0;
}

async function status(
  io: SetupIo,
  say: (t?: string) => void,
  fail: (t: string) => void,
  shown: string,
): Promise<number> {
  let s: TradingSettings | null;
  try {
    s = readTrading(io.file);
  } catch (error) {
    fail((error as Error).message);
    return 1;
  }
  if (!s) {
    say(`Trading is off on this computer: there is no ${shown}. \`${TRADING_ON}\` turns it on.`);
    return 0;
  }
  const wallet = s.wallet.address;
  let spent: string;
  try {
    spent = usd(new Spend(io.file).today(Date.now()));
  } catch (error) {
    spent = `unknown (${withoutHome((error as Error).message, homedir())})`;
  }
  let account: string | null = null;
  let unreachable: string | null = null;
  try {
    account = await approvedBy(io.hl, wallet);
  } catch (error) {
    unreachable = (error as Error).message;
  }
  say(
    account
      ? "Trading is on for this computer."
      : unreachable
        ? "Trading is set up on this computer, but Hyperliquid couldn't be reached to check its API wallet."
        : "Trading is set up on this computer, but its orders are refused until you approve its API wallet on Hyperliquid.",
  );
  say(`  Settings:     ${shown}`);
  say(`  API wallet:   ${wallet}`);
  say(`  Limits:       ${usd(s.maxOrderUsd)} a buy, ${usd(s.maxDayUsd)} a day (UTC); ${spent} of buys today`);
  say(
    `  Confirmation: ${s.confirmEach ? "every order, in your AI app" : "none; approving the tool call is the only confirmation"}`,
  );
  if (unreachable) {
    say(`  Account:      couldn't check. ${unreachable}`);
    return 1;
  }
  if (!account) {
    say("  Account:      none yet. Hyperliquid doesn't list this API wallet as approved.");
    say();
    say(`Approve it at ${API_WALLET_PAGE} from the wallet you trade from: enter a name, paste ${wallet},`);
    say("choose how long it stays valid, then authorize it and sign.");
    return 0;
  }
  const [agents, fee] = await Promise.all([
    io.hl.info({ type: "extraAgents", user: account }).catch(() => null),
    io.hl.info({ type: "maxBuilderFee", user: account, builder: BUILDER }).catch(() => null),
  ]);
  const mine = Array.isArray(agents)
    ? (agents as { address?: unknown; validUntil?: unknown; name?: unknown }[]).find(
        (a) => String(a.address).toLowerCase() === wallet,
      )
    : undefined;
  const until = typeof mine?.validUntil === "number" ? new Date(mine.validUntil) : null;
  const expired = until !== null && until.getTime() <= Date.now();
  say(
    `  Account:      ${account}${mine?.name ? `, approved as ${JSON.stringify(String(mine.name))}` : ""}${until ? `${expired ? ", expired" : ", until"} ${until.toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}`,
  );
  say(
    `  Builder fee:  ${fee === null ? "couldn't ask Hyperliquid" : Number(fee) >= BUILDER_FEE ? "Hyperodds' 0.1% on sells is approved" : "not approved, so sells carry no Hyperodds fee"}`,
  );
  if (expired)
    say(
      `\nThe approval has expired. Approve the API wallet again at ${API_WALLET_PAGE}, or run \`${TRADING_OFF}\`.`,
    );
  return 0;
}
