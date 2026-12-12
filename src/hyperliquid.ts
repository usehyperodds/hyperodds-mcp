/**
 * Hyperliquid's API as the bridge uses it to trade HIP-4 outcomes: the order and cancel actions,
 * their signature by an API wallet (Hyperliquid's L1 action scheme), the /info reads and the
 * /exchange post. The bridge builds every action itself from the arguments it checked; it never
 * signs an action or typed data a server sent it.
 */
import { numberToBytesBE } from "@noble/curves/utils.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Signer } from "./key.js";
import { encode } from "./msgpack.js";

export const HL_API = "https://api.hyperliquid.xyz";
/** Where a person approves and removes API wallets for their account. */
export const API_WALLET_PAGE = "https://app.hyperliquid.xyz/API";

/**
 * Hyperodds' builder address and fee, the same the Hyperodds console signs: 0.1% on sells, none on
 * buys. An order carries them only when the account has approved that fee for this builder.
 */
export const BUILDER = "0xd31d379ba70a5b1a0689cfaa748beeeeac9846e9";
/** Tenths of a basis point: 100 is 0.1%. */
export const BUILDER_FEE = 100;

/** HIP-4 order asset ids start here; a side's id adds 10 · outcome + side. */
const OUTCOME_ASSET_OFFSET = 100_000_000;
/** The highest outcome number whose side ids still fit the asset id range. */
export const MAX_OUTCOME = 99_999_999;
/** Hyperliquid's smallest outcome order, in USDC, counted at the cheaper side's price. */
export const MIN_ORDER_USD = 1;
/** Outcome prices sit on a grid of 0.00001, between 0 and 1. */
export const PRICE_DECIMALS = 5;
/** Orders carry this deadline, so one whose answer is lost can no longer arrive after it. */
export const ORDER_TTL_MS = 60_000;

export type Tif = "Gtc" | "Ioc" | "Alo";
export type Side = 0 | 1;

export const sideId = (outcome: number, side: Side) => outcome * 10 + side;
export const sideAsset = (outcome: number, side: Side) => OUTCOME_ASSET_OFFSET + sideId(outcome, side);
/** The coin name of one side's book, trades and orders: "#" and its side id. */
export const bookCoin = (outcome: number, side: Side) => `#${sideId(outcome, side)}`;
/**
 * The outcome and side of a coin name: "#" and the side id for its book and orders, "+" and the
 * side id in spot balances. Null for any other coin.
 */
export function parseCoin(coin: string): { outcome: number; side: Side } | null {
  const m = /^[#+](\d{1,10})$/.exec(coin);
  if (!m) return null;
  const id = Number(m[1]);
  if (id % 10 > 1) return null;
  return { outcome: Math.floor(id / 10), side: (id % 10) as Side };
}

/**
 * A listed outcome's side names as Hyperliquid shows them: "template:" dropped and each {key} filled
 * from the outcome's description ("key:value|key:value"). Null when a name can't be filled in.
 */
export function sideNames(spec: unknown): [string, string] | null {
  if (typeof spec !== "object" || spec === null) return null;
  const { sideSpecs, description } = spec as { sideSpecs?: unknown; description?: unknown };
  if (!Array.isArray(sideSpecs) || sideSpecs.length !== 2) return null;
  const values = new Map(
    (typeof description === "string" ? description.split("|") : []).map((pair) => {
      const at = pair.indexOf(":");
      return [pair.slice(0, at), pair.slice(at + 1)] as const;
    }),
  );
  const names = sideSpecs.map((side) => {
    const raw = typeof side?.name === "string" ? side.name.replace(/^template:/, "") : "";
    const filled = raw.replace(/\{(\w+)\}/g, (_: string, key: string) => values.get(key) ?? "\0");
    return filled && !filled.includes("\0") ? filled : null;
  });
  return names[0] && names[1] ? [names[0], names[1]] : null;
}

export interface OrderWire {
  a: number;
  b: boolean;
  p: string;
  s: string;
  r: boolean;
  t: { limit: { tif: Tif } };
  c: string;
}

/** Keys in Hyperliquid's order: the action's hash depends on it. */
export interface OrderAction {
  type: "order";
  orders: OrderWire[];
  grouping: "na";
  builder?: { b: string; f: number };
}

export interface CancelAction {
  type: "cancel";
  cancels: { a: number; o: number }[];
}

export type Action = OrderAction | CancelAction;

/**
 * A price as Hyperliquid's wire writes it, or null when it is off the outcome grid: above 0 and
 * below 1, with at most five decimals. Never rounded, so the limit signed is the limit asked for.
 */
export function priceWire(price: number): string | null {
  if (!Number.isFinite(price) || price <= 0 || price >= 1) return null;
  const text = price.toFixed(8).replace(/0+$/, "");
  if (Number(text) !== price) return null;
  const decimals = text.split(".")[1]?.length ?? 0;
  return decimals >= 1 && decimals <= PRICE_DECIMALS ? text : null;
}

/** A new client order id: 16 random bytes, as 0x and 32 hex digits. */
export function newCloid(): string {
  return `0x${bytesToHex(crypto.getRandomValues(new Uint8Array(16)))}`;
}

export function orderAction(o: {
  outcome: number;
  side: Side;
  isBuy: boolean;
  price: string;
  shares: number;
  tif: Tif;
  cloid: string;
  builder: boolean;
}): OrderAction {
  const action: OrderAction = {
    type: "order",
    orders: [
      {
        a: sideAsset(o.outcome, o.side),
        b: o.isBuy,
        p: o.price,
        s: String(o.shares),
        r: false,
        t: { limit: { tif: o.tif } },
        c: o.cloid,
      },
    ],
    grouping: "na",
  };
  if (o.builder) action.builder = { b: BUILDER, f: BUILDER_FEE };
  return action;
}

export function cancelAction(cancels: { outcome: number; side: Side; oid: number }[]): CancelAction {
  return { type: "cancel", cancels: cancels.map((c) => ({ a: sideAsset(c.outcome, c.side), o: c.oid })) };
}

/**
 * The hash an API wallet signs for an action: keccak256 of its MessagePack, the nonce as 8 bytes,
 * 0 for no vault, then 0 and the deadline as 8 bytes.
 */
export function actionHash(action: Action, nonce: number, expiresAfter: number): Uint8Array {
  return keccak_256(
    concatBytes(
      encode(action),
      numberToBytesBE(BigInt(nonce), 8),
      Uint8Array.of(0, 0),
      numberToBytesBE(BigInt(expiresAfter), 8),
    ),
  );
}

const text = (s: string) => keccak_256(utf8ToBytes(s));
const word = (n: number | bigint) => numberToBytesBE(BigInt(n), 32);

/** EIP-712 domain of every L1 action: name Exchange, version 1, chain 1337, the zero address. */
const L1_DOMAIN = keccak_256(
  concatBytes(
    text("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
    text("Exchange"),
    text("1"),
    word(1337),
    word(0),
  ),
);
const AGENT_TYPE = text("Agent(string source,bytes32 connectionId)");

/** The 32 bytes signed for an action on mainnet: the typed data Agent {source "a", connectionId}. */
export function actionDigest(action: Action, nonce: number, expiresAfter: number): Uint8Array {
  const agent = keccak_256(concatBytes(AGENT_TYPE, text("a"), actionHash(action, nonce, expiresAfter)));
  return keccak_256(concatBytes(Uint8Array.of(0x19, 0x01), L1_DOMAIN, agent));
}

export interface SignedAction {
  action: Action;
  nonce: number;
  signature: { r: string; s: string; v: number };
  expiresAfter: number;
}

export function signAction(
  signer: Signer,
  action: Action,
  nonce: number,
  expiresAfter: number,
): SignedAction {
  const sig = signer.sign(actionDigest(action, nonce, expiresAfter));
  const bytes = hexToBytes(sig.slice(2));
  return {
    action,
    nonce,
    signature: {
      r: `0x${bytesToHex(bytes.subarray(0, 32))}`,
      s: `0x${bytesToHex(bytes.subarray(32, 64))}`,
      v: bytes[64]!,
    },
    expiresAfter,
  };
}

/** Nonces in milliseconds, each above the last this process handed out. */
export class Nonces {
  private last = 0;

  next(now: number): number {
    this.last = Math.max(Math.floor(now), this.last + 1);
    return this.last;
  }
}

/**
 * Something Hyperliquid's API did not answer as asked. `landed` says whether a post may still have
 * reached Hyperliquid: no answer came, or the server failed after taking it.
 */
export class HlFailure extends Error {
  constructor(
    message: string,
    readonly landed = false,
  ) {
    super(message);
  }
}

/** The most of one answer read: outcomeMeta, the largest, is about 100 KB. */
const MAX_BYTES = 8_000_000;

export interface HlClientOptions {
  url?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  userAgent: string;
}

export class HlClient {
  private readonly url: string;
  private readonly fetch: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly opts: HlClientOptions) {
    this.url = (opts.url ?? HL_API).replace(/\/+$/, "");
    this.fetch = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
  }

  /** One /info read; throws an HlFailure that says what failed. */
  info(body: Record<string, unknown>, signal?: AbortSignal, timeoutMs = this.timeoutMs): Promise<unknown> {
    return this.post("info", body, signal, timeoutMs);
  }

  /**
   * Posts a signed action, with no way to call it off: once it may have reached Hyperliquid, only
   * Hyperliquid's answer says whether it went through. Resolves to the parsed answer, or throws an
   * HlFailure with `landed` set when the action may have gone through without one.
   */
  exchange(signed: SignedAction, timeoutMs = this.timeoutMs): Promise<unknown> {
    return this.post("exchange", { ...signed, vaultAddress: null }, undefined, timeoutMs);
  }

  private async post(
    path: string,
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<unknown> {
    const write = path === "exchange";
    const timer = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await this.fetch(`${this.url}/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": this.opts.userAgent },
        body: JSON.stringify(body),
        redirect: "manual",
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const why = timer.aborted
        ? `did not answer within ${timeoutMs / 1000} seconds`
        : `could not be reached (${causeOf(error)})`;
      throw new HlFailure(`Hyperliquid's API ${why}.`, write);
    }
    if (res.status >= 300) {
      // 429 and the other 4xx are refusals, often with Hyperliquid's reason as plain text; a 5xx may
      // come after the action was taken.
      const said = res.status < 500 ? await bounded(res, 2_000).catch(() => "") : "";
      if (res.status >= 500) await res.body?.cancel();
      const why =
        res.status === 429
          ? "is limiting requests from this computer. Try again in a minute."
          : `replied HTTP ${res.status}${said.trim() ? `: ${JSON.stringify(hlWords(said))}` : ""}.`;
      throw new HlFailure(`Hyperliquid's API ${why}`, write && res.status >= 500);
    }
    let raw: string;
    try {
      raw = await bounded(res);
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new HlFailure(`Hyperliquid's answer could not be read (${causeOf(error)}).`, write);
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new HlFailure(
        `Hyperliquid's API sent an answer that is not JSON${raw.trim() ? `: ${JSON.stringify(hlWords(raw))}` : ""}.`,
        write,
      );
    }
  }
}

function causeOf(error: unknown): string {
  const code = (error as { cause?: { code?: unknown } })?.cause?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.message : String(error);
}

async function bounded(res: Response, max = MAX_BYTES): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > max) throw new Error(`over ${max.toLocaleString("en-US")} bytes`);
    chunks.push(chunk);
  }
  return new TextDecoder().decode(concatBytes(...chunks));
}

/** Hyperliquid refusals the bridge rewords, matched on Hyperliquid's own text. */
const REFUSALS: [RegExp, string][] = [
  [
    /^User or API Wallet 0x[0-9a-f]{40} does not exist|^Must deposit before performing actions/i,
    `Hyperliquid doesn't know this computer's API wallet, or it has expired or been removed. Run \`npx @hyperodds/mcp trading status\` in a terminal to see what to do.`,
  ],
  [
    /post only order would have immediately matched/i,
    "The limit would trade at once, and a post-only order never takes. Move the limit, or place it good till cancelled.",
  ],
  [
    /could not immediately match/i,
    "Nothing on the book matched the limit, so nothing filled and nothing is left open.",
  ],
  [
    /insufficient (spot )?balance/i,
    "The account's spot balance doesn't cover this order. Buys spend spot USDC, not perps margin; a sell needs the shares.",
  ],
  [/minimum value/i, "The order is under Hyperliquid's $1 minimum, counted at the cheaper side's price."],
  [/tick size|invalid price/i, "The price is off Hyperliquid's price grid for this market."],
  [
    /expired/i,
    "Hyperliquid refused the order as expired. Check that this computer's clock sets itself automatically.",
  ],
  [
    /builder fee has not been approved/i,
    "Hyperliquid refused the builder fee on this sell. Nothing was placed. Try again: the bridge checks the approval again on every sell.",
  ],
  [
    /too many (cumulative )?requests/i,
    "Hyperliquid is limiting this account's requests. Try again in a minute.",
  ],
];

/** Hyperliquid's own words on one line, without asset ids, at most 200 characters. */
export function hlWords(raw: string): string {
  const line = raw
    .replace(/\s*asset=\d+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** A refusal of an order or cancel in a sentence, or in Hyperliquid's own words when the bridge doesn't know it. */
export function refusalText(raw: string): string {
  for (const [re, plain] of REFUSALS) if (re.test(raw)) return plain;
  return `Hyperliquid refused it: ${JSON.stringify(hlWords(raw))}.`;
}

export const isAgentGone = (raw: string) => REFUSALS[0]![0].test(raw);
