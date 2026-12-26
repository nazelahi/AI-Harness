import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isOriginAllowedForRequest } from "../server/auth.ts";
import {
  computeProviderReliability,
  evaluateConsensus,
  runIndependentConsensusForecast,
  type ConsensusPolicy,
  type ProviderForecastInput,
  type ProviderOutcomeObservation,
} from "../server/consensus.ts";
import { closeDb, initDb } from "../server/db.ts";
import { classifyIpAddress } from "../server/providerSecurity.ts";
import {
  computeMulticlassCalibration,
  verifyExecutionAuthorization,
} from "../server/signalContract.ts";
import { SymbolState } from "../server/store.ts";
import { StrategyRegistry } from "../server/strategyRegistry.ts";
import { StrategySelector } from "../server/strategySelector.ts";
import { computeCosts } from "../server/quant.ts";
import { Settings } from "../server/config.ts";
import type { ParsedAnswer } from "../server/modelClient.ts";

function validParsed(pUp = 0.65, lbTf = 0.55, sbTf = 0.2): Record<string, ParsedAnswer> {
  return {
    long_bracket: { type: "choice", probs: { target_first: lbTf, stop_first: Number((0.85 - lbTf).toFixed(4)), neither: 0.15 } },
    short_bracket: { type: "choice", probs: { target_first: sbTf, stop_first: Number((0.85 - sbTf).toFixed(4)), neither: 0.15 } },
    return_distribution: {
      type: "choice",
      probs: {
        huge_down: 0.05,
        big_down: 0.1,
        small_down: 0.15,
        flat: 0.2,
        small_up: 0.25,
        big_up: 0.15,
        huge_up: 0.1,
      },
    },
    direction: { type: "noul", p: pUp },
    big_move: { type: "noul", p: 0.7 },
    mean_reversion: { type: "noul", p: 0.3 },
    setup_quality: { type: "score", score: 3 },
  };
}

function basePolicy(overrides: Partial<ConsensusPolicy> = {}): ConsensusPolicy {
  return {
    maxProbDisagreement: 0.25,
    maxEvDisagreementR: 0.5,
    fallbackPolicy: "require_dual_consensus",
    minSampleForWeighting: 30,
    isLiveVenue: false,
    slBp: 50,
    tpBp: 100,
    costs: computeCosts(new Settings()),
    ...overrides,
  };
}

test("classifyIpAddress blocks IPv6 SSRF bypasses across canonical forms", () => {
  assert.equal(classifyIpAddress("0000:0000:0000:0000:0000:ffff:a9fe:a9fe"), "metadata");
  assert.equal(classifyIpAddress("::ffff:169.254.169.254"), "metadata");
  assert.equal(classifyIpAddress("::169.254.169.254"), "metadata");
  assert.equal(classifyIpAddress("::127.0.0.1"), "loopback");
  assert.equal(classifyIpAddress("64:ff9b::169.254.169.254"), "metadata");
  assert.equal(classifyIpAddress("2002:a9fe:a9fe::1"), "metadata");
  // Teredo 2001:0000:: embedding inverted 169.254.169.254 (~0xa9fe=0x5601)
  assert.equal(classifyIpAddress("2001:0000:4136:e378:8000:63bf:5601:5601"), "metadata");
  assert.equal(classifyIpAddress("fd00:0ec2::254"), "metadata");
  assert.equal(classifyIpAddress("fe80::1"), "metadata");
  assert.equal(classifyIpAddress("2606:4700:4700::1111"), "public");
});

test("isOriginAllowedForRequest ignores x-forwarded-host unless CALIBRAIN_TRUST_PROXY=1", () => {
  const prev = process.env.CALIBRAIN_TRUST_PROXY;
  const prevApp = process.env.APP_URL;
  delete process.env.CALIBRAIN_TRUST_PROXY;
  delete process.env.APP_URL;
  try {
    const req = {
      headers: {
        host: "127.0.0.1:3000",
        "x-forwarded-host": "evil.example.com",
      },
    };
    const denied = isOriginAllowedForRequest("https://evil.example.com", req);
    assert.equal(denied.ok, false);

    process.env.CALIBRAIN_TRUST_PROXY = "1";
    const allowed = isOriginAllowedForRequest("https://evil.example.com", req);
    assert.equal(allowed.ok, true);
  } finally {
    if (prev === undefined) delete process.env.CALIBRAIN_TRUST_PROXY;
    else process.env.CALIBRAIN_TRUST_PROXY = prev;
    if (prevApp === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = prevApp;
  }
});

test("runIndependentConsensusForecast timeout does not emit unhandledRejection", async () => {
  let unhandled: unknown = null;
  const handler = (err: unknown) => {
    unhandled = err;
  };
  process.once("unhandledRejection", handler);
  try {
    const out = await runIndependentConsensusForecast(
      { snapshot_id: "snap-1" },
      [
        {
          provider: "gemini",
          model: "gemini-2.5-flash",
          available: true,
          forecast: () =>
            new Promise<Record<string, ParsedAnswer>>((_, reject) => {
              setTimeout(() => reject(new Error("late provider rejection")), 60);
            }),
        },
      ],
      15
    );
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(out.length, 1);
    assert.equal(out[0].status, "timeout");
    assert.equal(unhandled, null);
  } finally {
    process.removeListener("unhandledRejection", handler);
  }
});

test("computeProviderReliability excludes exact 0.5 ties from regimeStats directionAccuracy", () => {
  const rows: ProviderOutcomeObservation[] = Array.from({ length: 10 }, (_, i) => ({
    provider: "gemini",
    model: "m1",
    predictedPUp: 0.5,
    predictedSide: "long",
    responded: true,
    actualUp: (i % 2) as 0 | 1,
    marketRegime: "range",
    status: "ok",
    resolvedTs: Date.now() - (10 - i) * 60_000,
  }));
  const rel = computeProviderReliability(rows, 5);
  const key = Object.keys(rel)[0];
  assert.ok(key);
  assert.equal(rel[key].regimeStats?.RANGE?.directionAccuracy, null);
});

test("evaluateConsensus rejects partial cross-provider metadata and fails closed on unconfirmed live SINGLE_PROVIDER", () => {
  const base: Omit<ProviderForecastInput, "provider" | "model" | "horizonMin"> = {
    forecastId: "f1",
    snapshotId: "snap-x",
    forecastTs: Date.now(),
    symbol: "BTCUSDT",
    timeframe: "5",
    marketRegime: "trend_up",
    status: "ok",
    latencyMs: 100,
    parsed: validParsed(0.66, 0.55, 0.2),
    error: null,
  };

  const partial = evaluateConsensus(
    [
      { ...base, provider: "gemini", model: "g1", horizonMin: 60 },
      { ...base, forecastId: "f2", provider: "openai_compatible", model: "o1", horizonMin: undefined },
    ],
    {},
    basePolicy({
      operatingMode: "DUAL_PROVIDER_REQUIRED",
      requiredProviders: ["gemini", "openai_compatible"],
      isLiveVenue: false,
      expectedSnapshotId: "snap-x",
    })
  );
  assert.equal(partial.authorized, false);
  assert.equal(partial.usableProviders.length, 0);
  assert.ok(
    partial.unavailableOrFailed.some((u) => /horizon missing on one or more forecasts/i.test(u.error || "")),
    `unexpected errors: ${JSON.stringify(partial.unavailableOrFailed)}`
  );

  const liveSingleUnconfirmed = evaluateConsensus(
    [{ ...base, provider: "gemini", model: "g1", horizonMin: 60 }],
    {},
    basePolicy({
      operatingMode: "SINGLE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      requiredProviders: ["gemini"],
      isLiveVenue: true,
      expectedSnapshotId: "snap-x",
    })
  );
  assert.equal(liveSingleUnconfirmed.authorized, false);
  assert.equal(liveSingleUnconfirmed.allowPaperOnly, true);
  assert.ok(
    liveSingleUnconfirmed.reasons.some((r) => /explicit live confirmation/i.test(r)),
    `unexpected reasons: ${JSON.stringify(liveSingleUnconfirmed.reasons)}`
  );
});

test("StrategyRegistry keeps DEGRADED sticky on nominal health readings and deduplicates no-op promote", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strat-reg-audit-"));
  const prevDb = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = tmp;
  try {
    closeDb();
    initDb();
    const reg = new StrategyRegistry();
    reg.upsert({
      strategy_id: "s_degraded",
      version: "1.0.0",
      name: "Test",
      lifecycle_state: "DEGRADED",
      config_json: {},
      symbols: ["BTCUSDT"],
      markets: ["futures"],
      timeframes: ["5"],
      risk_profile: {},
      validation_history: [{ ts: 1, stage: "DEGRADED", summary: "initial degrade" }],
      performance_summary: {},
      suspended_reason: "prior drawdown spike",
      updated_at: 1,
    });

    const evalRes = reg.evaluateAndPersistHealth("s_degraded", {
      netExpectancyR: 0.4,
      sampleSize: 40,
      drawdownPct: 1.0,
      brierScore: 0.18,
      ece: 0.04,
      slippageDeviationBp: 1,
      feeDeviationBp: 0.5,
      dataQualityScore: 0.99,
      coveragePct: 98,
      reconciliationFailures: 0,
    });
    assert.equal(evalRes.status, "DEGRADED");
    assert.equal(evalRes.suspendNewEntries, true);
    assert.equal(evalRes.persistedState, "DEGRADED");

    const beforeLen = reg.get("s_degraded")!.validation_history.length;
    const dup = reg.promote("s_degraded", "DEGRADED");
    assert.equal(dup.ok, true);
    assert.equal(reg.get("s_degraded")!.validation_history.length, beforeLen);
  } finally {
    closeDb();
    if (prevDb === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDb;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("StrategySelector sanitizes NaN total_trades without producing NaN scores", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strat-sel-audit-"));
  const prevDb = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = tmp;
  try {
    closeDb();
    initDb();
    const reg = new StrategyRegistry();
    reg.upsert({
      strategy_id: "trend_breakout",
      version: "1.0.0",
      name: "Trend Breakout",
      lifecycle_state: "ACTIVE",
      config_json: {},
      symbols: ["BTCUSDT"],
      markets: ["futures"],
      timeframes: ["5"],
      risk_profile: {},
      validation_history: [],
      performance_summary: { total_trades: Number.NaN, expectancy_r: 0.2 },
      suspended_reason: null,
      updated_at: Date.now() / 1000,
    });
    const selector = new StrategySelector(reg);
    const decision = selector.select({
      symbol: "BTCUSDT",
      timeframe: "5",
      marketType: "futures",
      regime: "TREND_UP",
      marketState: null,
      evLongR: 0.4,
      pUp: 0.7,
      setupQuality: 0.8,
    });
    for (const c of decision.candidates) {
      if (c.score !== null) assert.ok(Number.isFinite(c.score));
    }
  } finally {
    closeDb();
    if (prevDb === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDb;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("SymbolState.addTrade caps flowBuckets even when timestamps are in the future", () => {
  const st = new SymbolState("BTCUSDT");
  const baseMs = Date.now() + 3600_000;
  for (let i = 0; i < 4600; i++) {
    st.addTrade(baseMs + i * 1000, "Buy", 1, 100, 1_000_000);
  }
  const size = (st as any).flowBuckets.size as number;
  assert.ok(size <= 4500, `expected flowBuckets.size <= 4500, got ${size}`);
});

test("computeMulticlassCalibration uses max endTs across out-of-order resolution times", () => {
  const now = 1_800_000_000_000;
  const rep = computeMulticlassCalibration(
    [
      {
        ts: now - 500_000,
        endTs: now - 10_000, // started earlier, resolved LATEST
        probabilityUp: 0.7,
        probabilityDown: 0.2,
        probabilityNeutral: 0.1,
        actualClass: "UP",
      },
      {
        ts: now - 200_000,
        endTs: now - 150_000, // started later, resolved earlier
        probabilityUp: 0.2,
        probabilityDown: 0.7,
        probabilityNeutral: 0.1,
        actualClass: "DOWN",
      },
    ],
    { minSampleSize: 2, nowMs: now, maxAgeMs: 60_000 }
  );
  assert.equal(rep.lastOutcomeTs, now - 10_000);
  assert.equal(rep.stale, false);
});

test("verifyExecutionAuthorization rejects expired SignalContract", () => {
  const res = verifyExecutionAuthorization({
    signal: {
      expiresAt: Date.now() - 1000,
      authorizationStatus: "AUTHORIZED_PAPER",
      symbol: "BTCUSDT",
      marketType: "futures",
      direction: "BUY",
      proposedSide: "long",
      qualityGates: [{ gate: "ok", passed: true, value: 1, threshold: 0, hard: true, reason: "ok" }],
    },
    symbol: "BTCUSDT",
    marketType: "futures",
    venue: "paper",
    action: "long",
    forExchangeOrder: false,
  });
  assert.equal(res.authorized, false);
  assert.equal(res.targetLifecycle, "EXPIRED");
  assert.ok(res.reasons.some((r) => /expired/i.test(r)));
});
