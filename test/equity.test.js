import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { Bridge } from "../dist/bridge.js";
import {
  checkEquityArguments,
  EQUITY_DOMAIN,
  EQUITY_TYPES,
  equityDigest,
  equityMessage,
  equityQuestion,
  equityTermsHash,
} from "../dist/equity.js";
import { ENTRY, equityDraft, NOW, TERMS } from "./equity-fixture.js";
import { KEY, KEY_ADDRESS } from "./vectors.js";

const address = KEY_ADDRESS.toLowerCase();
const vector = JSON.parse(readFileSync(new URL("./equity-vector.json", import.meta.url), "utf8"));
const work = mkdtempSync(join(tmpdir(), "hyperodds-equity-test-"));
after(() => rmSync(work, { recursive: true, force: true }));
const call = (args, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "odds_equity_forecast", arguments: args },
});
const result = (data) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
  structuredContent: data,
});

function recover(message, signature) {
  const bytes = hexToBytes(signature.slice(2));
  const sig = Uint8Array.of(bytes[64] - 27, ...bytes.subarray(0, 64));
  const point = secp256k1.Signature.fromBytes(sig, "recovered").recoverPublicKey(equityDigest(message));
  return `0x${bytesToHex(keccak_256(point.toBytes(false).subarray(1)).subarray(12))}`;
}

test("equity domain, terms hash, digest and signature match the server's independent viem vector", () => {
  assert.deepEqual({ ...EQUITY_DOMAIN, salt: `0x${bytesToHex(EQUITY_DOMAIN.salt)}` }, vector.domain);
  assert.deepEqual(EQUITY_TYPES, vector.types);
  assert.equal(equityTermsHash(vector.record), vector.signed.message.termsHash);
  assert.equal(equityQuestion(vector.record), vector.signed.message.market);
  assert.equal(`0x${bytesToHex(equityDigest(vector.signed.message))}`, vector.digest);
  assert.equal(recover(vector.signed.message, vector.signed.signature), vector.signed.message.forecaster);
});

test("inclusive and range research questions preserve their threshold meaning", () => {
  const terms = structuredClone(TERMS);
  terms.contract.inclusive = true;
  assert.match(equityQuestion(terms), /NVDA at or above \$150/);
  terms.contract.kind = "below";
  assert.match(equityQuestion(terms), /NVDA at or below \$150/);
  terms.contract.kind = "range";
  terms.contract.lo = 140;
  terms.contract.hi = 160;
  assert.match(equityQuestion(terms), /NVDA from \$140 to below \$160/);
});

function harness(options = {}) {
  const out = [];
  const sent = [];
  const path = join(work, `keys-${Math.random().toString(36).slice(2)}`, "hyperodds", "forecaster.key");
  const bridge = new Bridge({
    url: "https://example.test/mcp",
    label: "test",
    write: (message) => out.push(message),
    log: () => {},
    userAgent: "test",
    keys: { env: KEY, path, log: () => {} },
    now: () => NOW,
    ...options,
    fetch: async (_url, init) => {
      const request = JSON.parse(init.body);
      sent.push(request);
      let answer;
      if (request.method === "initialize") answer = { protocolVersion: "2025-06-18" };
      else if (request.method === "tools/list") answer = options.toolList ?? { tools: [] };
      else if (request.params.arguments?.signed)
        answer = options.submit?.(request) ?? result({ status: "recorded", id: 1 });
      else answer = options.draft?.(request) ?? result(equityDraft(request.params.arguments));
      if (answer instanceof Response) return answer;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result: answer }), {
        headers: { "content-type": "application/json" },
      });
    },
  });
  const send = async (message) => {
    bridge.receive(JSON.stringify(message));
    await bridge.idle();
  };
  return { bridge, sent, out, send, path };
}

test("equity arguments are refused one fault at a time, each with its own fix", () => {
  assert.deepEqual(checkEquityArguments(ENTRY), ENTRY);
  assert.deepEqual(checkEquityArguments({ ...ENTRY, forecaster: KEY_ADDRESS }), ENTRY);
  const takes =
    "odds_equity_forecast takes signed, or contractId and probabilityBps with an optional forecaster";
  const bps = "probabilityBps runs from 1 to 9999 basis points, 0.01% to 99.99%.";
  const whole = "probabilityBps takes a whole number of basis points, such as 6250 for 62.5%.";
  const id = "contractId takes the id of a research contract from odds_equity_outcomes.";
  for (const [args, message] of [
    [{ ...ENTRY, side: 1 }, `${takes}, not side.`],
    [{ ...ENTRY, forercaster: address }, `${takes}, not forercaster.`],
    [{ ...ENTRY, signed: {} }, `${takes}, not both.`],
    [{}, `${takes}; this call has neither.`],
    [{ probabilityBps: 6200 }, id],
    [{ ...ENTRY, contractId: 7 }, id],
    [
      { ...ENTRY, contractId: "x".repeat(201) },
      "contractId is over 200 characters, longer than any research contract's id. Use an id from odds_equity_outcomes.",
    ],
    [
      { contractId: ENTRY.contractId },
      "probabilityBps is missing: give the probability of Yes in basis points, a whole number from 1 to 9999.",
    ],
    [{ ...ENTRY, probabilityBps: 62.5 }, whole],
    [{ ...ENTRY, probabilityBps: "6200" }, whole],
    [{ ...ENTRY, probabilityBps: 0 }, bps],
    [{ ...ENTRY, probabilityBps: 10000 }, bps],
    [
      { ...ENTRY, forecaster: "bad" },
      "forecaster takes a wallet address, 0x and 40 hex digits, for a sign link to that wallet. Leave it out to sign on this computer.",
    ],
  ])
    assert.throws(
      () => checkEquityArguments(args),
      { code: "invalid_request", message },
      JSON.stringify(args),
    );
});

test("equity terms hash binds every settlement and anchor field", () => {
  const original = equityTermsHash(TERMS);
  const mutations = [
    (r) => {
      r.contract.strike++;
    },
    (r) => {
      r.contract.settleAt++;
    },
    (r) => {
      r.contract.windowSeconds++;
    },
    (r) => {
      r.contract.inclusive = true;
    },
    (r) => {
      r.anchor.mark++;
    },
    (r) => {
      r.anchor.marketId++;
    },
    (r) => {
      r.rulesVersion = "another-rule";
    },
    (r) => {
      r.modelVersion = "another-model";
    },
  ];
  for (const mutate of mutations) {
    const terms = structuredClone(TERMS);
    mutate(terms);
    assert.notEqual(equityTermsHash(terms), original);
  }
  assert.equal(equityQuestion(TERMS), "Equity research: NVDA above $150 at 2026-12-07T21:00:00.000Z");
});

test("the local message ignores server typed data and binds the requested forecast", () => {
  const signed = equityMessage(equityDraft(), ENTRY, address, NOW);
  assert.equal(signed.type, "EquityForecast");
  assert.equal(signed.message.forecaster, address);
  assert.equal(signed.message.probabilityBps, 6200);
  assert.equal(signed.message.termsHash, equityTermsHash(TERMS));
  assert.equal(signed.message.side, "Yes");
});

test("draft validation refuses changed terms, domain, signer, cutoff, time and nonce", () => {
  const changes = [
    { network: "testnet" },
    { status: "recorded" },
    { draftState: "signed" },
    { forecaster: `0x${"2".repeat(40)}` },
    { probabilityBps: 6199 },
    { market: "different" },
    { termsHash: `0x${"0".repeat(64)}` },
    { side: "No" },
    { nonce: "18446744073709551616" },
    { nonce: "-1" },
    { nonce: "01" },
    { signedTime: NOW / 1000 + 121 },
    { signedTime: NOW / 1000 - 601 },
    { expiresAt: "never" },
    { closesAt: new Date(TERMS.contract.settleAt).toISOString() },
  ];
  for (const change of changes)
    assert.throws(() => equityMessage({ ...equityDraft(), ...change }, ENTRY, address, NOW), /did not match/);
  assert.throws(
    () => equityMessage({ ...equityDraft(), expiresAt: new Date(NOW).toISOString() }, ENTRY, address, NOW),
    {
      message:
        "Nothing was entered: the equity draft expired before it was signed. Ask for the forecast again.",
    },
  );
  const draft = equityDraft();
  draft.contract.contract.strike++;
  assert.throws(() => equityMessage(draft, ENTRY, address, NOW), /did not match/);
  assert.throws(
    () => equityMessage(equityDraft(), { ...ENTRY, contractId: "different" }, address, NOW),
    /did not match/,
  );
});

test("terms newer than this version are refused with the fix to update, and never signed", async () => {
  const newer = {
    rules: (t) => {
      t.rulesVersion = "observed-lighter-rh-twap-v2";
    },
    model: (t) => {
      t.modelVersion = "lighter-rh-realized-vol-v2";
    },
    symbol: (t) => {
      t.contract.symbol = "GOOGL";
      t.anchor.symbol = "GOOGL";
    },
  };
  const update =
    "Nothing was entered: this version of the bridge doesn't support Hyperodds' current equity research terms. Update @hyperodds/mcp to its latest release in your MCP client's settings, then restart the bridge.";
  for (const [name, change] of Object.entries(newer)) {
    const terms = structuredClone(TERMS);
    change(terms);
    const draft = {
      ...equityDraft(),
      contract: terms,
      termsHash: equityTermsHash(terms),
      market: equityQuestion(terms),
    };
    assert.throws(() => equityMessage(draft, ENTRY, address, NOW), { message: update }, name);
    // Anything else wrong as well is still the mismatch.
    assert.throws(
      () => equityMessage({ ...draft, probabilityBps: 6199 }, ENTRY, address, NOW),
      /did not match/,
      name,
    );
    const h = harness({ draft: () => result(draft) });
    await h.send(call(ENTRY));
    assert.equal(h.sent.length, 1, name);
    assert.deepEqual(h.out[0].result, { content: [{ type: "text", text: update }], isError: true }, name);
  }
});

test("bridge fetches bound terms, signs locally and never sends the private key or claim", async () => {
  const h = harness();
  await h.send(call(ENTRY));
  assert.equal(h.sent.length, 2);
  assert.deepEqual(h.sent[0].params.arguments, { ...ENTRY, forecaster: address });
  const { signed } = h.sent[1].params.arguments;
  assert.equal(signed.draft, "equity-test-draft");
  assert.equal(recover(signed.message, signed.signature), address);
  assert.equal(h.out[0].result.structuredContent.status, "recorded");
  assert.match(h.out[0].result.content.at(-1).text, /Signed on this computer/);
  assert.ok(!JSON.stringify(h.sent).includes(KEY));
  assert.ok(!JSON.stringify(h.sent).includes("private-test-claim"));
});

test("malformed arguments are refused before a key is created, and never sent for a sign link", async () => {
  const h = harness({ keys: { path: join(work, "unused", "hyperodds", "forecaster.key"), log: () => {} } });
  const shapes = [{ ...ENTRY, side: 1 }, {}, { ...ENTRY, signed: { type: "EquityForecast" } }, undefined];
  for (const [i, args] of shapes.entries()) await h.send(call(args, i + 1));
  assert.equal(h.sent.length, 0);
  assert.deepEqual(
    h.out.map((m) => m.result.isError),
    shapes.map(() => true),
  );
  for (const m of h.out) assert.match(m.result.content[0].text, /^Nothing was entered\. \S/);
  assert.ok(!existsSync(join(work, "unused")));
  // Forecasts signed elsewhere still go on as they are.
  await h.send(call({ signed: { type: "EquityForecast" } }, 9));
  assert.equal(h.sent.length, 1);
});

test("the call that makes the forecaster key says where it went and to back it up", async () => {
  const home = join(work, "home");
  const path = join(home, "made", "hyperodds", "forecaster.key");
  const h = harness({
    keys: { path, log: () => {} },
    home,
    draft: ({ params }) => result(equityDraft(params.arguments, params.arguments.forecaster)),
  });
  await h.send(call(ENTRY));
  const forecaster = h.sent[0].params.arguments.forecaster;
  assert.equal(h.out[0].result.structuredContent.status, "recorded");
  assert.equal(
    h.out[0].result.content.at(-1).text,
    `Made forecaster ${forecaster} and saved its key to ${join("~", "made", "hyperodds", "forecaster.key")}. Back up that file: whoever holds it can forecast under this address, and without it no one can add to its record.`,
  );
  await h.send(call(ENTRY, 2));
  assert.doesNotMatch(JSON.stringify(h.out[1]), /Made forecaster/);
});

test("disabled signing and another forecaster pass through for an unsigned draft", async () => {
  for (const [options, args] of [
    [{ keys: undefined }, ENTRY],
    [{}, { ...ENTRY, forecaster: `0x${"2".repeat(40)}` }],
  ]) {
    const h = harness(options);
    await h.send(call(args));
    assert.equal(h.sent.length, 1);
    assert.deepEqual(h.sent[0].params.arguments, args);
  }
});

test("a bad draft releases the session slot; a recorded forecast spends it", async () => {
  let valid = false;
  const h = harness({
    forecastLimit: 1,
    draft: () => result({ ...equityDraft(), network: valid ? "mainnet" : "testnet" }),
  });
  await h.send(call(ENTRY));
  assert.equal(h.out[0].result.isError, true);
  valid = true;
  await h.send(call(ENTRY, 2));
  assert.equal(h.out[1].result.structuredContent.status, "recorded");
  await h.send(call(ENTRY, 3));
  assert.equal(h.out[2].result.isError, true);
  // In the words odds_forecast uses for the same limit.
  assert.equal(
    h.out[2].result.content[0].text,
    "Nothing was entered. This bridge signs at most 1 forecast a session, and has signed 1 since your client started it. A new session starts when the client restarts the bridge; HYPERODDS_FORECAST_LIMIT sets the limit.",
  );
});

test("a server refusal releases the session slot", async () => {
  let refuse = true;
  const h = harness({
    forecastLimit: 1,
    submit: () =>
      refuse
        ? { ...result({ status: "refused", code: "closed" }), isError: true }
        : result({ status: "recorded", id: 1 }),
  });
  await h.send(call(ENTRY));
  refuse = false;
  await h.send(call(ENTRY, 2));
  assert.equal(h.out[1].result.structuredContent.status, "recorded");
});

test("a structured refusal without isError releases the slot and is never called recorded", async () => {
  let refuse = true;
  const h = harness({
    forecastLimit: 1,
    submit: () =>
      result(
        refuse
          ? { status: "refused", code: "closed", error: "Entries have closed." }
          : { status: "recorded", id: 1 },
      ),
  });
  await h.send(call(ENTRY));
  assert.equal(h.out[0].result.structuredContent.status, "refused");
  assert.equal(h.out[0].result.content.length, 1);
  assert.doesNotMatch(JSON.stringify(h.out[0]), /Signed on this computer|becomes public/);
  refuse = false;
  await h.send(call(ENTRY, 2));
  assert.equal(h.out[1].result.structuredContent.status, "recorded");
});

test("a structured draft refusal is returned unchanged without signing", async () => {
  const refusal = { status: "refused", code: "closed", error: "Entries have closed." };
  const h = harness({ draft: () => result(refusal) });
  await h.send(call(ENTRY));
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.out[0].result.structuredContent, refusal);
});

test("invalid signing configuration refuses equity writes", async () => {
  const h = harness({ forecastsOff: "Invalid key path." });
  await h.send(call(ENTRY));
  assert.equal(h.sent.length, 0);
  assert.equal(h.out[0].result.isError, true);
});

test("the local tool description replaces hosted draft instructions with its signing behavior", async () => {
  const tool = {
    name: "odds_equity_forecast",
    description:
      "Forecast one equity research contract. Give contractId and probabilityBps for a sign link. Entries close one hour before cutoff. Keep sign links and claims private.",
  };
  const h = harness({ toolList: { tools: [tool] } });
  await h.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const description = h.out[0].result.tools[0].description;
  assert.match(description, /signs and submits on this computer/);
  assert.match(description, /Enter forecasts only when the person asks/);
  assert.match(description, /one hour before cutoff/);
  assert.doesNotMatch(description, /probabilityBps for a sign link/);
  // A forecaster that names another wallet still gets a sign link and a claim.
  assert.equal(description.match(/Keep sign links and claims private\./g)?.length, 1);
});

test("equity confirmation decline never signs or submits", async () => {
  const h = harness();
  await h.send({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { capabilities: { elicitation: { form: {} } } },
  });
  h.bridge.receive(JSON.stringify(call(ENTRY)));
  while (!h.out.some((m) => m.method === "elicitation/create"))
    await new Promise((resolve) => setTimeout(resolve, 1));
  const question = h.out.find((m) => m.method === "elicitation/create");
  assert.equal(
    question.params.message.split("\n")[1],
    '"Equity research: NVDA above $150 at 16:00 New York time on Mon 7 Dec 2026 (21:00 UTC)", Yes: 62%.',
  );
  assert.match(question.params.message, /Terms hash/);
  h.bridge.receive(JSON.stringify({ jsonrpc: "2.0", id: question.id, result: { action: "decline" } }));
  await h.bridge.idle();
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 0);
  assert.match(h.out.at(-1).result.content[0].text, /did not confirm/);
});

test("a draft that expires during confirmation is not signed", async () => {
  let now = NOW;
  const h = harness({ now: () => now });
  await h.send({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { capabilities: { elicitation: {} } },
  });
  h.bridge.receive(JSON.stringify(call(ENTRY)));
  while (!h.out.some((m) => m.method === "elicitation/create"))
    await new Promise((resolve) => setTimeout(resolve, 1));
  const question = h.out.find((m) => m.method === "elicitation/create");
  now += 600_000;
  h.bridge.receive(JSON.stringify({ jsonrpc: "2.0", id: question.id, result: { action: "accept" } }));
  await h.bridge.idle();
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 0);
  assert.deepEqual(h.out.at(-1).result, {
    content: [
      {
        type: "text",
        text: "Nothing was entered: the equity draft expired before it was signed. Ask for the forecast again.",
      },
    ],
    isError: true,
  });
});

test("an HTTP refusal of the signed forecast is sent once and releases the session slot", async () => {
  let refuse = true;
  const h = harness({
    forecastLimit: 1,
    submit: () =>
      refuse
        ? new Response("slow down", {
            status: 429,
            headers: { "content-type": "text/plain", "retry-after": "17" },
          })
        : result({ status: "recorded", id: 1 }),
  });
  await h.send(call(ENTRY));
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 1);
  assert.deepEqual(h.out[0].result, {
    content: [
      {
        type: "text",
        text: "Nothing was entered. test replied HTTP 429, too many requests. Try again in 17 seconds.",
      },
    ],
    isError: true,
  });
  refuse = false;
  await h.send(call(ENTRY, 2));
  assert.equal(h.out[1].result.structuredContent.status, "recorded");
});

test("a lost answer to the signed forecast is sent again, and it is recorded once", async () => {
  const lost = {
    dropped: () => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    },
    gateway: () => new Response("bad gateway", { status: 502, headers: { "content-type": "text/plain" } }),
  };
  for (const [name, lose] of Object.entries(lost)) {
    const recorded = [];
    let losing = 1;
    const h = harness({
      submit: (request) => {
        if (losing-- > 0) return lose();
        recorded.push(request.params.arguments.signed);
        return result({ status: "recorded", id: 1 });
      },
    });
    await h.send(call(ENTRY));
    const signed = h.sent.filter((m) => m.params.arguments?.signed);
    assert.equal(signed.length, 2, name);
    assert.deepEqual(signed[1], signed[0], name);
    assert.equal(recorded.length, 1, name);
    assert.equal(h.out[0].result.structuredContent.status, "recorded", name);
  }
});

test("says the forecast may already be recorded when both answers are lost, and keeps its place", async () => {
  const h = harness({
    forecastLimit: 1,
    submit: () => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
    },
  });
  await h.send(call(ENTRY));
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 2);
  assert.deepEqual(h.out[0], {
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [
        {
          type: "text",
          text: "The connection to test dropped before an answer came (ECONNRESET). The bridge sent this equity forecast twice and lost both answers, so it may already be recorded. Check this computer's forecaster in odds_equity_record before entering it again.",
        },
      ],
      isError: true,
    },
  });
  await h.send(call(ENTRY, 2));
  assert.match(h.out[1].result.content[0].text, /has signed 1 since your client started it/);
});

test("says the forecast may already be recorded when the first answer is lost and the resend is refused", async () => {
  let sends = 0;
  const h = harness({
    forecastLimit: 1,
    submit: () => {
      if (sends++ === 0) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      return new Response("<html>maintenance</html>", {
        status: 503,
        headers: { "content-type": "text/html" },
      });
    },
  });
  await h.send(call(ENTRY));
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 2);
  assert.equal(
    h.out[0].result.content[0].text,
    "test replied HTTP 503 with no JSON-RPC response. The bridge lost the first answer to this equity forecast and was refused when it sent it again, so it may already be recorded. Check this computer's forecaster in odds_equity_record before entering it again.",
  );
  await h.send(call(ENTRY, 2));
  assert.match(h.out[1].result.content[0].text, /has signed 1 since your client started it/);
});

test("answers within 55 seconds of the call when the draft came slowly and the signed send got no answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const sent = [];
  const out = [];
  const bridge = new Bridge({
    url: "https://example.test/mcp",
    label: "test",
    write: (message) => out.push(message),
    log: () => {},
    userAgent: "test",
    keys: { env: KEY, path: join(work, "slow-draft", "hyperodds", "forecaster.key"), log: () => {} },
    now: () => NOW,
    clock: () => Date.now(),
    fetch: (_url, init) => {
      const request = JSON.parse(init.body);
      sent.push(request);
      return new Promise((done, fail) => {
        init.signal.addEventListener("abort", () => fail(init.signal.reason), { once: true });
        if (request.params.arguments.signed) return;
        const draft = {
          jsonrpc: "2.0",
          id: request.id,
          result: result(equityDraft(request.params.arguments)),
        };
        const answer = new Response(JSON.stringify(draft), {
          headers: { "content-type": "application/json" },
        });
        setTimeout(() => done(answer), 20_000);
      });
    },
  });
  const start = Date.now();
  bridge.receive(JSON.stringify(call(ENTRY)));
  while (out.length === 0) {
    for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    if (out.length === 0) t.mock.timers.tick(100);
  }
  assert.equal(Date.now() - start, 55_000);
  assert.equal(sent.filter((m) => m.params.arguments.signed).length, 2);
  assert.equal(
    out[0].result.content[0].text,
    "test did not answer within 5 seconds. The bridge sent this equity forecast twice and lost both answers, so it may already be recorded. Check this computer's forecaster in odds_equity_record before entering it again.",
  );
});

test("a draft that gets no answer is a refusal that enters nothing, after waiting out the rate limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const limited = () =>
    new Response("Too Many Requests", { status: 429, headers: { "content-type": "text/plain" } });
  const failures = {
    429: [limited, "test replied HTTP 429, too many requests."],
    503: [
      () =>
        new Response("<html>maintenance</html>", { status: 503, headers: { "content-type": "text/html" } }),
      "test replied HTTP 503 with no JSON-RPC response.",
    ],
    dropped: [
      () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
      "The connection to test dropped before an answer came (ECONNRESET).",
    ],
    rpc: [
      () =>
        new Response(
          JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32028, message: "Slow down." } }),
          {
            status: 429,
            headers: { "content-type": "application/json" },
          },
        ),
      "Slow down.",
    ],
  };
  for (const [name, [fail, why]] of Object.entries(failures)) {
    let failing = true;
    const h = harness({
      forecastLimit: 1,
      clock: () => Date.now(),
      draft: (request) => (failing ? fail() : result(equityDraft(request.params.arguments))),
    });
    const answer = async (id) => {
      h.bridge.receive(JSON.stringify(call(ENTRY, id)));
      while (!h.out.some((m) => m.id === id)) {
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        if (!h.out.some((m) => m.id === id)) t.mock.timers.tick(100);
      }
      return h.out.find((m) => m.id === id).result;
    };
    assert.deepEqual(
      await answer(1),
      {
        content: [
          {
            type: "text",
            text: `Nothing was entered: the bridge gets a draft of the equity forecast from test to check and sign, and getting it failed: ${why}`,
          },
        ],
        isError: true,
      },
      name,
    );
    // Refused for the rate, a draft is asked for three times.
    assert.equal(h.sent.length, name === "429" || name === "rpc" ? 3 : 1, name);
    failing = false;
    assert.equal((await answer(2)).structuredContent.status, "recorded", name);
  }
});

test("takes signed: null as left out", async () => {
  const h = harness();
  await h.send(call({ ...ENTRY, signed: null }));
  assert.equal(h.out[0].result.structuredContent.status, "recorded");
});

test("a confirmation still open when the client closes is cancelled, and says so", async () => {
  const h = harness();
  await h.send({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { capabilities: { elicitation: {} } },
  });
  h.bridge.receive(JSON.stringify(call(ENTRY)));
  while (!h.out.some((m) => m.method === "elicitation/create")) await new Promise((r) => setTimeout(r, 1));
  await h.bridge.finish();
  assert.equal(h.sent.filter((m) => m.params.arguments?.signed).length, 0);
  assert.equal(
    h.out.at(-1).result.content[0].text,
    "Nothing was entered: the client closed before the person answered.",
  );
});

test("odds_equity_record with no contract, address or draft reads this computer's forecaster", async () => {
  const record = (args, id = 1) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "odds_equity_record", arguments: args },
  });
  const h = harness({
    toolList: {
      tools: [
        {
          name: "odds_equity_record",
          description: "Read one equity record.",
          inputSchema: { type: "object" },
        },
      ],
    },
  });
  await h.send(record({ limit: 5 }));
  await h.send(record({ contractId: ENTRY.contractId }, 2));
  await h.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "odds_equity_record" } });
  await h.send({ jsonrpc: "2.0", id: 4, method: "tools/list" });
  assert.deepEqual(
    h.sent.map((m) => m.params?.arguments),
    [{ limit: 5, address }, { contractId: ENTRY.contractId }, { address }, undefined],
  );
  assert.equal(
    h.out[3].result.tools[0].description,
    "Read one equity record. Leave out contractId, address and draft to read this computer's forecaster.",
  );
});

test("links the equity record under the site's path", async () => {
  const h = harness({ siteUrl: "https://example.com/base/" });
  await h.send(call(ENTRY));
  assert.match(
    h.out[0].result.content.at(-1).text,
    new RegExp(`Its record is https://example\\.com/base/equities/forecasts/${address}\\.$`),
  );
});
