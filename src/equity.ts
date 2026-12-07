import { createHash } from "node:crypto";
import { numberToBytesBE } from "@noble/curves/utils.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { EntryError, DOMAIN as FORECAST_DOMAIN } from "./forecast.js";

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

export function equityQuestion(record: EquityTerms): string {
  const c = record.contract;
  const condition =
    c.kind === "range"
      ? `from $${c.lo} to below $${c.hi}`
      : `${c.inclusive ? `at or ${c.kind}` : c.kind} $${c.strike}`;
  return `Equity research: ${c.symbol} ${condition} at ${new Date(c.settleAt).toISOString()}`;
}

export function checkEquityArguments(args: Record<string, unknown>): EquityEntry {
  const allowed = new Set(["contractId", "probabilityBps", "forecaster"]);
  if (
    Object.keys(args).some((key) => !allowed.has(key)) ||
    typeof args.contractId !== "string" ||
    args.contractId.length < 1 ||
    args.contractId.length > 200 ||
    !Number.isInteger(args.probabilityBps) ||
    Number(args.probabilityBps) < 1 ||
    Number(args.probabilityBps) > 9999 ||
    (args.forecaster !== undefined &&
      (typeof args.forecaster !== "string" || !/^0x[0-9a-f]{40}$/i.test(args.forecaster)))
  )
    throw new EntryError(
      "invalid_request",
      "An equity forecast takes only contractId, probabilityBps (a whole number from 1 to 9999), and an optional forecaster address.",
    );
  return { contractId: args.contractId, probabilityBps: Number(args.probabilityBps) };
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
    expiresAt <= nowMs ||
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
