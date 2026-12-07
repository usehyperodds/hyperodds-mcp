import { createHash } from "node:crypto";
import { numberToBytesBE } from "@noble/curves/utils.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { EntryError, DOMAIN as FORECAST_DOMAIN, isAddress, NOT_ADDRESS } from "./forecast.js";

export interface EquityEntry {
  contractId: string;
  probabilityBps: number;
}

export interface EquityTerms {
  contract: {
    id: string;
    symbol: string;
    kind: "above" | "below" | "range";
    strike?: number;
    lo?: number;
    hi?: number;
    settleAt: number;
    source: "lighter-rh-mark";
    windowSeconds: number;
    priceMultiplier: 1;
    inclusive: boolean;
    timezone: "America/New_York";
    status: "research";
  };
  templateId: string;
  createdAt: number;
  rulesVersion: string;
  modelVersion: string;
  anchor: {
    symbol: string;
    marketId: number;
    source: "lighter-rh";
    sourceAt: number;
    observedAt: number;
    mark: number;
    priceMultiplier: 1;
    fundingHourly: number | null;
    bid: number | null;
    ask: number | null;
  };
}

export interface EquityMessage extends EquityEntry {
  forecaster: string;
  termsHash: string;
  market: string;
  side: "Yes";
  time: number;
  nonce: string;
}

export const EQUITY_DOMAIN = {
  name: "Hyperodds Equity Research",
  version: "1",
  salt: FORECAST_DOMAIN.salt,
};

export const EQUITY_TYPES = {
  EquityForecast: [
    { name: "forecaster", type: "address" },
    { name: "contractId", type: "string" },
    { name: "termsHash", type: "bytes32" },
    { name: "market", type: "string" },
    { name: "side", type: "string" },
    { name: "probabilityBps", type: "uint16" },
    { name: "time", type: "uint64" },
    { name: "nonce", type: "uint64" },
  ],
} as const;

const text = (value: string) => keccak_256(utf8ToBytes(value));
const hash = (...parts: Uint8Array[]) => keccak_256(concatBytes(...parts));
const word = (value: string | number) => numberToBytesBE(BigInt(value), 32);
const separator = hash(
  text("EIP712Domain(string name,string version,bytes32 salt)"),
  text(EQUITY_DOMAIN.name),
  text(EQUITY_DOMAIN.version),
  EQUITY_DOMAIN.salt,
);
const typeHash = text(
  `EquityForecast(${EQUITY_TYPES.EquityForecast.map((f) => `${f.type} ${f.name}`).join(",")})`,
);

export function equityDigest(message: EquityMessage): Uint8Array {
  return hash(
    Uint8Array.of(0x19, 0x01),
    separator,
    hash(
      typeHash,
      word(message.forecaster),
      text(message.contractId),
      hexToBytes(message.termsHash.slice(2)),
      text(message.market),
      text(message.side),
      word(message.probabilityBps),
      word(message.time),
      word(message.nonce),
    ),
  );
}

export function equityTermsHash(record: EquityTerms): string {
  const c = record.contract;
  const a = record.anchor;
  const terms = [
    "equity-forecast-terms-v1",
    c.id,
    record.templateId,
    c.symbol,
    c.kind,
    c.strike ?? null,
    c.lo ?? null,
    c.hi ?? null,
    c.settleAt,
    c.source,
    c.windowSeconds,
    c.priceMultiplier,
    c.inclusive,
    c.timezone,
    c.status,
    record.createdAt,
    record.rulesVersion,
    record.modelVersion,
    a.symbol,
    a.marketId,
    a.source,
    a.sourceAt,
    a.observedAt,
    a.mark,
    a.priceMultiplier,
    a.fundingHourly,
    a.bid,
    a.ask,
  ];
  return `0x${createHash("sha256").update(JSON.stringify(terms)).digest("hex")}`;
}

/** The question the forecast signs. `at` writes its cutoff; the signed text has it in ISO form. */
export function equityQuestion(record: EquityTerms, at = (ms: number) => new Date(ms).toISOString()): string {
  const c = record.contract;
  const condition =
    c.kind === "range"
      ? `from $${c.lo} to below $${c.hi}`
      : `${c.inclusive ? `at or ${c.kind}` : c.kind} $${c.strike}`;
  return `Equity research: ${c.symbol} ${condition} at ${at(c.settleAt)}`;
}

/** A time as a person checks it against the market: New York's, where the terms settle, and UTC's. */
export function newYorkTime(ms: number): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(ms)
      .map((p) => [p.type, p.value]),
  );
  const { weekday, day, month, year, hour, minute } = parts;
  const utc = new Date(ms).toISOString().slice(11, 16);
  return `${hour}:${minute} New York time on ${weekday} ${day} ${month} ${year} (${utc} UTC)`;
}

/** What odds_equity_forecast takes. */
const EQUITY_ARGS: ReadonlySet<string> = new Set(["signed", "contractId", "probabilityBps", "forecaster"]);

function refuse(message: string): never {
  throw new EntryError("invalid_request", message);
}

/** The forecast asked for, if it can be signed; else the first thing wrong with it, refused. */
export function checkEquityArguments(args: Record<string, unknown>): EquityEntry {
  const takes =
    "odds_equity_forecast takes signed, or contractId and probabilityBps with an optional forecaster";
  const unknown = Object.keys(args).filter((k) => !EQUITY_ARGS.has(k));
  if (unknown.length > 0) refuse(`${takes}, not ${unknown.join(", ")}.`);
  const { signed, contractId, probabilityBps, forecaster } = args;
  if (signed !== undefined) refuse(`${takes}, not both.`);
  if (contractId === undefined && probabilityBps === undefined) refuse(`${takes}; this call has neither.`);
  if (typeof contractId !== "string" || contractId === "")
    refuse("contractId takes the id of a research contract from odds_equity_outcomes.");
  if (contractId.length > 200)
    refuse(
      "contractId is over 200 characters, longer than any research contract's id. Use an id from odds_equity_outcomes.",
    );
  if (probabilityBps === undefined)
    refuse(
      "probabilityBps is missing: give the probability of Yes in basis points, a whole number from 1 to 9999.",
    );
  if (!Number.isInteger(probabilityBps))
    refuse("probabilityBps takes a whole number of basis points, such as 6250 for 62.5%.");
  const bps = Number(probabilityBps);
  if (bps < 1 || bps > 9999) refuse("probabilityBps runs from 1 to 9999 basis points, 0.01% to 99.99%.");
  if (forecaster !== undefined && !isAddress(forecaster)) refuse(NOT_ADDRESS);
  return { contractId, probabilityBps: bps };
}

/** The research terms this version signs. Hyperodds can add symbols, rules and models later. */
const SYMBOLS: ReadonlySet<unknown> = new Set(["AAPL", "AMZN", "META", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"]);
const RULES_VERSION = "observed-lighter-rh-twap-v1";
const MODEL_VERSION = "lighter-rh-realized-vol-v1";

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const timestamp = (value: unknown): value is number => positive(value) && Number.isSafeInteger(value);
const nullablePrice = (value: unknown) => value === null || positive(value);
const named = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/**
 * Whether the terms are well formed, whichever symbol, rules and model they name: those are checked
 * apart, so terms newer than this version are refused with the fix rather than as a mismatch.
 */
function validTerms(value: unknown): value is EquityTerms {
  if (!object(value) || !object(value.contract) || !object(value.anchor)) return false;
  const c = value.contract;
  const a = value.anchor;
  if (
    typeof c.id !== "string" ||
    typeof value.templateId !== "string" ||
    !value.templateId ||
    !named(value.rulesVersion) ||
    !named(value.modelVersion) ||
    !named(c.symbol) ||
    c.source !== "lighter-rh-mark" ||
    c.timezone !== "America/New_York" ||
    c.status !== "research" ||
    c.priceMultiplier !== 1 ||
    typeof c.inclusive !== "boolean" ||
    !timestamp(c.settleAt) ||
    !timestamp(value.createdAt) ||
    value.createdAt >= c.settleAt ||
    !Number.isInteger(c.windowSeconds) ||
    Number(c.windowSeconds) < 0 ||
    Number(c.windowSeconds) > 300 ||
    a.symbol !== c.symbol ||
    a.source !== "lighter-rh" ||
    !Number.isSafeInteger(a.marketId) ||
    Number(a.marketId) < 0 ||
    a.priceMultiplier !== 1 ||
    !positive(a.mark) ||
    !timestamp(a.sourceAt) ||
    !timestamp(a.observedAt) ||
    a.observedAt > value.createdAt ||
    a.sourceAt - a.observedAt > 5_000 ||
    a.observedAt - a.sourceAt > 60_000 ||
    !(
      a.fundingHourly === null ||
      (typeof a.fundingHourly === "number" && Number.isFinite(a.fundingHourly))
    ) ||
    !nullablePrice(a.bid) ||
    !nullablePrice(a.ask)
  )
    return false;
  return c.kind === "range"
    ? positive(c.lo) && positive(c.hi) && c.lo < c.hi
    : (c.kind === "above" || c.kind === "below") && positive(c.strike);
}

/** Rebuild the signed message from validated terms, never from the server's typedData. */
export function equityMessage(
  draft: unknown,
  entry: EquityEntry,
  forecaster: string,
  nowMs: number,
): { type: "EquityForecast"; message: EquityMessage; draft: string } {
  const invalid = () =>
    new Error(
      "Nothing was entered: the equity draft did not match the requested forecast and supported research terms.",
    );
  if (!object(draft) || !validTerms(draft.contract)) throw invalid();
  const terms = draft.contract;
  const termsHash = equityTermsHash(terms);
  const market = equityQuestion(terms);
  const expiresAt = Date.parse(String(draft.expiresAt));
  const closesAt = terms.contract.settleAt - 3_600_000;
  const nowS = Math.floor(nowMs / 1000);
  if (
    draft.status !== "draft" ||
    draft.draftState !== "open" ||
    draft.network !== "mainnet" ||
    typeof draft.draft !== "string" ||
    !draft.draft ||
    typeof draft.forecaster !== "string" ||
    draft.forecaster.toLowerCase() !== forecaster.toLowerCase() ||
    terms.contract.id !== entry.contractId ||
    draft.probabilityBps !== entry.probabilityBps ||
    draft.termsHash !== termsHash ||
    draft.market !== market ||
    draft.side !== "Yes" ||
    Date.parse(String(draft.closesAt)) !== closesAt ||
    !Number.isFinite(expiresAt) ||
    closesAt <= nowMs ||
    !Number.isSafeInteger(draft.signedTime) ||
    Number(draft.signedTime) < nowS - 600 ||
    Number(draft.signedTime) > nowS + 120 ||
    typeof draft.nonce !== "string" ||
    !/^(0|[1-9][0-9]{0,19})$/.test(draft.nonce) ||
    BigInt(draft.nonce) > 0xffff_ffff_ffff_ffffn
  )
    throw invalid();
  if (
    !SYMBOLS.has(terms.contract.symbol) ||
    terms.rulesVersion !== RULES_VERSION ||
    terms.modelVersion !== MODEL_VERSION
  )
    throw new Error(
      "Nothing was entered: this version of the bridge doesn't support Hyperodds' current equity research terms. Update @hyperodds/mcp to its latest release in your MCP client's settings, then restart the bridge.",
    );
  // A person may take longer to confirm than the draft lasts.
  if (expiresAt <= nowMs)
    throw new Error(
      "Nothing was entered: the equity draft expired before it was signed. Ask for the forecast again.",
    );
  return {
    type: "EquityForecast",
    draft: draft.draft,
    message: {
      forecaster,
      ...entry,
      termsHash,
      market,
      side: "Yes",
      time: Number(draft.signedTime),
      nonce: draft.nonce,
    },
  };
}
