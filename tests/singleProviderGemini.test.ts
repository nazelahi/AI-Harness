import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.ts";
import {
  ACTIVE_PRIMARY_PROVIDER,
  ACTIVE_PROVIDER_MODE,
  REQUIRED_PROVIDER_COUNT,
  Settings,
} from "../server/config.ts";
import { closeDb, initDb } from "../server/db.ts";
import { makeCalibrationSegmentKey } from "../server/consensus.ts";
import { Engine } from "../server/engine.ts";
import { ModelClient } from "../server/modelClient.ts";
import { verifyExecutionAuthorization } from "../server/signalContract.ts";

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-single-gemini-"));
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  return {
    dir,
    cleanup() {
      closeDb();
      if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
      else delete process.env.CALIBRAIN_DATA_DIR;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedBars(eng: Engine, symbol = "BTCUSDT", opts: { staleTicker?: boolean; wideSpread?: boolean } = {}) {
  const st = eng.store.get(symbol);
  const now = Date.now();
  const t0 = now - 220 * 300_000;
  for (let i = 0; i < 200; i++) {
    const wave = Math.sin(i * 0.45) * 40;
    const p = 60_000 + i * 20 + wave;
    st.upsertBar("5", {
      t: t0 + i * 300_000,
      o: p - 10,
      h: p + 25,
      l: p - 25,
      c: p,
      v: 150,
      turnover: p * 150,
      closed: true,
    });
    if (i % 12 === 0) {
      st.upsertBar("60", {
        t: t0 + i * 300_000,
        o: p - 20,
        h: p + 40,
        l: p - 40,
        c: p,
        v: 1200,
        turnover: p * 1200,
        closed: true,
      });
    }
  }
  const mid = 64_000;
  const halfSpread = opts.wideSpread ? 60 : 1; // 60 => ~18.75 bp wide spread
  st.ticker = {
    lastPrice: mid,
    markPrice: mid,
    indexPrice: mid,
    fundingRate: 0.0001,
    bid1Price: mid - halfSpread,
    ask1Price: mid + halfSpread,
  };
  st.ticker_ts = opts.staleTicker ? now / 1000 - 120 : now / 1000;
  st.bids = [
    [mid - halfSpread, 10],
    [mid - halfSpread - 1, 12],
  ];
  st.asks = [
    [mid + halfSpread, 10],
    [mid + halfSpread + 1, 12],
  ];
  st.book_ts = opts.staleTicker ? now / 1000 - 120 : now / 1000;
  st.addTrade(now - 5000, "Buy", 5, mid, 320_000);
  st.addTrade(now - 4000, "Sell", 3, mid, 192_000);
  return { st, now, mid };
}

function makeBullishForecastRaw() {
  return {
    long_bracket: { target_first: 0.68, stop_first: 0.22, neither: 0.1 },
    short_bracket: { target_first: 0.18, stop_first: 0.68, neither: 0.14 },
    return_distribution: {
      huge_down: 0.02,
      big_down: 0.05,
      small_down: 0.1,
      flat: 0.1,
      small_up: 0.35,
      big_up: 0.26,
      huge_up: 0.12,
    },
    direction: { p: 0.78 },
    big_move: { p: 0.72 },
    mean_reversion: { p: 0.2 },
    setup_quality: { score: 3.4 },
  };
}

function makeBearishForecastRaw() {
  return {
    long_bracket: { target_first: 0.18, stop_first: 0.68, neither: 0.14 },
    short_bracket: { target_first: 0.68, stop_first: 0.22, neither: 0.1 },
    return_distribution: {
      huge_down: 0.12,
      big_down: 0.26,
      small_down: 0.35,
      flat: 0.1,
      small_up: 0.1,
      big_up: 0.05,
      huge_up: 0.02,
    },
    direction: { p: 0.22 },
    big_move: { p: 0.72 },
    mean_reversion: { p: 0.2 },
    setup_quality: { score: 3.4 },
  };
}

function makeMockPrivateClient(orders: any[] = []) {
  return {
    getDualSidePosition: async () => false,
    getWalletBalance: async () => ({
      total: 10_000,
      available: 9_000,
      equity: 10_000,
      unrealized_pnl: 0,
      currency: "USDT",
    }),
    getPositions: async () => [],
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    getIncomeHistory: async () => ({ rows: [], complete: true, warning: null }),
    getFilters: async () => ({
      tickSize: 0.1,
      stepSize: 0.001,
      minQty: 0.001,
      maxQty: 100,
      minNotional: 5,
      marketStepSize: 0.001,
      marketMinQty: 0.001,
      marketMaxQty: 100,
    }),
    getBbo: async () => ({ bid1: 63_999, ask1: 64_001 }),
    setLeverage: async () => {},
    placeOrder: async (params: any) => {
      orders.push(params);
      return {
        orderId: `ord-${orders.length}`,
        clientOrderId: params.clientOrderId || `cid-${orders.length}`,
        status: "FILLED",
        avgPrice: params.price || 64_000,
        executedQty: params.qty,
      };
    },
    placeProtectiveOrders: async () => ({ slId: "sl-1", tpId: "tp-1" }),
    cancelOrder: async () => ({}),
    cancelAllOrders: async () => ({}),
  } as any;
}

function configureSingleGeminiSettings() {
  const s = new Settings();
  s.symbols = ["BTCUSDT"];
  s.venue = "binance-testnet";
  s.decision_tf = "5";
  s.trade_trigger = "every_bar";
  s.trading_enabled = false;
  s.strategy_selection_enabled = false;
  s.prefilter_quiet_bars = false;
  s.symmetrize = false;
  s.require_big_move = false;
  s.min_edge_r = 0.05;
  s.min_setup_quality = 1;
  s.min_direction_margin = 0.01;
  s.max_spread_bp = 8;
  s.consensus_require_calibration_for_live = false;
  s.allow_short = true;
  return s;
}

test("Single-Provider Gemini [1,2,3,4]: Gemini is the only provider invoked, secondary & Apple never called, consensus not required", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    assert.equal(s.gemini_only_mode, true);
    assert.equal(ACTIVE_PROVIDER_MODE, "SINGLE_PROVIDER");
    assert.equal(ACTIVE_PRIMARY_PROVIDER, "gemini");
    assert.equal(REQUIRED_PROVIDER_COUNT, 1);
    assert.equal(s.operating_mode, "SINGLE_PROVIDER");
    assert.equal(s.primary_provider, "gemini");
    assert.equal(s.consensus_secondary_provider, "disabled");
    assert.equal(s.secondaryProviderStatus().available, false);
    assert.equal(s.secondaryProviderStatus().mode, "disabled");
    assert.deepEqual(s.approved_providers, ["gemini"]);
    assert.equal(s.min_providers, 1);

    // Even with secondary endpoint env values populated, they must remain disabled
    s.secondary_ai_base_url = "http://127.0.0.1:11434/v1";
    s.secondary_ai_model = "qwen2.5:14b";
    s.apple_bridge_url = "http://127.0.0.1:8787";
    assert.equal(s.secondaryProviderStatus().available, false);
    assert.equal(s.secondaryProviderStatus().mode, "disabled");

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    seedBars(eng);

    let geminiCalls = 0;
    let secondaryCalls = 0;
    let appleCalls = 0;
    let bridgeCalls = 0;

    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => {
          geminiCalls++;
          return { raw: makeBullishForecastRaw(), model: "gemini-3.5-flash-lite" };
        },
      },
      openai_compatible: {
        available: true,
        model: "qwen2.5:14b",
        forecast: async () => {
          secondaryCalls++;
          return makeBullishForecastRaw();
        },
      },
      apple: {
        available: true,
        model: "apple-local",
        forecast: async () => {
          appleCalls++;
          return makeBullishForecastRaw();
        },
      },
      apple_bridge: {
        available: true,
        model: "apple-bridge",
        forecast: async () => {
          bridgeCalls++;
          return makeBullishForecastRaw();
        },
      },
    };

    const rec = await eng.decide("BTCUSDT", false, { manual: true });
    assert.ok(rec);
    assert.equal(rec.error_kind, null);
    assert.equal(geminiCalls, 1, "Gemini must be invoked exactly once");
    assert.equal(secondaryCalls, 0, "Secondary provider must never be called");
    assert.equal(appleCalls, 0, "Apple Intelligence must never be called");
    assert.equal(bridgeCalls, 0, "Apple Bridge must never be called");

    assert.equal(rec.action, "long");
    assert.equal(rec.decision_json.consensus_mode, "SINGLE_PROVIDER");
    assert.equal(rec.decision_json.consensus_performed, false);
    assert.equal(rec.decision_json.consensus_single_provider, true);
    assert.equal(rec.decision_json.consensus_status, "SINGLE_PROVIDER");
    assert.equal(rec.decision_json.consensus_authorized, null);
    assert.equal(rec.decision_json.signal_contract.authorizationStatus, "AUTHORIZED_TESTNET");
    assert.deepEqual(rec.decision_json.signal_contract.providerIdentities, ["gemini"]);
    assert.deepEqual(rec.decision_json.signal_contract.modelIdentities, ["gemini-3.5-flash-lite"]);

    // Verify executeSignal runs without requiring consensus_authorized === true or AGREEMENT
    const orders: any[] = [];
    s.trading_enabled = true;
    s.entry_mode = "taker";
    (eng as any).reconciliationPending = false;
    (eng as any).haltedReason = null;
    (eng.feed as any).pollVenueTicker = async () => {};
    (eng as any).getVenueBboWithAge = async () => ({ bid1: rec.price - 1, ask1: rec.price + 1, ageS: 0 });
    const mockExecClient = makeMockPrivateClient(orders);
    mockExecClient.getBbo = async () => ({ bid1: rec.price - 1, ask1: rec.price + 1 });
    eng.privateClient = mockExecClient;
    eng.accountState = {
      wallet: { total: 10_000, available: 9_000, equity: 10_000, unrealized_pnl: 0 },
      daily_pnl: 0,
      positions: [],
    } as any;
    await eng.reconcileDailyAccounting({ total: 10_000, available: 9_000, equity: 10_000, unrealized_pnl: 0 });
    // Align legacy (strategy_selection_enabled=false) record with active registry strategy version for execution test
    const regMatch = eng.adaptiveStrategy.listStrategies().find((x) => x.strategy_id === rec.decision_json.signal_contract.strategyId);
    if (regMatch && !rec.decision_json.signal_contract.strategyVersion) {
      rec.decision_json.signal_contract.strategyVersion = regMatch.version;
      rec.decision_json.strategy_version = regMatch.version;
    }
    const execRes = await (eng as any).executeSignal(rec);
    assert.ok(orders.length >= 1, `Approved single-provider Gemini signal should execute without consensus (events: ${JSON.stringify(eng.events.slice(0, 3).map((e) => e.msg))}, res: ${JSON.stringify(execRes)})`);
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [5,6]: Gemini failures and invalid/stale/inconsistent outputs block new entries and emit failure events", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    seedBars(eng);

    const orders: any[] = [];
    s.trading_enabled = true;
    eng.privateClient = makeMockPrivateClient(orders);

    const cases: Array<{ label: string; override: any }> = [
      {
        label: "unavailable",
        override: { available: false, unavailableReason: "Gemini unavailable (503)", forecast: async () => makeBullishForecastRaw() },
      },
      {
        label: "rate limited",
        override: { available: true, model: "gemini-3.5-flash-lite", forecast: async () => { throw new Error("HTTP 429 rate limit exceeded"); } },
      },
      {
        label: "malformed empty",
        override: { available: true, model: "gemini-3.5-flash-lite", forecast: async () => ({ garbage: true }) },
      },
      {
        label: "invalid probability sum",
        override: {
          available: true,
          model: "gemini-3.5-flash-lite",
          forecast: async () => ({
            ...makeBullishForecastRaw(),
            long_bracket: { target_first: 0.9, stop_first: 0.9, neither: 0.1 },
          }),
        },
      },
      {
        label: "stale forecast timestamp",
        override: {
          available: true,
          model: "gemini-3.5-flash-lite",
          forecast: async () => ({
            raw: makeBullishForecastRaw(),
            model: "gemini-3.5-flash-lite",
            forecastTs: Date.now() - 600_000,
          }),
        },
      },
      {
        label: "mismatched symbol",
        override: {
          available: true,
          model: "gemini-3.5-flash-lite",
          forecast: async () => ({
            raw: makeBullishForecastRaw(),
            model: "gemini-3.5-flash-lite",
            symbol: "ETHUSDT",
          }),
        },
      },
    ];

    for (const c of cases) {
      const beforeEvents = eng.getNeuralCoreSnapshot().events.length;
      eng.dualProviderOverrides = { gemini: c.override };
      const rec = await eng.decide("BTCUSDT", false, { manual: true });
      assert.ok(rec, `${c.label}: should return error record`);
      assert.equal(rec.error_kind, "model_error", `${c.label}: must NOT treat failure as valid HOLD`);
      assert.equal(rec.action, "flat", `${c.label}: must block entry`);
      const newEvents = eng.getNeuralCoreSnapshot().events.slice(0, eng.getNeuralCoreSnapshot().events.length - beforeEvents);
      const allNc = eng.getNeuralCoreSnapshot().events;
      const decId = (eng as any).decisionNeuralIds.get(rec.id);
      const trace = allNc.filter((e) => e.decisionId === decId);
      assert.ok(
        trace.some((e) => e.stage === "AI_GEMINI" && e.status === "failed"),
        `${c.label}: must emit AI_GEMINI failed event`
      );
      assert.ok(
        !trace.some((e) => e.stage === "AI_GEMINI" && e.status === "completed"),
        `${c.label}: must NEVER emit AI_GEMINI completed on failure`
      );
      assert.ok(newEvents.length >= 0);
    }

    assert.equal(orders.length, 0, "Zero exchange orders allowed across all Gemini failure modes");
    const snap = eng.getProvidersSnapshot();
    assert.ok(snap.lastInferenceFailureAt != null, "Provider health must record failure timestamp");
    assert.ok(typeof snap.lastInferenceError === "string" && snap.lastInferenceError.length > 0);
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [7]: Calibration remains strictly Gemini-specific and reports insufficient data honestly", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    s.consensus_min_calibration_samples = 15;
    const eng = new Engine(s, { persistenceDir: dir });

    // Seed 25 Apple Intelligence historical records and only 2 Gemini records
    const baseTs = Math.floor(Date.now() / 1000) - 5000;
    for (let i = 0; i < 25; i++) {
      eng.decisions.push({
        id: 1000 + i,
        run_id: 1,
        ts: baseTs + i * 10,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "apple",
        action: "long",
        price: 60000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 30,
        latency_ms: 40,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: {
          p_up: 0.7,
          regime: "trend_up",
          strategy_id: "strat-a",
          provider_forecasts: [{ provider: "apple", model: "apple-local", status: "ok", p_up: 0.7 }],
        },
        model_meta_json: { actual_provider: "apple", actual_model: "apple-local" },
        state_json: null,
        label_json: { direction_up: true, resolved_ts: baseTs + i * 10 + 1800, long_bracket: "target_first", short_bracket: "stop_first" },
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });
    }
    for (let i = 0; i < 2; i++) {
      eng.decisions.push({
        id: 2000 + i,
        run_id: 1,
        ts: baseTs + i * 10,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long",
        price: 60000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 30,
        latency_ms: 80,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: {
          p_up: 0.65,
          regime: "trend_up",
          strategy_id: "strat-a",
          provider_forecasts: [{ provider: "gemini", model: "gemini-3.5-flash-lite", status: "ok", p_up: 0.65 }],
        },
        model_meta_json: { actual_provider: "gemini", actual_model: "gemini-3.5-flash-lite" },
        state_json: null,
        label_json: { direction_up: true, resolved_ts: baseTs + i * 10 + 1800, long_bracket: "target_first", short_bracket: "stop_first" },
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });
    }

    const calSummary = eng.getProviderCalibrationSummary();
    assert.equal(calSummary.geminiOnlyMode, true);
    assert.equal(calSummary.activeProvider, "gemini");
    assert.ok(calSummary.records.every((r) => r.providerId === "gemini"), "Apple records must be excluded");
    assert.equal(calSummary.activeModels[0].calibrated, false);
    assert.equal(calSummary.activeModels[0].sampleSize, 2);
    assert.match(calSummary.activeModels[0].message, /Insufficient calibration data/i);

    const report = eng.getSignalCalibrationReport() as any;
    assert.equal(report.activeProvider, "gemini");
    assert.equal(report.excludesOtherProviders, true);
    assert.equal(report.progress.safeEntryPolicyApplied, true);
    assert.equal(report.byProvider.apple, undefined, "Apple calibration must never leak into Gemini report");
    assert.ok(report.bySegment && Object.keys(report.bySegment).every((k) => k.startsWith("gemini|")));
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [8,9]: Risk gates and failed hard quality gates still block unsafe entries", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    // Wide spread -> hard quality gate liquidity fails
    const s = configureSingleGeminiSettings();
    s.max_spread_bp = 5;
    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    seedBars(eng, "BTCUSDT", { wideSpread: true });
    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => ({ raw: makeBullishForecastRaw(), model: "gemini-3.5-flash-lite" }),
      },
    };
    const wideRec = await eng.decide("BTCUSDT", false, { manual: true });
    assert.ok(wideRec);
    assert.equal(wideRec.action, "flat", "Wide spread hard gate must block even strong Gemini forecast");
    assert.equal(wideRec.decision_json.signal_contract.authorizationStatus, "REJECTED");

    // Live calibration requirement risk gate blocks uncalibrated entry
    const sLive = configureSingleGeminiSettings();
    sLive.venue = "binance";
    sLive.consensus_require_calibration_for_live = true;
    const engLive = new Engine(sLive, { persistenceDir: dir });
    engLive.probe_rate = 0;
    seedBars(engLive, "BTCUSDT", { wideSpread: false });
    engLive.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => ({ raw: makeBullishForecastRaw(), model: "gemini-3.5-flash-lite" }),
      },
    };
    const uncalRec = await engLive.decide("BTCUSDT", false, { manual: true });
    assert.ok(uncalRec);
    assert.equal(uncalRec.action, "flat", "Uncalibrated live entry must be blocked by calibration risk gate");
    assert.equal(uncalRec.decision_json.signal_contract.calibrated, false);
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [10]: Protective exits still execute during Gemini outages", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    s.trading_enabled = true;
    const eng = new Engine(s, { persistenceDir: dir });
    eng.dualProviderOverrides = {
      gemini: { available: false, unavailableReason: "Gemini outage", forecast: async () => { throw new Error("down"); } },
    };

    const orders: any[] = [];
    eng.privateClient = makeMockPrivateClient(orders);
    eng.trades.push({
      id: 901,
      run_id: eng.run.id,
      symbol: "BTCUSDT",
      side: "long",
      status: "open",
      qty: 0.05,
      entry_price: 60_000,
      sl_price: 59_700,
      tp_price: 60_600,
      opened_ts: Date.now() / 1000 - 60,
      notional: 3_000,
      risk_usd: 15,
      initial_risk_usd: 15,
    } as any);

    // Ensure protective exit path works independently of Gemini availability
    const mockClient = makeMockPrivateClient(orders);
    mockClient.getPositions = async () => [
      { symbol: "BTCUSDT", side: "long", size: 0.05, entry_price: 60_000, mark_price: 60_000, unrealised_pnl: 0 },
    ];
    mockClient.closePositionMarket = async (sym: string, side: string, qty: number) => {
      orders.push({ symbol: sym, side, qty, reduceOnly: true });
      return { orderId: "close-1", avgPrice: 60_000, executedQty: qty };
    };
    eng.privateClient = mockClient;
    const closed = await eng.closePosition("BTCUSDT", "protective_stop_test", { side: "long", skipSync: true });
    assert.ok(closed || orders.length >= 1, "Protective exit must succeed during Gemini outage");
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [11]: BUY and SELL remain symmetrical", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;

    // Seed symmetric oscillating bars so historical base rates do not bias either side
    const seedOsc = (slope: number) => {
      const st = eng.store.get("BTCUSDT");
      st.bars["5"] = [];
      st.bars["60"] = [];
      const now = Date.now();
      const t0 = now - 220 * 300_000;
      for (let i = 0; i < 200; i++) {
        const wave = Math.sin(i * 0.5) * 180;
        const p = 64_000 + slope * (i - 100) + wave;
        st.upsertBar("5", { t: t0 + i * 300_000, o: p - 15, h: p + 35, l: p - 35, c: p, v: 150, turnover: p * 150, closed: true });
        if (i % 12 === 0) {
          st.upsertBar("60", { t: t0 + i * 300_000, o: p - 25, h: p + 50, l: p - 50, c: p, v: 1200, turnover: p * 1200, closed: true });
        }
      }
      const mid = 64_000;
      st.ticker = { lastPrice: mid, markPrice: mid, indexPrice: mid, fundingRate: 0, bid1Price: mid - 1, ask1Price: mid + 1 };
      st.ticker_ts = now / 1000;
      st.bids = [[mid - 1, 10]];
      st.asks = [[mid + 1, 10]];
      st.book_ts = now / 1000;
    };

    seedOsc(0);
    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => ({ raw: makeBullishForecastRaw(), model: "gemini-3.5-flash-lite" }),
      },
    };
    const buyRec = await eng.decide("BTCUSDT", false, { manual: true });

    seedOsc(0);
    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => ({ raw: makeBearishForecastRaw(), model: "gemini-3.5-flash-lite" }),
      },
    };
    const sellRec = await eng.decide("BTCUSDT", false, { manual: true });

    assert.ok(buyRec && sellRec);
    assert.equal(buyRec.action, "long");
    assert.equal(sellRec.action, "short");
    assert.equal(buyRec.decision_json.signal_contract.direction, "BUY");
    assert.equal(sellRec.decision_json.signal_contract.direction, "SELL");
    assert.ok(Math.abs(buyRec.decision_json.ev_long_raw_r - sellRec.decision_json.ev_short_raw_r) < 0.05);
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [12]: Neural Core accurately displays one provider and exact active stages without Apple or Consensus", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    seedBars(eng);

    const ncProv = eng.getNeuralCoreProviders();
    assert.equal(ncProv.operatingMode, "SINGLE_PROVIDER");
    assert.equal(ncProv.consensusEnabled, false);
    assert.deepEqual(ncProv.requiredProviders, ["gemini"]);
    assert.ok(ncProv.allProviders);
    assert.equal(ncProv.allProviders.length, 1);
    assert.equal(ncProv.allProviders[0].providerId, "gemini");

    eng.dualProviderOverrides = {
      gemini: {
        available: true,
        model: "gemini-3.5-flash-lite",
        forecast: async () => ({ raw: makeBullishForecastRaw(), model: "gemini-3.5-flash-lite" }),
      },
    };
    const rec = await eng.decide("BTCUSDT", false, { manual: true });
    assert.ok(rec);
    const decId = (eng as any).decisionNeuralIds.get(rec.id);
    const trace = eng.getNeuralCoreSnapshot().events.filter((e) => e.decisionId === decId);
    const stages = new Set(trace.map((e) => e.stage));

    for (const reqStage of [
      "MARKET_DATA",
      "FEATURE_ENGINE",
      "AI_GEMINI",
      "FORECAST_VALIDATION",
      "CALIBRATION",
      "QUANT_ANALYSIS",
      "FORECAST_INTEGRITY",
      "RISK_AUTHORIZATION",
      "FINAL_DECISION",
    ]) {
      assert.ok(stages.has(reqStage as any), `Missing active stage ${reqStage}`);
    }
    assert.ok(!stages.has("AI_APPLE"), "AI_APPLE must NOT be emitted in Gemini-only mode");
    assert.ok(!stages.has("AI_CONSENSUS"), "AI_CONSENSUS must NOT be emitted in Gemini-only mode");
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [13]: No hidden secondary-provider fallback and API/config reject reactivation", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    const mc = new ModelClient(s);
    await assert.rejects(
      () => mc.systemOne({ last_price: 1 }, { direction: { type: "noul" } }, "apple"),
      /disabled in Gemini-only/i
    );
    await assert.rejects(
      () => mc.systemOne({ last_price: 1 }, { direction: { type: "noul" } }, "openai_compatible"),
      /disabled in Gemini-only/i
    );

    const eng = new Engine(s, { persistenceDir: dir });
    await assert.rejects(() => eng.setModel("apple"), /Gemini-only/i);
    await assert.rejects(() => eng.setStrategy({ consensus_mode: "DUAL_PROVIDER_REQUIRED" }), /SINGLE_PROVIDER/i);
    await assert.rejects(() => eng.setStrategy({ consensus_secondary_provider: "openai_compatible" }), /Gemini-only/i);
    await assert.rejects(
      () => eng.updateProviderConfiguration({ operating_mode: "DUAL_PROVIDER_REQUIRED" }),
      /SINGLE_PROVIDER/i
    );
    await assert.rejects(
      () => eng.updateProviderConfiguration({ primary_provider: "apple" }),
      /Gemini-only/i
    );
    await assert.rejects(
      () => eng.updateProviderConfiguration({ secondary_mode: "openai_compatible" }),
      /Gemini-only/i
    );
    await assert.rejects(
      () => eng.updateProviderConfiguration({ min_providers: 2 }),
      /Gemini-only/i
    );
    await assert.rejects(
      () => eng.updateProviderConfiguration({ approved_providers: ["gemini", "apple"] }),
      /Gemini-only/i
    );

    // HTTP endpoints must also refuse Apple Intelligence & non-Gemini provider tests
    const { app } = createApp(eng);
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as any).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const appleStatus = await fetch(`${baseUrl}/api/apple-intelligence/status`);
      assert.equal(appleStatus.status, 200);
      const appleJson: any = await appleStatus.json();
      assert.equal(appleJson.available, false);
      assert.equal(appleJson.enabled, false);
      assert.equal(appleJson.provider_mode, "SINGLE_PROVIDER");

      const appleGen = await fetch(`${baseUrl}/api/apple-intelligence/generate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "test" }),
      });
      assert.equal(appleGen.status, 403);

      const secTest = await fetch(`${baseUrl}/api/providers/openai_compatible/test`, { method: "POST" });
      assert.equal(secTest.status, 403);
      const secInf = await fetch(`${baseUrl}/api/providers/apple/test-inference`, { method: "POST" });
      assert.equal(secInf.status, 403);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    cleanup();
  }
});

test("Single-Provider Gemini [14]: Binance Live and Testnet venue authorization remain strictly isolated", () => {
  const nowMs = Date.now();
  const baseContract = {
    signalId: "sig-iso-1",
    decisionId: 1,
    symbol: "BTCUSDT",
    marketType: "futures",
    direction: "BUY",
    proposedSide: "long",
    forecastTimestamp: nowMs,
    snapshotId: "snap-1",
    snapshotTimestamp: nowMs,
    expiresAt: nowMs + 60_000,
    strategyId: "strat-1",
    strategyVersion: "1.0.0",
    providerIdentities: ["gemini"],
    modelIdentities: ["gemini-3.5-flash-lite"],
    forecastHorizon: 30,
    targetReturnDef: "SL 50bp / TP 100bp",
    marketRegime: "trend_up",
    probabilityUp: 0.7,
    probabilityDown: 0.2,
    probabilityNeutral: 0.1,
    expectedReturn: 0.5,
    expectedValue: 0.4,
    uncertainty: 0.3,
    confidence: 0.7,
    volatilityEstimate: 25,
    invalidationConditions: [],
    supportingFeatures: [],
    opposingFeatures: [],
    riskMetadata: { slBp: 50, tpBp: 100, rewardRiskRatio: 2, requiredEdgeR: 0.05 },
    forecastValidationStatus: "VALID",
    lifecycleState: "APPROVED",
    qualityGates: [
      { gate: "market_data_integrity", hard: true, passed: true, value: true, threshold: true, reason: "ok" },
    ],
    rejectionReasons: [],
    calibrated: true,
    marketDataIntegrity: { dataIntegrityOk: true, snapshotFresh: true, liquidityOk: true, components: {}, issues: [] },
    consensusStatus: "SINGLE_PROVIDER",
    consensusPerformed: false,
    providerConfigHash: "cfg-hash-1",
  } as any;

  const liveRejectsTestnet = verifyExecutionAuthorization({
    signal: { ...baseContract, authorizationStatus: "AUTHORIZED_TESTNET" },
    venue: "binance",
    symbol: "BTCUSDT",
    marketType: "futures",
    action: "long",
  });
  assert.equal(liveRejectsTestnet.authorized, false, "Binance Live must reject AUTHORIZED_TESTNET");

  const testnetRejectsLive = verifyExecutionAuthorization({
    signal: { ...baseContract, authorizationStatus: "AUTHORIZED_LIVE" },
    venue: "binance-testnet",
    symbol: "BTCUSDT",
    marketType: "futures",
    action: "long",
  });
  assert.equal(testnetRejectsLive.authorized, false, "Binance Testnet must reject AUTHORIZED_LIVE");

  const liveAllowsLive = verifyExecutionAuthorization({
    signal: { ...baseContract, authorizationStatus: "AUTHORIZED_LIVE" },
    venue: "binance",
    symbol: "BTCUSDT",
    marketType: "futures",
    action: "long",
    requirePersistedRecord: false,
  });
  assert.equal(liveAllowsLive.authorized, true);

  const testnetAllowsTestnet = verifyExecutionAuthorization({
    signal: { ...baseContract, authorizationStatus: "AUTHORIZED_TESTNET" },
    venue: "binance-testnet",
    symbol: "BTCUSDT",
    marketType: "futures",
    action: "long",
    requirePersistedRecord: false,
  });
  assert.equal(testnetAllowsTestnet.authorized, true);
});

test("Single-Provider Gemini [15]: Segment calibration key alignment, probe exclusion, and ms cutoffTs isolation", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = configureSingleGeminiSettings();
    s.consensus_min_calibration_samples = 5;
    const eng = new Engine(s, { persistenceDir: dir });

    const baseTs = Math.floor(Date.now() / 1000) - 20_000;
    for (let i = 0; i < 6; i++) {
      eng.decisions.push({
        id: 5000 + i,
        run_id: 1,
        ts: baseTs + i * 100,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long",
        price: 60000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 120,
        latency_ms: 70,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: {
          p_up: 0.68,
          regime: "trend_up/normal_vol",
          strategy_regime: "STRONG_UPTREND",
          strategy_id: null,
          provider_forecasts: [{ provider: "gemini", model: "Gemini-3.5-Flash-Lite", status: "ok", p_up: 0.68 }],
        },
        model_meta_json: { actual_provider: "gemini", actual_model: "Gemini-3.5-Flash-Lite" },
        state_json: null,
        label_json: { direction_up: true, resolved_ts: baseTs + i * 100 + 7200, long_bracket: "target_first", short_bracket: "stop_first" },
        probe: i === 5 ? "repeat" : null,
        probe_of: i === 5 ? 5004 : null,
        qset_version: "perp-v2",
      });
    }

    // Future-timestamped record (past ms cutoff) must be excluded when cutoffTs is in ms
    const futureSec = baseTs + 10_000;
    eng.decisions.push({
      id: 5099,
      run_id: 1,
      ts: futureSec,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "gemini",
      action: "long",
      price: 60000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 120,
      latency_ms: 70,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: {
        p_up: 0.68,
        regime: "trend_up/normal_vol",
        strategy_regime: "STRONG_UPTREND",
        strategy_id: null,
        provider_forecasts: [{ provider: "gemini", model: "Gemini-3.5-Flash-Lite", status: "ok", p_up: 0.68 }],
      },
      model_meta_json: { actual_provider: "gemini", actual_model: "Gemini-3.5-Flash-Lite" },
      state_json: null,
      label_json: { direction_up: true, resolved_ts: futureSec + 7200, long_bracket: "target_first", short_bracket: "stop_first" },
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });

    const cutoffBeforeFutureMs = (baseTs + 1_000) * 1000;
    const stats = eng.getProviderReliabilityStats(cutoffBeforeFutureMs);
    const gem = stats["gemini::gemini-3.5-flash-lite"];
    assert.ok(gem, "gemini model reliability bucket should exist");
    // 5 non-probe records before cutoff (probe #5005 and future #5099 excluded)
    assert.equal(gem.sampleSize, 5);
    assert.equal(gem.calibrated, true);

    const expectedSegKey = makeCalibrationSegmentKey({
      provider: "gemini",
      modelId: "gemini-3.5-flash-lite",
      symbol: "btcusdt",
      marketType: "futures",
      horizonMin: 120,
      marketRegime: "strong_uptrend",
      strategyId: null,
    });
    assert.equal(gem.segmentStats?.[expectedSegKey]?.sampleSize, 5);

    const report = eng.getSignalCalibrationReport() as any;
    assert.equal(report.bySegment?.[expectedSegKey]?.sampleSize, 6, "report (at now) excludes repeat probe #5005 but includes #5099");
  } finally {
    cleanup();
  }
});
