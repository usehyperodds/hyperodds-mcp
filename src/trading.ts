/**
 * Trading is off until the person turns it on in a terminal with `hyperodds-mcp trading on`, which
 * shows the risks, takes their limits and their typed yes, and makes an API wallet key. That key
 * and those settings live in trading.json beside the forecaster key, readable by this user only.
 * Hyperliquid lets an API wallet place and cancel orders for the account that approved it, never
 * withdraw or transfer. Every order reads the file afresh, so `trading off` stops the next one.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { checkFolder, errno, prepareFolder, READ, type Signer, signer } from "./key.js";

/** Bumped whenever the risks a person accepts change; an older acceptance turns trading off. */
export const RISKS_VERSION = 1;
export const DEFAULT_MAX_ORDER_USD = 25;
export const DEFAULT_MAX_DAY_USD = 100;
/** The highest limit `trading on` takes, per order or per day. */
export const MAX_LIMIT_USD = 1_000_000;
const TURN_ON = "npx @hyperodds/mcp trading on";

export interface TradingSettings {
  /** The API wallet's private key and its address, lowercase. */
  wallet: Signer;
  key: Uint8Array;
  /** The most one buy may cost, in USDC. */
  maxOrderUsd: number;
  /** The most all buys may cost in a UTC day, in USDC. */
  maxDayUsd: number;
  /** Every order waits for the person's yes in the client; one that can't ask can't place orders. */
  confirmEach: boolean;
  /** When the person accepted the risks, as an ISO time. */
  accepted: string;
}

/** trading.json, in the folder of the forecaster key. */
export const tradingPath = (forecasterKeyPath: string) => join(dirname(forecasterKeyPath), "trading.json");
const spendPath = (file: string) => join(dirname(file), "trading-spend.json");

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isLimit = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= MAX_LIMIT_USD;

/** The settings, or null when trading is off. Throws a sentence, never the key, when the file is unusable. */
export function readTrading(file: string): TradingSettings | null {
  const text = readTradingText(file);
  return text === null ? null : parseTrading(text, file);
}

/**
 * The API wallet key in the file, if it holds a usable one, whatever else is wrong with it: so
 * that `trading on` after a change of risks or a broken limit keeps the wallet the person approved.
 */
export function readTradingKey(file: string): Uint8Array | null {
  let data: unknown;
  try {
    const text = readTradingText(file);
    data = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  const hex = isPlain(data) && typeof data.privateKey === "string" ? data.privateKey.replace(/^0x/i, "") : "";
  if (!/^[0-9a-f]{64}$/i.test(hex) || !secp256k1.utils.isValidSecretKey(hexToBytes(hex))) return null;
  return hexToBytes(hex);
}

/** The file's text, checked as the forecaster key is: this user's own, private, not a link. */
function readTradingText(file: string): string | null {
  let fd: number;
  try {
    fd = openSync(file, READ);
  } catch (error) {
    const code = errno(error);
    if (code === "ENOENT") return null;
    if (code === "ELOOP" || code === "EMLINK")
      throw new Error(
        `${file} is a link, not the trading settings themselves, so the bridge won't trade. Run \`${TURN_ON}\` to make them again.`,
      );
    throw new Error(`Could not read the trading settings at ${file} (${code}).`);
  }
  try {
    const stat = fstatSync(fd);
    if (process.platform !== "win32") {
      if (!stat.isFile()) throw new Error(`${file} is not a file, so the bridge won't trade.`);
      if (stat.uid !== process.getuid?.())
        throw new Error(
          `${file}, the trading key, belongs to another user of this computer, so the bridge won't trade with it.`,
        );
      if ((stat.mode & 0o077) !== 0)
        throw new Error(
          `Other users of this computer can read or change ${file}, the trading key, so the bridge won't trade with it. Run: chmod 600 "${file}"`,
        );
      if (stat.nlink > 1)
        throw new Error(
          `${file} is a hard link: the trading key in it also lives under another name, so the bridge won't trade with it.`,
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
    new Error(`${file} ${why}, so the bridge won't trade. Run \`${TURN_ON}\` to set trading up again.`);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw broken("is not valid JSON");
  }
  if (!isPlain(data) || data.version !== 1) throw broken("is not trading settings this bridge reads");
  const hex = typeof data.privateKey === "string" ? data.privateKey.replace(/^0x/i, "") : "";
  if (!/^[0-9a-f]{64}$/i.test(hex) || !secp256k1.utils.isValidSecretKey(hexToBytes(hex)))
    throw broken("holds no API wallet key");
  const key = hexToBytes(hex);
  const wallet = signer(key);
  if (String(data.apiWallet).toLowerCase() !== wallet.address)
    throw broken("names an API wallet other than its key's");
  if (!isLimit(data.maxOrderUsd) || !isLimit(data.maxDayUsd) || data.maxOrderUsd > data.maxDayUsd)
    throw broken("holds limits the bridge can't use");
  if (typeof data.confirmEach !== "boolean") throw broken("doesn't say whether to confirm each order");
  if (data.risksVersion !== RISKS_VERSION || typeof data.acceptedRisks !== "string")
    throw new Error(
      `The risks of trading through Hyperodds MCP have changed since you accepted them, so the bridge won't trade until you read them again. Run \`${TURN_ON}\`; it keeps your API wallet.`,
    );
  return {
    wallet,
    key,
    maxOrderUsd: data.maxOrderUsd,
    maxDayUsd: data.maxDayUsd,
    confirmEach: data.confirmEach,
    accepted: data.acceptedRisks,
  };
}

/** Whether a trading file is there at all, usable or not: the order tools are listed when it is. */
export function tradingSetUp(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch {
    return false;
  }
}

/** Saves the settings whole, readable by this user only, in place of any before. */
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
    writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } catch (error) {
    throw new Error(`Could not save the trading settings to ${file} (${errno(error)}).`);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Deletes the settings and the key; true when there was a file to delete. */
export function removeTrading(file: string): boolean {
  try {
    rmSync(file);
  } catch (error) {
    if (errno(error) === "ENOENT") return false;
    throw new Error(`Could not delete ${file} (${errno(error)}).`);
  }
  rmSync(spendPath(file), { force: true });
  return true;
}

/** A fresh API wallet key. */
export const newTradingKey = () => secp256k1.utils.randomSecretKey();

const utcDay = (nowMs: number) => new Date(nowMs).toISOString().slice(0, 10);
const cents = (usd: number) => Math.round(usd * 100) / 100;

/**
 * What buys have cost today, UTC, as this computer counts them: each buy's full limit times its
 * shares, from the moment it is signed, whether it fills or not. A buy Hyperliquid refuses is taken
 * off again. Bridges side by side share the count through trading-spend.json, under a lock.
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

  /** Today's total, read without the lock. */
  today(nowMs: number): number {
    return this.read(nowMs);
  }

  /**
   * Adds `usd` to today's total unless that would pass `maxDayUsd`; then says what is left. Resolves
   * to null when it was added.
   */
  reserve(usd: number, maxDayUsd: number, nowMs: number): Promise<{ spent: number } | null> {
    return this.inTurn(() => {
      const spent = this.read(nowMs);
      if (spent + usd > maxDayUsd + 1e-9) return { spent };
      this.write(cents(spent + usd), nowMs);
      return null;
    });
  }

  /** Takes a refused buy off today's total. */
  release(usd: number, nowMs: number): Promise<void> {
    return this.inTurn(() => {
      this.write(cents(Math.max(0, this.read(nowMs) - usd)), nowMs);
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
        // A lock older than 10 seconds belongs to a bridge that stopped while holding it.
        const age = Date.now() - (statSync(this.lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 10_000) rmSync(this.lock, { force: true });
        else if (tries >= 60)
          throw new Error(
            `Another Hyperodds bridge on this computer has held ${this.lock} for a while, so nothing was sent. Try again in a moment.`,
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

  private read(nowMs: number): number {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (error) {
      if (errno(error) === "ENOENT") return 0;
      throw new Error(`Could not read today's spend from ${this.file} (${errno(error)}).`);
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(
        `${this.file} is not valid JSON, so the bridge can't tell what buys have cost today and won't place one. Delete the file to start today's count again.`,
      );
    }
    if (!isPlain(data)) return 0;
    const usd = data[utcDay(nowMs)];
    return typeof usd === "number" && Number.isFinite(usd) && usd >= 0 ? usd : 0;
  }

  private write(usd: number, nowMs: number): void {
    const temp = `${this.file}.${randomUUID()}`;
    try {
      writeFileSync(temp, JSON.stringify({ [utcDay(nowMs)]: usd }), { mode: 0o600, flag: "wx" });
      renameSync(temp, this.file);
    } catch (error) {
      throw new Error(`Could not save today's spend to ${this.file} (${errno(error)}).`);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
