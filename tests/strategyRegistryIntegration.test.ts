import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { closeDb, initDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { AdaptiveStrategyManager } from "../server/adaptiveStrategy.ts";
import {
  StrategyRegistry,
  canPromoteStrategy,
  evaluateStrategyHealth,
  type StrategyRecord,
} from "../server/strategyRegistry.ts";
import {
  DEFENSIVE_GUARD_STRATEGY,
  MEAN_REVERSION_STRATEGY,
  ORDER_FLOW_STRATEGY,
  TREND_MOMENTUM_STRATEGY,
  VOL_BREAKOUT_STRATEGY,
} from "../server/strategyDefinitions.ts";
import {
  StrategySelector,
  checkStrategyDirectionCompatibility,
  classifyStrategyRegime,
  resolveStrategyConfigVersion,
} from "../server/strategySelector.ts";
import type { RegimeDetectionResult } from "../server/regime.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-sri-"));
}

function makeRecord(overrides: Partial<StrategyRecord> & { strategy_id: string }): StrategyRecord {
  return {
    version: "1.0.0",
    name: overrides.strategy_id,
    lifecycle_state: "ACTIVE",
    config_json: { risk_scale: 1.0, min_edge_r: 0.15 },
    symbols: [],
    markets: ["futures"],
    timeframes: ["5", "15", "60"],
    risk_profile: { risk_scale: 1.0 },
    validation_history: [{ ts: Math.floor(Date.now() / 1000) - 3600, stage: "ACTIVE", summary: "validated" }],
    performance_summary: { total_trades: 25, expectancy_r: 0.22 },
    suspended_reason: null,
    updated_at: Date.now() / 1000,
    ...overrides,
  };
}

function makeRegime(overrides: Partial<RegimeDetectionResult> = {}): RegimeDetectionResult {
  return {
    regime: "trend_up/normal_vol",
    trend_state: "trend_up",
    vol_state: "normal_vol",
    confidence: 0.8,
    trend_score: 0.65,
    efficiency_ratio: 0.48,
    vol_percentile: 0.55,
    garch_vol_ratio: 1.05,
    compression_ratio: 0.95,
    micro_stress_score: 0.1,
    summary: "trend up · normal vol",
    components: {
      dec_adx14: 28,
      h1_adx14: 30,
      dec_ema20_dist_pct: 0.55,
      h1_ema20_dist_pct: 0.9,
      h1_ema50_dist_pct: 1.2,
      spread_bp: 2.0,
      oi_change_1h_pct: 1.5,
      liq_60m_usd: 50000,
      sample_bars: 60,
    },
    ...overrides,
  };
}

function makeMarketState(overrides: Record<string, any> = {}) {
  return {
    range_position_24h_0_to_1: 0.65,
    trend_by_timeframe: {
      "5m": {
        ema20_dist_pct: 0.55,
        ema50_dist_pct: 0.9,
        adx14: 28,
        di_plus_minus_di: 14,
        rsi14: 58,
        bollinger_position_0_to_1: 0.62,
        return_last_12_bars_pct: 1.1,
        volume_vs_20bar_avg: 1.2,
        atr14_pct: 0.45,
      },
      "1h": {
        ema20_dist_pct: 0.85,
        adx14: 30,
      },
    },
    order_flow: {
      last_15m: {
        buy_usd: 250000,
        sell_usd: 150000,
        cvd_usd: 100000,
        imbalance: 0.25,
        trades: 40,
      },
    },
    order_book: {
      available: true,
      spread_bp: 2.0,
      depth_10bp_usd: 500000,
      imbalance_top5: 0.22,
    },
    derivatives: {
      funding_rate_bp: 1.2,
      open_interest_change_1h_pct: 1.8,
      freshness: {
        ticker_age_s: 1.2,
        book_age_s: 0.8,
        derivs_age_s: 10,
        derivs_fresh: true,
      },
    },
    market_regime: {
      events: ["flow_imbalance"],
    },
    ...overrides,
  };
}

test("StrategySelector: selects trend strategy in STRONG_UPTREND and is strictly deterministic", () => {
  const selector = new StrategySelector();
  const records = [
    makeRecord({ strategy_id: "trend-momentum-v1", name: "Trend Momentum", lifecycle_state: "ACTIVE" }),
    makeRecord({ strategy_id: "mean-reversion-v1", name: "Mean Reversion", lifecycle_state: "ACTIVE" }),
    makeRecord({ strategy_id: "vol-breakout-v1", name: "Breakout", lifecycle_state: "ACTIVE" }),
    makeRecord({ strategy_id: "order-flow-imbalance-v1", name: "Order Flow", lifecycle_state: "EXPERIMENTAL" }),
  ];

  const req = {
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: makeRegime(),
    marketState: makeMarketState(),
    evLongR: 0.28,
    evShortR: -0.1,
    pUp: 0.62,
    executionMode: "live" as const,
    records,
    nowMs: 1_760_000_000_000,
  };

  const r1 = selector.select(req);
  const r2 = selector.select(req);
  assert.deepEqual(r1, r2);
  assert.equal(r1.selectionStatus, "SELECTED");
  assert.equal(r1.selectedStrategyId, "trend-momentum-v1");
  assert.equal(r1.selectedStrategyVersion, "1.0.0");
  assert.equal(r1.marketRegime, "STRONG_UPTREND");
  assert.equal(r1.selectedExpectedValueR, 0.28);

  // Order-flow EXPERIMENTAL must never be eligible in live mode
  const ofCand = r1.candidates.find((c) => c.strategyId === "order-flow-imbalance-v1");
  assert.equal(ofCand?.eligible, false);
  assert.ok(ofCand?.reasons.some((r) => r.includes("EXPERIMENTAL")));
});

test("StrategySelector: selects mean reversion in RANGE_BOUND and blocks it in STRONG_UPTREND", () => {
  const selector = new StrategySelector();
  const rangeState = makeMarketState({
    trend_by_timeframe: {
      "5m": {
        ema20_dist_pct: -0.35,
        adx14: 14,
        di_plus_minus_di: -3,
        rsi14: 31,
        bollinger_position_0_to_1: 0.12,
        return_last_12_bars_pct: -0.4,
        volume_vs_20bar_avg: 0.9,
      },
      "1h": { ema20_dist_pct: -0.1, adx14: 15 },
    },
  });
  const rangeReg = makeRegime({
    regime: "range/normal_vol",
    trend_state: "range",
    vol_state: "normal_vol",
    trend_score: 0.1,
    efficiency_ratio: 0.18,
  });

  const mrRes = selector.select({
    symbol: "ETHUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: rangeReg,
    marketState: rangeState,
    evLongR: 0.24,
    evShortR: -0.15,
    executionMode: "live",
    records: [
      makeRecord({ strategy_id: "trend-momentum-v1", lifecycle_state: "ACTIVE" }),
      makeRecord({ strategy_id: "mean-reversion-v1", lifecycle_state: "ACTIVE" }),
    ],
  });
  assert.equal(mrRes.selectionStatus, "SELECTED");
  assert.equal(mrRes.selectedStrategyId, "mean-reversion-v1");

  const trendEval = MEAN_REVERSION_STRATEGY.evaluate({
    symbol: "ETHUSDT",
    marketType: "futures",
    timeframe: "5",
    canonicalRegime: "STRONG_UPTREND",
    rawRegime: "trend_up/high_vol",
    regimeDetail: null,
    marketState: rangeState,
    decisionTfFeatures: rangeState.trend_by_timeframe["5m"],
    higherTfFeatures: rangeState.trend_by_timeframe["1h"],
    orderFlow15m: null,
    orderBook: null,
    derivatives: null,
    events: [],
  });
  assert.equal(trendEval.suitable, false);
  assert.ok(trendEval.rejectionReasons.some((r) => r.includes("STRONG_UPTREND")));
});

test("StrategySelector: breakout and order-flow eligibility reject missing or stale features", () => {
  const selector = new StrategySelector();
  const breakoutState = makeMarketState({
    range_position_24h_0_to_1: 0.92,
    trend_by_timeframe: {
      "5m": {
        ema20_dist_pct: 0.4,
        adx14: 22,
        di_plus_minus_di: 9,
        rsi14: 61,
        bollinger_position_0_to_1: 0.85,
        return_last_12_bars_pct: 1.4,
        volume_vs_20bar_avg: 1.8,
      },
      "1h": { ema20_dist_pct: 0.3, adx14: 21 },
    },
  });
  const squeezeReg = makeRegime({
    regime: "squeeze/low_vol",
    trend_state: "squeeze",
    vol_state: "low_vol",
    compression_ratio: 0.62,
  });

  const boRes = selector.select({
    symbol: "SOLUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: squeezeReg,
    marketState: breakoutState,
    executionMode: "live",
    records: [makeRecord({ strategy_id: "vol-breakout-v1", lifecycle_state: "ACTIVE" })],
  });
  assert.equal(boRes.selectionStatus, "SELECTED");
  assert.equal(boRes.selectedStrategyId, "vol-breakout-v1");

  // Missing order-flow features -> ineligible
  const missingOf = ORDER_FLOW_STRATEGY.evaluate({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    canonicalRegime: "STRONG_UPTREND",
    rawRegime: "trend_up/normal_vol",
    regimeDetail: null,
    marketState: {},
    decisionTfFeatures: null,
    higherTfFeatures: null,
    orderFlow15m: null,
    orderBook: { available: false },
    derivatives: { freshness: { derivs_fresh: false } },
    events: [],
  });
  assert.equal(missingOf.suitable, false);
  assert.ok(missingOf.missingData.length > 0);
  assert.ok(missingOf.rejectionReasons.some((r) => r.includes("stale")));

  // Weak volume breakout rejected
  const weakBo = VOL_BREAKOUT_STRATEGY.evaluate({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    canonicalRegime: "BREAKOUT",
    rawRegime: "squeeze/low_vol",
    regimeDetail: { compression_ratio: 0.6 },
    marketState: { range_position_24h_0_to_1: 0.9 },
    decisionTfFeatures: { volume_vs_20bar_avg: 0.5, return_last_12_bars_pct: 1.0 },
    higherTfFeatures: null,
    orderFlow15m: null,
    orderBook: null,
    derivatives: null,
    events: [],
  });
  assert.equal(weakBo.suitable, false);
  assert.ok(weakBo.rejectionReasons.some((r) => r.includes("volume ratio")));
});

test("StrategySelector: enforces symbol, market, timeframe, freshness, lifecycle, UNKNOWN regime, config, and tie breaking", () => {
  const selector = new StrategySelector();
  const baseReq = {
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: makeRegime(),
    marketState: makeMarketState(),
    executionMode: "live" as const,
  };

  // Unsupported symbol
  const symReject = selector.select({
    ...baseReq,
    records: [makeRecord({ strategy_id: "trend-momentum-v1", symbols: ["ETHUSDT"] })],
  });
  assert.equal(symReject.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.ok(symReject.candidates[0].reasons.some((r) => r.includes("symbol BTCUSDT")));

  // Unsupported timeframe
  const tfReject = selector.select({
    ...baseReq,
    records: [makeRecord({ strategy_id: "trend-momentum-v1", timeframes: ["60"] })],
  });
  assert.equal(tfReject.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.ok(tfReject.candidates[0].reasons.some((r) => r.includes("timeframe 5m")));

  // Unsupported market
  const mktReject = selector.select({
    ...baseReq,
    marketType: "spot",
    records: [makeRecord({ strategy_id: "trend-momentum-v1", markets: ["futures"] })],
  });
  assert.equal(mktReject.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.ok(mktReject.candidates[0].reasons.some((r) => r.includes("market spot")));

  // Stale data rejection
  const staleReject = selector.select({
    ...baseReq,
    maxDataAgeS: 30,
    marketState: makeMarketState({
      derivatives: {
        ...makeMarketState().derivatives,
        freshness: { ticker_age_s: 99, book_age_s: 1, derivs_fresh: true },
      },
    }),
    records: [makeRecord({ strategy_id: "trend-momentum-v1" })],
  });
  assert.equal(staleReject.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.ok(staleReject.candidates[0].reasons.some((r) => r.includes("stale ticker")));

  // UNKNOWN regime when bars insufficient
  const unkReg = classifyStrategyRegime(makeRegime({ components: { ...makeRegime().components, sample_bars: 10 } }), 25);
  assert.equal(unkReg.canonical, "UNKNOWN");
  const unkRes = selector.select({
    ...baseReq,
    regime: makeRegime({ components: { ...makeRegime().components, sample_bars: 10 } }),
    records: [makeRecord({ strategy_id: "trend-momentum-v1" })],
  });
  assert.equal(unkRes.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.equal(unkRes.marketRegime, "UNKNOWN");

  // Invalid config rejected
  const badCfg = selector.select({
    ...baseReq,
    records: [makeRecord({ strategy_id: "trend-momentum-v1", config_json: { risk_scale: -5 } })],
  });
  assert.equal(badCfg.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.ok(badCfg.candidates[0].reasons.some((r) => r.includes("invalid config")));

  // NO_COMPETITIVE_EDGE when minSelectionScore exceeds winner
  const noEdge = selector.select({
    ...baseReq,
    minSelectionScore: 0.999,
    records: [makeRecord({ strategy_id: "trend-momentum-v1" })],
  });
  assert.equal(noEdge.selectionStatus, "NO_COMPETITIVE_EDGE");
  assert.equal(noEdge.selectedStrategyId, null);

  // Lifecycle gates: PAPER_VALIDATED, TESTNET_VALIDATED, APPROVED, DEGRADED, SUSPENDED, RETIRED blocked in live
  for (const state of ["EXPERIMENTAL", "PAPER_VALIDATED", "TESTNET_VALIDATED", "APPROVED", "DEGRADED", "SUSPENDED", "RETIRED"] as const) {
    const res = selector.select({
      ...baseReq,
      records: [makeRecord({ strategy_id: "trend-momentum-v1", lifecycle_state: state })],
    });
    assert.equal(res.selectionStatus, "NO_ELIGIBLE_STRATEGY", `expected ${state} to be blocked in live mode`);
  }

  // Deterministic tie-breaking: identical scores pick lexicographically first strategyId
  const tieDefs = new Map([
    ["beta-strat", { ...TREND_MOMENTUM_STRATEGY, id: "beta-strat", name: "Beta" }],
    ["alpha-strat", { ...TREND_MOMENTUM_STRATEGY, id: "alpha-strat", name: "Alpha" }],
  ]);
  const tieRes = selector.select({
    ...baseReq,
    definitions: tieDefs,
    records: [
      makeRecord({ strategy_id: "beta-strat", name: "Beta" }),
      makeRecord({ strategy_id: "alpha-strat", name: "Alpha" }),
    ],
  });
  assert.equal(tieRes.selectionStatus, "SELECTED");
  assert.equal(tieRes.selectedStrategyId, "alpha-strat");
});

test("StrategyHealth: respects min samples, keeps missing metrics unknown, and enforces sticky suspension across restart", () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    // Insufficient sample size + missing metrics MUST NOT suspend or convert null to 0
    const sparse = evaluateStrategyHealth({
      netExpectancyR: -0.5,
      sampleSize: 3,
      drawdownPct: null,
      brierScore: null,
      ece: null,
      slippageDeviationBp: null,
      feeDeviationBp: null,
      dataQualityScore: null,
      coveragePct: null,
      reconciliationFailures: null,
    });
    assert.equal(sparse.status, "HEALTHY");
    assert.equal(sparse.suspendNewEntries, false);
    assert.ok(sparse.unknownMetrics && sparse.unknownMetrics.includes("ece"));
    assert.ok(sparse.unknownMetrics && sparse.unknownMetrics.includes("drawdownPct"));

    // Sufficient sample negative expectancy suspends; slippage/fee/reconciliation detected
    const degraded = evaluateStrategyHealth({
      netExpectancyR: -0.05,
      sampleSize: 25,
      drawdownPct: 3.0,
      brierScore: 0.2,
      ece: 0.05,
      slippageDeviationBp: 22,
      feeDeviationBp: 8,
      dataQualityScore: 0.95,
      coveragePct: 95,
      reconciliationFailures: 0,
    });
    assert.equal(degraded.status, "DEGRADED");
    assert.equal(degraded.suspendNewEntries, true);
    assert.ok(degraded.reasons.some((r) => r.includes("slippage deviation")));
    assert.ok(degraded.reasons.some((r) => r.includes("fee deviation")));

    // Persist suspension and verify recovery across DB close/reopen
    const reg = new StrategyRegistry();
    reg.upsert(makeRecord({ strategy_id: "persist-test-v1", lifecycle_state: "ACTIVE" }));
    const res = reg.evaluateAndPersistHealth("persist-test-v1", {
      netExpectancyR: -0.3,
      sampleSize: 30,
      drawdownPct: 12,
      brierScore: 0.3,
      ece: 0.15,
      slippageDeviationBp: 20,
      feeDeviationBp: 6,
      dataQualityScore: 0.7,
      coveragePct: 60,
      reconciliationFailures: 3,
    });
    assert.equal(res.status, "SUSPENDED");
    assert.equal(res.preserveProtectiveExits, true);

    closeDb();
    initDb();
    const reg2 = new StrategyRegistry();
    assert.equal(reg2.get("persist-test-v1")?.lifecycle_state, "SUSPENDED");
    assert.equal(canPromoteStrategy(reg2.get("persist-test-v1")!, "ACTIVE", { operatorApproved: true }).ok, false);
    assert.equal(reg2.promote("persist-test-v1", "APPROVED", { operatorApproved: true }).ok, true);
    assert.equal(reg2.promote("persist-test-v1", "ACTIVE").ok, true);

    // AdaptiveStrategyManager evaluates genuine metrics without fabricating dataQualityScore=1.0
    const mgr = new AdaptiveStrategyManager(reg2);
    const evals = mgr.evaluateStrategies([], [], { persist: true });
    const tm = evals.find((e) => e.strategy.strategy_id === "trend-momentum-v1")!;
    assert.equal(tm.strategy.performance_summary.data_quality_score, null);
    assert.equal(tm.strategy.performance_summary.coverage_pct, null);
    assert.equal(tm.strategy.performance_summary.expectancy_r, null);
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Engine: exposes strategy selection/health/performance snapshots and preserves disabled fallback", () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const s = new Settings();
    s.strategy_selection_enabled = true;
    const engine = new Engine(s, { persistenceDir: dir });

    assert.ok(engine.strategySelector instanceof StrategySelector);
    const health = engine.getStrategyHealthSnapshots();
    assert.ok(health.length >= 5);
    assert.ok(health.some((h: any) => h.strategy_id === "order-flow-imbalance-v1" && h.lifecycle_state === "EXPERIMENTAL"));

    const perf = engine.getStrategyPerformanceSnapshots();
    assert.equal(perf.total_closed_trades, 0);
    assert.equal(perf.unattributed_closed_trades, 0);

    // Feature-disabled flag keeps engine operational without throwing
    engine.s.strategy_selection_enabled = false;
    assert.equal(typeof engine.adaptiveStrategy.selectForContext("trend_up/normal_vol", engine.s).strategy_id, "string");
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Engine.executeSignal: fails closed on missing/rejected/EXPERIMENTAL strategy and preserves attribution on live entry", async () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const s = new Settings();
    s.venue = "binance";
    s.symbols = ["BTCUSDT"];
    s.entry_mode = "taker";
    s.max_positions = 2;
    s.max_same_side = 2;
    s.risk_per_trade_pct = 0.5;
    s.max_open_risk_pct = 5;
    s.max_notional_usdt = 2000;
    s.max_leverage = 5;
    s.trading_enabled = true;
    s.strategy_selection_enabled = true;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};
    let placeCalls = 0;
    let closeCalled = false;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      setLeverage: async () => {},
      placeOrder: async (ord: any) => {
        placeCalls++;
        return {
          order_id: `ord_${placeCalls}`,
          client_order_id: ord.clientOrderId,
          symbol: ord.symbol,
          side: ord.side,
          order_type: "Market",
          qty: Number(ord.qty),
          executed_qty: Number(ord.qty),
          avg_price: ord.refPrice || 50000,
          status: "Filled",
        };
      },
      placeProtectiveOrders: async () => ({
        slOrder: { order_id: "sl_1" },
        tpOrder: { order_id: "tp_1" },
        verified: true,
      }),
      cancelAll: async () => ({ cancelledSymbols: ["BTCUSDT"] }),
      closePositionMarket: async (symbol: string, _side: string, qty: number) => {
        closeCalled = true;
        return {
          order_id: "close_1",
          client_order_id: "close_cid_1",
          symbol,
          side: "Sell",
          order_type: "Market",
          qty,
          executed_qty: qty,
          avg_price: 49900,
          status: "Filled",
        };
      },
    } as any;

    const mkLiveDec = (id: number, decisionJson: Record<string, any>) =>
      withApprovedTestSignalContract(eng, {
        id,
        run_id: 1,
        ts: Date.now() / 1000,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long" as const,
        price: 50000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 15,
        latency_ms: 40,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: { ev_long_r: 0.25, ...decisionJson },
        state_json: null,
        label_json: null,
        attempts: 1,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });

    // 1. NO_ELIGIBLE_STRATEGY rejected
    await (eng as any).executeSignal(mkLiveDec(1, { strategy_id: null, strategy_selection_status: "NO_ELIGIBLE_STRATEGY" }));
    assert.equal(placeCalls, 0);

    // 2. Explicit strategy_id: null rejected
    await (eng as any).executeSignal(mkLiveDec(2, { strategy_id: null }));
    assert.equal(placeCalls, 0);

    // 3. EXPERIMENTAL strategy rejected on live venue
    await (eng as any).executeSignal(mkLiveDec(3, { strategy_id: "order-flow-imbalance-v1", strategy_selection_status: "SELECTED" }));
    assert.equal(placeCalls, 0);

    // 4. Missing strategy_selection_status on live venue rejected
    await (eng as any).executeSignal(mkLiveDec(4, {}));
    assert.equal(placeCalls, 0);

    // 5. Valid SELECTED + ACTIVE strategy passes gate and stores attribution
    await (eng as any).executeSignal(
      mkLiveDec(5, {
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_family: "TREND_FOLLOWING",
        strategy_config_version: "1.0.0",
        strategy_directional_preference: "LONG",
        strategy_regime: "STRONG_UPTREND",
        strategy_selection_status: "SELECTED",
        strategy_selection_ts: Date.now(),
        strategy_risk_scale: 0.9,
      })
    );
    assert.equal(placeCalls, 1);
    const opened = eng.trades.find((t) => t.decision_id === 5);
    assert.ok(opened);
    assert.equal(opened.strategy_id, "trend-momentum-v1");
    assert.equal(opened.strategy_version, "1.0.0");
    assert.equal(opened.strategy_family, "TREND_FOLLOWING");

    // 6. Suspending strategy after entry does not block emergency kill/exit of open position
    eng.adaptiveStrategy.registry.evaluateAndPersistHealth("trend-momentum-v1", {
      netExpectancyR: -0.4,
      sampleSize: 30,
      drawdownPct: 12,
      brierScore: 0.3,
      ece: 0.15,
      slippageDeviationBp: 25,
      feeDeviationBp: 8,
      dataQualityScore: 0.7,
      coveragePct: 60,
      reconciliationFailures: 3,
    });
    assert.equal(eng.adaptiveStrategy.registry.get("trend-momentum-v1")?.lifecycle_state, "SUSPENDED");
    // New entry from suspended strategy MUST be blocked
    await (eng as any).executeSignal(
      mkLiveDec(6, {
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_config_version: "1.0.0",
        strategy_directional_preference: "LONG",
        strategy_selection_status: "SELECTED",
      })
    );
    assert.equal(placeCalls, 1);

    // Protective exit via killAll still proceeds (mocking open position on exchange)
    let closedOnce = false;
    (eng.privateClient as any).getPositions = async () =>
      closedOnce
        ? []
        : [{ symbol: "BTCUSDT", side: "long", size: opened.qty || opened.requested_qty || 0.01, entry_price: 50000, mark_price: 49900, unrealised_pnl: -1 }];
    (eng.privateClient as any).closePositionMarket = async (symbol: string, _side: string, qty: number) => {
      closeCalled = true;
      closedOnce = true;
      return {
        order_id: "close_1",
        client_order_id: "close_cid_1",
        symbol,
        side: "Sell",
        order_type: "Market",
        qty,
        executed_qty: qty,
        avg_price: 49900,
        status: "Filled",
      };
    };
    await eng.killAll("test_protective_exit");
    assert.equal(closeCalled, true);
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 1.1 Direction consistency: compatibility matrix, BOTH/NONE/missing, defensive guard, and CVD check", () => {
  // Exact compatibility contract
  assert.equal(checkStrategyDirectionCompatibility("LONG", "long").compatible, true);
  assert.equal(checkStrategyDirectionCompatibility("LONG", "short").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("SHORT", "short").compatible, true);
  assert.equal(checkStrategyDirectionCompatibility("SHORT", "long").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("BOTH", "long").compatible, true);
  assert.equal(checkStrategyDirectionCompatibility("BOTH", "short").compatible, true);
  assert.equal(checkStrategyDirectionCompatibility("NONE", "long").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("NONE", "short").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("NEUTRAL", "long").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility(null, "long").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility(undefined, "short").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("UNKNOWN_DIR", "long").compatible, false);
  assert.equal(checkStrategyDirectionCompatibility("LONG", "flat").compatible, false);

  // Defensive guard MUST NOT invent a directional edge even with strong order flow
  const defEval = DEFENSIVE_GUARD_STRATEGY.evaluate({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    canonicalRegime: "HIGH_VOLATILITY",
    rawRegime: "chop_turbulent/high_vol",
    regimeDetail: { micro_stress_score: 0.55, vol_percentile: 0.9 },
    marketState: {},
    decisionTfFeatures: null,
    higherTfFeatures: null,
    orderFlow15m: { imbalance: 0.65, cvd_usd: 500000 },
    orderBook: null,
    derivatives: null,
    events: [],
  });
  assert.equal(defEval.directionalPreference, "NONE");
  assert.equal(defEval.suitable, false);

  // Order-flow rejects contradictory positive imbalance + negative CVD
  const contraOf = ORDER_FLOW_STRATEGY.evaluate({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    canonicalRegime: "STRONG_UPTREND",
    rawRegime: "trend_up/normal_vol",
    regimeDetail: null,
    marketState: {},
    decisionTfFeatures: null,
    higherTfFeatures: null,
    orderFlow15m: { imbalance: 0.35, cvd_usd: -150000, trades: 40 },
    orderBook: { available: true, imbalance_top5: 0.25, spread_bp: 2, depth_10bp_usd: 500000 },
    derivatives: { open_interest_change_1h_pct: 1.5, funding_rate_bp: 1.0, freshness: { derivs_fresh: true } },
    events: [],
  });
  assert.equal(contraOf.directionalPreference, "NONE");
  assert.equal(contraOf.suitable, false);

  // Selector rejects when proposedDirection conflicts with winning trend setup (never reverses direction)
  const selector = new StrategySelector();
  const baseRecords = [makeRecord({ strategy_id: "trend-momentum-v1", lifecycle_state: "ACTIVE" })];
  const mismatch = selector.select({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: makeRegime(),
    marketState: makeMarketState(),
    proposedDirection: "short",
    executionMode: "live",
    records: baseRecords,
  });
  assert.equal(mismatch.selectionStatus, "NO_ELIGIBLE_STRATEGY");
  assert.equal(mismatch.selectedStrategyId, null);
  assert.ok(mismatch.candidates[0].reasons.some((r) => r.includes("mismatch")));

  const matched = selector.select({
    symbol: "BTCUSDT",
    marketType: "futures",
    timeframe: "5",
    regime: makeRegime(),
    marketState: makeMarketState(),
    proposedDirection: "long",
    executionMode: "live",
    records: baseRecords,
  });
  assert.equal(matched.selectionStatus, "SELECTED");
  assert.equal(matched.selectedDirectionalPreference, "LONG");

  // Custom BOTH strategy authorizes either direction
  const bothDef = {
    ...TREND_MOMENTUM_STRATEGY,
    id: "both-dir-v1",
    evaluate(input: any) {
      const r = TREND_MOMENTUM_STRATEGY.evaluate(input);
      return { ...r, strategyId: "both-dir-v1", directionalPreference: "BOTH" as const, suitable: true };
    },
  };
  const bothDefs = new Map([["both-dir-v1", bothDef]]);
  const bothRecs = [makeRecord({ strategy_id: "both-dir-v1", lifecycle_state: "ACTIVE" })];
  assert.equal(
    selector.select({
      symbol: "BTCUSDT",
      marketType: "futures",
      timeframe: "5",
      regime: makeRegime(),
      marketState: makeMarketState(),
      proposedDirection: "long",
      definitions: bothDefs,
      records: bothRecs,
    }).selectionStatus,
    "SELECTED"
  );
  assert.equal(
    selector.select({
      symbol: "BTCUSDT",
      marketType: "futures",
      timeframe: "5",
      regime: makeRegime(),
      marketState: makeMarketState(),
      proposedDirection: "short",
      definitions: bothDefs,
      records: bothRecs,
    }).selectionStatus,
    "SELECTED"
  );
});

test("Phase 1.1 Execution version safety: rejects version/config drift, deleted, retired, expired, missing identity, and direction mismatch", async () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  const conn = initDb()!;
  try {
    const s = new Settings();
    s.venue = "binance";
    s.symbols = ["BTCUSDT"];
    s.entry_mode = "taker";
    s.max_positions = 4;
    s.max_same_side = 4;
    s.risk_per_trade_pct = 0.5;
    s.max_open_risk_pct = 5;
    s.max_notional_usdt = 2000;
    s.max_leverage = 5;
    s.signal_max_age_s = 60;
    s.trading_enabled = true;
    s.strategy_selection_enabled = true;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};
    let placeCalls = 0;
    const mockPositions: any[] = [];
    const latestDiag = () => eng.diagnostics[0]?.message || "";
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [...mockPositions],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      setLeverage: async () => {},
      placeOrder: async (ord: any) => {
        placeCalls++;
        mockPositions.push({
          symbol: ord.symbol,
          side: ord.side === "Buy" ? "long" : "short",
          size: Number(ord.qty),
          entry_price: ord.refPrice || 50000,
          mark_price: ord.refPrice || 50000,
          unrealised_pnl: 0,
        });
        return {
          order_id: `ord_${placeCalls}`,
          client_order_id: ord.clientOrderId,
          symbol: ord.symbol,
          side: ord.side,
          order_type: "Market",
          qty: Number(ord.qty),
          executed_qty: Number(ord.qty),
          avg_price: ord.refPrice || 50000,
          status: "Filled",
        };
      },
      placeProtectiveOrders: async () => ({
        slOrder: { order_id: "sl_1" },
        tpOrder: { order_id: "tp_1" },
        verified: true,
      }),
      cancelAll: async () => ({ cancelledSymbols: [] }),
    } as any;

    const mkDec = (id: number, action: "long" | "short", decisionJson: Record<string, any>) =>
      withApprovedTestSignalContract(eng, {
        id,
        run_id: 1,
        ts: Date.now() / 1000,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action,
        price: 50000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 15,
        latency_ms: 40,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: {
          ev_long_r: action === "long" ? 0.25 : -0.1,
          ev_short_r: action === "short" ? 0.25 : -0.1,
          strategy_id: "trend-momentum-v1",
          strategy_version: "1.0.0",
          strategy_config_version: "1.0.0",
          strategy_directional_preference: action === "long" ? "LONG" : "SHORT",
          strategy_selection_status: "SELECTED",
          strategy_selection_ts: Date.now(),
          ...decisionJson,
        },
        state_json: null,
        label_json: null,
        attempts: 1,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });

    // 1. Direction mismatch at execution (LONG strategy + short action) -> blocked
    await (eng as any).executeSignal(mkDec(10, "short", { strategy_directional_preference: "LONG" }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("mismatch"), `expected mismatch diagnostic, got: ${latestDiag()}`);

    // 2. NONE strategy preference at execution -> blocked
    await (eng as any).executeSignal(mkDec(11, "long", { strategy_directional_preference: "NONE" }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("NONE"), `expected NONE diagnostic, got: ${latestDiag()}`);

    // 3. Missing strategy_version on live venue -> blocked
    await (eng as any).executeSignal(mkDec(12, "long", { strategy_version: null }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("strategy_version"), `expected missing version diagnostic, got: ${latestDiag()}`);

    // 4. Missing strategy_config_version on live venue -> blocked
    await (eng as any).executeSignal(mkDec(13, "long", { strategy_config_version: null }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("strategy_config_version"), `expected missing config version diagnostic, got: ${latestDiag()}`);

    // 5. Expired strategy_selection_ts even while strategy remains ACTIVE -> blocked
    await (eng as any).executeSignal(mkDec(14, "long", { strategy_selection_ts: Date.now() - 120_000 }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("expired"), `expected expired selection diagnostic, got: ${latestDiag()}`);

    // 6. Strategy version changed in registry -> rejects stale decision
    const baseRec = eng.adaptiveStrategy.registry.get("trend-momentum-v1")!;
    assert.equal(resolveStrategyConfigVersion(baseRec), "1.0.0");
    eng.adaptiveStrategy.registry.upsert({ ...baseRec, version: "2.0.0" });
    await (eng as any).executeSignal(mkDec(15, "long", { strategy_version: "1.0.0", strategy_config_version: "2.0.0" }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("version mismatch"), `expected version mismatch diagnostic, got: ${latestDiag()}`);

    // 7. Config version changed in registry -> rejects stale decision
    eng.adaptiveStrategy.registry.upsert({
      ...baseRec,
      version: "1.0.0",
      config_json: { ...baseRec.config_json, config_version: "cfg-v2" },
    });
    await (eng as any).executeSignal(mkDec(16, "long", { strategy_version: "1.0.0", strategy_config_version: "1.0.0" }));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("config version mismatch"), `expected config version mismatch diagnostic, got: ${latestDiag()}`);

    // 8. Retired strategy -> rejects new entry
    eng.adaptiveStrategy.registry.upsert({
      ...baseRec,
      version: "1.0.0",
      config_json: { ...baseRec.config_json, config_version: "1.0.0" },
      lifecycle_state: "RETIRED",
    });
    await (eng as any).executeSignal(mkDec(17, "long", {}));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("RETIRED"), `expected RETIRED diagnostic, got: ${latestDiag()}`);

    // 9. Deleted strategy record -> rejects decision (never masked by ensureDefaultStrategies)
    conn.prepare("DELETE FROM strategy_registry WHERE strategy_id = ?").run("trend-momentum-v1");
    assert.equal(eng.adaptiveStrategy.registry.get("trend-momentum-v1"), null);
    await (eng as any).executeSignal(mkDec(18, "long", {}));
    assert.equal(placeCalls, 0);
    assert.ok(latestDiag().includes("not found"), `expected not found diagnostic, got: ${latestDiag()}`);

    // 10. Restore matching ACTIVE v1.0.0 / cfg 1.0.0 -> valid decision proceeds!
    eng.adaptiveStrategy.registry.upsert({
      ...baseRec,
      version: "1.0.0",
      config_json: { ...baseRec.config_json, config_version: "1.0.0" },
      lifecycle_state: "ACTIVE",
    });
    await (eng as any).executeSignal(mkDec(19, "long", {}));
    assert.equal(placeCalls, 1);

    // Verify existing risk gate still runs after passing strategy checks (max_positions=1 blocks second)
    eng.s.max_positions = 1;
    await (eng as any).executeSignal(mkDec(20, "short", {}));
    assert.equal(placeCalls, 1);
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
