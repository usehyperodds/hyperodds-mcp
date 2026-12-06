import { equityQuestion, equityTermsHash } from "../dist/equity.js";
import { TEST_ADDRESS } from "./vectors.js";

export const NOW = Date.parse("2026-12-07T12:00:00Z");
export const TERMS = {
  contract: {
    id: "lighter-rh:NVDA:above:150:1796677200000",
    symbol: "NVDA",
    kind: "above",
    strike: 150,
    settleAt: Date.parse("2026-12-07T21:00:00Z"),
    source: "lighter-rh-mark",
    windowSeconds: 60,
    priceMultiplier: 1,
    inclusive: false,
    timezone: "America/New_York",
    status: "research",
  },
  templateId: "nvda-above",
  createdAt: NOW - 60_000,
  rulesVersion: "observed-lighter-rh-twap-v1",
  modelVersion: "lighter-rh-realized-vol-v1",
  anchor: {
    symbol: "NVDA",
    marketId: 1001,
    source: "lighter-rh",
    sourceAt: NOW - 61_000,
    observedAt: NOW - 60_000,
    mark: 149.5,
    priceMultiplier: 1,
    fundingHourly: 0.00001,
    bid: 149.49,
    ask: 149.51,
  },
};
export const ENTRY = { contractId: TERMS.contract.id, probabilityBps: 6200 };

export function equityDraft(args = ENTRY, forecaster = TEST_ADDRESS.toLowerCase(), now = NOW) {
  return {
    status: "draft",
    draftState: "open",
    draft: "equity-test-draft",
    network: "mainnet",
    expiresAt: new Date(now + 600_000).toISOString(),
    serverTime: new Date(now).toISOString(),
    forecaster,
    signer: null,
    contract: structuredClone(TERMS),
    termsHash: equityTermsHash(TERMS),
    market: equityQuestion(TERMS),
    side: "Yes",
    probabilityBps: args.probabilityBps,
    closesAt: new Date(TERMS.contract.settleAt - 3_600_000).toISOString(),
    nonce: "1234567890123456789",
    signedTime: Math.floor(now / 1000),
    receipt: null,
    claim: "private-test-claim",
    url: "https://example.test/equities/sign/equity-test-draft",
    typedData: { message: { forecaster: "0x0000000000000000000000000000000000000000", probabilityBps: 1 } },
  };
}
