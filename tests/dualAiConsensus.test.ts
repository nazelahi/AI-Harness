import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import {
  computeProviderReliability,
  evaluateConsensus,
  runIndependentConsensusForecast,
  type ProviderForecastInput,
  type ProviderOutcomeObservation,
} from "../server/consensus.ts";
import { closeDb, readConsensusDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { bracketEv, computeCosts } from "../server/quant.ts";

function rawForecast(
  lbTf: number,
  lbSf: number,
  sbTf: number,
  sbSf: number,
  pUp: number,
  setupQ = 3.0,
  bigMove = 0.72
) {
  const lbN = Number(Math.max(0, 1 - lbTf - lbSf).toFixed(4));
  const sbN = Number(Math.max(0, 1 - sbTf - sbSf).toFixed(4));
  return {
    long_bracket: { target_first: lbTf, stop_first: lbSf, neither: lbN },
    short_bracket: { target_first: sbTf, stop_first: sbSf, neither: sbN },
    return_distribution: {
      huge_down: 0.04,
      big_down: 0.08,
      small_down: 0.14,
      flat: 0.18,
      small_up: 0.28,
      big_up: 0.18,
      huge_up: 0.1,
    },
    direction: { p: pUp },
    big_move: { p: bigMove },
    mean_reversion: { p: 0.25 },
    setup_quality: { score: setupQ },
  };
}

function parsedForecast(
  provider: string,
  lbTf: number,
  lbSf: number,
  sbTf: number,
  sbSf: number,
  pUp: number,
  overrides: Partial<ProviderForecastInput> = {}
): ProviderForecastInput {
  const r = rawForecast(lbTf, lbSf, sbTf, sbSf, pUp);
  return {
    provider,
    model: `${provider}-mock`,
    forecastId: `fc-${provider}-1`,
    snapshotId: "snap-1",
    forecastTs: 1_700_000_000_000,
    symbol: "BTCUSDT",
    timeframe: "5",
    horizonMin: 120,
    marketRegime: "TRENDING_UP",
    status: "ok",
    latencyMs: 50,
    parsed: {
      long_bracket: { type: "choice", probs: r.long_bracket },
      short_bracket: { type: "choice", probs: r.short_bracket },
      return_distribution: { type: "choice", probs: r.return_distribution },
      direction: { type: "noul", p: r.direction.p },
      big_move: { type: "noul", p: r.big_move.p },
      mean_reversion: { type: "noul", p: r.mean_reversion.p },
      setup_quality: { type: "score", score: r.setup_quality.score },
    },
    ...overrides,
  };
}

function makePolicy(overrides: Record<string, any> = {}) {
  const s = new Settings();
  s.entry_mode = "taker";
  s.taker_fee_bp = 5;
  s.slippage_bp = 2;
  return {
    operatingMode: "DUAL_PROVIDER_REQUIRED" as const,
    fallbackPolicy: "require_dual_consensus" as const,
    isLiveVenue: true,
    maxProbDisagreement: 0.2,
    maxEvDisagreementR: 0.4,
    minSampleForWeighting: 20,
    slBp: 50,
    tpBp: 100,
    costs: computeCosts(s),
    expectedSnapshotId: "snap-1",
    expectedSymbol: "BTCUSDT",
    expectedTimeframe: "5",
    expectedHorizonMin: 120,
    expectedMarketRegime: "TRENDING_UP",
    maxForecastAgeS: 60,
    nowMs: 1_700_000_010_000,
    ...overrides,
  };
}

function seedUptrendBars(eng: Engine, symbol = "BTCUSDT", fresh = true) {
  const st = eng.store.get(symbol);
  const t0 = Date.now() - 210 * 300_000;
  for (let i = 0; i < 200; i++) {
    const wave = Math.sin(i * 0.9) * (i < 160 ? 60 : 18);
    const p = 60_000 + i * 22 + wave;
    st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 25, l: p - 25, c: p, v: 100, turnover: p * 100, closed: true });
  }
  const lastPrice = Number(st.bars["5"]?.at(-1)?.c || 64400);
  st.ticker = { lastPrice };
  st.ticker_ts = fresh ? Date.now() / 1000 : Date.now() / 1000 - 120;
  st.bids = [[lastPrice - 1, 10]];
  st.asks = [[lastPrice + 1, 10]];
  st.book_ts = Date.now() / 1000;
  return { st, t0, lastPrice };
}

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctb-dual-ai-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  return {
    dir,
    cleanup: () => {
      closeDb();
      if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
      else process.env.CALIBRAIN_DATA_DIR = prevDir;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("Phase 2 consensus unit matrix: agreement, disagreement, partial, neutral, snapshot/freshness, schema, fallback", () => {
  const relEmpty = computeProviderReliability([], 20);

  // 1. Both agree LONG (paper venue allows uncalibrated with equal weights & null confidence)
  const agreeLong = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
    ],
    relEmpty,
    makePolicy({ isLiveVenue: false })
  );
  assert.equal(agreeLong.status, "AGREEMENT");
  assert.equal(agreeLong.direction, "LONG");
  assert.equal(agreeLong.authorized, true);
  assert.equal(agreeLong.calibrated, false);
  assert.equal(agreeLong.confidence, null); // uncalibrated raw average must not pretend to be calibrated confidence
  assert.equal(agreeLong.calibrationVersions.gemini, "uncalibrated");
  assert.equal(agreeLong.calibrationVersions.apple, "uncalibrated");

  // Same uncalibrated agreement on LIVE venue must be blocked when requireCalibrationForLive defaults to true
  const agreeLongLiveUncal = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
    ],
    relEmpty,
    makePolicy({ isLiveVenue: true })
  );
  assert.equal(agreeLongLiveUncal.status, "AGREEMENT");
  assert.equal(agreeLongLiveUncal.authorized, false);
  assert.equal(agreeLongLiveUncal.allowPaperOnly, true);
  assert.equal(agreeLongLiveUncal.integrityImpact, "restricted");
  assert.equal(agreeLongLiveUncal.calibrationRequiredForLive, true);

  // 2. Both agree SHORT (paper venue)
  const agreeShort = evaluateConsensus(
    [
      parsedForecast("gemini", 0.2, 0.65, 0.62, 0.23, 0.28),
      parsedForecast("apple", 0.22, 0.63, 0.58, 0.27, 0.32),
    ],
    relEmpty,
    makePolicy({ isLiveVenue: false })
  );
  assert.equal(agreeShort.status, "AGREEMENT");
  assert.equal(agreeShort.direction, "SHORT");
  assert.equal(agreeShort.authorized, true);

  // 3. Direct directional disagreement (LONG vs SHORT)
  const disagree = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
      parsedForecast("apple", 0.2, 0.65, 0.62, 0.23, 0.28),
    ],
    relEmpty,
    makePolicy()
  );
  assert.equal(disagree.status, "DISAGREEMENT");
  assert.equal(disagree.direction, "NEUTRAL");
  assert.equal(disagree.authorized, false);
  assert.ok((disagree.disagreementScore ?? 0) >= 0.75);

  // 4. Partial agreement (directional + neutral)
  const partial = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.22, 0.63, 0.68),
      parsedForecast("apple", 0.35, 0.35, 0.35, 0.35, 0.5),
    ],
    relEmpty,
    makePolicy()
  );
  assert.equal(partial.status, "PARTIAL_AGREEMENT");
  assert.equal(partial.direction, "NEUTRAL");
  assert.equal(partial.authorized, false);

  // 5. Both neutral -> AGREEMENT with NEUTRAL (no directional trade)
  const bothNeutral = evaluateConsensus(
    [
      parsedForecast("gemini", 0.35, 0.35, 0.35, 0.35, 0.5),
      parsedForecast("apple", 0.35, 0.35, 0.35, 0.35, 0.5),
    ],
    relEmpty,
    makePolicy()
  );
  assert.equal(bothNeutral.status, "AGREEMENT");
  assert.equal(bothNeutral.direction, "NEUTRAL");
  assert.equal(bothNeutral.authorized, false);

  // 6. Different snapshot IDs rejected
  const snapMismatch = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7, { snapshotId: "snap-1" }),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68, { snapshotId: "snap-OTHER" }),
    ],
    relEmpty,
    makePolicy({ expectedSnapshotId: "snap-1" })
  );
  assert.equal(snapMismatch.authorized, false);
  assert.equal(snapMismatch.status, "PROVIDER_FAILURE");
  assert.ok(snapMismatch.unavailableOrFailed.some((u) => u.provider === "apple" && /snapshot mismatch/i.test(u.error || "")));

  // 7. Stale forecast & future forecast rejected
  const stale = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7, { forecastTs: 1_700_000_000_000 }),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68, { forecastTs: 1_699_999_000_000 }),
    ],
    relEmpty,
    makePolicy({ nowMs: 1_700_000_010_000, maxForecastAgeS: 60 })
  );
  assert.equal(stale.authorized, false);
  assert.ok(stale.unavailableOrFailed.some((u) => u.provider === "apple" && /stale forecast/i.test(u.error || "")));

  const future = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7, { forecastTs: 1_700_000_500_000 }),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68, { forecastTs: 1_700_000_000_000 }),
    ],
    relEmpty,
    makePolicy({ nowMs: 1_700_000_010_000, maxForecastAgeS: 60 })
  );
  assert.equal(future.authorized, false);
  assert.ok(future.unavailableOrFailed.some((u) => u.provider === "gemini" && /future forecast/i.test(u.error || "")));

  // 8. Confidence mismatch (same direction, prob diff > threshold)
  const confMismatch = evaluateConsensus(
    [
      parsedForecast("gemini", 0.82, 0.08, 0.1, 0.75, 0.9),
      parsedForecast("apple", 0.45, 0.3, 0.28, 0.47, 0.53),
    ],
    relEmpty,
    makePolicy({ maxProbDisagreement: 0.2 })
  );
  assert.equal(confMismatch.status, "PARTIAL_AGREEMENT");
  assert.equal(confMismatch.authorized, false);
  assert.ok((confMismatch.probabilityDisagreement ?? 0) > 0.2);

  // 9. Single-provider fallback disabled vs enabled
  const fbDisabled = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7),
      { provider: "apple", status: "unavailable", latencyMs: 0, parsed: null, error: "macOS required" },
    ],
    relEmpty,
    makePolicy({ operatingMode: "DUAL_PROVIDER_REQUIRED", fallbackPolicy: "require_dual_consensus" })
  );
  assert.equal(fbDisabled.authorized, false);
  assert.equal(fbDisabled.status, "PROVIDER_FAILURE");

  const fbEnabled = evaluateConsensus(
    [
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7),
      { provider: "apple", status: "unavailable", latencyMs: 0, parsed: null, error: "macOS required" },
    ],
    relEmpty,
    makePolicy({ operatingMode: "SINGLE_PROVIDER_FALLBACK", fallbackPolicy: "allow_single_provider" })
  );
  assert.equal(fbEnabled.authorized, true);
  assert.equal(fbEnabled.mode, "single_provider_fallback");
  assert.equal(fbEnabled.integrityImpact, "caution");

  // 10. Negative net EV even when both providers lean LONG
  const highCost = makePolicy();
  const negEv = evaluateConsensus(
    [
      parsedForecast("gemini", 0.24, 0.62, 0.2, 0.66, 0.56),
      parsedForecast("apple", 0.25, 0.61, 0.21, 0.65, 0.55),
    ],
    relEmpty,
    highCost
  );
  assert.ok((negEv.combinedEvLong ?? 0) < 0);
});

test("Phase 2 calibration: chronological reliability with log loss and per-regime stats", () => {
  const obs: ProviderOutcomeObservation[] = [];
  for (let i = 0; i < 25; i++) {
    obs.push({
      provider: "gemini",
      predictedPUp: i % 2 === 0 ? 0.85 : 0.15,
      actualUp: i % 2 === 0 ? 1 : 0,
      predictedSide: i % 2 === 0 ? "long" : "short",
      sideWon: 1,
      responded: true,
      ts: 1000 + i * 10,
      marketRegime: i < 15 ? "TRENDING_UP" : "RANGING",
    });
    obs.push({
      provider: "apple",
      predictedPUp: i % 2 === 0 ? 0.2 : 0.8,
      actualUp: i % 2 === 0 ? 1 : 0,
      predictedSide: i % 2 === 0 ? "short" : "long",
      sideWon: 0,
      responded: true,
      ts: 1000 + i * 10,
      marketRegime: i < 15 ? "TRENDING_UP" : "RANGING",
    });
  }
  const rel = computeProviderReliability(obs, 20);
  assert.equal(rel.gemini.calibrated, true);
  assert.equal(rel.apple.calibrated, true);
  assert.ok(rel.gemini.logLoss != null && rel.apple.logLoss != null);
  assert.ok(rel.gemini.logLoss! < rel.apple.logLoss!);
  assert.ok(rel.gemini.brierScore! < rel.apple.brierScore!);
  assert.ok(rel.gemini.weight > rel.apple.weight);
  assert.equal(rel.gemini.regimeStats.TRENDING_UP.sampleSize, 15);
  assert.equal(rel.gemini.regimeStats.RANGING.sampleSize, 10);
  assert.equal(rel.gemini.regimeStats.TRENDING_UP.directionAccuracy, 1);

  const insufficient = computeProviderReliability(obs.slice(0, 6), 20);
  assert.equal(insufficient.gemini.calibrated, false);
  assert.equal(insufficient.gemini.calibrationVersion, "uncalibrated");
  assert.equal(insufficient.gemini.logLoss, null);
  assert.equal(insufficient.gemini.weight, 1.0);
});

test("Phase 2 parallel orchestration: timeout abort cancellation & duplicate-request deduplication", async () => {
  let abortedObserved = false;
  let calls = 0;
  const dedupeMap = new Map<string, Promise<ProviderForecastInput[]>>();
  const specs = [
    {
      provider: "gemini",
      model: "gemini-mock",
      available: true,
      forecast: async (snap: Record<string, any>) => {
        calls++;
        snap.mutated = true;
        return parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7).parsed!;
      },
    },
    {
      provider: "apple",
      model: "apple-mock",
      available: true,
      forecast: async (snap: Record<string, any>, signal: AbortSignal) => {
        assert.equal(snap.mutated, undefined, "isolated clone must not leak mutations");
        return await new Promise<any>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            abortedObserved = true;
            reject(new Error("apple aborted on timeout"));
          });
        });
      },
    },
  ];
  const [r1, r2] = await Promise.all([
    runIndependentConsensusForecast({ snapshot_id: "snap-dedupe", price: 64000 }, specs, 80, {
      snapshotId: "snap-dedupe",
      dedupeKey: "snap-dedupe:5",
      dedupeMap,
    }),
    runIndependentConsensusForecast({ snapshot_id: "snap-dedupe", price: 64000 }, specs, 80, {
      snapshotId: "snap-dedupe",
      dedupeKey: "snap-dedupe:5",
      dedupeMap,
    }),
  ]);
  assert.equal(calls, 1, "duplicate concurrent requests with same dedupeKey must share one execution");
  assert.equal(abortedObserved, true, "timed-out provider must receive AbortSignal abort");
  assert.equal(r1[1].status, "timeout");
  assert.equal(r1[1].aborted, true);
  assert.deepEqual(r1.map((x) => x.status), r2.map((x) => x.status));
});

test("Phase 2 Engine integration: dual-AI consensus, SQLite persistence, Neural Core events, redaction, strategy conflict, negative EV, protective exits", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_single_provider_fallback_enabled = false;
    s.trading_enabled = false;
    s.strategy_selection_enabled = true;
    s.consensus_timeout_s = 2;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    const { t0 } = seedUptrendBars(eng, "BTCUSDT", true);

    // 1. Both mocked providers run concurrently, agree LONG, persist to SQLite and emit Neural Core events
    let geminiSeenSnapId: string | null = null;
    let appleSeenSnapId: string | null = null;
    let geminiSawStrategy: any = null;
    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-mock",
        forecast: async (snap) => {
          geminiSeenSnapId = snap.snapshot_id;
          geminiSawStrategy = snap.selected_strategy;
          return rawForecast(0.64, 0.21, 0.18, 0.67, 0.74);
        },
      },
      apple: {
        available: true,
        model: "apple-mock",
        forecast: async (snap) => {
          appleSeenSnapId = snap.snapshot_id;
          return rawForecast(0.6, 0.25, 0.22, 0.63, 0.7);
        },
      },
    };
    const decAgree = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 100 * 300_000 });
    assert.ok(decAgree);
    assert.ok(geminiSeenSnapId && geminiSeenSnapId === appleSeenSnapId, "both providers must receive identical snapshot_id");
    assert.ok(geminiSawStrategy && "strategy_id" in geminiSawStrategy, "strategy selection must precede AI inference");
    assert.equal(decAgree.decision_json.consensus_status, "AGREEMENT");
    assert.equal(decAgree.decision_json.consensus_direction, "LONG");
    assert.equal(decAgree.decision_json.consensus_authorized, true);
    assert.equal(decAgree.decision_json.consensus_calibrated, false);

    // Verify SQLite persistence
    const dbRows = readConsensusDb({ symbol: "BTCUSDT", limit: 10 });
    assert.equal(dbRows.length, 1);
    assert.equal(dbRows[0].decision_id, decAgree.id);
    assert.equal(dbRows[0].status, "AGREEMENT");
    assert.equal(dbRows[0].snapshot_id, geminiSeenSnapId);

    // Verify Neural Core emitted AI_GEMINI, AI_APPLE, AI_CONSENSUS
    const ncSnap = eng.getNeuralCoreSnapshot("BTCUSDT");
    const stages = new Set(ncSnap.events.map((e) => e.stage));
    assert.ok(stages.has("AI_GEMINI"));
    assert.ok(stages.has("AI_APPLE"));
    assert.ok(stages.has("AI_CONSENSUS"));
    assert.ok(stages.has("STRATEGY_SELECTION"));

    // 2. Direct disagreement blocks entry even if strategy is eligible
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.64, 0.21, 0.18, 0.67, 0.74) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.18, 0.67, 0.64, 0.21, 0.26) },
    };
    const decDisagree = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 101 * 300_000 });
    assert.ok(decDisagree);
    assert.equal(decDisagree.decision_json.consensus_status, "DISAGREEMENT");
    assert.equal(decDisagree.decision_json.consensus_authorized, false);
    assert.equal(decDisagree.action, "flat");

    // 3. Provider error with fake secret leaks NO API key into error/Neural Core/SQLite
    const fakeKey = "AIzaSyTESTSECRETKEY1234567890";
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => { throw new Error(`API failed key=${fakeKey}`); } },
      apple: { available: true, model: "apple-mock", forecast: async () => { throw new Error("Apple unavailable"); } },
    };
    const decErr = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 102 * 300_000 });
    assert.ok(decErr);
    assert.equal(decErr.error_kind, "model_error");
    assert.ok(!String(decErr.error_msg || "").includes(fakeKey), "secret must be redacted from error_msg");
    const dbAfterErr = readConsensusDb({ symbol: "BTCUSDT", limit: 10 });
    assert.ok(!JSON.stringify(dbAfterErr).includes(fakeKey), "secret must not persist to consensus_records");

    // 4. Negative net EV blocks entry even with DUAL AGREEMENT
    eng.s.min_edge_r = 0.15;
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.32, 0.52, 0.25, 0.58, 0.55) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.31, 0.53, 0.26, 0.57, 0.54) },
    };
    const decNegEv = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 103 * 300_000 });
    assert.ok(decNegEv);
    assert.equal(decNegEv.action, "flat");

    // 5. Strategy version mismatch & consensus_authorized=false block executeSignal() while protective killAll() works during provider outage
    let ordersPlaced = 0;
    let closedCalled = false;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [{ symbol: "BTCUSDT", side: "long", size: 0.05, entry_price: 60000, mark_price: 64000, unrealised_pnl: 200 }],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      cancelAll: async () => ({ cancelledSymbols: ["BTCUSDT"] }),
      closePositionMarket: async () => {
        closedCalled = true;
        return { closed: true, order: { orderId: "close-1" }, remainingSize: 0, prevPosition: { symbol: "BTCUSDT", mark_price: 64000, unrealised_pnl: 200 } };
      },
      placeOrder: async () => {
        ordersPlaced++;
        throw new Error("should not place order when blocked");
      },
    } as any;
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal({
      id: 999,
      run_id: eng.run.id,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "consensus",
      action: "long",
      price: 64000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 120,
      latency_ms: 50,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: {
        consensus_mode: "DUAL_PROVIDER_REQUIRED",
        consensus_status: "DISAGREEMENT",
        consensus_authorized: false,
        consensus_reasons: ["provider direction disagreement"],
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_selection_status: "SELECTED",
      },
      state_json: null,
      label_json: null,
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });
    assert.equal(ordersPlaced, 0);

    // Strategy version mismatch rejected
    await (eng as any).executeSignal({
      id: 1000,
      run_id: eng.run.id,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "consensus",
      action: "long",
      price: 64000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 120,
      latency_ms: 50,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: {
        consensus_mode: "DUAL_PROVIDER_REQUIRED",
        consensus_status: "AGREEMENT",
        consensus_authorized: true,
        strategy_id: "trend-momentum-v1",
        strategy_version: "99.9.9-stale",
        strategy_selection_status: "SELECTED",
        strategy_directional_preference: "LONG",
      },
      state_json: null,
      label_json: null,
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });
    assert.equal(ordersPlaced, 0);

    // Protective exit via killAll works even while both providers are down
    await eng.killAll("provider outage protective test");
    assert.equal(closedCalled, true, "protective exit must remain unaffected during provider outage");

    // 6. Strategy direction conflict blocks trade even when both providers agree SHORT in an uptrend
    eng.haltedReason = null;
    eng.s.trading_enabled = false;
    eng.s.adaptive_strategy_mode = "pinned";
    eng.s.pinned_strategy_id = "trend-momentum-v1";
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.18, 0.67, 0.64, 0.21, 0.26) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.2, 0.65, 0.61, 0.24, 0.29) },
    };
    const decConflict = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 104 * 300_000 });
    assert.ok(decConflict);
    assert.equal(decConflict.decision_json.consensus_status, "AGREEMENT");
    assert.equal(decConflict.decision_json.consensus_direction, "SHORT");
    assert.equal(decConflict.decision_json.strategy_direction_compatible, false);
    assert.equal(decConflict.action, "flat");
    eng.s.adaptive_strategy_mode = "auto";
    eng.s.pinned_strategy_id = "";

    // 7. Single-provider fallback explicitly enabled vs disabled
    eng.s.consensus_mode = "SINGLE_PROVIDER_FALLBACK";
    eng.s.consensus_single_provider_fallback_enabled = true;
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.64, 0.21, 0.18, 0.67, 0.74) },
      apple: { available: false, unavailableReason: "macOS required", forecast: async () => rawForecast(0.5, 0.3, 0.3, 0.5, 0.5) },
    };
    const decFb = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 105 * 300_000 });
    assert.ok(decFb);
    assert.equal(decFb.decision_json.consensus_authorized, true);
    assert.equal(decFb.decision_json.consensus_fallback_policy, "allow_single_provider");

    // Replay determinism check on identical inputs
    const p1 = evaluateConsensus(
      [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68)],
      {},
      makePolicy()
    );
    const p2 = evaluateConsensus(
      [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68)],
      {},
      makePolicy()
    );
    assert.deepEqual(
      { s: p1.status, d: p1.direction, ev: p1.combinedExpectedValue, ds: p1.disagreementScore },
      { s: p2.status, d: p2.direction, ev: p2.combinedExpectedValue, ds: p2.disagreementScore }
    );

    eng.stop();
  } finally {
    cleanup();
  }
});

function makeCalibratedObs(providers: string[], count = 25, baseTs = 1_699_000_000_000): ProviderOutcomeObservation[] {
  const obs: ProviderOutcomeObservation[] = [];
  for (const provider of providers) {
    for (let i = 0; i < count; i++) {
      const up = i % 2 === 0;
      obs.push({
        provider,
        predictedPUp: up ? 0.78 : 0.22,
        actualUp: up ? 1 : 0,
        predictedSide: up ? "long" : "short",
        sideWon: 1,
        responded: true,
        ts: baseTs + i * 60_000,
        marketRegime: "TRENDING_UP",
      });
    }
  }
  return obs;
}

test("Phase 2.1 EV & probability disagreement hard authorization gates and exact boundaries", () => {
  const relBoth = computeProviderReliability(makeCalibratedObs(["gemini", "apple"], 25), 20);
  const basePolicy = makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.2, maxEvDisagreementR: 0.4 });

  // 1. Both LONG with EV diff below threshold -> authorized
  const longOk = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
    ],
    relBoth,
    basePolicy
  );
  assert.equal(longOk.status, "AGREEMENT");
  assert.equal(longOk.direction, "LONG");
  assert.equal(longOk.authorized, true);
  assert.equal(longOk.integrityImpact, "none");
  assert.ok((longOk.evDisagreementR ?? 99) <= basePolicy.maxEvDisagreementR);

  // 2. Both SHORT with EV diff below threshold -> authorized
  const shortOk = evaluateConsensus(
    [
      parsedForecast("gemini", 0.2, 0.65, 0.62, 0.23, 0.28),
      parsedForecast("apple", 0.22, 0.63, 0.58, 0.27, 0.32),
    ],
    relBoth,
    basePolicy
  );
  assert.equal(shortOk.status, "AGREEMENT");
  assert.equal(shortOk.direction, "SHORT");
  assert.equal(shortOk.authorized, true);

  // 3. LONG EV disagreement above threshold blocks authorization (even with high combined EV and matching pUp)
  const longEvHigh = evaluateConsensus(
    [
      parsedForecast("gemini", 0.72, 0.14, 0.2, 0.65, 0.7),
      parsedForecast("apple", 0.52, 0.34, 0.2, 0.65, 0.7),
    ],
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.5, maxEvDisagreementR: 0.4 })
  );
  assert.equal(longEvHigh.authorized, false);
  assert.equal(longEvHigh.allowPaperOnly, true);
  assert.equal(longEvHigh.integrityImpact, "restricted");
  assert.equal(longEvHigh.status, "PARTIAL_AGREEMENT");
  assert.ok((longEvHigh.combinedEvLong ?? 0) > 0, "high combined EV must NOT override excessive EV disagreement");
  assert.ok((longEvHigh.evDisagreementLongR ?? 0) > 0.4);
  assert.equal(longEvHigh.maxEvDisagreementR, 0.4);
  assert.ok(longEvHigh.reasons.some((r) => /EV disagreement.*max 0\.4R/i.test(r)));

  // 4. SHORT EV disagreement above threshold blocks authorization
  const shortEvHigh = evaluateConsensus(
    [
      parsedForecast("gemini", 0.2, 0.65, 0.72, 0.14, 0.3),
      parsedForecast("apple", 0.2, 0.65, 0.52, 0.34, 0.3),
    ],
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.5, maxEvDisagreementR: 0.4 })
  );
  assert.equal(shortEvHigh.authorized, false);
  assert.equal(shortEvHigh.integrityImpact, "restricted");
  assert.ok((shortEvHigh.evDisagreementShortR ?? 0) > 0.4);
  assert.ok(shortEvHigh.reasons.some((r) => /EV disagreement.*S=.*max 0\.4R/i.test(r)));

  // 5. Missing EV / bracket rejected explicitly (never treated as zero)
  const missingBracket = parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68);
  delete (missingBracket.parsed as any).short_bracket;
  const missingEvRes = evaluateConsensus(
    [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), missingBracket],
    relBoth,
    basePolicy
  );
  assert.equal(missingEvRes.authorized, false);
  assert.notEqual(missingEvRes.evDisagreementR, 0);
  assert.equal(missingEvRes.status, "PROVIDER_FAILURE");

  // 6. Exact EV disagreement boundary (allowed) vs just above threshold (blocked)
  const gLongEv = bracketEv({ target_first: 0.62, stop_first: 0.23, neither: 0.15 }, basePolicy.slBp, basePolicy.tpBp, basePolicy.costs);
  const aLongEv = bracketEv({ target_first: 0.52, stop_first: 0.33, neither: 0.15 }, basePolicy.slBp, basePolicy.tpBp, basePolicy.costs);
  const exactEvDiff = Math.round(Math.abs(gLongEv - aLongEv) * 10000) / 10000;
  assert.ok(exactEvDiff > 0);
  const evExact = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.7),
      parsedForecast("apple", 0.52, 0.33, 0.2, 0.65, 0.7),
    ],
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.5, maxEvDisagreementR: exactEvDiff })
  );
  assert.equal(evExact.evDisagreementR, exactEvDiff);
  assert.equal(evExact.authorized, true);

  const evJustAbove = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.7),
      parsedForecast("apple", 0.52, 0.33, 0.2, 0.65, 0.7),
    ],
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.5, maxEvDisagreementR: Number((exactEvDiff - 0.0001).toFixed(4)) })
  );
  assert.equal(evJustAbove.authorized, false);
  assert.equal(evJustAbove.integrityImpact, "restricted");

  // 7. Exact probability disagreement boundary (allowed) vs just above threshold (blocked)
  const probPair = [
    parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.75),
    parsedForecast("apple", 0.6, 0.25, 0.2, 0.65, 0.55),
  ];
  const probExact = evaluateConsensus(
    probPair,
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.2, maxEvDisagreementR: 0.5 })
  );
  assert.equal(probExact.probabilityDisagreement, 0.2);
  assert.equal(probExact.authorized, true);

  const probAbove = evaluateConsensus(
    probPair,
    relBoth,
    makePolicy({ isLiveVenue: true, maxProbDisagreement: 0.1999, maxEvDisagreementR: 0.5 })
  );
  assert.equal(probAbove.probabilityDisagreement, 0.2);
  assert.equal(probAbove.maxProbDisagreement, 0.1999);
  assert.equal(probAbove.authorized, false);
  assert.equal(probAbove.integrityImpact, "restricted");
  assert.ok(probAbove.reasons.some((r) => /probability disagreement 0\.2000 > max 0\.1999/i.test(r)));
});

test("Phase 2.1 calibration authorization policy, no self-declaration, and chronological cutoffTs", () => {
  const pair = [
    parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
    parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
  ];

  // Both calibrated -> live authorized
  const relBoth = computeProviderReliability(makeCalibratedObs(["gemini", "apple"], 25), 20);
  const bothCal = evaluateConsensus(pair, relBoth, makePolicy({ isLiveVenue: true, requireCalibrationForLive: true }));
  assert.equal(bothCal.calibrated, true);
  assert.equal(bothCal.authorized, true);
  assert.ok(bothCal.confidence != null);

  // Gemini calibrated, Apple uncalibrated -> live blocked
  const relGeminiOnly = computeProviderReliability(makeCalibratedObs(["gemini"], 25), 20);
  const gOnly = evaluateConsensus(pair, relGeminiOnly, makePolicy({ isLiveVenue: true, requireCalibrationForLive: true }));
  assert.equal(gOnly.calibrated, false);
  assert.equal(gOnly.authorized, false);
  assert.equal(gOnly.integrityImpact, "restricted");
  assert.ok(gOnly.reasons.some((r) => /insufficient calibration.*apple/i.test(r)));

  // Apple calibrated, Gemini uncalibrated -> live blocked
  const relAppleOnly = computeProviderReliability(makeCalibratedObs(["apple"], 25), 20);
  const aOnly = evaluateConsensus(pair, relAppleOnly, makePolicy({ isLiveVenue: true, requireCalibrationForLive: true }));
  assert.equal(aOnly.calibrated, false);
  assert.equal(aOnly.authorized, false);
  assert.ok(aOnly.reasons.some((r) => /insufficient calibration.*gemini/i.test(r)));

  // Both uncalibrated (missing observations) -> live blocked when true, allowed uncalibrated when false
  const relNone = computeProviderReliability([], 20);
  const bothUncalBlocked = evaluateConsensus(pair, relNone, makePolicy({ isLiveVenue: true, requireCalibrationForLive: true }));
  assert.equal(bothUncalBlocked.authorized, false);
  assert.equal(bothUncalBlocked.allowPaperOnly, true);

  const bothUncalAllowed = evaluateConsensus(pair, relNone, makePolicy({ isLiveVenue: true, requireCalibrationForLive: false }));
  assert.equal(bothUncalAllowed.authorized, true);
  assert.equal(bothUncalAllowed.calibrated, false);
  assert.equal(bothUncalAllowed.confidence, null);
  assert.equal(bothUncalAllowed.weightsUsed.gemini, bothUncalAllowed.weightsUsed.apple);

  // Insufficient sample size (19 < 20)
  const relShort = computeProviderReliability(makeCalibratedObs(["gemini", "apple"], 19), 20);
  assert.equal(relShort.gemini.calibrated, false);
  assert.equal(relShort.apple.calibrated, false);
  const shortRes = evaluateConsensus(pair, relShort, makePolicy({ isLiveVenue: true, requireCalibrationForLive: true }));
  assert.equal(shortRes.authorized, false);

  // Self-declared calibrated=true on provider input cannot bypass missing empirical reliability
  const selfDeclared = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72, { calibrated: true, calibrationVersion: "fake-v99" }),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68, { calibrated: true, calibrationVersion: "fake-v99" }),
    ],
    relNone,
    makePolicy({ isLiveVenue: true, requireCalibrationForLive: true })
  );
  assert.equal(selfDeclared.calibrated, false);
  assert.equal(selfDeclared.authorized, false);
  assert.equal(selfDeclared.calibrationVersions.gemini, "uncalibrated");
  assert.equal(selfDeclared.calibrationVersions.apple, "uncalibrated");

  // Chronological cutoffTs must exclude future observations
  const pastObs = makeCalibratedObs(["gemini", "apple"], 10, 1_000_000);
  const futureObs = makeCalibratedObs(["gemini", "apple"], 20, 2_000_000);
  const relCutoff = computeProviderReliability([...futureObs, ...pastObs], 20, 1_999_999);
  assert.equal(relCutoff.gemini.sampleSize, 10);
  assert.equal(relCutoff.gemini.calibrated, false);
  assert.equal(relCutoff.apple.sampleSize, 10);
  assert.equal(relCutoff.apple.calibrated, false);
});

test("Phase 2.1 exact provider identity and metadata completeness validation", () => {
  const relBoth = computeProviderReliability(makeCalibratedObs(["gemini", "apple"], 25), 20);
  const pol = makePolicy({ isLiveVenue: true, requireProviderMetadata: true, requiredProviders: ["gemini", "apple"] });

  // Valid: 1 Gemini + 1 Apple
  const valid = evaluateConsensus(
    [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68)],
    relBoth,
    pol
  );
  assert.equal(valid.providerIdentityValid, true);
  assert.equal(valid.authorized, true);

  // 2 Gemini -> rejected
  const twoGemini = evaluateConsensus(
    [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("gemini", 0.58, 0.27, 0.22, 0.63, 0.68)],
    relBoth,
    pol
  );
  assert.equal(twoGemini.providerIdentityValid, false);
  assert.equal(twoGemini.authorized, false);
  assert.equal(twoGemini.mode, "no_valid_forecast");
  assert.equal(twoGemini.blendedParsed, null);

  // 2 Apple -> rejected
  const twoApple = evaluateConsensus(
    [parsedForecast("apple", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68)],
    relBoth,
    pol
  );
  assert.equal(twoApple.providerIdentityValid, false);
  assert.equal(twoApple.authorized, false);

  // Missing Gemini -> rejected
  const missingGemini = evaluateConsensus([parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68)], relBoth, pol);
  assert.equal(missingGemini.providerIdentityValid, false);
  assert.equal(missingGemini.authorized, false);

  // Missing Apple -> rejected
  const missingApple = evaluateConsensus([parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72)], relBoth, pol);
  assert.equal(missingApple.providerIdentityValid, false);
  assert.equal(missingApple.authorized, false);

  // Unknown provider -> rejected
  const unknownProv = evaluateConsensus(
    [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("openai", 0.58, 0.27, 0.22, 0.63, 0.68)],
    relBoth,
    pol
  );
  assert.equal(unknownProv.providerIdentityValid, false);
  assert.equal(unknownProv.authorized, false);

  // Missing provider ID -> rejected
  const blankId = evaluateConsensus(
    [parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72), parsedForecast("   ", 0.58, 0.27, 0.22, 0.63, 0.68)],
    relBoth,
    pol
  );
  assert.equal(blankId.providerIdentityValid, false);
  assert.equal(blankId.authorized, false);

  // Duplicate provider alongside both required -> rejected
  const dupExtra = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
      parsedForecast("gemini", 0.6, 0.25, 0.2, 0.65, 0.7),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
    ],
    relBoth,
    pol
  );
  assert.equal(dupExtra.providerIdentityValid, false);
  assert.equal(dupExtra.authorized, false);

  // Missing snapshotId -> rejected
  const missingSnap = evaluateConsensus(
    [
      parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72, { snapshotId: undefined }),
      parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68),
    ],
    relBoth,
    pol
  );
  assert.equal(missingSnap.authorized, false);
  assert.equal(missingSnap.status, "PROVIDER_FAILURE");

  // Mismatched snapshotId, horizon, regime, symbol, timeframe -> each rejected
  const mismatchCases: Array<Partial<ProviderForecastInput>> = [
    { snapshotId: "snap-DIFF" },
    { horizonMin: 60 },
    { marketRegime: "RANGING" },
    { symbol: "ETHUSDT" },
    { timeframe: "15" },
  ];
  for (const ov of mismatchCases) {
    const res = evaluateConsensus(
      [
        parsedForecast("gemini", 0.62, 0.23, 0.2, 0.65, 0.72),
        parsedForecast("apple", 0.58, 0.27, 0.22, 0.63, 0.68, ov),
      ],
      relBoth,
      pol
    );
    assert.equal(res.authorized, false, `expected rejection for mismatch ${JSON.stringify(ov)}`);
    assert.equal(res.status, "PROVIDER_FAILURE");
  }
});

test("Phase 2.1 Engine integration: EV/prob disagreement blocks entry, live calibration policy, SQLite thresholds, Neural Core, executeSignal strict gate", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_single_provider_fallback_enabled = false;
    s.consensus_max_ev_disagreement_r = 0.4;
    s.consensus_max_prob_disagreement = 0.2;
    s.consensus_require_calibration_for_live = true;
    s.trading_enabled = false;
    s.strategy_selection_enabled = true;
    s.consensus_timeout_s = 2;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    const { t0 } = seedUptrendBars(eng, "BTCUSDT", true);

    // 1. Excessive EV disagreement prevents entry, escalates integrity to RESTRICTED, persists thresholds & emits Neural Core event
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.72, 0.14, 0.2, 0.65, 0.72) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.52, 0.34, 0.2, 0.65, 0.7) },
    };
    const decEvBlock = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 110 * 300_000 });
    assert.ok(decEvBlock);
    assert.equal(decEvBlock.action, "flat");
    assert.equal(decEvBlock.decision_json.consensus_authorized, false);
    assert.equal(decEvBlock.decision_json.consensus_max_ev_disagreement_r, 0.4);
    assert.ok((decEvBlock.decision_json.consensus_ev_disagreement_r ?? 0) > 0.4);
    assert.equal(decEvBlock.decision_json.consensus_provider_identity_valid, true);
    assert.equal(decEvBlock.decision_json.integrity_state, "RESTRICTED");
    const dbEv = readConsensusDb({ symbol: "BTCUSDT", limit: 5 });
    assert.equal(dbEv[0].payload?.max_ev_disagreement_r, 0.4);
    assert.ok((dbEv[0].payload?.ev_disagreement_r ?? 0) > 0.4);
    const ncEv = eng
      .getNeuralCoreSnapshot("BTCUSDT")
      .events.find((e) => e.stage === "AI_CONSENSUS" && e.eventType !== "started");
    assert.ok(ncEv && ncEv.status !== "completed");
    assert.equal(ncEv.metadata?.max_ev_disagreement_r, 0.4);

    // 2. Excessive probability disagreement prevents entry
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.6, 0.25, 0.2, 0.65, 0.85) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.58, 0.27, 0.22, 0.63, 0.55) },
    };
    const decProbBlock = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 111 * 300_000 });
    assert.ok(decProbBlock);
    assert.equal(decProbBlock.action, "flat");
    assert.equal(decProbBlock.decision_json.consensus_authorized, false);
    assert.equal(decProbBlock.decision_json.consensus_max_prob_disagreement, 0.2);
    assert.ok((decProbBlock.decision_json.consensus_probability_disagreement ?? 0) > 0.2);

    // 3. Uncalibrated LIVE venue blocked when require_calibration_for_live=true, allowed (uncalibrated) when false
    eng.s.venue = "binance";
    eng.s.consensus_require_calibration_for_live = true;
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.62, 0.23, 0.2, 0.65, 0.72) },
      apple: { available: true, model: "apple-mock", forecast: async () => rawForecast(0.58, 0.27, 0.22, 0.63, 0.68) },
    };
    const decLiveBlocked = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 112 * 300_000 });
    assert.ok(decLiveBlocked);
    assert.equal(decLiveBlocked.action, "flat");
    assert.equal(decLiveBlocked.decision_json.consensus_authorized, false);
    assert.equal(decLiveBlocked.decision_json.consensus_calibration_required_for_live, true);
    assert.equal(decLiveBlocked.decision_json.consensus_calibrated, false);

    eng.s.consensus_require_calibration_for_live = false;
    const decLiveAllowed = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 113 * 300_000 });
    assert.ok(decLiveAllowed);
    assert.equal(decLiveAllowed.decision_json.consensus_authorized, true);
    assert.equal(decLiveAllowed.decision_json.consensus_calibrated, false);
    assert.equal(decLiveAllowed.decision_json.consensus_calibration_required_for_live, false);

    // 4. executeSignal() rejects missing consensus_authorized or non-AGREEMENT in DUAL_PROVIDER_REQUIRED
    let ordersPlaced = 0;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      placeOrder: async () => {
        ordersPlaced++;
        throw new Error("should not place order");
      },
    } as any;
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal({
      id: 2001,
      run_id: eng.run.id,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "consensus",
      action: "long",
      price: 64000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 120,
      latency_ms: 50,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: {
        consensus_mode: "DUAL_PROVIDER_REQUIRED",
        consensus_status: "PARTIAL_AGREEMENT",
        consensus_authorized: true, // even if corrupted flag says true, non-AGREEMENT must block
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_selection_status: "SELECTED",
      },
      state_json: null,
      label_json: null,
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });
    assert.equal(ordersPlaced, 0);

    await (eng as any).executeSignal({
      id: 2002,
      run_id: eng.run.id,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "consensus",
      action: "long",
      price: 64000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 120,
      latency_ms: 50,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: {
        consensus_mode: "DUAL_PROVIDER_REQUIRED",
        consensus_status: "AGREEMENT",
        // consensus_authorized omitted -> must block!
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_selection_status: "SELECTED",
      },
      state_json: null,
      label_json: null,
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });
    assert.equal(ordersPlaced, 0);

    eng.stop();
  } finally {
    cleanup();
  }
});

test("Full adaptive provider selection: Engine promotes approved standby provider on identical snapshot and excludes unapproved provider", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    s.consensus_mode = "ADAPTIVE_PROVIDER";
    s.primary_provider = "gemini";
    s.consensus_secondary_provider = "openai_compatible";
    s.approved_providers = ["gemini", "openai_compatible", "apple_bridge"]; // apple is NOT approved
    s.min_providers = 2;
    s.trading_enabled = false;
    s.strategy_selection_enabled = true;
    s.consensus_timeout_s = 2;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    const { t0 } = seedUptrendBars(eng, "BTCUSDT", true);

    const seenSnaps: Record<string, string> = {};
    let appleCalled = false;
    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-mock",
        forecast: async (snap) => {
          seenSnaps.gemini = snap.snapshot_id;
          return rawForecast(0.64, 0.21, 0.18, 0.67, 0.74);
        },
      },
      openai_compatible: {
        available: true,
        model: "ollama-mock",
        forecast: async (snap) => {
          seenSnaps.openai_compatible = snap.snapshot_id;
          throw new Error("ollama connection reset");
        },
      },
      apple_bridge: {
        available: true,
        model: "apple-bridge-mock",
        forecast: async (snap) => {
          seenSnaps.apple_bridge = snap.snapshot_id;
          return rawForecast(0.61, 0.24, 0.2, 0.65, 0.71);
        },
      },
      apple: {
        available: true,
        model: "apple-unapproved",
        forecast: async () => {
          appleCalled = true;
          return rawForecast(0.9, 0.05, 0.05, 0.9, 0.9);
        },
      },
    };

    const dec = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 100 * 300_000 });
    assert.ok(dec);
    assert.equal(appleCalled, false, "unapproved provider must never be called or promoted");
    assert.ok(seenSnaps.gemini && seenSnaps.apple_bridge);
    assert.equal(seenSnaps.gemini, seenSnaps.apple_bridge, "standby fallback must use identical snapshot_id");
    assert.equal(dec.decision_json.consensus_status, "AGREEMENT");
    assert.equal(dec.decision_json.consensus_direction, "LONG");
    assert.equal(dec.decision_json.consensus_authorized, true);
    const selLog = dec.decision_json.consensus_selection_log as Array<any>;
    assert.ok(Array.isArray(selLog));
    assert.ok(selLog.some((x) => x.provider === "apple_bridge" && x.role === "fallback" && x.selected === true));
    assert.ok(selLog.some((x) => x.provider === "apple" && x.selected === false && /allowlist/.test(x.reason)));

    eng.stop();
  } finally {
    cleanup();
  }
});

