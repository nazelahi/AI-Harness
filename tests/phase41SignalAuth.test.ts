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
} from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import {
  computeProviderConfigHash,
  deriveThreeClassProbabilities,
  evaluateMarketDataIntegrity,
  evaluateSignalQualityGates,
  validateSignalContract,
  type SignalContract,
} from "../server/signalContract.ts";

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p41-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  initDb();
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

function seedTrendBars(
  eng: Engine,
  symbol = "BTCUSDT",
  opts: {
    dir?: "up" | "down";
    freshTicker?: boolean;
    withBook?: boolean;
    spreadWidth?: number;
    unfinalizedLast?: boolean;
  } = {}
) {
  const st = eng.store.get(symbol);
  st.bars["5"] = [];
  st.bars["60"] = [];
  const t0 = Date.now() - 220 * 300_000;
  const dir = opts.dir ?? "up";
  const step = dir === "up" ? 28 : -28;
  for (let i = 0; i < 200; i++) {
    const baseP = dir === "up" ? 60_000 + i * step : 68_000 + i * step;
    const wave = Math.sin(i * 0.7) * (baseP * 0.00022);
    const p = baseP + wave;
    const wick = p * 0.00042;
    const openPx = dir === "up" ? p - p * 0.00013 : p + p * 0.00013;
    st.upsertBar("5", {
      t: t0 + i * 300_000,
      o: openPx,
      h: Math.max(openPx, p) + wick,
      l: Math.min(openPx, p) - wick,
      c: p,
      v: 140,
      turnover: p * 140,
      closed: opts.unfinalizedLast && i === 199 ? false : true,
    });
  }
  for (let i = 0; i < 40; i++) {
    const baseP = dir === "up" ? 60_000 + i * step * 5 : 68_000 + i * step * 5;
    const wick = baseP * 0.00095;
    const openPx = dir === "up" ? baseP - baseP * 0.0003 : baseP + baseP * 0.0003;
    st.upsertBar("60", {
      t: t0 + i * 3600_000,
      o: openPx,
      h: Math.max(openPx, baseP) + wick,
      l: Math.min(openPx, baseP) - wick,
      c: baseP,
      v: 800,
      turnover: baseP * 800,
      closed: true,
    });
  }
  const lastPrice = Number(st.bars["5"]?.at(-1)?.c || 64000);
  st.ticker = { lastPrice };
  st.ticker_ts = opts.freshTicker === false ? Date.now() / 1000 - 120 : Date.now() / 1000;
  if (opts.withBook !== false) {
    const halfSpread = (opts.spreadWidth ?? 1.0);
    st.bids = [[lastPrice - halfSpread, 25], [lastPrice - halfSpread - 2, 40]];
    st.asks = [[lastPrice + halfSpread, 25], [lastPrice + halfSpread + 2, 40]];
    st.book_ts = Date.now() / 1000;
  } else {
    st.bids = [];
    st.asks = [];
    st.book_ts = 0;
  }
  return { st, t0, lastPrice };
}

function mkRawForecast(side: "long" | "short" | "neutral", strength = 0.76, includeRetDist = true) {
  const lb =
    side === "long"
      ? { target_first: 0.68, stop_first: 0.16, neither: 0.16 }
      : side === "short"
        ? { target_first: 0.16, stop_first: 0.68, neither: 0.16 }
        : { target_first: 0.34, stop_first: 0.34, neither: 0.32 };
  const sb =
    side === "short"
      ? { target_first: 0.68, stop_first: 0.16, neither: 0.16 }
      : side === "long"
        ? { target_first: 0.16, stop_first: 0.68, neither: 0.16 }
        : { target_first: 0.34, stop_first: 0.34, neither: 0.32 };
  const pUp = side === "long" ? strength : side === "short" ? 1 - strength : 0.5;
  const rd =
    side === "long"
      ? { huge_down: 0.02, big_down: 0.05, small_down: 0.08, flat: 0.1, small_up: 0.3, big_up: 0.3, huge_up: 0.15 }
      : side === "short"
        ? { huge_down: 0.15, big_down: 0.3, small_down: 0.3, flat: 0.1, small_up: 0.08, big_up: 0.05, huge_up: 0.02 }
        : { huge_down: 0.03, big_down: 0.08, small_down: 0.14, flat: 0.5, small_up: 0.14, big_up: 0.08, huge_up: 0.03 };
  return {
    long_bracket: lb,
    short_bracket: sb,
    ...(includeRetDist ? { return_distribution: rd } : {}),
    direction: { p: pUp },
    big_move: { p: 0.72 },
    mean_reversion: { p: 0.25 },
    setup_quality: { score: 3.4 },
  };
}

function makeMockPrivateClient(initialPositions: any[] = []) {
  let placeCalls = 0;
  let closeCalls = 0;
  const positions = [...initialPositions];
  const client: any = {
    get placeCalls() {
      return placeCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
    getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0, currency: "USDT" }),
    getPositions: async () => [...positions],
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
    setLeverage: async () => {},
    getDualSidePosition: async () => false,
    placeOrder: async (ord: any) => {
      placeCalls++;
      const side = ord.side === "Buy" ? "long" : "short";
      const px = Number(ord.price || ord.refPrice || 64000);
      const q = Number(ord.qty);
      positions.push({
        symbol: ord.symbol,
        side,
        size: q,
        entry_price: px,
        mark_price: px,
        unrealised_pnl: 0,
      });
      return {
        order_id: `ord-${placeCalls}`,
        client_order_id: ord.clientOrderId,
        symbol: ord.symbol,
        side: ord.side,
        order_type: ord.orderType || "Market",
        qty: q,
        executed_qty: q,
        avg_price: px,
        status: "Filled",
      };
    },
    placeProtectiveOrders: async () => ({
      slOrder: { order_id: "sl-1" },
      tpOrder: { order_id: "tp-1" },
      verified: true,
    }),
    cancelAll: async () => ({ cancelledSymbols: [] }),
    closePositionMarket: async (sym: string, _filters: any, _cid: string, opts?: any) => {
      closeCalls++;
      const idx = positions.findIndex((p) => p.symbol === sym && (!opts?.preferredSide || p.side === opts.preferredSide));
      const prev = idx >= 0 ? positions.splice(idx, 1)[0] : { symbol: sym, side: "long", size: 0.05, mark_price: 64000 };
      return {
        closed: true,
        order: { order_id: `close-${closeCalls}`, avg_price: prev.mark_price || 64000 },
        remainingSize: 0,
        prevPosition: prev,
      };
    },
  };
  return client;
}

function seedProviderReliabilityHistory(eng: Engine, n = 25) {
  const nowSec = Math.floor(Date.now() / 1000);
  for (let i = 0; i < n; i++) {
    const up = i % 2 === 0;
    const ts = nowSec - 7200 + i * 200;
    eng.decisions.push({
      id: 9000 + i,
      run_id: eng.run.id,
      ts,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "gemini",
      action: up ? "long" : "short",
      price: 60000,
      sl_bp: 40,
      tp_bp: 80,
      horizon_min: 5,
      decision_json: {
        p_up: up ? 0.72 : 0.28,
        p_up_raw: up ? 0.72 : 0.28,
        provider_forecasts: [
          { provider: "gemini", model: "gemini-mock", status: "ok", p_up: up ? 0.74 : 0.26, direction: up ? "long" : "short" },
          { provider: "apple", model: "apple-mock", status: "ok", p_up: up ? 0.71 : 0.29, direction: up ? "long" : "short" },
        ],
      },
      label_json: {
        direction: up,
        direction_up: up ? 1 : 0,
        resolved_ts: ts + 60,
        long_bracket: up ? "target_first" : "stop_first",
        short_bracket: up ? "stop_first" : "target_first",
      },
      state_json: {},
    } as any);
  }
}

test("Phase 4.1 [calibration isolation]: calibrating direction/bracket never falsely marks raw return_distribution calibrated; confidence is null when uncalibrated", () => {
  const prob = deriveThreeClassProbabilities({
    pUp: 0.78,
    returnDistribution: {
      huge_down: 0.02,
      big_down: 0.05,
      small_down: 0.08,
      flat: 0.15,
      small_up: 0.3,
      big_up: 0.25,
      huge_up: 0.15,
    },
    directionCalibrated: true,
    bracketCalibrated: true,
    returnDistributionCalibrated: false,
  });
  assert.equal(prob.probabilitySource, "return_distribution");
  assert.equal(prob.probabilitiesCalibrated, false);
  assert.equal(prob.rawProbabilitiesUsed, true);

  // When return_distribution IS calibrated, probabilitiesCalibrated becomes true
  const probCal = deriveThreeClassProbabilities({
    pUp: 0.78,
    returnDistribution: {
      huge_down: 0.02,
      big_down: 0.05,
      small_down: 0.08,
      flat: 0.15,
      small_up: 0.3,
      big_up: 0.25,
      huge_up: 0.15,
    },
    directionCalibrated: true,
    bracketCalibrated: true,
    returnDistributionCalibrated: true,
  });
  assert.equal(probCal.probabilitiesCalibrated, true);
  assert.equal(probCal.rawProbabilitiesUsed, false);

  // Contract validator rejects uncalibrated signals that claim non-null calibrated confidence or falsify metadata
  const now = Date.now();
  const baseContract: SignalContract = {
    signalId: "sig-cal-1",
    decisionId: 1,
    symbol: "BTCUSDT",
    marketType: "futures",
    direction: "BUY",
    proposedSide: "long",
    forecastTimestamp: now,
    snapshotId: "snap-1",
    expiresAt: now + 60_000,
    strategyId: "trend-momentum-v1",
    strategyVersion: "1.0.0",
    providerIdentities: ["gemini"],
    modelIdentities: ["gemini-mock"],
    forecastHorizon: 30,
    targetReturnDef: "SL 40bp / TP 80bp",
    marketRegime: "trend_up/normal_vol",
    probabilityUp: 0.7,
    probabilityDown: 0.2,
    probabilityNeutral: 0.1,
    expectedReturn: 0.8,
    expectedValue: 0.35,
    uncertainty: 0.55,
    confidence: 0.7,
    volatilityEstimate: 45,
    invalidationConditions: [],
    supportingFeatures: [],
    opposingFeatures: [],
    riskMetadata: {
      slBp: 40, tpBp: 80, rewardRiskRatio: 2, requiredEdgeR: 0.15,
      rawEvLongR: 0.35, rawEvShortR: -0.4, adjEvLongR: 0.35, adjEvShortR: -0.4,
      costEntryBp: 6, costTargetBp: 12, costStopBp: 12, costTimeBp: 12,
      fundingCostBp: 0, spreadBp: 1, depth10Usd: 200000, tailSkewPenaltyR: 0,
      riskScale: 1, costUncertaintyBp: 0,
    },
    forecastValidationStatus: "VALID",
    authorizationStatus: "AUTHORIZED_TESTNET",
    lifecycleState: "APPROVED",
    qualityGates: [],
    rejectionReasons: [],
    calibrated: false,
    calibrationMetadata: {
      directionCalibrated: true,
      bracketCalibrated: true,
      returnDistributionCalibrated: false,
      multiclassCalibrated: false,
      providerCalibrated: true,
      rawReturnDistributionUsed: true,
      probabilitiesCalibrated: false,
      calibrationSource: "uncalibrated_return_distribution",
      rawConfidence: 0.7,
    },
    consensusStatus: "AGREEMENT",
    consensusPerformed: true,
  };
  const vUncal = validateSignalContract(baseContract);
  assert.equal(vUncal.ok, false);
  assert.ok(vUncal.errors.some((e) => e.includes("uncalibrated signal must not present non-null calibrated confidence")));

  const vFalsifiedMeta = validateSignalContract({
    ...baseContract,
    confidence: null,
    calibrationMetadata: {
      ...baseContract.calibrationMetadata!,
      probabilitiesCalibrated: true,
    },
  });
  assert.equal(vFalsifiedMeta.ok, false);
  assert.ok(vFalsifiedMeta.errors.some((e) => e.includes("falsely marks raw return_distribution")));
});

test("Phase 4.1 [market-data integrity]: missing required order book fails explicitly as REQUIRED_UNAVAILABLE; optional order book reports OPTIONAL_UNAVAILABLE", () => {
  const reqMissing = evaluateMarketDataIntegrity({
    price: 64000,
    tickerAgeS: 1,
    maxTickerAgeS: 45,
    candlesFinalized: true,
    decisionBarsCount: 60,
    indicatorsValid: true,
    orderBookRequired: true,
    bookAvailable: false,
    marketType: "futures",
  });
  assert.equal(reqMissing.components.orderBook.status, "REQUIRED_UNAVAILABLE");
  assert.equal(reqMissing.dataIntegrityOk, false);
  assert.equal(reqMissing.liquidityOk, false);

  const staleTicker = evaluateMarketDataIntegrity({
    price: 64000,
    tickerAgeS: 90,
    maxTickerAgeS: 45,
    candlesFinalized: true,
    decisionBarsCount: 60,
    indicatorsValid: true,
    orderBookRequired: true,
    bookAvailable: true,
    bookAgeS: 1,
    spreadBp: 1.5,
    maxSpreadBp: 10,
    marketType: "futures",
  });
  assert.equal(staleTicker.components.priceTicker.status, "STALE_DATA");
  assert.equal(staleTicker.snapshotFresh, false);

  const optMissing = evaluateMarketDataIntegrity({
    price: 64000,
    tickerAgeS: 1,
    maxTickerAgeS: 45,
    candlesFinalized: true,
    decisionBarsCount: 60,
    indicatorsValid: true,
    orderBookRequired: false,
    bookAvailable: false,
    marketType: "spot",
    derivativesAvailable: false,
  });
  assert.equal(optMissing.components.orderBook.status, "OPTIONAL_UNAVAILABLE");
  assert.equal(optMissing.components.derivatives.status, "OPTIONAL_UNAVAILABLE");
  assert.equal(optMissing.dataIntegrityOk, true);
  assert.equal(optMissing.liquidityOk, true);

  // Unfinalized candle fails closed
  const unfinalized = evaluateMarketDataIntegrity({
    price: 64000,
    tickerAgeS: 1,
    maxTickerAgeS: 45,
    candlesFinalized: false,
    decisionBarsCount: 60,
    indicatorsValid: true,
    orderBookRequired: false,
    bookAvailable: false,
  });
  assert.equal(unfinalized.components.closedCandles.status, "INVALID_DATA");
  assert.equal(unfinalized.dataIntegrityOk, false);
});

test("Phase 4.1 [decide() enforcement]: failed calibration, consensus disagreement, low EV, stale/missing book, regime mismatch, and paper exploration hard gates cannot be overridden", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_require_calibration_for_live = true;
    s.consensus_min_calibration_samples = 10;
    s.strategy_selection_enabled = true;
    s.trading_enabled = false;
    s.require_big_move = false;
    s.min_edge_r = 0.05;
    s.max_spread_bp = 8;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    (eng.feed as any).pollVenueTicker = async () => {};
    const pc = makeMockPrivateClient();
    eng.privateClient = pc;
    const { t0 } = seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: true });

    // 1. High raw probability (0.94) + strong strategy, but UNCALIBRATED on live venue -> must reject!
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("long", 0.94, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("long", 0.92, false) },
    };
    const decUncalLive = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 101 * 300_000 });
    assert.ok(decUncalLive);
    assert.equal(decUncalLive.action, "flat");
    const sc1 = decUncalLive.decision_json.signal_contract as SignalContract;
    assert.equal(sc1.direction, "FLAT");
    assert.equal(sc1.authorizationStatus, "REJECTED");
    assert.equal(sc1.lifecycleState, "REJECTED");
    assert.equal(sc1.calibrated, false);
    assert.equal(sc1.confidence, null, "uncalibrated confidence must be null");
    assert.ok((sc1.calibrationMetadata?.rawConfidence ?? 0) > 0.7);
    assert.equal(readSignalByIdDb(sc1.signalId)?.lifecycle_state, "REJECTED");
    const nc1 = eng.getNeuralCoreSnapshot("BTCUSDT").events.find(
      (e) => e.decisionId === (eng as any).decisionNeuralIds.get(decUncalLive.id) && e.stage === "FINAL_DECISION"
    );
    assert.equal(nc1?.status, "rejected");

    // 2. Live venue missing required order book -> fails market_liquidity / data_integrity explicitly (never passes silently)
    s.consensus_require_calibration_for_live = false;
    seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: false });
    const decNoBook = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 102 * 300_000 });
    assert.ok(decNoBook);
    assert.equal(decNoBook.action, "flat");
    const scNoBook = decNoBook.decision_json.signal_contract as SignalContract;
    assert.equal(scNoBook.marketDataIntegrity?.components.orderBook.status, "REQUIRED_UNAVAILABLE");
    assert.equal(scNoBook.qualityGates.find((g) => g.gate === "market_liquidity")?.passed, false);
    assert.equal(scNoBook.lifecycleState, "REJECTED");

    // 3. Stale ticker + unfinalized candle -> fails snapshot_freshness and data_integrity
    seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: false, withBook: true, unfinalizedLast: true });
    const decStale = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 103 * 300_000 });
    assert.ok(decStale);
    assert.equal(decStale.action, "flat");
    const scStale = decStale.decision_json.signal_contract as SignalContract;
    assert.equal(scStale.marketDataIntegrity?.components.priceTicker.status, "STALE_DATA");
    assert.equal(scStale.marketDataIntegrity?.components.closedCandles.status, "INVALID_DATA");
    assert.equal(scStale.lifecycleState, "REJECTED");

    // 3b. Direct dual-AI consensus disagreement blocks entry even on strong uptrend
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("long", 0.82, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("short", 0.82, false) },
    };
    seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: true });
    const decDisagree = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 203 * 300_000 });
    assert.ok(decDisagree);
    assert.equal(decDisagree.action, "flat");
    assert.equal(decDisagree.decision_json.signal_contract.lifecycleState, "REJECTED");
    assert.equal(decDisagree.decision_json.quality_gates.find((g: any) => g.gate === "consensus_quality")?.passed, false);

    // 3c. Low net EV below hurdle rejects strict entry
    s.min_edge_r = 2.5;
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("long", 0.72, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("long", 0.70, false) },
    };
    const decLowEv = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 204 * 300_000 });
    assert.ok(decLowEv);
    assert.equal(decLowEv.action, "flat");
    assert.equal(decLowEv.decision_json.signal_contract.lifecycleState, "REJECTED");
    assert.equal(decLowEv.decision_json.quality_gates.find((g: any) => g.gate === "net_expected_value")?.passed, false);

    // 4. Testnet paper exploration CAN authorize weak positive lean EV (< min_edge_r),
    //    but CANNOT bypass hard spread/liquidity or strategy incompatibility gates!
    s.venue = "binance-testnet";
    s.exploration_mode = true;
    s.explore_min_lean_r = 0.01;
    s.min_edge_r = 2.5; // high hurdle so strict fails, exploration can test paper authorization
    seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: true, spreadWidth: 1.0 });
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("long", 0.72, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("long", 0.70, false) },
    };
    const decExpOk = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 205 * 300_000 });
    assert.ok(decExpOk);
    assert.equal(decExpOk.action, "long");
    const scExpOk = decExpOk.decision_json.signal_contract as SignalContract;
    assert.equal(scExpOk.authorizationStatus, "AUTHORIZED_PAPER");
    assert.equal(scExpOk.lifecycleState, "APPROVED");

    // Wide spread (50bp > max 8bp) MUST block even paper exploration!
    seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: true, spreadWidth: 200 });
    const decExpBlockedSpread = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 206 * 300_000 });
    assert.ok(decExpBlockedSpread);
    assert.equal(decExpBlockedSpread.action, "flat");
    const scExpBlk = decExpBlockedSpread.decision_json.signal_contract as SignalContract;
    assert.equal(scExpBlk.authorizationStatus, "REJECTED");
    assert.equal(scExpBlk.lifecycleState, "REJECTED");
    assert.equal(scExpBlk.qualityGates.find((g) => g.gate === "market_liquidity")?.passed, false);

    eng.stop();
  } finally {
    cleanup();
  }
});

test("Phase 4.1 [execution authorization & lifecycle]: blocks expired, invalidated, missing/corrupted contracts, venue mismatches; executes symmetric BUY & SELL and preserves protective exits", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_require_calibration_for_live = false;
    s.consensus_min_calibration_samples = 10;
    s.strategy_selection_enabled = true;
    s.trading_enabled = false;
    s.require_big_move = false;
    s.entry_mode = "taker";
    s.min_edge_r = 0.05;
    s.max_notional_usdt = 1000;
    s.max_positions = 4;
    s.max_same_side = 4;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    (eng.feed as any).pollVenueTicker = async () => {};
    const pc = makeMockPrivateClient();
    eng.privateClient = pc;
    const { t0 } = seedTrendBars(eng, "BTCUSDT", { dir: "up", freshTicker: true, withBook: true });
    seedProviderReliabilityHistory(eng, 24);

    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("long", 0.78, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("long", 0.74, false) },
    };

    // 1. Generate valid AUTHORIZED_TESTNET BUY signal (direction & bracket calibrated)
    const decBuy = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 200 * 300_000 });
    assert.ok(decBuy);
    assert.equal(decBuy.action, "long");
    const scBuy = decBuy.decision_json.signal_contract as SignalContract;
    assert.equal(scBuy.direction, "BUY");
    assert.equal(scBuy.authorizationStatus, "AUTHORIZED_TESTNET");
    assert.equal(scBuy.lifecycleState, "APPROVED");
    assert.equal(scBuy.calibrated, true);
    assert.ok(scBuy.confidence != null && scBuy.confidence > 0.5);

    // 2. Venue parity: AUTHORIZED_TESTNET or AUTHORIZED_PAPER cannot execute on live venue!
    eng.s.trading_enabled = true;
    eng.s.venue = "binance";
    await (eng as any).executeSignal(structuredClone(decBuy));
    assert.equal(pc.placeCalls, 0, "AUTHORIZED_TESTNET must not execute on live venue");
    assert.equal(readSignalByIdDb(scBuy.signalId)?.lifecycle_state, "REJECTED");

    // 3. Re-generate fresh BUY on testnet and test EXPIRED invalidation
    eng.s.venue = "binance-testnet";
    eng.s.trading_enabled = false;
    const decExpTest = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 201 * 300_000 });
    assert.ok(decExpTest && decExpTest.action === "long");
    const scExpId = decExpTest.decision_json.signal_id;
    decExpTest.decision_json.signal_contract.expiresAt = Date.now() - 5_000;
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(decExpTest);
    assert.equal(pc.placeCalls, 0, "expired SignalContract must not execute");
    assert.equal(readSignalByIdDb(scExpId)?.lifecycle_state, "EXPIRED");

    // 4. Strategy version change invalidates previously APPROVED signal -> INVALIDATED persisted
    eng.s.trading_enabled = false;
    const decStratInv = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 202 * 300_000 });
    assert.ok(decStratInv && decStratInv.action === "long");
    const stratSigId = decStratInv.decision_json.signal_id;
    const stratRec = eng.adaptiveStrategy.registry.get(decStratInv.decision_json.strategy_id)!;
    eng.adaptiveStrategy.registry.upsert({ ...stratRec, version: "9.9.9" });
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(decStratInv);
    assert.equal(pc.placeCalls, 0, "strategy version change must invalidate APPROVED signal");
    assert.equal(readSignalByIdDb(stratSigId)?.lifecycle_state, "INVALIDATED");
    // Restore original strategy version
    eng.adaptiveStrategy.registry.upsert({ ...stratRec, version: "1.0.0" });

    // 5. Provider config change invalidates active APPROVED signals in SQLite
    eng.s.trading_enabled = false;
    const decProvInv = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 203 * 300_000 });
    assert.ok(decProvInv && decProvInv.action === "long");
    const provSigId = decProvInv.decision_json.signal_id;
    assert.equal(readSignalByIdDb(provSigId)?.lifecycle_state, "APPROVED");
    eng.s.min_providers = 1;
    eng.s.primary_provider = "apple";
    eng.invalidateConsensusCaches("provider switch test");
    assert.equal(readSignalByIdDb(provSigId)?.lifecycle_state, "INVALIDATED");
    // Restore provider settings
    eng.s.primary_provider = "gemini";
    eng.s.min_providers = 2;

    // 6. Missing or corrupted SignalContract fails execution fail-closed
    eng.s.trading_enabled = true;
    const decMissing = structuredClone(decStratInv);
    decMissing.decision_json.signal_id = "sig-missing-contract-test";
    delete decMissing.decision_json.signal_contract;
    await (eng as any).executeSignal(decMissing);
    assert.equal(pc.placeCalls, 0, "missing signal_contract when signal_id present must block");

    const decCorrupt = structuredClone(decStratInv);
    decCorrupt.decision_json.signal_id = "sig-corrupt-test";
    decCorrupt.decision_json.signal_contract.signalId = "sig-corrupt-test";
    decCorrupt.decision_json.signal_contract.probabilityUp = 0.9;
    decCorrupt.decision_json.signal_contract.probabilityDown = 0.8; // invalid simplex!
    await (eng as any).executeSignal(decCorrupt);
    assert.equal(pc.placeCalls, 0, "corrupted SignalContract simplex must block");

    // 7. Valid authorized BUY executes cleanly -> APPROVED -> EXECUTION_PENDING -> EXECUTED
    eng.s.trading_enabled = false;
    const decValidBuy = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 204 * 300_000 });
    assert.ok(decValidBuy && decValidBuy.action === "long");
    const buySigId = decValidBuy.decision_json.signal_id;
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(decValidBuy);
    assert.equal(pc.placeCalls, 1);
    const buyDbRow = readSignalByIdDb(buySigId);
    assert.equal(buyDbRow?.lifecycle_state, "EXECUTED");
    const historyStates = (buyDbRow?.payload?.lifecycleHistory || []).map((h: any) => h.to);
    assert.ok(historyStates.includes("GENERATED"));
    assert.ok(historyStates.includes("APPROVED"));
    assert.ok(historyStates.includes("EXECUTION_PENDING"));
    assert.ok(historyStates.includes("EXECUTED"));

    // 8. Protective exit (`killAll`) works even when new entries are halted/uncalibrated; closes open BUY and attributes closed outcome
    await eng.killAll("phase41 protective exit check");
    assert.equal(pc.closeCalls, 1);

    // 9. Symmetric SELL execution on ETHUSDT downtrend (keep trend-momentum-v1 ACTIVE so step 9 isolates SELL parity)
    const tmRec = eng.adaptiveStrategy.registry.get("trend-momentum-v1");
    if (tmRec && tmRec.lifecycle_state !== "ACTIVE") {
      eng.adaptiveStrategy.registry.upsert({ ...tmRec, lifecycle_state: "ACTIVE", suspended_reason: null });
    }
    const { t0: ethT0 } = seedTrendBars(eng, "ETHUSDT", { dir: "down", freshTicker: true, withBook: true });
    eng.s.symbols = ["BTCUSDT", "ETHUSDT"];
    eng.haltedReason = null;
    eng.s.trading_enabled = false;
    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => mkRawForecast("short", 0.78, false) },
      apple: { available: true, model: "apple-mock", forecast: async () => mkRawForecast("short", 0.74, false) },
    };
    const decValidSell = await eng.decide("ETHUSDT", false, { manual: true, barTimeMs: ethT0 + 200 * 300_000 });
    assert.ok(decValidSell && decValidSell.action === "short");
    const sellSig = decValidSell.decision_json.signal_contract as SignalContract;
    assert.equal(sellSig.direction, "SELL");
    assert.equal(sellSig.proposedSide, "short");
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(decValidSell);
    assert.equal(pc.placeCalls, 2);
    assert.equal(readSignalByIdDb(sellSig.signalId)?.lifecycle_state, "EXECUTED");

    // 10. Verify closed trade outcome attribution cleanly separates forecast_correct from trade_profitable
    const sellTr = eng.trades.find((t) => t.decision_id === decValidSell.id)!;
    assert.ok(sellTr);
    (eng as any).applyClosedTradeRow(
      sellTr,
      { exit_price: (sellTr.entry_price ?? sellTr.decision_price) * 0.999, closed_pnl: 2.0, close_fee: 5.0, updated_ms: Date.now(), fill_count: 1 },
      "manual_close",
      Date.now() / 1000
    );
    const outRows = readSignalOutcomesDb({ signalId: sellSig.signalId });
    assert.equal(outRows.length, 1);
    assert.equal(outRows[0].forecast_correct, true);
    assert.equal(outRows[0].trade_profitable, false);
    assert.equal(outRows[0].payload?.predicted_class, "DOWN");
    assert.equal(outRows[0].payload?.actual_class, "DOWN");

    eng.stop();
  } finally {
    cleanup();
  }
});
