import {
  bestNetQuote,
  type Chooser,
  createTotalis,
  type EntryQuote,
  netPayout,
  type Totalis,
  unwrap,
} from "@totalis/hip4-client";
import { signAdmissionConsent } from "@totalis/hip4-client/partner";
import { signInWithWallet, signOutWallet } from "@totalis/hip4-client/wallet-session";
import type { Hex } from "viem";
import { type PrivateKeyAccount, privateKeyToAccount } from "viem/accounts";
import type { Fees, Leg, Opened, Venue } from "./kit.js";
import { mcpUrl, plain } from "./mcp.js";

/** Hyperodds' registered partner origin: Totalis binds a wallet session to it. */
export const ORIGIN = "https://usehyperodds.com";
const PRODUCTION_API = "https://hip4-api.totalis.trade";
const HYPEREVM = 999;
/** Pages of 200 positions read for one day's combos before the kit gives up counting. */
const MAX_PAGES = 10;

/** The public half of Hyperodds' Totalis partner settings, as its API serves them to the console. */
export interface Partner {
  browserKey: string;
  builderCode: string | null;
  slug: string;
  chainId: number;
}

/** Totalis' hosts: production unless TOTALIS_API_URL and TOTALIS_STREAM_URL name a local stack. */
export function totalisHosts(env: NodeJS.ProcessEnv = process.env) {
  const api = env.TOTALIS_API_URL || undefined;
  const stream = env.TOTALIS_STREAM_URL || undefined;
  for (const [name, url] of [
    ["TOTALIS_API_URL", api],
    ["TOTALIS_STREAM_URL", stream],
  ] as const)
    if (url !== undefined && !URL.canParse(url))
      throw new Error(`${name} is not a URL. Leave it unset for Totalis' own.`);
  return { baseUrl: api === PRODUCTION_API ? undefined : api, streamBaseUrl: stream };
}

/** Reads the wallet key once, and removes it from the environment so nothing later can print or pass it on. */
export function readKey(env: NodeJS.ProcessEnv): PrivateKeyAccount {
  const key = (env.TOTALIS_WALLET_KEY ?? "").trim();
  delete env.TOTALIS_WALLET_KEY;
  if (!key)
    throw new Error(
      "--submit needs TOTALIS_WALLET_KEY, the private key of a wallet kept for this kit. Nothing was sent to Totalis.",
    );
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(key))
    throw new Error(
      "TOTALIS_WALLET_KEY is not a private key: 64 hex digits, with or without 0x. Nothing was sent to Totalis.",
    );
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as Hex);
}

/** Hyperodds' API, beside its MCP server. */
export const hyperoddsApi = () => new URL(mcpUrl()).origin;

async function trpc(path: string, init?: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${hyperoddsApi()}/trpc/${path}`, {
      ...init,
      headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}) },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(`Could not reach Hyperodds' API at ${hyperoddsApi()}: ${(error as Error).message}`);
  }
  const body = (await res.json().catch(() => null)) as {
    result?: { data?: unknown };
    error?: { message?: string };
  } | null;
  if (res.ok && body?.result) return body.result.data;
  throw new Error(plain(body?.error?.message ?? `Hyperodds' API answered HTTP ${res.status}.`));
}

export async function readPartner(env: NodeJS.ProcessEnv = process.env): Promise<Partner> {
  const config = (await trpc("totalis.config")) as { combos?: Partial<Partner> | null } | null;
  const combos = config?.combos;
  if (!combos) throw new Error("Combos aren't open on Hyperodds right now. Nothing was sent to Totalis.");
  const { browserKey, builderCode, slug, chainId } = combos;
  if (typeof browserKey !== "string" || !browserKey.startsWith("tpb_v1_"))
    throw new Error("Hyperodds' API gave no Totalis browser key. Nothing was sent to Totalis.");
  if (typeof slug !== "string" || !/^[a-z0-9-]{1,64}$/.test(slug))
    throw new Error("Hyperodds' API gave no partner name. Nothing was sent to Totalis.");
  if (typeof chainId !== "number" || (chainId !== HYPEREVM && !env.TOTALIS_API_URL))
    throw new Error(
      `Hyperodds' API named chain ${chainId}, not HyperEVM (${HYPEREVM}). Nothing was sent to Totalis.`,
    );
  return { browserKey, builderCode: typeof builderCode === "string" ? builderCode : null, slug, chainId };
}

/** Hyperodds checks the consent and admits the wallet with its partner key, which never leaves its server. */
async function admit(wallet: string, consent: { expires_at: string; signature: string }) {
  const answer = (await trpc("totalis.admit", {
    method: "POST",
    body: JSON.stringify({
      wallet,
      consent: { expiresAt: consent.expires_at, signature: consent.signature },
    }),
  }).catch((error: Error) => {
    throw new Error(`Hyperodds couldn't sign this wallet up at Totalis: ${error.message}`);
  })) as { state?: string };
  return answer?.state === "other-app" ? "other-app" : "admitted";
}

/** Quotes on the fees the kit showed, the highest payout after fees first. */
export function feeChecked(fees: Pick<Fees, "entryBps" | "profitBps">): Chooser<EntryQuote> {
  const best = bestNetQuote<EntryQuote>();
  return (quotes) =>
    best(
      quotes.filter(
        (q) => q.signing.entry.taker_fee_bps === fees.entryBps && q.signing.entry.fee_bps === fees.profitBps,
      ),
    );
}

export const rfqLegs = (legs: readonly Leg[]) =>
  [...legs]
    .sort((a, b) => a.outcome - b.outcome)
    .map((leg) => ({ outcome_id: String(leg.outcome), side: leg.side ? ("NO" as const) : ("YES" as const) }));

const isApi = (
  error: unknown,
  code?: string,
): error is { code: string; fieldViolations?: { field: string }[] } =>
  (error as { name?: string })?.name === "ApiError" &&
  (code === undefined || (error as { code?: string }).code === code);

/** Totalis through its own SDK, signed with the wallet's key on this machine. */
export function sdkVenue(
  account: PrivateKeyAccount,
  partner: Partner,
  env: NodeJS.ProcessEnv = process.env,
): Venue {
  const hosts = totalisHosts(env);
  const base = hosts.baseUrl === undefined ? {} : { baseUrl: hosts.baseUrl };
  let session: string | null = null;
  let totalis: Totalis | null = null;

  const enter = async () => {
    const s = await signInWithWallet({
      environment: "production",
      signer: account,
      origin: ORIGIN,
      partnerKey: partner.browserKey,
      ...base,
    });
    session = s.access_token;
    totalis = createTotalis({
      environment: "production",
      accessToken: s.access_token,
      signer: account,
      partnerKey: partner.browserKey,
      headers: { Origin: ORIGIN },
      ...base,
      ...(hosts.streamBaseUrl === undefined ? {} : { streamBaseUrl: hosts.streamBaseUrl }),
    });
  };
  const client = () => {
    if (!totalis) throw new Error("Not signed in to Totalis.");
    return totalis;
  };

  return {
    wallet: account.address.toLowerCase(),
    async signIn() {
      try {
        await enter();
        return "signed-in";
      } catch (error) {
        if (!isApi(error, "ACCESS_REQUIRED")) throw explain(error);
      }
      try {
        const { consent } = await signAdmissionConsent({
          signer: account,
          partner: partner.slug,
          environment: "production",
          chainId: String(partner.chainId),
        });
        const admitted = await admit(account.address.toLowerCase(), consent);
        await enter();
        return admitted === "other-app" ? "signed-up-elsewhere" : "signed-up";
      } catch (error) {
        throw explain(error);
      }
    },
    async openedSince(since) {
      const out: { id: string; stake: bigint; createdAt: number }[] = [];
      let cursor: string | undefined;
      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          const r = unwrap(
            await client().client.GET("/v1/me/positions", {
              params: { query: { limit: 200, ...(cursor ? { cursor } : {}) } },
            }),
          );
          if (r.context.freshness !== "CURRENT")
            throw new Error(
              "Totalis can't give a current count of today's combos right now. Try again in a minute. Nothing was asked for.",
            );
          for (const p of r.items) {
            const createdAt = Date.parse(p.created_at);
            // Newest first: the first one older than the day ends the count.
            if (!(createdAt >= since)) return out;
            if (p.acquisition_cost === null || !/^\d+$/.test(p.acquisition_cost))
              throw new Error(
                "Totalis didn't give the stake of one of today's combos. Try again in a minute. Nothing was asked for.",
              );
            out.push({ id: p.position_id, stake: BigInt(p.acquisition_cost), createdAt });
          }
          if (!r.has_more || !r.next_cursor) return out;
          cursor = r.next_cursor;
        }
      } catch (error) {
        throw explain(error);
      }
      throw new Error(
        `This account opened more than ${MAX_PAGES * 200} combos today. Nothing was asked for.`,
      );
    },
    async cash() {
      try {
        const c = await client().spendableCash();
        return { vault: c.vault, wallet: c.wallet };
      } catch (error) {
        throw explain(error);
      }
    },
    async open(request) {
      const run = (builderCode: string | null) =>
        client().openPosition({
          legs: rfqLegs(request.legs),
          stake: request.stake,
          minNetPayout: request.minNetPayout,
          choose: feeChecked(request.fees),
          quoteTimeoutMs: request.quoteTimeoutMs,
          // A permit, when one is needed, approves this stake and no more.
          approvalValue: request.stake,
          ...(builderCode ? { builderCode } : {}),
          onSigned: (record) => request.onSigned(record.quoteId, record.refused !== undefined),
        });
      let result: Awaited<ReturnType<typeof run>>;
      try {
        try {
          result = await run(partner.builderCode);
        } catch (error) {
          // Refused when the RFQ is created, before anything is signed: ask again without the code.
          const builder =
            isApi(error, "INVALID_REQUEST") &&
            error.fieldViolations?.some((f) => f.field === "/builder_code");
          if (!builder || !partner.builderCode) throw error;
          result = await run(null);
        }
      } catch (error) {
        throw explain(error, request.quoteTimeoutMs);
      }
      return {
        status: result.status,
        positionId: result.positionId,
        operationId: result.operationId ?? null,
        payout: BigInt(result.entry.payout),
        netPayout: netPayout(result.entry),
      } satisfies Opened;
    },
    async settle(operationId, timeoutMs) {
      try {
        const op = await client().waitForOperation(operationId, AbortSignal.timeout(timeoutMs));
        return { status: op.status, reason: op.reason ?? null };
      } catch (error) {
        if ((error as Error)?.name === "TimeoutError" || (error as Error)?.name === "AbortError")
          return { status: "PENDING", reason: null };
        throw explain(error);
      }
    },
    async close() {
      const token = session;
      session = null;
      totalis?.close();
      totalis = null;
      if (token)
        await signOutWallet({
          environment: "production",
          accessToken: token,
          origin: ORIGIN,
          partnerKey: partner.browserKey,
          ...base,
        }).catch(() => undefined);
    },
  };
}

/** Any failure from the SDK, the key or the network, as a sentence that says what happened to the money. */
export function explain(error: unknown, quoteTimeoutMs?: number): Error {
  const e = error as { name?: string; message?: string; code?: string; status?: number };
  const detail = plain(String(e?.message ?? error)).slice(0, 240);
  if (e?.name === "ApiError") {
    const said = (text: string) => new Error(`${text} (Totalis: ${e.code}: ${detail})`);
    if (e.code === "ACCESS_REQUIRED")
      return said("Totalis has no account for this wallet, and the sign-up didn't take.");
    if (e.code === "UNAUTHENTICATED") return said("Totalis ended the session. Run the command again.");
    if (e.code === "WALLET_CONTRACT_UNSUPPORTED")
      return said("Totalis takes a plain wallet key, not a smart account.");
    if (e.code === "RATE_LIMITED" || e.code === "EXECUTION_BACKLOG_FULL")
      return said("Totalis is busy. Wait a minute and run it again. Nothing traded.");
    if (e.code === "INSUFFICIENT_WALLET_BALANCE")
      return said("The wallet doesn't hold enough USDC on HyperEVM. Nothing traded.");
    if (e.code === "QUOTE_REPLACED" || e.code === "QUOTE_EXPIRED")
      return said(
        "The quote changed just as it was taken, and no other quote at or above the floor came in time. Nothing traded.",
      );
    if (e.code === "INVALID_REQUEST") return said("Totalis refused the request. Nothing traded.");
    return said("Totalis refused.");
  }
  if (e?.name === "TimeoutError" && quoteTimeoutMs !== undefined)
    return new Error(
      `No maker quoted at or above the floor within ${quoteTimeoutMs / 1000} seconds. The request was cancelled and nothing traded.`,
    );
  if (e?.name === "EntryError")
    return new Error(
      e.code === "INSUFFICIENT_FUNDS"
        ? "The account's cash fell short of the stake when the quote came. Nothing traded."
        : `Totalis couldn't read the account's cash (${detail}). Nothing traded.`,
    );
  if (e?.name === "WalletApprovalError")
    return new Error(`The wallet's USDC approval didn't go through (${detail}). Nothing traded.`);
  if (e?.name === "NetworkError" || e?.name === "TypeError")
    return new Error(`Totalis couldn't be reached (${detail}). Check Portfolio before trying again.`);
  return error instanceof Error ? new Error(plain(error.message)) : new Error(detail);
}
