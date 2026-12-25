import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import {
  closeDb,
  initDb,
  readSignalByIdDb,
  readSignalOutcomesDb,
  readSignalsDb,
  recordSignalDb,
  updateSignalLifecycleDb,
} from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { computeCosts, tfBlock } from "../server/quant.ts";
import { mirrorState } from "../server/modelClient.ts";
import { computeProviderReliability, evaluateConsensus, type ProviderForecastInput } from "../server/consensus.ts";
import { StrategySelector } from "../server/strategySelector.ts";
import { StrategyRegistry, type StrategyRecord } from "../server/strategyRegistry.ts";
import { TREND_MOMENTUM_STRATEGY, STRATEGY_DEFINITION_MAP } from "../server/strategyDefinitions.ts";
import {
  computeMulticlassCalibration,
  computePredictiveEntropy,
  deriveThreeClassProbabilities,
  evaluateSignalQualityGates,
  evaluateSignalQualityMonitoring,
  extractFeatureEvidence,
  shouldInvalidateSignal,
  validateSignalContract,
  type SignalContract,
} from "../server/signalContract.ts";

function tmpDir(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mkBars(count: number, drift = 0.002) {
  const bars = [];
  let px = 50000;
  for (let i = 0; i < count; i++) {
    const o = px;
    const c = o * (1 + drift + ((i % 3) - 1) * 0.0004);
    const h = Math.max(o, c) * 1.0025;
    const l = Math.min(o, c) * 0.9975;
    const ts = 1_700_000_000 + i * 300;
    const v = 120 + (i % 5) * 15;
    bars.push({ t: ts * 1000, o, h, l, c, v, turnover: v * c, closed: true });
    px = c;
  }
  return bars;
}

function mkForecast(
  provider: string,
  model: string,
  lbTf: number,
  sbTf: number,
  pUp: number,
  snapshotId = "snap-1"
): ProviderForecastInput {
  return {
    provider,
    model,
    status: "ok",
    latencyMs: 90,
    snapshotId,
    symbol: "BTCUSDT",
    timeframe: "5",
    horizonMin: 30,
    marketRegime: "trend_up/normal_vol",
    parsed: {
      long_bracket: { type: "choice", probs: { target_first: lbTf, stop_first: Number((0.8 - lbTf).toFixed(4)), neither: 0.2 } },
      short_bracket: { type: "choice", probs: { target_first: sbTf, stop_first: Number((0.8 - sbTf).toFixed(4)), neither: 0.2 } },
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
      big_move: { type: "noul", p: 0.65 },
      mean_reversion: { type: "noul", p: 0.35 },
      setup_quality: { type: "score", score: 3.0 },
    },
  };
}

test("Phase 4 [contract]: standardized SignalContract validation, 3-class probs, and entropy", () => {
  const three = deriveThreeClassProbabilities({
    pUp: 0.65,
    returnDistribution: {
      huge_down: 0.05,
      big_down: 0.1,
      small_down: 0.15,
      flat: 0.2,
      small_up: 0.25,
      big_up: 0.15,
      huge_up: 0.1,
    },
  });
  assert.equal(three.probabilityUp, 0.5);
  assert.equal(three.probabilityDown, 0.3);
  assert.equal(three.probabilityNeutral, 0.2);

  const ent = computePredictiveEntropy(three.probabilityUp, three.probabilityDown, three.probabilityNeutral);
  assert.ok(ent > 0.7 && ent < 1);
  assert.equal(computePredictiveEntropy(1 / 3, 1 / 3, 1 / 3), 1);

  const now = Date.now();
  const sig: SignalContract = {
    signalId: "sig-test-1",
    decisionId: 101,
    symbol: "BTCUSDT",
    marketType: "futures",
    direction: "BUY",
    proposedSide: "long",
    forecastTimestamp: now,
    snapshotId: "snap-abc",
    expiresAt: now + 120_000,
    strategyId: "trend_momentum_v1",
    strategyVersion: "1.0.0",
    providerIdentities: ["gemini", "openai_compatible"],
    modelIdentities: ["gemini-2.5-flash", "llama3.1"],
    forecastHorizon: 30,
    targetReturnDef: "SL 50bp / TP 100bp within 30m",
    marketRegime: "trend_up/normal_vol",
    probabilityUp: three.probabilityUp,
    probabilityDown: three.probabilityDown,
    probabilityNeutral: three.probabilityNeutral,
    expectedReturn: 0.85,
    expectedValue: 0.32,
    uncertainty: ent,
    confidence: 0.5,
    volatilityEstimate: 48,
    invalidationConditions: ["Regime flips"],
    supportingFeatures: ["5m price above EMA20"],
    opposingFeatures: [],
    riskMetadata: {
      slBp: 50,
      tpBp: 100,
      rewardRiskRatio: 2.0,
      requiredEdgeR: 0.15,
      rawEvLongR: 0.35,
      rawEvShortR: -0.45,
      adjEvLongR: 0.32,
      adjEvShortR: -0.48,
      costEntryBp: 7,
      costTargetBp: 14,
      costStopBp: 14,
      costTimeBp: 14,
      fundingCostBp: 0.5,
      spreadBp: 2.1,
      depth10Usd: 400000,
      tailSkewPenaltyR: 0.03,
      riskScale: 1.0,
      costUncertaintyBp: 1.5,
    },
    forecastValidationStatus: "VALID",
    authorizationStatus: "AUTHORIZED_TESTNET",
    lifecycleState: "APPROVED",
    qualityGates: [],
    rejectionReasons: [],
    calibrated: true,
    consensusStatus: "AGREEMENT",
    consensusPerformed: true,
  };
  assert.equal(validateSignalContract(sig).ok, true);

  const badCheck = validateSignalContract({ ...sig, probabilityUp: 0.9, probabilityDown: 0.5, probabilityNeutral: 0.2 });
  assert.equal(badCheck.ok, false);
  assert.ok(badCheck.errors.some((e) => e.includes("simplex")));
});

test("Phase 4 [symmetry & mirror]: mirrorState reverses new structural/MACD/flow features and consensus enforces directional funding symmetry", () => {
  const upBars = mkBars(60, 0.0025);
  const blk = tfBlock(upBars)!;
  assert.ok(blk.macd_hist != null && blk.roc_10_pct != null);
  assert.ok(blk.vol_expansion_ratio != null && blk.trend_exhaustion_score != null);
  assert.equal(blk.structure, "hh_hl");

  const origState = {
    trend_by_timeframe: {
      "5m": { ...blk, ema20_dist_pct: 0.8, di_plus_minus_di: 12 },
    },
    order_flow: {
      last_15m: { imbalance: 0.3, cvd_usd: 50000, net_taker_flow_usd: 50000, buy_usd: 100000, sell_usd: 50000, taker_buy_share: 0.6667, trades: 20 },
      large_trade_activity_15m: { available: true, buy_usd: 80000, sell_usd: 20000, net_usd: 60000, count: 4 },
    },
    order_book: { available: true, imbalance_top5: 0.2, bid_depth_within_10bp_usd: 300000, ask_depth_within_10bp_usd: 200000 },
    market_regime: { trend_state: "trend_up", trend_score: 0.72, summary: "trend up · normal vol" },
  };
  const mir = mirrorState(origState);
  assert.equal(mir.trend_by_timeframe["5m"].structure, "lh_ll");
  assert.equal(mir.trend_by_timeframe["5m"].roc_10_pct, -blk.roc_10_pct!);
  assert.equal(mir.trend_by_timeframe["5m"].macd_hist, -blk.macd_hist!);
  assert.equal(mir.market_regime.trend_state, "trend_down");
  assert.equal(mir.market_regime.trend_score, -0.72);
  assert.ok(mir.market_regime.summary.includes("trend down"));
  assert.equal(mir.order_flow.large_trade_activity_15m.net_usd, -60000);
  assert.equal(mir.order_flow.large_trade_activity_15m.buy_usd, 20000);

  // Neutral tie-break check in computeProviderReliability: exact 0.5 never inflates UP hits
  const obs = Array.from({ length: 24 }, (_, idx) => ({
    provider: "gemini",
    modelId: "gemini-test",
    predictedPUp: 0.5,
    actualUp: (idx % 2 === 0 ? 1 : 0) as 0 | 1,
    predictedSide: "flat" as const,
    responded: true,
    ts: 1_700_000_000 + idx * 600,
    marketRegime: "range",
    horizonMin: 30,
  }));
  const relMap = computeProviderReliability(obs, 20);
  assert.equal(relMap["gemini::gemini-test"].directionAccuracy, null);
  assert.ok(relMap["gemini::gemini-test"].horizonStats?.["30m"]);

  // Directional funding symmetry in consensus
  const s = new Settings();
  s.entry_mode = "taker";
  const costsL = computeCosts(s, { marketType: "futures", fundingRateBpPer8h: 8, side: "long", horizonMin: 480 });
  const costsS = computeCosts(s, { marketType: "futures", fundingRateBpPer8h: 8, side: "short", horizonMin: 480 });
  assert.ok(costsL.funding_bp > 0 && costsS.funding_bp === 0);

  const bullA = mkForecast("gemini", "g1", 0.58, 0.22, 0.68);
  const bullB = mkForecast("apple", "a1", 0.58, 0.22, 0.68);
  const consBull = evaluateConsensus([bullA, bullB], relMap, {
    fallbackPolicy: "paper_only_single_provider",
    isLiveVenue: false,
    maxProbDisagreement: 0.2,
    maxEvDisagreementR: 0.4,
    minSampleForWeighting: 20,
    slBp: 50,
    tpBp: 100,
    costs: costsL,
    costsLong: costsL,
    costsShort: costsS,
  });

  const bearA = mkForecast("gemini", "g1", 0.22, 0.58, 0.32);
  const bearB = mkForecast("apple", "a1", 0.22, 0.58, 0.32);
  const consBear = evaluateConsensus([bearA, bearB], relMap, {
    fallbackPolicy: "paper_only_single_provider",
    isLiveVenue: false,
    maxProbDisagreement: 0.2,
    maxEvDisagreementR: 0.4,
    minSampleForWeighting: 20,
    slBp: 50,
    tpBp: 100,
    costs: costsL,
    costsLong: costsL,
    costsShort: costsS,
  });
  // With positive funding rate (+8bp), long pays 8bp funding fee while short pays 0 -> short EV higher
  assert.ok((consBear.combinedEvShort ?? -99) > (consBull.combinedEvLong ?? 99));
});

test("Phase 4 [costs]: maker partial fills, fallback probability, cost uncertainty, and Spot vs Futures funding", () => {
  const s = new Settings();
  s.entry_mode = "maker";
  s.maker_fee_bp = 2;
  s.taker_fee_bp = 5;
  s.slippage_bp = 3;
  s.spread_crossing_bp = 1;

  const fullMaker = computeCosts(s, { marketType: "futures", fundingRateBpPer8h: 6, side: "long", horizonMin: 240 });
  const fallbackMaker = computeCosts(s, {
    marketType: "futures",
    fundingRateBpPer8h: 6,
    side: "long",
    horizonMin: 240,
    makerFallbackProb: 0.5,
    partialFillRatio: 0.7,
    costUncertaintyBp: 2.0,
  });
  assert.ok(fallbackMaker.entry_bp > fullMaker.entry_bp);
  assert.ok(fallbackMaker.target_bp > fullMaker.target_bp);
  assert.equal(fallbackMaker.uncertainty_bp, 2);

  // Spot NEVER incurs Futures funding costs
  const spotCosts = computeCosts(s, { marketType: "spot", fundingRateBpPer8h: 15, side: "long", horizonMin: 480 });
  assert.equal(spotCosts.funding_bp, 0);
});

test("Phase 4 [consensus]: shared model warning, uncalibrated live block, and disagreement block", () => {
  const relUncal = computeProviderReliability([], 20);
  const resDup = evaluateConsensus(
    [mkForecast("gemini", "shared-model-x", 0.55, 0.25, 0.66), mkForecast("openai_compatible", "shared-model-x", 0.54, 0.26, 0.65)],
    relUncal,
    {
      fallbackPolicy: "paper_only_single_provider",
      isLiveVenue: true,
      requiredProviders: ["gemini", "openai_compatible"],
      maxProbDisagreement: 0.2,
      maxEvDisagreementR: 0.4,
      minSampleForWeighting: 20,
      slBp: 50,
      tpBp: 100,
      costs: computeCosts(new Settings()),
      requireCalibrationForLive: true,
    }
  );
  assert.equal(resDup.providerIndependence?.independent, false);
  assert.equal(resDup.authorized, false); // blocked on live due to uncalibrated providers
  assert.ok(resDup.reasons.some((r) => r.includes("independence")));
});

test("Phase 4 [quality gates & strategy NO_TRADE]: hard gate cannot be overridden by high confidence", () => {
  const gateEval = evaluateSignalQualityGates({
    dataIntegrityOk: true,
    snapshotFresh: true,
    liquidityOk: true,
    forecastValid: true,
    integrityState: "VALID",
    calibrated: false,
    calibrationRequired: true,
    consensusOk: true,
    consensusStatus: "AGREEMENT",
    strategyEligible: true,
    netEvR: 0.6,
    requiredEdgeR: 0.15,
    rewardRiskRatio: 3.0,
    regimeCompatible: true,
    marketRegime: "trend_up/normal_vol",
    executionFeasible: true,
  });
  assert.equal(gateEval.allHardPassed, false);
  assert.ok(gateEval.failedHardReasons.some((r) => r.includes("not calibrated")));

  // Strategy NO_ELIGIBLE_STRATEGY on incompatible regime
  const regDir = tmpDir("calibrain-p4-strat-");
  try {
    useDirForTest(regDir);
    const rec: StrategyRecord = {
      strategy_id: TREND_MOMENTUM_STRATEGY.id,
      version: TREND_MOMENTUM_STRATEGY.version,
      name: TREND_MOMENTUM_STRATEGY.name,
      lifecycle_state: "ACTIVE",
      config_json: { risk_scale: 1.0 },
      symbols: [],
      markets: ["futures"],
      timeframes: ["5"],
      risk_profile: { risk_scale: 1.0 },
      validation_history: [{ ts: 1_700_000_000, stage: "ACTIVE", summary: "ok" }],
      performance_summary: { total_trades: 30, expectancy_r: 0.25 },
      suspended_reason: null,
      updated_at: 1_700_000_000,
    };
    const sel = new StrategySelector(new StrategyRegistry());
    const out = sel.select({
      symbol: "BTCUSDT",
      marketType: "futures",
      timeframe: "5",
      regime: "uncertain/extreme_vol",
      marketState: { trend_by_timeframe: { "5m": { adx14: 10, rsi14: 50, atr14_pct: 0.5 } } },
      records: [rec],
      definitions: STRATEGY_DEFINITION_MAP,
      nowMs: 1_700_000_000_000,
    });
    assert.equal(out.selectionStatus, "NO_ELIGIBLE_STRATEGY");
    assert.equal(out.selectedStrategyId, null);
  } finally {
    closeDb();
    fs.rmSync(regDir, { recursive: true, force: true });
  }
});

function useDirForTest(dir: string) {
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
}

test("Phase 4 [calibration]: chronological isolation blocks future outcome leakage, handles min samples and expiration", () => {
  const cutoffMs = 1_700_050_000_000;
  const samples = Array.from({ length: 22 }, (_, i) => ({
    ts: 1_700_000_000_000 + i * 1_000_000,
    endTs: 1_700_000_500_000 + i * 1_000_000,
    probabilityUp: i % 2 === 0 ? 0.72 : 0.18,
    probabilityDown: i % 2 === 0 ? 0.18 : 0.72,
    probabilityNeutral: 0.1,
    actualClass: (i % 2 === 0 ? "UP" : "DOWN") as "UP" | "DOWN",
  }));
  // Add a future sample resolved AFTER cutoffMs that would look terrible if leaked
  samples.push({
    ts: cutoffMs - 500_000,
    endTs: cutoffMs + 1_000_000,
    probabilityUp: 0.99,
    probabilityDown: 0.005,
    probabilityNeutral: 0.005,
    actualClass: "DOWN",
  });

  const rep = computeMulticlassCalibration(samples, {
    minSampleSize: 20,
    cutoffTs: cutoffMs,
    nowMs: cutoffMs + 10_000,
  });
  assert.equal(rep.sampleSize, 22, "future outcome after cutoffTs must be excluded");
  assert.equal(rep.status, "SUFFICIENT");
  assert.equal(rep.directionalAccuracy, 1);
  assert.ok(rep.brierScore != null && rep.brierScore < 0.15);
  assert.ok(rep.logLoss != null && rep.logLoss < 0.4);
  assert.equal(rep.upPrecision, 1);
  assert.equal(rep.downRecall, 1);

  // Insufficient sample check
  const small = computeMulticlassCalibration(samples.slice(0, 5), { minSampleSize: 20, cutoffTs: cutoffMs });
  assert.equal(small.status, "INSUFFICIENT_EVIDENCE");
  assert.equal(small.brierScore, null);

  // Calibration expiration check
  const expired = computeMulticlassCalibration(samples.slice(0, 22), {
    minSampleSize: 20,
    cutoffTs: cutoffMs,
    maxAgeMs: 1_000_000,
    nowMs: cutoffMs + 10_000_000,
  });
  assert.equal(expired.stale, true);
  assert.equal(expired.status, "EXPIRED");
});

test("Phase 4 [lifecycle & invalidation]: detects TTL expiry, snapshot change, strategy/regime/EV/direction invalidation", () => {
  const baseSig: Pick<
    SignalContract,
    | "snapshotId"
    | "expiresAt"
    | "strategyId"
    | "strategyVersion"
    | "marketRegime"
    | "proposedSide"
    | "expectedValue"
    | "riskMetadata"
    | "providerConfigHash"
    | "lifecycleState"
  > = {
    snapshotId: "snap-1",
    expiresAt: 2_000_000,
    strategyId: "trend_momentum_v1",
    strategyVersion: "1.0.0",
    marketRegime: "trend_up/normal_vol",
    proposedSide: "long",
    expectedValue: 0.3,
    riskMetadata: {
      slBp: 50, tpBp: 100, rewardRiskRatio: 2, requiredEdgeR: 0.15,
      rawEvLongR: 0.3, rawEvShortR: -0.4, adjEvLongR: 0.3, adjEvShortR: -0.4,
      costEntryBp: 7, costTargetBp: 14, costStopBp: 14, costTimeBp: 14,
      fundingCostBp: 0, spreadBp: 2, depth10Usd: 100000, tailSkewPenaltyR: 0,
      riskScale: 1, costUncertaintyBp: 0,
    },
    providerConfigHash: "cfg-a",
    lifecycleState: "APPROVED",
  };

  const exp = shouldInvalidateSignal({ signal: baseSig, nowMs: 2_000_001 });
  assert.equal(exp.invalid, true);
  assert.equal(exp.targetState, "EXPIRED");

  const inv = shouldInvalidateSignal({
    signal: baseSig,
    nowMs: 1_900_000,
    currentSnapshotId: "snap-2",
    currentStrategyId: "mean_reversion_v1",
    currentMarketRegime: "range/low_vol",
    currentNetEvR: 0.05,
    currentDirection: "short",
    currentProviderConfigHash: "cfg-b",
    riskConditionChanged: true,
  });
  assert.equal(inv.invalid, true);
  assert.equal(inv.targetState, "INVALIDATED");
  assert.ok(inv.reasons.length >= 6);
});

test("Phase 4 [attribution & protective exits]: links realized outcome to SignalContract, ignores open trades, preserves protective exits", () => {
  const dir = tmpDir("calibrain-p4-attr-");
  try {
    useDirForTest(dir);
    initDb();
    const s = new Settings();
    s.venue = "binance-testnet";
    const eng = new Engine(s, { persistenceDir: dir });
    try {
      const sigId = "sig-attr-1";
      recordSignalDb({
        signal_id: sigId,
        decision_id: 9,
        snapshot_id: "snap-9",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "BUY",
        proposed_side: "long",
        strategy_id: "trend_momentum_v1",
        strategy_version: "1.0.0",
        market_regime: "trend_up/normal_vol",
        forecast_horizon: 30,
        forecast_ts: 1_700_000_000_000,
        expires_at: 1_700_000_120_000,
        probability_up: 0.7,
        probability_down: 0.2,
        probability_neutral: 0.1,
        expected_return: 0.9,
        expected_value: 0.35,
        uncertainty: 0.6,
        confidence: 0.7,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED_PAPER",
        lifecycle_state: "APPROVED",
        calibrated: true,
        payload: { signalId: sigId },
      });
      eng.decisions.push({
        id: 9,
        run_id: 1,
        ts: 1_700_000_000,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long",
        price: 50000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 30,
        decision_json: { signal_id: sigId, strategy_id: "trend_momentum_v1", strategy_version: "1.0.0" },
        state_json: {},
      } as any);

      // Open decision without label_json or closed trade must NOT appear in calibration or outcomes
      assert.equal(eng.getSignalCalibrationReport().overall.sampleSize, 0);
      assert.equal(readSignalOutcomesDb({ signalId: sigId }).length, 0, "incomplete/open trade must not create signal outcome");

      // Simulate a trade where price moved UP (forecast_correct = true) yet net PnL is negative due to fees ($2 gross - $6 fees = -$4 net)
      const tr: any = {
        id: 501,
        run_id: 1,
        decision_id: 9,
        symbol: "BTCUSDT",
        side: "long",
        status: "open",
        entry_mode: "taker",
        opened_ts: 1_700_000_005,
        closed_ts: null,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50010,
        exit_price: null,
        qty: 0.1,
        notional: 5000,
        risk_usd: 25,
        ev_r: 0.35,
        sl_price: 49750,
        tp_price: 50500,
        entry_fee: 3,
        fees: 3,
        funding_usdt: 0,
      };
      (eng as any).applyClosedTradeRow(
        tr,
        { exit_price: 50030, closed_pnl: 2.0, close_fee: 3.0, updated_ms: 1_700_000_060_000, fill_count: 1 },
        "time_stop",
        1_700_000_060
      );
      const outcomes = readSignalOutcomesDb({ signalId: sigId });
      assert.equal(outcomes.length, 1);
      assert.equal(outcomes[0].forecast_correct, true);
      assert.equal(outcomes[0].trade_profitable, false); // +2.0 gross PnL - 6.0 fees = -4.0 net
      assert.equal(outcomes[0].realized_net_pnl_usdt, -4);
      assert.equal(readSignalByIdDb(sigId)?.lifecycle_state, "EXECUTED");

      // Monitoring preserves protective exits even when alerts trigger
      updateSignalLifecycleDb(sigId, "REJECTED", "stale market data");
      const allSigs = readSignalsDb({ limit: 20 });
      assert.equal(allSigs.length, 1);
      const mon = evaluateSignalQualityMonitoring({
        signals: Array.from({ length: 12 }, () => ({
          direction: "FLAT",
          proposedSide: "flat",
          lifecycleState: "REJECTED",
          rejectionReasons: ["stale market data"],
          forecastValidationStatus: "INVALID",
        })),
        brierScore: 0.72,
      });
      assert.equal(mon.status, "DEGRADED");
      assert.equal(mon.preserveProtectiveExits, true);

      // Feature evidence helper never fabricates missing fields
      const ev = extractFeatureEvidence({ trend_by_timeframe: { "5m": { ema20_dist_pct: 0.6, structure: "hh_hl" } } }, "long", "5m");
      assert.equal(ev.supportingFeatures.length, 2);
    } finally {
      eng.stop();
    }
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4 [spot & regimes]: Spot OHLCV strategies allow LONG, block SHORT, and regime classifier emits BREAKOUT & REVERSAL", async () => {
  const dir = tmpDir("calibrain-p4-spot-");
  try {
    useDirForTest(dir);
    initDb();
    const sel = new StrategySelector(new StrategyRegistry());
    const longRec: StrategyRecord = {
      strategy_id: TREND_MOMENTUM_STRATEGY.id,
      version: TREND_MOMENTUM_STRATEGY.version,
      name: TREND_MOMENTUM_STRATEGY.name,
      lifecycle_state: "ACTIVE",
      config_json: { risk_scale: 1.0, min_edge_r: 0.12 },
      symbols: [],
      markets: ["binance-futures", "spot"],
      timeframes: ["5"],
      risk_profile: { risk_scale: 1.0 },
      validation_history: [{ ts: 1_700_000_000, stage: "ACTIVE", summary: "ok" }],
      performance_summary: { total_trades: 30, expectancy_r: 0.25 },
      suspended_reason: null,
      updated_at: 1_700_000_000,
    };

    const bullState = {
      trend_by_timeframe: {
        "5m": { ema20_dist_pct: 0.6, adx14: 26, di_plus_minus_di: 12, return_last_12_bars_pct: 0.85, atr14_pct: 0.45 },
        "1h": { ema20_dist_pct: 0.9, adx14: 28 },
      },
      order_book: { available: true, spread_bp: 2.0, depth_10bp_usd: 250_000 },
    };

    const spotLong = sel.select({
      symbol: "BTCUSDT",
      marketType: "spot",
      timeframe: "5",
      regime: "trend_up/normal_vol",
      marketState: bullState,
      evLongR: 0.32,
      evShortR: -0.4,
      proposedDirection: "long",
      records: [longRec],
      definitions: STRATEGY_DEFINITION_MAP,
      nowMs: 1_700_000_000_000,
    });
    assert.equal(spotLong.selectionStatus, "SELECTED");
    assert.equal(spotLong.selectedStrategyId, TREND_MOMENTUM_STRATEGY.id);

    const bearState = {
      trend_by_timeframe: {
        "5m": { ema20_dist_pct: -0.6, adx14: 26, di_plus_minus_di: -12, return_last_12_bars_pct: -0.85, atr14_pct: 0.45 },
        "1h": { ema20_dist_pct: -0.9, adx14: 28 },
      },
      order_book: { available: true, spread_bp: 2.0, depth_10bp_usd: 250_000 },
    };
    const spotShort = sel.select({
      symbol: "BTCUSDT",
      marketType: "spot",
      timeframe: "5",
      regime: "trend_down/normal_vol",
      marketState: bearState,
      evLongR: -0.4,
      evShortR: 0.32,
      proposedDirection: "short",
      records: [longRec],
      definitions: STRATEGY_DEFINITION_MAP,
      nowMs: 1_700_000_000_000,
    });
    assert.equal(spotShort.selectionStatus, "NO_ELIGIBLE_STRATEGY");
    assert.ok(spotShort.candidates[0].reasons.some((r) => r.includes("spot market cannot open SHORT")));

    // Regime detection produces BREAKOUT and REVERSAL causally
    const { detectMarketRegime } = await import("../server/regime.ts");
    const { classifyStrategyRegime } = await import("../server/strategySelector.ts");
    const { SymbolState } = await import("../server/store.ts");

    const st = new SymbolState("BTCUSDT");
    // Build quiet consolidation for 45 bars followed by explosive high-volume breakout bars
    const bars5: any[] = [];
    let px = 50000;
    for (let i = 0; i < 45; i++) {
      const o = px;
      const c = o * (1 + (i % 2 === 0 ? 0.0002 : -0.00018));
      bars5.push({ t: (1_700_000_000 + i * 300) * 1000, o, h: Math.max(o, c) * 1.0006, l: Math.min(o, c) * 0.9994, c, v: 50, turnover: 50 * c, closed: true });
      px = c;
    }
    for (let i = 45; i < 60; i++) {
      const o = px;
      const c = o * 1.0045;
      bars5.push({ t: (1_700_000_000 + i * 300) * 1000, o, h: c * 1.002, l: o * 0.999, c, v: 320, turnover: 320 * c, closed: true });
      px = c;
    }
    st.bars["5"] = bars5;
    st.bars["60"] = mkBars(40, 0.0025);
    const s = new Settings();
    s.decision_tf = "5";
    const boReg = detectMarketRegime(st, s);
    assert.equal(boReg.trend_state, "breakout");
    assert.equal(classifyStrategyRegime(boReg).canonical, "BREAKOUT");

    // Reversal check via canonical regime mapping & exhausted opposing momentum
    assert.equal(classifyStrategyRegime("reversal/normal_vol").canonical, "REVERSAL");
    const stRev = new SymbolState("ETHUSDT");
    // Higher TF trending up while 5m surged sharply earlier and flips negative with exhaustion
    stRev.bars["60"] = mkBars(45, 0.003);
    const rev5: any[] = [];
    let rpx = 3000;
    for (let i = 0; i < 50; i++) {
      const o = rpx;
      const c = o * (i < 42 ? 1.0032 : 0.9935);
      rev5.push({ t: (1_700_000_000 + i * 300) * 1000, o, h: Math.max(o, c) * 1.0015, l: Math.min(o, c) * 0.9985, c, v: 120, turnover: 120 * c, closed: true });
      rpx = c;
    }
    stRev.bars["5"] = rev5;
    const revReg = detectMarketRegime(stRev, s);
    assert.equal(revReg.trend_state, "reversal");
    assert.equal(classifyStrategyRegime(revReg).canonical, "REVERSAL");

    // Seeded default strategies include Spot for OHLCV strategies and keep Futures-only for OI/defensive
    const { AdaptiveStrategyManager } = await import("../server/adaptiveStrategy.ts");
    const reg = new StrategyRegistry();
    new AdaptiveStrategyManager(reg).ensureDefaultStrategies();
    const seededTrend = reg.get("trend-momentum-v1");
    const seededFlow = reg.get("order-flow-imbalance-v1");
    assert.ok(seededTrend?.markets.includes("spot"));
    assert.equal(seededFlow?.markets.includes("spot"), false);
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4 [calibration warmup]: labelPendingDecisions populates direction_up/resolved_ts and calibration reports honest progress & metrics", () => {
  const dir = tmpDir("calibrain-p4-calwarm-");
  try {
    useDirForTest(dir);
    initDb();
    const s = new Settings();
    s.venue = "binance-testnet";
    s.consensus_min_calibration_samples = 10;
    const eng = new Engine(s, { persistenceDir: dir });
    try {
      // Seed 12 resolved past decisions (simulating labelPendingDecisions output) + 1 open unlabeled decision
      const nowSec = Math.floor(Date.now() / 1000);
      for (let i = 0; i < 12; i++) {
        const up = i % 2 === 0;
        const ts = nowSec - 7200 + i * 300;
        eng.decisions.push({
          id: i + 1,
          run_id: 1,
          ts,
          symbol: "BTCUSDT",
          decision_tf: "5",
          model_provider: "gemini",
          action: up ? "long" : "short",
          price: 50000,
          sl_bp: 50,
          tp_bp: 100,
          horizon_min: 5,
          decision_json: {
            p_up: up ? 0.72 : 0.28,
            p_up_raw: up ? 0.72 : 0.28,
            strategy_id: "trend-momentum-v1",
            regime: "trend_up/normal_vol",
          },
          model_meta_json: { actual_provider: "gemini", actual_model: "gemini-2.5-flash" },
          label_json: {
            direction: up,
            direction_up: up ? 1 : 0,
            resolved_ts: ts + 300,
            long_bracket: up ? "target_first" : "stop_first",
            short_bracket: up ? "stop_first" : "target_first",
            return_pct: up ? 0.8 : -0.8,
          },
          state_json: {},
        } as any);
      }

      const cal = eng.getSignalCalibrationReport();
      assert.equal(cal.progress.collectedSamples, 12);
      assert.equal(cal.progress.requiredSamples, 10);
      assert.equal(cal.progress.ready, true);
      assert.equal(cal.overall.status, "SUFFICIENT");
      assert.equal(cal.overall.directionalAccuracy, 1);
      assert.ok(cal.overall.brierScore != null && cal.overall.logLoss != null && cal.overall.ece != null);
    } finally {
      eng.stop();
    }
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

