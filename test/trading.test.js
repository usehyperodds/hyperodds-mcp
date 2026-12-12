import assert from "node:assert/strict";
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
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { after, describe, test } from "node:test";
import { hexToBytes } from "@noble/hashes/utils.js";
import { Bridge } from "../dist/bridge.js";
import {
  actionHash,
  BUILDER,
  bookCoin,
  HlFailure,
  orderAction,
  parseCoin,
  priceWire,
  refusalText,
  signAction,
} from "../dist/hyperliquid.js";
import { signer } from "../dist/key.js";
import { encode } from "../dist/msgpack.js";
import { trading } from "../dist/setup.js";
import { Trader } from "../dist/trader.js";
import { readTrading, Spend, writeTrading } from "../dist/trading.js";

const vector = JSON.parse(readFileSync(new URL("./hl-vector.json", import.meta.url), "utf8"));
const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A private folder for one test's trading.json. */
function folder() {
  const root = mkdtempSync(join(tmpdir(), "hyperodds-trading-"));
  roots.push(root);
  chmodSync(root, 0o700);
  return join(root, "hyperodds");
}

const KEY = hexToBytes(`${"2b".repeat(31)}3c`);
const WALLET = signer(KEY).address;
const ACCOUNT = "0x1234567890abcdef1234567890abcdef12345678";
const NOW = Date.UTC(2026, 11, 12, 21, 0, 0);

function setUp(overrides = {}) {
  const file = join(folder(), "trading.json");
  writeTrading(file, {
    key: KEY,
    maxOrderUsd: 25,
    maxDayUsd: 100,
    confirmEach: true,
    now: new Date(NOW),
    ...overrides,
  });
  return file;
}

const RESTING = { status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: 77 } }] } } };

/** Hyperliquid as the tools read it, with every call recorded. */
function fakeHl(o = {}) {
  const calls = { info: [], exchange: [] };
  return {
    calls,
    async info(body) {
      calls.info.push(body);
      switch (body.type) {
        case "userRole":
          return o.role ?? { role: "agent", data: { user: ACCOUNT } };
        case "extraAgents":
          return o.agents ?? [{ name: "hyperodds-mcp", address: WALLET, validUntil: NOW + 86_400_000 }];
        case "maxBuilderFee":
          return o.fee ?? 0;
        case "l2Book":
          return o.book === undefined
            ? {
                coin: body.coin,
                levels: [[{ px: "0.4", sz: "100", n: 1 }], [{ px: "0.42", sz: "100", n: 1 }]],
              }
            : o.book;
        case "frontendOpenOrders":
          return o.open ?? [];
        case "orderStatus":
          return o.status ?? { status: "unknownOid" };
        case "spotClearinghouseState":
          return o.spot ?? { balances: [] };
        case "allMids":
          return o.mids ?? {};
        case "outcomeMeta":
          return (
            o.meta ?? {
              outcomes: [
                {
                  outcome: 5,
                  description: "",
                  sideSpecs: [{ name: "template:Yes" }, { name: "template:No" }],
                },
              ],
            }
          );
        default:
          throw new Error(`unexpected info ${body.type}`);
      }
    },
    async exchange(signed, timeoutMs) {
      calls.exchange.push(signed);
      calls.timeouts = [...(calls.timeouts ?? []), timeoutMs];
      if (typeof o.exchange === "function") return o.exchange(signed);
      return o.exchange ?? RESTING;
    },
  };
}

const FAIR = {
  title: "BTC above 100k at noon",
  sides: ["Yes", "No"],
  fair: { p: 0.45 },
  url: "https://site.test/m/5",
};

function trader(file, hl, o = {}) {
  const asked = [];
  const logs = [];
  const t = new Trader({
    hl,
    file,
    readTool: async (name, args) => {
      assert.equal(name, "odds_fair");
      return o.fair ?? { ...FAIR, outcome: args.outcome };
    },
    canConfirm: () => o.canConfirm ?? true,
    confirm: async (message) => {
      asked.push(message);
      if (o.onConfirm) o.onConfirm();
      return o.decision ?? "accepted";
    },
    left: () => o.left ?? 50_000,
    closed: () => o.closed ?? false,
    now: () => NOW,
    log: (l) => logs.push(l),
    siteUrl: "https://site.test/",
  });
  const call = (name, args, signal = new AbortController().signal) =>
    t.call(name, args, { signal, deadline: 55_000 });
  return { t, call, asked, logs };
}

const BUY = { outcome: 5, side: 0, action: "buy", shares: 50, price: 0.42 };

describe("Hyperliquid signing", () => {
  test("MessagePack, action hashes and signatures match an independent SDK's", () => {
    const wallet = signer(hexToBytes(vector.key.slice(2)));
    assert.equal(wallet.address, vector.address);
    for (const c of vector.cases) {
      assert.equal(Buffer.from(encode(c.action)).toString("hex"), c.msgpack);
      assert.equal(
        `0x${Buffer.from(actionHash(c.action, vector.nonce, vector.expiresAfter)).toString("hex")}`,
        c.hash,
      );
      const { signature } = signAction(wallet, c.action, vector.nonce, vector.expiresAfter);
      assert.equal(BigInt(signature.r), BigInt(c.signature.r));
      assert.equal(BigInt(signature.s), BigInt(c.signature.s));
      assert.equal(signature.v, c.signature.v);
    }
  });

  test("the order builder writes the wire form, the builder only when asked", () => {
    const o = {
      outcome: 53892,
      side: 0,
      isBuy: true,
      price: "0.11",
      shares: 10,
      tif: "Gtc",
      cloid: "0x0123456789abcdef0123456789abcdef",
    };
    assert.deepEqual(orderAction({ ...o, builder: false }), vector.cases[0].action);
    assert.deepEqual(orderAction({ ...o, builder: true }).builder, { b: BUILDER, f: 100 });
  });

  test("prices go on the grid unrounded, or not at all", () => {
    assert.equal(priceWire(0.42), "0.42");
    assert.equal(priceWire(0.00001), "0.00001");
    assert.equal(priceWire(0.99999), "0.99999");
    for (const bad of [0, 1, -0.1, 0.123456, 1.5, Number.NaN, 0.1 + 0.2])
      assert.equal(priceWire(bad), null, String(bad));
  });

  test("coins name an outcome's side", () => {
    assert.equal(bookCoin(53892, 1), "#538921");
    assert.deepEqual(parseCoin("+538921"), { outcome: 53892, side: 1 });
    assert.equal(parseCoin("#538922"), null);
    assert.equal(parseCoin("USDC"), null);
  });

  test("Hyperliquid's refusals read plainly, unknown ones in its words", () => {
    assert.match(refusalText(`User or API Wallet ${WALLET} does not exist.`), /trading status/);
    assert.match(refusalText("Insufficient spot balance asset=100000050"), /spot USDC/);
    assert.equal(refusalText("Something new asset=100000050"), 'Hyperliquid refused it: "Something new".');
  });
});

describe("trading settings", () => {
  test("are private to this user and read back whole", () => {
    const file = setUp();
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
    const s = readTrading(file);
    assert.equal(s.wallet.address, WALLET);
    assert.equal(s.maxOrderUsd, 25);
    assert.equal(s.maxDayUsd, 100);
    assert.equal(s.confirmEach, true);
  });

  test("others able to read them stop trading", { skip: process.platform === "win32" }, () => {
    const file = setUp();
    chmodSync(file, 0o644);
    assert.throws(() => readTrading(file), /Other users of this computer could read or change/);
  });

  test("settings the bridge can't use are refused without telling the agent how to change them", {
    skip: process.platform === "win32",
  }, async () => {
    const file = setUp();
    chmodSync(file, 0o644);
    const hl = fakeHl();
    const { call, logs } = trader(file, hl);
    const answer = await call("hl_order", BUY);
    assert.match(
      answer.text,
      /^Nothing was sent: the trading settings on this computer can't be used as they are.*Only the person can fix them/,
    );
    assert.doesNotMatch(answer.text, /chmod|trading on|trading off/);
    // The terminal fix goes to the log, where the person sees it.
    assert.match(logs.join("\n"), /chmod 600/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("a limit under Hyperliquid's $1 minimum order isn't one the bridge uses", () => {
    const file = setUp();
    const data = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...data, maxOrderUsd: 0.5 }), { mode: 0o600 });
    assert.throws(() => readTrading(file), /limits the bridge can't use/);
  });

  test("an edited key, limits or an old acceptance stop trading", () => {
    const file = setUp();
    const data = JSON.parse(readFileSync(file, "utf8"));
    const write = (d) => writeFileSync(file, JSON.stringify(d), { mode: 0o600 });
    write({ ...data, apiWallet: ACCOUNT });
    assert.throws(() => readTrading(file), /names an API wallet other than its key's/);
    write({ ...data, maxOrderUsd: 500 });
    assert.throws(() => readTrading(file), /limits the bridge can't use/);
    write({ ...data, risksVersion: 0 });
    assert.throws(() => readTrading(file), /risks of trading .* have changed/);
  });

  test("today's spend is shared through a file and stops at the daily limit", async () => {
    const file = setUp();
    const a = new Spend(file);
    const b = new Spend(file);
    assert.deepEqual(await a.reserve(60, 100, NOW), { day: "2026-12-12" });
    assert.deepEqual(await b.reserve(50, 100, NOW), { spent: 60 });
    assert.deepEqual(await b.reserve(40, 100, NOW), { day: "2026-12-12" });
    await a.release(40, "2026-12-12");
    assert.equal(b.today(NOW), 60);
    // Costs count to the 0.00001 they can have, so a limit isn't passed by rounding.
    assert.deepEqual(await a.reserve(40.00001, 100, NOW), { spent: 60 });
    // A new UTC day starts again from nothing, and a refund reaches back to the day it was counted.
    const tomorrow = NOW + 86_400_000;
    assert.equal(a.today(tomorrow), 0);
    assert.deepEqual(await a.reserve(10, 100, tomorrow), { day: "2026-12-13" });
    await a.release(60, "2026-12-12");
    assert.equal(a.today(NOW), 0);
    assert.equal(a.today(tomorrow), 10);
  });

  test("a spend file the bridge can't read refuses buys instead of counting from nothing", async () => {
    const file = setUp();
    const spend = join(dirname(file), "trading-spend.json");
    for (const bad of ["[1]", '{"2026-12-12":"60"}', "{"]) {
      writeFileSync(spend, bad, { mode: 0o600 });
      assert.throws(() => new Spend(file).today(NOW), /can't tell what buys have cost today/);
      const hl = fakeHl();
      const answer = await trader(file, hl).call("hl_order", BUY);
      assert.match(answer.text, /^Nothing was sent\. .*trading-spend\.json/);
      assert.equal(hl.calls.exchange.length, 0);
    }
  });
});

describe("hl_order", () => {
  test("is refused while trading is off, and only hl_account is listed", async () => {
    const file = join(folder(), "trading.json");
    const hl = fakeHl();
    const { t, call } = trader(file, hl);
    assert.deepEqual(
      t.tools().map((x) => x.name),
      ["hl_account"],
    );
    const answer = await call("hl_order", BUY);
    assert.equal(answer.isError, true);
    assert.match(answer.text, /trading is off on this computer.*trading on/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("signs a confirmed buy with this computer's API wallet and counts its cost", async () => {
    const file = setUp();
    const hl = fakeHl();
    const { t, call, asked } = trader(file, hl);
    assert.deepEqual(
      t.tools().map((x) => x.name),
      ["hl_account", "hl_order", "hl_cancel"],
    );
    const answer = await call("hl_order", BUY);
    assert.equal(answer.isError, undefined, answer.text);
    assert.equal(answer.data.status, "resting");
    assert.equal(answer.data.oid, 77);
    assert.equal(answer.data.account, ACCOUNT);
    assert.equal(asked.length, 1);
    assert.match(asked[0], new RegExp(`for account ${ACCOUNT}`));
    assert.match(asked[0], /\nBuy 50 shares of side 0, "Yes", at up to \$0.42 each, good till cancelled\.\n/);
    assert.match(asked[0], /\nMarket: "BTC above 100k at noon", outcome 5\.\n/);
    assert.match(asked[0], /Most it can cost: \$21.00/);
    assert.match(asked[0], /fair line for "Yes": 0.4500/);
    const [sent] = hl.calls.exchange;
    const [order] = sent.action.orders;
    assert.deepEqual(
      { a: order.a, b: order.b, p: order.p, s: order.s, tif: order.t.limit.tif },
      { a: 100_000_050, b: true, p: "0.42", s: "50", tif: "Gtc" },
    );
    assert.equal(sent.action.builder, undefined);
    assert.equal(sent.expiresAfter, sent.nonce + 60_000);
    // Deterministic: the same key over the same action gives the same signature.
    assert.deepEqual(
      sent.signature,
      signAction(signer(KEY), sent.action, sent.nonce, sent.expiresAfter).signature,
    );
    assert.equal(new Spend(file).today(NOW), 21);
  });

  test("a sell carries Hyperodds' builder fee only once the account approved it", async () => {
    const sell = { ...BUY, action: "sell" };
    for (const [fee, carried] of [
      [0, false],
      [100, true],
    ]) {
      const hl = fakeHl({ fee });
      await trader(setUp(), hl).call("hl_order", sell);
      assert.equal(hl.calls.exchange[0].action.builder !== undefined, carried, `fee ${fee}`);
    }
  });

  test("buys over the per-order or daily limit are refused before anything is asked", async () => {
    const file = setUp();
    const hl = fakeHl();
    const { call, asked } = trader(file, hl);
    let answer = await call("hl_order", { ...BUY, shares: 100 });
    assert.match(answer.text, /could cost \$42.00, above the person's limit of \$25.00 a buy/);
    // A refusal tells the agent the limits are the person's, never how to change them.
    assert.doesNotMatch(answer.text, /trading on/);
    await new Spend(file).reserve(90, 100, NOW);
    answer = await call("hl_order", BUY);
    assert.match(answer.text, /already come to \$90.00 of the person's \$100.00 daily limit/);
    assert.equal(asked.length, 0);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("a sell isn't held to the limits", async () => {
    const hl = fakeHl();
    const answer = await trader(setUp(), hl).call("hl_order", { ...BUY, action: "sell", shares: 1000 });
    assert.equal(answer.data.status, "resting");
  });

  test("nothing is sent without the person's yes", async () => {
    for (const decision of ["declined", "unanswered", "closed"]) {
      const hl = fakeHl();
      const answer = await trader(setUp(), hl, { decision }).call("hl_order", BUY);
      assert.match(answer.text, /^Nothing was sent/);
      assert.equal(hl.calls.exchange.length, 0);
    }
  });

  test("a person who chose no confirmations isn't asked, even by an app that can ask", async () => {
    const hl = fakeHl();
    const { call, asked } = trader(setUp({ confirmEach: false }), hl);
    assert.equal((await call("hl_order", BUY)).data.status, "resting");
    assert.equal(asked.length, 0);
  });

  test("an app that can't ask places orders only when the person chose that", async () => {
    let hl = fakeHl();
    const refused = await trader(setUp(), hl, { canConfirm: false }).call("hl_order", BUY);
    assert.match(refused.text, /chose to confirm every order, and this app can't show a confirmation/);
    assert.doesNotMatch(refused.text, /trading on/);
    assert.equal(hl.calls.exchange.length, 0);
    hl = fakeHl();
    const placed = await trader(setUp({ confirmEach: false }), hl, { canConfirm: false }).call(
      "hl_order",
      BUY,
    );
    assert.equal(placed.data.status, "resting");
    // A buy over the limit says so, whatever the app can show.
    const over = await trader(setUp(), fakeHl(), { canConfirm: false }).call("hl_order", {
      ...BUY,
      shares: 100,
    });
    assert.match(over.text, /above the person's limit/);
  });

  test("trading turned off while the person decides stops the order", async () => {
    const file = setUp();
    const hl = fakeHl();
    const answer = await trader(file, hl, { onConfirm: () => rmSync(file) }).call("hl_order", BUY);
    assert.match(answer.text, /trading is off/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("the confirmation shows Hyperliquid's side names, clean, and refuses when Hyperodds disagrees", async () => {
    const meta = (sideSpecs, description = "") => ({ outcomes: [{ outcome: 5, description, sideSpecs }] });
    let hl = fakeHl({
      meta: meta(
        [{ name: "template:{shortNameA}" }, { name: "template:{shortNameB}" }],
        "shortNameA:WAS|shortNameB:HOU",
      ),
    });
    let run = trader(setUp(), hl, {
      fair: { ...FAIR, outcome: 5, title: "Commanders\u202e at Texans\nYes", sides: ["WAS", "HOU"] },
    });
    await run.call("hl_order", BUY);
    assert.match(run.asked[0], /of side 0, "WAS"/);
    assert.match(run.asked[0], /Market: "Commanders at Texans Yes", outcome 5/);
    hl = fakeHl();
    run = trader(setUp(), hl, { fair: { ...FAIR, outcome: 5, sides: ["No", "Yes"] } });
    let answer = await run.call("hl_order", BUY);
    assert.match(
      answer.text,
      /names the sides of outcome 5 \["Yes","No"\] and Hyperodds names them \["No","Yes"\]/,
    );
    assert.equal(hl.calls.exchange.length, 0);
    hl = fakeHl();
    answer = await trader(setUp(), hl, { fair: { ...FAIR, outcome: 6 } }).call("hl_order", BUY);
    assert.match(answer.text, /doesn't name a market with outcome 5/);
    hl = fakeHl({ meta: { outcomes: [] } });
    answer = await trader(setUp(), hl).call("hl_order", BUY);
    assert.match(answer.text, /Hyperliquid lists no outcome 5/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("a cancelled call still sees a signed order through and logs it", async () => {
    const file = setUp();
    const stop = new AbortController();
    const hl = fakeHl({
      exchange: () => {
        stop.abort();
        return RESTING;
      },
    });
    const { t, logs } = trader(file, hl);
    const answer = await t.call("hl_order", BUY, { signal: stop.signal, deadline: 55_000 });
    assert.equal(answer.data.status, "resting");
    assert.match(
      logs.at(-1),
      /^Order 0x[0-9a-f]{32} \(buy 50 of #50 at 0.42, Gtc, for 0x1234.*\): resting, order 77\.$/,
    );
    assert.equal(new Spend(file).today(NOW), 21);
  });

  test("an order cancelled or late before signing gives its place back", async () => {
    let file = setUp();
    const stop = new AbortController();
    let hl = fakeHl();
    const { t } = trader(file, hl, { onConfirm: () => stop.abort() });
    await assert.rejects(t.call("hl_order", BUY, { signal: stop.signal, deadline: 55_000 }));
    assert.equal(new Spend(file).today(NOW), 0);
    file = setUp();
    hl = fakeHl();
    const answer = await trader(file, hl, { left: 9_000 }).call("hl_order", BUY);
    assert.match(answer.text, /too little was left/);
    assert.equal(new Spend(file).today(NOW), 0);
    assert.equal(hl.calls.exchange.length, 0);
    hl = fakeHl();
    const closed = await trader(setUp(), hl, { closed: true }).call("hl_order", BUY);
    assert.match(closed.text, /app closed the connection/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("the send leaves time in the call for a lookup", async () => {
    const hl = fakeHl();
    await trader(setUp(), hl, { left: 12_000 }).call("hl_order", BUY);
    assert.deepEqual(hl.calls.timeouts, [8_000]);
  });

  test("an API wallet no account approved, or an expired one, sends nothing", async () => {
    let hl = fakeHl({ role: { role: "missing" } });
    let answer = await trader(setUp(), hl).call("hl_order", BUY);
    assert.match(
      answer.text,
      new RegExp(`doesn't list this computer's API wallet ${WALLET}.*app.hyperliquid.xyz/API`),
    );
    hl = fakeHl({ agents: [{ name: "x", address: WALLET, validUntil: NOW - 1 }] });
    answer = await trader(setUp(), hl).call("hl_order", BUY);
    assert.match(answer.text, /expired for account/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("arguments off Hyperliquid's grid or under its minimum are refused unrounded", async () => {
    const hl = fakeHl();
    const { call } = trader(setUp(), hl);
    assert.match((await call("hl_order", { ...BUY, price: 0.123456 })).text, /at most 5 decimals/);
    assert.match(
      (await call("hl_order", { ...BUY, shares: 2, price: 0.3 })).text,
      /under Hyperliquid's \$1 minimum.*at least 4 shares/,
    );
    assert.match(
      (await call("hl_order", { ...BUY, action: "sell", shares: 5, price: 0.9 })).text,
      /cheaper side's price, 0.1 here: 5 shares count as \$0.50\..*With 5 shares, the price has to be from 0.2 to 0.8\./,
    );
    assert.match(
      (await call("hl_order", { ...BUY, shares: 2, price: 0.9 })).text,
      /2 shares count as \$0.20\..*the price has to be 0.5\./,
    );
    assert.match(
      (await call("hl_order", { ...BUY, price: "0.42" })).text,
      /price must be a number, such as 0.42, not text/,
    );
    assert.match(
      (await call("hl_order", { ...BUY, shares: 1, price: 0.5 })).text,
      /1 share counts as \$0.50\..*One share can never meet it/,
    );
    assert.match((await call("hl_order", { ...BUY, shares: 1.5 })).text, /whole number from 1 to/);
    assert.match((await call("hl_order", { ...BUY, leverage: 2 })).text, /takes no "leverage"/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("a post-only order that would trade at once is stopped before signing", async () => {
    const hl = fakeHl();
    const answer = await trader(setUp(), hl).call("hl_order", { ...BUY, timeInForce: "Alo" });
    assert.match(answer.text, /post-only buy at 0.42 would trade at once against the best offer of 0.42/);
    assert.equal(hl.calls.exchange.length, 0);
  });

  test("Hyperliquid's refusal gives back the buy's place under the daily limit", async () => {
    const file = setUp();
    const hl = fakeHl({
      exchange: {
        status: "ok",
        response: {
          type: "order",
          data: { statuses: [{ error: "Insufficient spot balance asset=100000050" }] },
        },
      },
    });
    const answer = await trader(file, hl).call("hl_order", BUY);
    assert.match(answer.text, /^Nothing was placed. The account's spot balance doesn't cover this order/);
    assert.equal(answer.data.status, "refused");
    assert.equal(new Spend(file).today(NOW), 0);
  });

  test("a fill reports the shares and the average price", async () => {
    const hl = fakeHl({
      exchange: {
        status: "ok",
        response: {
          type: "order",
          data: { statuses: [{ filled: { oid: 9, totalSz: "30.0", avgPx: "0.41" } }] },
        },
      },
    });
    const answer = await trader(setUp(), hl).call("hl_order", { ...BUY, timeInForce: "Ioc" });
    assert.equal(answer.data.status, "partly filled");
    assert.equal(answer.data.filledShares, 30);
    assert.match(answer.text, /30 shares of 50; the rest was cancelled/);
  });

  test("an order whose answer was lost is looked up, never sent again", async () => {
    const lost = () => {
      throw new HlFailure("Hyperliquid's API did not answer within 10 seconds.", true);
    };
    let hl = fakeHl({
      exchange: lost,
      status: { status: "order", order: { order: { oid: 12 }, status: "open" } },
    });
    let answer = await trader(setUp(), hl).call("hl_order", BUY);
    assert.match(answer.text, /Hyperliquid has it as "open": order 12\. Don't place it again\./);
    assert.equal(hl.calls.exchange.length, 1);
    // One Hyperliquid rejected is a refusal, and gives its place back.
    let file = setUp();
    hl = fakeHl({
      exchange: lost,
      status: { status: "order", order: { order: { oid: 13 }, status: "tickRejected" } },
    });
    answer = await trader(file, hl).call("hl_order", BUY);
    assert.match(answer.text, /^Nothing was placed\..*rejected it \("tickRejected"\)/);
    assert.equal(new Spend(file).today(NOW), 0);
    file = setUp();
    hl = fakeHl({ exchange: lost });
    answer = await trader(file, hl).call("hl_order", BUY);
    assert.match(answer.text, /may still reach Hyperliquid until .*Z, when its deadline passes/);
    assert.equal(hl.calls.exchange.length, 1);
    // It may still fill, so its cost stays counted.
    assert.equal(new Spend(file).today(NOW), 21);
  });
});

describe("hl_cancel and hl_account", () => {
  test("cancel without an oid takes off every open order on that side", async () => {
    const open = [
      { coin: "#50", oid: 1 },
      { coin: "#51", oid: 2 },
      { coin: "#50", oid: 3 },
    ];
    const hl = fakeHl({
      open,
      exchange: {
        status: "ok",
        response: {
          type: "cancel",
          data: { statuses: ["success", { error: "Order was never placed, already canceled, or filled." }] },
        },
      },
    });
    const answer = await trader(setUp(), hl).call("hl_cancel", { outcome: 5, side: 0 });
    assert.deepEqual(hl.calls.exchange[0].action, {
      type: "cancel",
      cancels: [
        { a: 100_000_050, o: 1 },
        { a: 100_000_050, o: 3 },
      ],
    });
    assert.deepEqual(answer.data.cancelled, [1]);
    assert.match(answer.text, /Order 3 wasn't cancelled/);
  });

  test("account reads positions and orders straight from Hyperliquid", async () => {
    const hl = fakeHl({
      spot: {
        balances: [
          { coin: "USDC", total: "120.5", hold: "21.0" },
          { coin: "+50", total: "40.0", hold: "0.0", entryNtl: "16.0" },
          { coin: "HYPE", total: "3.0", hold: "0.0" },
        ],
      },
      open: [
        {
          coin: "#51",
          side: "B",
          limitPx: "0.55",
          sz: "10.0",
          origSz: "10.0",
          oid: 4,
          tif: "Gtc",
          timestamp: NOW,
        },
      ],
      mids: { "#50": "0.5" },
      fee: 100,
    });
    const answer = await trader(setUp(), hl).call("hl_account", {});
    assert.equal(answer.data.account, ACCOUNT);
    assert.deepEqual(answer.data.usdc, { total: 120.5, inOrders: 21 });
    assert.equal(answer.data.positions.length, 1);
    assert.equal(answer.data.positions[0].valueUsd, 20);
    assert.equal(answer.data.positions[0].url, "https://site.test/m/5");
    assert.equal(answer.data.positions[0].sideName, "Yes");
    assert.equal(answer.data.openOrders[0].sideName, "No");
    assert.equal(answer.data.openOrders[0].side, 1);
    assert.equal(answer.data.openOrders[0].action, "buy");
    assert.equal(answer.data.trading.builderFeeOnSells, "0.1%");
    assert.match(answer.text, /1 HIP-4 position worth \$20.00 at mid, 1 open outcome order/);
  });

  test("account of another address needs no trading set up", async () => {
    const hl = fakeHl();
    const answer = await trader(join(folder(), "trading.json"), hl).call("hl_account", {
      address: ACCOUNT.toUpperCase().replace("0X", "0x"),
    });
    assert.equal(answer.data.account, ACCOUNT);
    assert.equal(answer.data.trading, undefined);
    assert.equal(
      hl.calls.info.some((c) => c.type === "userRole"),
      false,
    );
  });
});

describe("the bridge", () => {
  test("lists the Hyperliquid tools after Hyperodds' and answers them itself", async () => {
    const out = [];
    const file = setUp();
    const hlCalls = [];
    const bridge = new Bridge({
      url: "https://mcp.test/mcp",
      label: "Hyperodds",
      write: (m) => out.push(m),
      log: () => {},
      userAgent: "test",
      trading: {
        file,
        hlUrl: "https://hl.test",
        hlFetch: async (url, init) => {
          const body = JSON.parse(init.body);
          hlCalls.push({ url, body });
          const answers = {
            userRole: { role: "agent", data: { user: ACCOUNT } },
            extraAgents: [],
            spotClearinghouseState: { balances: [] },
            frontendOpenOrders: [],
            allMids: {},
            maxBuilderFee: 0,
          };
          return new Response(JSON.stringify(answers[body.type]), {
            headers: { "content-type": "application/json" },
          });
        },
      },
      fetch: async (_url, init) => {
        const body = JSON.parse(init.body);
        return new Response(
          // A server that lists a tool of the bridge's own, and a null cursor on its last page.
          JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "odds_fair" }, { name: "hl_account" }], nextCursor: null },
          }),
          {
            headers: { "content-type": "application/json" },
          },
        );
      },
    });
    bridge.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    bridge.receive(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "hl_account", arguments: {} },
      }),
    );
    await bridge.idle();
    const byId = new Map(out.map((m) => [m.id, m]));
    assert.deepEqual(
      byId.get(1).result.tools.map((t) => t.name),
      ["odds_fair", "hl_account", "hl_order", "hl_cancel"],
    );
    assert.equal(byId.get(2).result.structuredContent.account, ACCOUNT);
    assert.deepEqual(JSON.parse(byId.get(2).result.content[1].text), byId.get(2).result.structuredContent);
    assert.ok(hlCalls.every((c) => c.url.startsWith("https://hl.test/info")));
  });
});

/** Answers each prompt that ends a write with the next line of `answers`. */
function terminal(answers) {
  const input = new PassThrough();
  let text = "";
  const output = new Writable({
    write(chunk, _enc, done) {
      text += chunk;
      if (/: $/.test(String(chunk))) input.write(`${answers.shift() ?? ""}\n`);
      done();
    },
  });
  return { input, output, text: () => text };
}

describe("trading on, status and off", () => {
  test("on shows the risks, takes limits and a typed yes, and gives the address to approve", async () => {
    const file = join(folder(), "trading.json");
    const io = terminal(["30", "$150", "", "yes"]);
    const code = await trading("on", {
      ...io,
      interactive: true,
      file,
      hl: fakeHl({ role: { role: "missing" } }),
    });
    assert.equal(code, 0);
    assert.match(io.text(), /real orders with your money/);
    const s = readTrading(file);
    assert.deepEqual([s.maxOrderUsd, s.maxDayUsd, s.confirmEach], [30, 150, true]);
    assert.match(io.text(), new RegExp(`paste this address:\\n\\s+${s.wallet.address}`));
    // Run again, it keeps the API wallet the person approved.
    const again = terminal(["", "", "n", "yes"]);
    await trading("on", { ...again, interactive: true, file, hl: fakeHl() });
    const kept = readTrading(file);
    assert.equal(kept.wallet.address, s.wallet.address);
    assert.equal(kept.confirmEach, false);
    assert.match(again.text(), /is approved for account/);
  });

  test("on stops at a key others could read, without replacing it", {
    skip: process.platform === "win32",
  }, async () => {
    const file = setUp();
    chmodSync(file, 0o644);
    const io = terminal(["", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 1);
    assert.match(io.text(), /could read or change .*trading off/);
    assert.doesNotMatch(io.text(), /real orders/);
    chmodSync(file, 0o600);
    assert.equal(readTrading(file).wallet.address, WALLET);
  });

  test("on keeps a usable key and the old limits from settings it can't use", async () => {
    const file = setUp({ maxOrderUsd: 40, maxDayUsd: 90 });
    const data = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...data, risksVersion: 0 }), { mode: 0o600 });
    const io = terminal(["", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 0);
    assert.match(io.text(), /USDC \[40\]: .*USDC \[90\]: /s);
    const s = readTrading(file);
    assert.deepEqual([s.wallet.address, s.maxOrderUsd, s.maxDayUsd], [WALLET, 40, 90]);
  });

  test("Ctrl-D at a question stops without saving", async () => {
    const file = join(folder(), "trading.json");
    const input = new PassThrough();
    let text = "";
    const output = new Writable({
      write(chunk, _enc, done) {
        text += chunk;
        if (/: $/.test(String(chunk))) input.end();
        done();
      },
    });
    assert.equal(await trading("on", { input, output, interactive: true, file, hl: fakeHl() }), 1);
    assert.match(text, /Stopped\. Nothing was saved\./);
    assert.equal(existsSync(file), false);
  });

  test("anything but yes saves nothing, and no terminal turns nothing on", async () => {
    const file = join(folder(), "trading.json");
    const io = terminal(["", "", "", "y"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 1);
    assert.match(io.text(), /A buy can cost up to \$25, and all buys up to \$100 a day\./);
    assert.match(io.text(), /type the whole word yes/);
    assert.equal(existsSync(dirname(file)), false);
    const quiet = terminal([]);
    const errors = terminal([]);
    assert.equal(
      await trading("on", { ...quiet, errors: errors.output, interactive: false, file, hl: fakeHl() }),
      2,
    );
    assert.equal(quiet.text(), "");
    assert.match(errors.text(), /^hyperodds-mcp: .*needs a terminal for both its input and its output/);
    assert.equal(existsSync(file), false);
  });

  test("a limit under $1 is asked again", async () => {
    const file = join(folder(), "trading.json");
    const io = terminal(["0.5", "2", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 0);
    assert.match(io.text(), /from \$1, Hyperliquid's smallest order/);
    assert.equal(readTrading(file).maxOrderUsd, 2);
  });

  test("on keeps the API wallet of settings broken by a slip in editing", async () => {
    const file = setUp();
    writeFileSync(file, readFileSync(file, "utf8").replace(/\n}\n$/, ",\n}\n"), { mode: 0o600 });
    assert.throws(() => readTrading(file), /not valid JSON/);
    const io = terminal(["", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 0);
    assert.doesNotMatch(io.text(), /new API wallet/);
    assert.equal(readTrading(file).wallet.address, WALLET);
  });

  test("on won't overwrite settings from a newer version", async () => {
    const file = setUp();
    const data = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...data, version: 2 }), { mode: 0o600 });
    const io = terminal(["", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 1);
    assert.match(io.text(), /written by a newer version of Hyperodds MCP/);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).version, 2);
  });

  test("on over settings with no usable key names the old wallet and makes a new one", async () => {
    const file = setUp();
    writeFileSync(file, `{"apiWallet": "${WALLET}", "privateKey": "gone"`, { mode: 0o600 });
    const io = terminal(["", "", "", "yes"]);
    assert.equal(await trading("on", { ...io, interactive: true, file, hl: fakeHl() }), 0);
    assert.match(io.text(), /holds no API wallet key the bridge can use, so this sets up a new API wallet/);
    assert.match(io.text(), new RegExp(`If you approved the old one, ${WALLET}, on Hyperliquid, remove it`));
    assert.notEqual(readTrading(file).wallet.address, WALLET);
  });

  test("off on a link says the file it pointed to is still there", {
    skip: process.platform === "win32",
  }, async () => {
    const real = setUp();
    const file = join(folder(), "trading.json");
    mkdirSync(dirname(file), { mode: 0o700 });
    symlinkSync(real, file);
    const io = terminal([]);
    assert.equal(await trading("off", { ...io, interactive: false, file, hl: fakeHl() }), 0);
    assert.match(io.text(), /was a link, and the link is deleted, but the file it pointed to is not/);
    assert.equal(existsSync(real), true);
  });

  test("off deletes the key and says where to remove the API wallet", async () => {
    const file = setUp();
    await new Spend(file).reserve(5, 100, Date.now());
    const io = terminal([]);
    assert.equal(await trading("off", { ...io, interactive: false, file, hl: fakeHl() }), 0);
    assert.equal(existsSync(file), false);
    assert.match(io.text(), new RegExp(`remove ${WALLET}`));
    assert.match(io.text(), /trading\.json, which held/);
    // Today's count stays for when trading is turned on again.
    assert.equal(new Spend(file).today(Date.now()), 5);
    const twice = terminal([]);
    await trading("off", { ...twice, interactive: false, file, hl: fakeHl() });
    assert.match(twice.text(), /already off/);
  });

  test("status says orders are refused while the API wallet isn't approved", async () => {
    const io = terminal([]);
    await trading("status", {
      ...io,
      interactive: false,
      file: setUp(),
      hl: fakeHl({ role: { role: "missing" } }),
    });
    assert.match(
      io.text(),
      /^Trading is set up on this computer, but its orders are refused until you approve its API wallet/,
    );
  });

  test("status names the account, the approval and the limits", async () => {
    const file = setUp();
    const io = terminal([]);
    await trading("status", { ...io, interactive: false, file, hl: fakeHl({ fee: 100 }) });
    assert.match(io.text(), new RegExp(`API wallet:\\s+${WALLET}`));
    assert.match(io.text(), new RegExp(`Account:\\s+${ACCOUNT}, approved as "hyperodds-mcp", until`));
    assert.match(io.text(), /\$25 a buy, \$100 a day/);
    assert.match(io.text(), /0.1% on sells is approved/);
  });
});
