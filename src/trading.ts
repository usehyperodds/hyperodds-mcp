/**
 * Trading is off until the person turns it on in a terminal with `hyperodds-mcp trading on`, which
 * shows the risks, takes their limits and their typed yes, and makes an API wallet key. That key
 * and those settings live in trading.json in the bridge's config folder, readable by this user only.
 * Hyperliquid lets an API wallet place and cancel orders for the account that approved it, never
 * withdraw or transfer. Every order reads the file afresh, so `trading off` stops the next one.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { MIN_ORDER_USD } from "./hyperliquid.js";
import { checkFolder, errno, prepareFolder, READ, type Signer, signer } from "./key.js";

/** Bumped whenever the risks a person accepts change; an older acceptance turns trading off. */
export const RISKS_VERSION = 1;
export const DEFAULT_MAX_ORDER_USD = 25;
export const DEFAULT_MAX_DAY_USD = 100;
/** The highest limit `trading on` takes, per order or per day. */
export const MAX_LIMIT_USD = 1_000_000;
export const TRADING_ON = "npx @hyperodds/mcp trading on";
export const TRADING_OFF = "npx @hyperodds/mcp trading off";
export const TRADING_STATUS = "npx @hyperodds/mcp trading status";
const posix = process.platform !== "win32";

export interface TradingSettings {
  /** The API wallet, whose address is lowercase. */
  wallet: Signer;
  /** The most one buy may cost, in USDC. */
  maxOrderUsd: number;
  /** The most all buys may cost in a UTC day, in USDC. */
  maxDayUsd: number;
  /** Every order waits for the person's yes in the client; one that can't ask can't place orders. */
  confirmEach: boolean;
}

/** What `trading on` keeps from the settings already there, usable or not. */
export interface EarlierSettings {
  key: Uint8Array | null;
  /** The API wallet the file names, lowercase, even when its key is gone. */
  wallet: string | null;
  /** Written by a newer version of the bridge, which `trading on` must not overwrite. */
  newer: boolean;
  maxOrderUsd: number | null;
  maxDayUsd: number | null;
  confirmEach: boolean | null;
}

/** trading.json, in the folder of the forecaster key the bridge makes. */
export const tradingPath = (defaultKeyPath: string) => join(dirname(defaultKeyPath), "trading.json");
const spendPath = (file: string) => join(dirname(file), "trading-spend.json");

export const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
/** A limit below Hyperliquid's minimum order would refuse every buy. */
const isLimit = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= MIN_ORDER_USD && v <= MAX_LIMIT_USD;

/** The API wallet key in parsed settings, if it is one. */
function keyOf(data: Record<string, unknown>): Uint8Array | null {
  const hex = typeof data.privateKey === "string" ? data.privateKey.replace(/^0x/i, "") : "";
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const key = hexToBytes(hex);
  return secp256k1.utils.isValidSecretKey(key) ? key : null;
}

/** The settings, or null when trading is off. Throws a sentence, never the key, when the file is unusable. */
export function readTrading(file: string): TradingSettings | null {
  const text = readTradingText(file);
  return text === null ? null : parseTrading(text, file);
}

/**
 * What `trading on` keeps from the settings there are, usable or not: the key, so the wallet the
 * person approved stays, and their limits as the defaults. Throws when the file itself is unsafe,
 * since a key others could read must not be kept, nor silently replaced.
 */
export function readEarlier(file: string): EarlierSettings | null {
  const text = readTradingText(file);
  if (text === null) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    // A slip in hand editing, such as a trailing comma, shouldn't cost the person their API wallet:
    // its key and address are still found by name.
    const field = (name: string, value: string) =>
      new RegExp(`"${name}"\\s*:\\s*"(${value})"`).exec(text)?.[1];
    data = {
      privateKey: field("privateKey", "(?:0x)?[0-9a-fA-F]{64}"),
      apiWallet: field("apiWallet", "0x[0-9a-fA-F]{40}"),
    };
  }
  const d = isPlain(data) ? data : {};
  const named = typeof d.apiWallet === "string" ? d.apiWallet.toLowerCase() : "";
  return {
    key: keyOf(d),
    wallet: /^0x[0-9a-f]{40}$/.test(named) ? named : null,
    newer: typeof d.version === "number" && d.version > 1,
    maxOrderUsd: isLimit(d.maxOrderUsd) ? d.maxOrderUsd : null,
    maxDayUsd: isLimit(d.maxDayUsd) ? d.maxDayUsd : null,
    confirmEach: typeof d.confirmEach === "boolean" ? d.confirmEach : null,
  };
}

/**
 * For `trading off`: the API wallet the file names and its hard link count, read without the checks
 * trading needs, since the file is about to go. Null when there is nothing to read.
 */
export function describeTrading(file: string): { wallet: string | null; links: number } | null {
  let fd: number;
  try {
    fd = openSync(file, READ);
  } catch {
    return null;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 10_000) return { wallet: null, links: stat.nlink };
    let named = "";
    try {
      const data: unknown = JSON.parse(readFileSync(fd, "utf8"));
      if (isPlain(data) && typeof data.apiWallet === "string") named = data.apiWallet.toLowerCase();
    } catch {
      // A file that isn't JSON names no wallet; it is deleted all the same.
    }
    return { wallet: /^0x[0-9a-f]{40}$/.test(named) ? named : null, links: stat.nlink };
  } finally {
    closeSync(fd);
  }
}

/** The file's text, checked as the forecaster key is: this user's own, private, not a link. */
function readTradingText(file: string): string | null {
  let fd: number;
  try {
    fd = openSync(file, READ);
  } catch (error) {
    const code = errno(error);
    if (code === "ENOENT") return null;
    // FreeBSD answers a link with EMLINK.
    if (code === "ELOOP" || code === "EMLINK")
      throw new Error(
        `${file} is a link, not the trading settings themselves, so the bridge won't trade. Run \`npx @hyperodds/mcp trading off\` to remove it, then \`${TRADING_ON}\`.`,
      );
    throw new Error(`Could not read the trading settings at ${file} (${code}).`);
  }
  try {
    const stat = fstatSync(fd);
    if (posix) {
      if (!stat.isFile()) throw new Error(`${file} is not a file, so the bridge won't trade.`);
      if (stat.uid !== process.getuid?.())
        throw new Error(
          `${file}, which holds the API wallet's key, belongs to another user of this computer, so the bridge won't trade with it.`,
        );
      if ((stat.mode & 0o077) !== 0)
        throw new Error(
          `Other users of this computer could read or change ${file}, which holds the API wallet's key, so the bridge won't trade with it. If nobody else could have read it, run: chmod 600 "${file}". Otherwise, since whoever read it can trade for the account that approved its API wallet, run \`npx @hyperodds/mcp trading off\`, remove that API wallet on Hyperliquid, then run \`${TRADING_ON}\` for a new one.`,
        );
      if (stat.nlink > 1)
        throw new Error(
          `${file} is a hard link: the API wallet's key in it also lives under another name, so the bridge won't trade with it. Delete the other copy, or run \`npx @hyperodds/mcp trading off\` and start again.`,
        );
      checkFolder(dirname(file), undefined, "trading");
    }
    if (stat.size > 10_000) throw new Error(`${file} is too large to hold trading settings.`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function parseTrading(text: string, file: string): TradingSettings {
  const broken = (why: string) =>
    new Error(`${file} ${why}, so the bridge won't trade. Run \`${TRADING_ON}\` to set trading up again.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw broken("is not valid JSON");
  }
  if (!isPlain(data) || data.version !== 1) throw broken("is not trading settings this bridge reads");
  const key = keyOf(data);
  if (!key) throw broken("holds no API wallet key");
  const wallet = signer(key);
  if (String(data.apiWallet).toLowerCase() !== wallet.address)
    throw broken("names an API wallet other than its key's");
  if (!isLimit(data.maxOrderUsd) || !isLimit(data.maxDayUsd) || data.maxOrderUsd > data.maxDayUsd)
    throw broken("holds limits the bridge can't use");
  if (typeof data.confirmEach !== "boolean") throw broken("doesn't say whether to confirm each order");
  if (data.risksVersion !== RISKS_VERSION || typeof data.acceptedRisks !== "string")
    throw new Error(
      `The risks of trading through Hyperodds MCP have changed since you accepted them, so the bridge won't trade until you read them again. Run \`${TRADING_ON}\`; it keeps your API wallet.`,
    );
  return { wallet, maxOrderUsd: data.maxOrderUsd, maxDayUsd: data.maxDayUsd, confirmEach: data.confirmEach };
}

/** Whether a trading file is there at all, usable or not: the order tools are listed when it is. */
export function tradingSetUp(file: string): boolean {
  return statSync(file, { throwIfNoEntry: false }) !== undefined;
}

/** Saves the settings whole and synced, readable by this user only, in place of any before. */
export function writeTrading(
  file: string,
  s: { key: Uint8Array; maxOrderUsd: number; maxDayUsd: number; confirmEach: boolean; now: Date },
): void {
  prepareFolder(dirname(file), "trading");
  const body = {
    about:
      "Hyperodds MCP trading settings. The key below belongs to an API wallet: whoever holds it can place and cancel orders for the Hyperliquid account that approved it, until that account removes it or it expires. It can't withdraw or transfer funds. Turn trading off with: npx @hyperodds/mcp trading off",
    version: 1,
    apiWallet: signer(s.key).address,
    privateKey: `0x${bytesToHex(s.key)}`,
    maxOrderUsd: s.maxOrderUsd,
    maxDayUsd: s.maxDayUsd,
    confirmEach: s.confirmEach,
    acceptedRisks: s.now.toISOString(),
    risksVersion: RISKS_VERSION,
  };
  const temp = `${file}.${randomUUID()}`;
  try {
    // Synced before it takes the place of the old file, so a crash never leaves half of it there.
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(body, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    throw new Error(`Could not save the trading settings to ${file} (${errno(error)}).`);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * Deletes the settings and the key; true when there was a file to delete. Today's spend stays, so
 * turning trading off and on again doesn't start the day's count over.
 */
export function removeTrading(file: string): boolean {
  try {
    rmSync(file);
    return true;
  } catch (error) {
    if (errno(error) === "ENOENT") return false;
    throw new Error(`Could not delete ${file} (${errno(error)}).`);
  }
}

/** A fresh API wallet key. */
export const newTradingKey = () => secp256k1.utils.randomSecretKey();

export const utcDay = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);
/** Order costs have at most five decimals: a price on the 0.00001 grid times whole shares. */
export const exact = (usd: number) => Math.round(usd * 100_000) / 100_000;
const MAX_SPEND_BYTES = 10_000;

/**
 * What buys have cost on each UTC day, as this computer counts them: each buy's full limit times
 * its shares, from the moment it is signed, whether it fills or not. A buy Hyperliquid refuses is
 * taken off again. Bridges side by side share the count through trading-spend.json, under a lock.
 */
export class Spend {
  private readonly file: string;
  private readonly lock: string;
  /** Calls in this process take their turn here before the file lock. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(tradingFile: string) {
    this.file = spendPath(tradingFile);
    this.lock = `${this.file}.lock`;
  }

  /** The day's total, read without the lock. */
  today(nowMs: number): number {
    return this.read()[utcDay(nowMs)] ?? 0;
  }

  /**
   * Adds `usd` to the day's total unless that would pass `maxDayUsd`. Resolves to the day it was
   * counted on, for a release, or to what the day had already spent.
   */
  reserve(usd: number, maxDayUsd: number, nowMs: number): Promise<{ day: string } | { spent: number }> {
    return this.inTurn(() => {
      const day = utcDay(nowMs);
      const days = this.read();
      const spent = days[day] ?? 0;
      if (exact(spent + usd) > maxDayUsd) return { spent };
      this.write({ ...days, [day]: exact(spent + usd) });
      return { day };
    });
  }

  /** Takes a refused buy off the day it was counted on, which may be over by now. */
  release(usd: number, day: string): Promise<void> {
    return this.inTurn(() => {
      const days = this.read();
      if (days[day] === undefined) return;
      this.write({ ...days, [day]: exact(Math.max(0, days[day] - usd)) });
    });
  }

  private inTurn<T>(work: () => T): Promise<T> {
    const turn = this.queue.then(() => this.locked(work));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** Runs `work` holding the lock file, waiting up to 3 seconds for another bridge's. */
  private async locked<T>(work: () => T): Promise<T> {
    prepareFolder(dirname(this.file), "trading");
    for (let tries = 0; ; tries++) {
      try {
        closeSync(openSync(this.lock, "wx", 0o600));
        break;
      } catch (error) {
        if (errno(error) !== "EEXIST") throw new Error(`Could not lock ${this.lock} (${errno(error)}).`);
        // The lock is held for one read and one write, so one 10 seconds old was left by a bridge
        // that stopped while holding it. Two bridges that find it at once could both take the lock,
        // and one buy could go uncounted: the day's limit is then passed by one buy at most.
        const age = Date.now() - (statSync(this.lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 10_000) rmSync(this.lock, { force: true });
        else if (tries >= 60)
          throw new Error(
            `Another Hyperodds bridge on this computer is holding ${this.lock}, so nothing was sent. Try again in a moment.`,
          );
        else await new Promise((done) => setTimeout(done, 50));
      }
    }
    try {
      return work();
    } finally {
      rmSync(this.lock, { force: true });
    }
  }

  /** Each day's total. A file the bridge can't read refuses buys rather than count from nothing. */
  private read(): Record<string, number> {
    const refuse = (why: string) =>
      new Error(
        `${this.file} ${why}, so the bridge can't tell what buys have cost today and won't place one. Delete the file to start the count again.`,
      );
    let fd: number;
    try {
      fd = openSync(this.file, READ);
    } catch (error) {
      const code = errno(error);
      if (code === "ENOENT") return {};
      if (code === "ELOOP" || code === "EMLINK") throw refuse("is a link");
      throw new Error(`Could not read what buys have cost today from ${this.file} (${code}).`);
    }
    let text: string;
    try {
      const stat = fstatSync(fd);
      if (posix && !stat.isFile()) throw refuse("is not a file");
      if (stat.size > MAX_SPEND_BYTES) throw refuse("is too large");
      text = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw refuse("is not valid JSON");
    }
    if (!isPlain(data)) throw refuse("holds something other than what each day's buys cost");
    const days: Record<string, number> = {};
    for (const [day, usd] of Object.entries(data)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || typeof usd !== "number" || !Number.isFinite(usd) || usd < 0)
        throw refuse("holds something other than what each day's buys cost");
      days[day] = usd;
    }
    return days;
  }

  /** Keeps the days given, at most the last two: a release can reach back past midnight, no further. */
  private write(days: Record<string, number>): void {
    const kept = Object.fromEntries(Object.entries(days).sort().slice(-2));
    const temp = `${this.file}.${randomUUID()}`;
    try {
      const fd = openSync(temp, "wx", 0o600);
      try {
        writeSync(fd, JSON.stringify(kept));
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.file);
    } catch (error) {
      throw new Error(`Could not save what buys have cost today to ${this.file} (${errno(error)}).`);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
