import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BinancePrivateClient, normalizePositionRisk, normalizeBinanceOrder } from "../server/binancePrivate.ts";
import { Settings } from "../server/config.ts";
import { closeDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { StatePersistence } from "../server/persistence.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

// Keep SQLite isolated inside a temp directory for this test file so .data/ is never modified
const SUITE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p2-db-"));
process.env.CALIBRAIN_DATA_DIR = SUITE_DATA_DIR;

test.after(() => {
  closeDb();
  fs.rmSync(SUITE_DATA_DIR, { recursive: true, force: true });
});

function makeTempDir() {
  closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p2-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  return dir;
}

function makeFreshEngine(dir: string, overrides: Partial<Settings> = {}) {
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  const s = new Settings();
  s.trading_enabled = true;
  s.venue = "binance-testnet";
  Object.assign(s, overrides);
  const eng = new Engine(s, { persistenceDir: dir });
  (eng as any).reconciliationPending = false;
  (eng as any).haltedReason = null;
  eng.riskState.halt_origin = null;
  eng.s.trading_enabled = overrides.trading_enabled ?? true;
  (eng.feed as any).pollVenueTicker = async () => {};
  return { s, eng };
}

function seedFreshMarket(eng: Engine, sym: string, price = 50000, ageSec = 1) {
  const nowSec = Date.now() / 1000;
  const halfSpr = Math.max(price * 0.0001, 0.0001);
  const st = eng.store.get(sym);
  st.ticker = {
    symbol: sym,
    lastPrice: String(price),
    markPrice: String(price),
    bid1Price: String(price - halfSpr),
    ask1Price: String(price + halfSpr),
  };
  st.ticker_ts = nowSec - ageSec;
  st.testnet_ticker = {
    lastPrice: String(price),
    bid1Price: String(price - halfSpr),
    ask1Price: String(price + halfSpr),
  };
  st.testnet_ticker_ts = nowSec - ageSec;
  st.bids = [[price - halfSpr, 10]];
  st.asks = [[price + halfSpr, 10]];
  st.book_ts = nowSec - ageSec;
  return st;
}

function mkDecision(id: number, symbol = "BTCUSDT", action: "long" | "short" = "long", price = 50000, ts = Date.now() / 1000, extra: any = {}, eng?: Engine) {
  const dec = {
    id,
    run_id: 1,
    ts,
    symbol,
    timeframe: "5",
    price,
    action,
    sl_bp: 50,
    tp_bp: 75,
    horizon_min: 30,
    p_long: action === "long" ? 0.65 : 0.2,
    p_short: action === "short" ? 0.65 : 0.2,
    p_flat: 0.15,
    model_ev_long_r: 0.25,
    model_ev_short_r: -0.2,
    cal_ev_long_r: 0.25,
    cal_ev_short_r: -0.2,
    reason: "phase2-test",
    latency_ms: 5,
    decision_json: {
      ev_long_r: action === "long" ? 0.25 : -0.2,
      ev_short_r: action === "short" ? 0.25 : -0.2,
      ...extra,
    },
    state_json: { close: price },
  };
  return eng ? withApprovedTestSignalContract(eng, dec) : dec;
}

function currentDayMs() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

test("Phase 2 [1-4, 6]: Exchange income reconciliation handles commissions, funding fees, manual trades, duplicate events, and missing history", async () => {
  const dir = makeTempDir();
  try {
    const { eng } = makeFreshEngine(dir);
    const dayStart = currentDayMs();
    const t1 = dayStart + 3_600_000;
    const t2 = dayStart + 7_200_000;
    const t3 = dayStart + 10_800_000;

    // Seed one bot-closed trade around t1 so t1 REALIZED_PNL classifies as bot, while t2 REALIZED_PNL classifies as manual
    eng.trades.push({
      id: 101,
      run_id: 1,
      decision_id: 1,
      symbol: "BTCUSDT",
      side: "long",
      mode: "strict",
      status: "closed",
      entry_mode: "taker",
      opened_ts: (t1 - 60_000) / 1000,
      closed_ts: t1 / 1000,
      ref_price: 50000,
      decision_price: 50000,
      entry_price: 50000,
      exit_price: 50500,
      qty: 0.1,
      notional: 5000,
      risk_usd: 25,
      ev_r: 0.2,
      sl_price: 49750,
      tp_price: 50750,
      horizon_min: 30,
      fees: 4,
      pnl_usdt: 40,
      realized_pnl: 40,
      r_multiple: 1.44,
      r_mult: 1.44,
      close_reason: "tp",
      entry_slip_bp: 0,
      exit_slip_bp: 0,
      exit_fills: null,
      entry_wait_ms: 0,
      entry_latency_ms: 10,
      order_id: "9001",
    } as any);

    let incomePollCount = 0;
    const rawIncomeRows = [
      { tranId: 1001, symbol: "BTCUSDT", incomeType: "REALIZED_PNL", income: "40.00", asset: "USDT", time: t1, tradeId: "9001" },
      { tranId: 1002, symbol: "BTCUSDT", incomeType: "COMMISSION", income: "-4.00", asset: "USDT", time: t1, tradeId: "9001" },
      { tranId: 1003, symbol: "BTCUSDT", incomeType: "FUNDING_FEE", income: "-3.25", asset: "USDT", time: t2 },
      // Manual trade outside app at t2 on ETHUSDT (positive gain)
      { tranId: 1004, symbol: "ETHUSDT", incomeType: "REALIZED_PNL", income: "15.50", asset: "USDT", time: t2, tradeId: "manual-77" },
      { tranId: 1005, symbol: "ETHUSDT", incomeType: "COMMISSION", income: "-1.50", asset: "USDT", time: t2, tradeId: "manual-77" },
      { tranId: 1006, symbol: "SOLUSDT", incomeType: "COMMISSION_REBATE", income: "0.25", asset: "USDT", time: t3 },
      // Deposit/withdrawal transfer MUST NOT pollute daily PnL or trigger false drawdown
      { tranId: 1007, symbol: "", incomeType: "TRANSFER", income: "-500.00", asset: "USDT", time: t3 },
    ];

    const client = new BinancePrivateClient("k", "s", { private_rest: "https://mock.binance" }, {
      fetchImpl: (async (url: string) => {
        const u = new URL(url);
        if (u.pathname === "/fapi/v1/income") {
          incomePollCount++;
          // Intentionally include duplicates inside the SAME batch and across polls
          const payload = [...rawIncomeRows, rawIncomeRows[0], rawIncomeRows[2]];
          return new Response(JSON.stringify(payload), { status: 200 });
        }
        return new Response("[]", { status: 200 });
      }) as any,
    });
    eng.privateClient = client;

    // Poll 1: open unrealized_pnl = -2.00
    const res1 = await eng.reconcileDailyAccounting({
      total: 4545,
      available: 4000,
      equity: 4545, // baseline: 5000 start - 500 transfer + 47.00 net realized - 2 upnl = 4545
      unrealized_pnl: -2,
    }, t3 + 1000);

    assert.equal(incomePollCount, 1);
    assert.equal(res1.incomeComplete, true);
    assert.equal(res1.warning, null);
    assert.ok(Math.abs(res1.dailyPnl - 45.0) < 1e-6, `expected 45.0 dailyPnl, got ${res1.dailyPnl}`);
    assert.equal(eng.riskState.day_bot_realized_pnl, 40);
    assert.equal(eng.riskState.day_manual_pnl, 15.5);
    assert.equal(eng.riskState.day_commissions, -5.25);
    assert.equal(eng.riskState.day_funding_fees, -3.25);
    assert.equal(eng.riskState.day_transfers, -500);
    assert.equal(eng.riskState.day_start_equity, 5000);
    assert.equal(res1.drawdownPct, 0, "withdrawal transfer must not create artificial drawdown");

    // Poll 2: exact duplicate events returned again -> must NOT double-count!
    const res2 = await eng.reconcileDailyAccounting({
      total: 4545,
      available: 4000,
      equity: 4545,
      unrealized_pnl: -2,
    }, t3 + 5000);
    assert.equal(incomePollCount, 2);
    assert.ok(Math.abs(res2.dailyPnl - 45.0) < 1e-6);
    assert.equal(eng.riskState.day_commissions, -5.25);
    assert.equal(eng.riskState.day_funding_fees, -3.25);
    assert.equal(eng.riskState.day_manual_pnl, 15.5);

    // Poll 3: missing/failed income endpoint must explicitly mark incomplete & warn (never silent complete)
    eng.privateClient = {
      getIncomeHistory: async () => ({ rows: [], complete: false, truncated: true, warning: "Income pagination reached page limit" }),
    } as any;
    const res3 = await eng.reconcileDailyAccounting({
      total: 4545,
      available: 4000,
      equity: 4545,
      unrealized_pnl: -2,
    }, t3 + 10_000);
    assert.equal(res3.incomeComplete, false);
    assert.ok(res3.warning && res3.warning.includes("page limit"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [1]: Daily loss threshold (via funding/commissions/manual/unrealized) triggers halt and blocks queued signal", async () => {
  const dir = makeTempDir();
  try {
    const { s, eng } = makeFreshEngine(dir, {
      daily_loss_limit_pct: 3.0,
      max_notional_usdt: 2000,
      signal_max_age_s: 60,
    });
    seedFreshMarket(eng, "BTCUSDT", 50000);
    const dayStart = currentDayMs();
    let orderAttempts = 0;

    eng.privateClient = {
      getWalletBalance: async () => ({ total: 965, available: 900, equity: 965, unrealized_pnl: -15 }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getDualSidePosition: async () => false,
      getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 50000, maintMarginRatio: 0.005 }),
      getIncomeHistory: async () => ({
        rows: [
          { id: "inc_m1", tran_id: "inc_m1", symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: -10, asset: "USDT", time: dayStart + 1000, info: "", trade_id: null },
          { id: "inc_f1", tran_id: "inc_f1", symbol: "BTCUSDT", income_type: "FUNDING_FEE", income: -5, asset: "USDT", time: dayStart + 2000, info: "", trade_id: null },
          { id: "inc_c1", tran_id: "inc_c1", symbol: "BTCUSDT", income_type: "COMMISSION", income: -5, asset: "USDT", time: dayStart + 3000, info: "", trade_id: null },
        ],
        complete: true,
        truncated: false,
        warning: null,
      }),
      setLeverage: async () => ({}),
      placeOrder: async () => {
        orderAttempts++;
        throw new Error("placeOrder must NOT be called when daily loss threshold is breached");
      },
    } as any;

    const dec = mkDecision(10, "BTCUSDT", "long", 50000, Date.now() / 1000, {}, eng);
    await (eng as any).executeSignal(dec);

    // -10 realized -5 funding -5 commission -15 unrealized = -35 USDT <= -28.95 (-3% of 965)
    assert.equal(orderAttempts, 0);
    assert.equal(s.trading_enabled, false);
    assert.equal(eng.riskState.halt_origin, "daily_loss");
    assert.ok(eng.haltedReason && eng.haltedReason.includes("Daily loss limit"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [5, 7]: UTC date rollover resets daily accumulators & clears daily_loss halt while preserving drawdown halt; restart persistence restores risk_state", async () => {
  const dir = makeTempDir();
  try {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const yesterdayStartSec = Math.floor((currentDayMs() - 86_400_000) / 1000);
    const persistence = new StatePersistence(dir, "harness-state.json");
    let snap: any = {
      version: 1 as const,
      saved_at: Date.now() / 1000,
      day_key: yesterday,
      halted_reason: "Daily loss limit (−3%) reached (-40 USDT)",
      next_id: { run: 2, dec: 3, trade: 3, event: 2, reading: 1 },
      current_run_id: 1,
      runs: [{ id: 1, name: "Run 1", started_ts: yesterdayStartSec, ended_ts: null, venue: "binance-testnet", model_provider: "gemini", decision_tf: "5", notes: null, strategy_json: {} }],
      decisions: [],
      trades: [
        {
          id: 1, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", mode: "strict", status: "closed",
          entry_mode: "taker", opened_ts: yesterdayStartSec + 10, closed_ts: yesterdayStartSec + 100,
          ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: 49600,
          qty: 0.1, notional: 5000, risk_usd: 25, ev_r: 0.2, sl_price: 49750, tp_price: 50500,
          horizon_min: 30, fees: 4, pnl_usdt: -40, realized_pnl: -40, r_multiple: -1.6, r_mult: -1.6,
          close_reason: "sl", entry_slip_bp: 0, exit_slip_bp: 0, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
        },
      ],
      events: [],
      news_forecasts: [],
      readings: [],
      calibrator: { weights: { bracket: { model: 0.5, base: 0.5 } }, fitted_at: null, overrides: {}, report: {} },
      risk_state: {
        day_key: yesterday,
        day_start_ts: yesterdayStartSec,
        day_start_equity: 1000,
        day_start_unrealized_pnl: 0,
        day_realized_pnl: -40,
        day_bot_realized_pnl: -40,
        day_manual_pnl: 0,
        day_commissions: -4,
        day_funding_fees: -1,
        day_other_adjustments: 0,
        day_transfers: 0,
        income_complete: true,
        income_warning: null,
        last_income_sync_ms: Date.now() - 86_400_000,
        seen_income_ids: ["old_1"],
        income_ledger: [{ id: "old_1", tran_id: "old_1", time: Date.now() - 36_000_000, symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: -40, asset: "USDT" }],
        peak_equity: 1000,
        max_drawdown_pct: 4.5,
        consecutive_losses: 1,
        halt_origin: "daily_loss" as const,
      },
    };
    persistence.bind(() => snap);
    persistence.flushNow();

    // Case A: Restart across UTC midnight when halted_reason was daily_loss -> clears daily halt & resets daily PnL
    const eng1 = new Engine(new Settings(), { persistenceDir: dir });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(eng1.riskState.day_key, new Date().toISOString().slice(0, 10));
    assert.equal(eng1.riskState.day_realized_pnl, 0);
    assert.equal(eng1.riskState.day_commissions, 0);
    assert.equal(eng1.riskState.halt_origin, null);
    assert.equal(eng1.haltedReason, null, "yesterday's daily_loss halt must reset at UTC midnight rollover");
    assert.equal(eng1.riskState.peak_equity, 1000, "peak_equity persists across UTC day rollover");

    // Case B: Persisted drawdown halt on SAME UTC day must survive restart untouched
    const today = new Date().toISOString().slice(0, 10);
    snap = {
      ...snap,
      day_key: today,
      halted_reason: "Max equity drawdown (16% >= 15%) reached",
      risk_state: {
        ...snap.risk_state,
        day_key: today,
        day_start_ts: Math.floor(currentDayMs() / 1000),
        day_realized_pnl: -15,
        day_commissions: -2,
        seen_income_ids: ["today_1"],
        income_ledger: [{ id: "today_1", tran_id: "today_1", time: Date.now() - 1000, symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: -15, asset: "USDT" }],
        halt_origin: "drawdown" as const,
      },
    };
    persistence.flushNow();

    const eng2 = new Engine(new Settings(), { persistenceDir: dir });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(eng2.riskState.halt_origin, "drawdown");
    assert.ok(eng2.haltedReason && eng2.haltedReason.includes("drawdown"));
    assert.equal(eng2.riskState.day_realized_pnl, -15);
    assert.deepEqual(eng2.riskState.seen_income_ids, ["today_1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [8, 9]: Enforces max leverage bracket ceiling, per-symbol exposure cap, precision floor, and insufficient available margin", async () => {
  const dir = makeTempDir();
  try {
    // Part A: Max leverage exceeds exchange bracket ceiling -> reject before placement
    const { s, eng } = makeFreshEngine(dir, {
      max_leverage: 10,
      max_notional_usdt: 5000,
      max_symbol_exposure_usdt: 6000,
      signal_max_age_s: 60,
    });
    const stAlt = seedFreshMarket(eng, "ALTUSDT", 100);
    stAlt.instrument = {
      symbol: "ALTUSDT",
      filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.01", minPrice: "0.01", maxPrice: "100000" },
        { filterType: "LOT_SIZE", stepSize: "1", minQty: "1", maxQty: "100000" },
        { filterType: "MARKET_LOT_SIZE", stepSize: "1", minQty: "1", maxQty: "100000" },
        { filterType: "MIN_NOTIONAL", notional: "10" },
      ],
    };

    let placed = 0;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 2000, available: 1800, equity: 2000, unrealized_pnl: 0 }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => false,
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 5, notionalCap: 10000, maintMarginRatio: 0.02 }),
      setLeverage: async () => ({}),
      placeOrder: async () => { placed++; return {}; },
    } as any;

    await (eng as any).executeSignal(mkDecision(1, "ALTUSDT", "long", 100, Date.now() / 1000, {}, eng));
    assert.equal(placed, 0, "must block when configured max_leverage (10x) exceeds exchange bracket (5x)");
    assert.ok(eng.diagnostics.some((d) => d.message.includes("exceeds exchange symbol cap")));

    // Part B: Leverage OK (3x <= 5x), but available margin insufficient ($3 available -> ~8.97 max notional < $10 minNotional)
    // Equity rose 2000 -> 5000 since Part A; account for it with a TRANSFER income
    // record so daily accounting stays COMPLETE and the margin gate is reached.
    s.max_leverage = 3;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 5000, available: 3, equity: 5000, unrealized_pnl: 0 }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => false,
      getIncomeHistory: async () => ({
        rows: [
          {
            id: "inc-transfer-3000",
            tran_id: 999001,
            time: Date.now(),
            symbol: "",
            income_type: "TRANSFER",
            income: 3000,
            asset: "USDT",
          },
        ],
        complete: true,
        truncated: false,
        warning: null,
      }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 5, notionalCap: 10000, maintMarginRatio: 0.02 }),
      setLeverage: async () => ({}),
      placeOrder: async () => { placed++; return {}; },
    } as any;

    await (eng as any).executeSignal(mkDecision(2, "ALTUSDT", "long", 100, Date.now() / 1000, {}, eng));
    assert.equal(placed, 0, "must block when available margin + fee buffer is insufficient");
    assert.ok(eng.diagnostics.some((d) => d.message.includes("insufficient available margin")));

    // Part C: Per-symbol gross exposure cap reached
    s.max_symbol_exposure_usdt = 2000;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0 }),
      getPositions: async () => [
        { symbol: "ALTUSDT", side: "short", positionSide: "SHORT", size: 19.95, notional: 1995, entry_price: 100, mark_price: 100, unrealised_pnl: 0, stop_loss: 102, take_profit: 98 },
      ],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => true,
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 5, notionalCap: 10000, maintMarginRatio: 0.02 }),
      setLeverage: async () => ({}),
      placeOrder: async () => { placed++; return {}; },
    } as any;

    await (eng as any).executeSignal(mkDecision(3, "ALTUSDT", "long", 100, Date.now() / 1000, {}, eng));
    assert.equal(placed, 0, "must block when remaining per-symbol exposure room < minNotional");
    assert.ok(eng.diagnostics.some((d) => d.message.includes("symbol exposure cap")));

    // Part D: Precision step floor: notional cap 250 USDT with stepSize=1 @ $100 -> must floor qty to "2" ($200 <= $250), NEVER round up to 3 ($300)
    s.max_notional_usdt = 250;
    s.max_symbol_exposure_usdt = 6000;
    s.risk_per_trade_pct = 10;
    s.max_open_risk_pct = 50;
    let submittedQty: string | null = null;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0 }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => false,
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 5, notionalCap: 10000, maintMarginRatio: 0.02 }),
      setLeverage: async () => ({}),
      placeOrder: async (req: any) => {
        submittedQty = req.qty;
        return { order_id: "o-alt-1", client_order_id: req.clientOrderId, status: "Filled", executed_qty: Number(req.qty), avg_price: 100, price: 100, qty: Number(req.qty) };
      },
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl-alt" }, tpOrder: { order_id: "tp-alt" }, verified: true }),
    } as any;

    await (eng as any).executeSignal(mkDecision(4, "ALTUSDT", "long", 100, Date.now() / 1000, {}, eng));
    assert.equal(submittedQty, "2", "quantity must floor cleanly to integer step so notional ($200) never exceeds $250 max_notional_usdt");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [10]: Rejects stale/expired/drifted/wide-spread signals immediately before order execution", async () => {
  const dir = makeTempDir();
  try {
    const { eng } = makeFreshEngine(dir, {
      signal_max_age_s: 30,
      max_signal_drift_bp: 40,
      max_spread_bp: 10,
      max_testnet_spread_bp: 10,
    });
    let placed = 0;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 5000, available: 5000, equity: 5000, unrealized_pnl: 0 }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => false,
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 50000, maintMarginRatio: 0.005 }),
      setLeverage: async () => ({}),
      placeOrder: async () => { placed++; return {}; },
    } as any;

    // 1. Expired via expires_at
    seedFreshMarket(eng, "BTCUSDT", 50000, 1);
    await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, Date.now() / 1000 - 5, { expires_at: Date.now() / 1000 - 1 }, eng));

    // 2. Age > signal_max_age_s
    await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "long", 50000, Date.now() / 1000 - 45, {}, eng));

    // 3. Stale ticker (> 45s)
    seedFreshMarket(eng, "BTCUSDT", 50000, 60);
    await (eng as any).executeSignal(mkDecision(3, "BTCUSDT", "long", 50000, Date.now() / 1000 - 1, {}, eng));

    // 4. Price drift > max_signal_drift_bp (50000 -> 50300 = 60bp > 40bp)
    seedFreshMarket(eng, "BTCUSDT", 50300, 1);
    await (eng as any).executeSignal(mkDecision(4, "BTCUSDT", "long", 50000, Date.now() / 1000 - 1, {}, eng));

    // 5. Excessive spread > max_spread_bp (20bp > 10bp)
    const st = seedFreshMarket(eng, "BTCUSDT", 50000, 1);
    st.bids = [[49950, 10]];
    st.asks = [[50050, 10]];
    await (eng as any).executeSignal(mkDecision(5, "BTCUSDT", "long", 50000, Date.now() / 1000 - 1, {}, eng));

    assert.equal(placed, 0, "all 5 stale/drifted/wide-spread signals must be rejected pre-order");
    const staleDiags = eng.diagnostics.filter((d) => d.message.startsWith("Rejected BTCUSDT"));
    assert.equal(staleDiags.length, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [11]: Reconciles missing & mis-sized SL/TP orders after partial fills/manual edits and triggers emergency close if repair fails", async () => {
  const dir = makeTempDir();
  try {
    const { eng } = makeFreshEngine(dir);
    const now = Date.now() / 1000;

    // Normalize position risk retains mis-sized SL qty vs position size when closePosition is false
    const norm = normalizePositionRisk(
      [{ symbol: "ETHUSDT", positionAmt: "2.0", positionSide: "LONG", entryPrice: "3000", markPrice: "3000", leverage: "3", unRealizedProfit: "0" }],
      [normalizeBinanceOrder({ orderId: "sl-small", symbol: "ETHUSDT", side: "SELL", positionSide: "LONG", type: "STOP_MARKET", origQty: "0.8", stopPrice: "2940", reduceOnly: true, closePosition: false, status: "NEW" })]
    );
    assert.equal(norm[0].sl_close_position, false);
    assert.equal(norm[0].sl_qty, 0.8);

    // Case A: Mis-sized SL (0.8 vs 2.0) -> auto-repaired via setTradingStop
    eng.trades.push({
      id: 201, run_id: 1, decision_id: 1, symbol: "ETHUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "open", entry_mode: "taker", opened_ts: now - 100, closed_ts: null,
      ref_price: 3000, decision_price: 3000, entry_price: 3000, exit_price: null,
      requested_qty: 2, qty: 2, notional: 6000, risk_usd: 120, ev_r: 0.2,
      sl_price: 2940, tp_price: 3090, exchange_sl_price: 2940, horizon_min: 30,
      fees: 3, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: "sl-small", tp_order_id: "tp-1", reconciled: true, protection_verified: true,
    } as any);

    let setTradingStopCalled = 0;
    eng.privateClient = {
      setTradingStop: async (p: any) => {
        setTradingStopCalled++;
        assert.equal(p.positionSide, "long");
        return { slOrder: { order_id: "sl-repaired" }, tpOrder: { order_id: "tp-repaired" }, verified: true };
      },
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl-p" }, tpOrder: { order_id: "tp-p" }, verified: true }),
      closePositionMarket: async () => { throw new Error("should not emergency close when repair succeeds"); },
    } as any;

    const r1 = await eng.reconcileWithExchange(
      { total: 5000, available: 3000, equity: 5000, unrealized_pnl: 0 },
      [
        {
          symbol: "ETHUSDT", side: "long", positionSide: "LONG", size: 2.0, notional: 6000,
          entry_price: 3000, mark_price: 3000, leverage: 3, unrealised_pnl: 0,
          stop_loss: 2940, take_profit: 3090, sl_order_id: "sl-small", tp_order_id: "tp-1",
          sl_qty: 0.8, sl_close_position: false, tp_qty: 2.0, tp_close_position: true,
        },
      ],
      [],
      []
    );
    assert.equal(setTradingStopCalled, 1);
    assert.equal(r1.discrepancies.length, 0);
    assert.equal(eng.trades[0].sl_order_id, "sl-repaired");
    assert.equal(eng.trades[0].protection_verified, true);

    // Case B: Missing SL + repair fails -> triggers targeted emergencyCloseExposedPosition
    let emergencyCloseSide: string | undefined;
    eng.trades[0].sl_order_id = null;
    eng.trades[0].protection_verified = false;
    eng.privateClient = {
      getPositions: async () => [],
      getClosedPnl: async () => [{ order_id: "em-close-1", symbol: "ETHUSDT", positionSide: "LONG", closed_pnl: -10, exit_price: 2995, close_fee: 1, updated_ms: Date.now() }],
      getWalletBalance: async () => ({ total: 4990, available: 4990, equity: 4990, unrealized_pnl: 0 }),
      getOpenOrders: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      placeProtectiveOrders: async () => { throw new Error("exchange stop rejected"); },
      closePositionMarket: async (_sym: string, _filters: any, _cid: string, opts: any) => {
        emergencyCloseSide = opts.positionSide;
        return { closed: true, remainingSize: 0, order: { order_id: "em-close-1", avg_price: 2995, executed_qty: 2.0 } };
      },
    } as any;

    await eng.reconcileWithExchange(
      { total: 5000, available: 3000, equity: 5000, unrealized_pnl: 0 },
      [
        {
          symbol: "ETHUSDT", side: "long", positionSide: "LONG", size: 2.0, notional: 6000,
          entry_price: 3000, mark_price: 2995, leverage: 3, unrealised_pnl: -10,
          stop_loss: null, take_profit: 3090, sl_order_id: null, tp_order_id: "tp-1",
          sl_qty: null, sl_close_position: false,
        },
      ],
      [],
      []
    );
    assert.equal(emergencyCloseSide, "LONG");
    assert.equal(eng.trades[0].status, "closed");
    assert.equal(eng.trades[0].close_reason, "unverified_protection");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2 [12]: Max drawdown & consecutive loss emergency halts trigger and block new/queued entries immediately", async () => {
  const dir = makeTempDir();
  try {
    // 1. Max Drawdown emergency halt
    const { s, eng } = makeFreshEngine(dir, {
      daily_loss_limit_pct: 50,
      max_drawdown_pct: 12,
      max_consec_losses: 3,
      signal_max_age_s: 60,
    });
    seedFreshMarket(eng, "BTCUSDT", 50000);
    eng.riskState.peak_equity = 10000;

    let ordersPlaced = 0;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 8700, available: 8700, equity: 8700, unrealized_pnl: 0 }), // 13% drawdown >= 12%
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getDualSidePosition: async () => false,
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 50000, maintMarginRatio: 0.005 }),
      setLeverage: async () => ({}),
      placeOrder: async () => { ordersPlaced++; return {}; },
    } as any;

    await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, Date.now() / 1000, {}, eng));
    assert.equal(ordersPlaced, 0);
    assert.equal(s.trading_enabled, false);
    assert.equal(eng.riskState.halt_origin, "drawdown");
    assert.ok(eng.haltedReason && eng.haltedReason.includes("Max equity drawdown"));

    // 2. Consecutive losing trades emergency halt
    const dir2 = makeTempDir();
    try {
      const { s: s2, eng: eng2 } = makeFreshEngine(dir2, {
        daily_loss_limit_pct: 50,
        max_drawdown_pct: 50,
        max_consec_losses: 3,
        signal_max_age_s: 60,
      });
      seedFreshMarket(eng2, "BTCUSDT", 50000);
      const baseSec = Date.now() / 1000 - 1000;
      for (const [id, pnl, offset] of [[1, 20, 100], [2, -5, 200], [3, -6, 300], [4, -4, 400]] as const) {
        eng2.trades.push({
          id, run_id: 1, decision_id: id, symbol: "BTCUSDT", side: "long", mode: "strict", status: "closed",
          entry_mode: "taker", opened_ts: baseSec + offset - 50, closed_ts: baseSec + offset,
          ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: 49900,
          qty: 0.1, notional: 5000, risk_usd: 25, ev_r: 0.2, sl_price: 49750, tp_price: 50500,
          horizon_min: 30, fees: 1, pnl_usdt: pnl, realized_pnl: pnl, r_multiple: pnl / 25, r_mult: pnl / 25,
          close_reason: pnl > 0 ? "tp" : "sl", entry_slip_bp: 0, exit_slip_bp: 0, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
        } as any);
      }

      let ordersPlaced2 = 0;
      eng2.privateClient = {
        getWalletBalance: async () => ({ total: 5000, available: 5000, equity: 5000, unrealized_pnl: 0 }),
        getPositions: async () => [],
        getOpenOrders: async () => [],
        getDualSidePosition: async () => false,
        getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
        getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 50000, maintMarginRatio: 0.005 }),
        setLeverage: async () => ({}),
        placeOrder: async () => { ordersPlaced2++; return {}; },
      } as any;

      await (eng2 as any).executeSignal(mkDecision(9, "BTCUSDT", "long", 50000, Date.now() / 1000, {}, eng2));
      assert.equal(ordersPlaced2, 0);
      assert.equal(s2.trading_enabled, false);
      assert.equal(eng2.riskState.halt_origin, "consec_losses");
      assert.ok(eng2.haltedReason && eng2.haltedReason.includes("consecutive losing trades"));
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("syncAccount reentrancy: reconciliation triggering reconcileMakerEntry does not deadlock", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-sync-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir);
    const now = Date.now() / 1000;
    eng.privateClient = {
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getClosedPnl: async () => [],
      getInstrumentFilters: () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 }),
      cancelOrder: async () => ({ status: "Cancelled", executed_qty: 0 }),
      getOrder: async () => null,
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl" }, tpOrder: { order_id: "tp" }, verified: true }),
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    eng.trades.push({
      id: 1, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "opening", entry_mode: "maker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 0, notional: 50000, risk_usd: 10, ev_r: 0.2,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: null, tp_order_id: null, reconciled: false, protection_verified: false,
      order_state: "new", client_order_id: "cid", order_id: "oid",
    } as any);
    const orig = (eng as any).reconcileWithExchange.bind(eng);
    (eng as any).reconcileWithExchange = async (...args: any[]) => {
      await (eng as any).reconcileMakerEntry(eng.trades[0]);
      return { discrepancies: [] };
    };
    let resolved = false;
    const p = eng.syncAccount().then(() => { resolved = true; });
    await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("syncAccount deadlock")), 3000))]);
    assert.equal(resolved, true);
    (eng as any).reconcileWithExchange = orig;
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("closed-PnL missing row marks accounting incomplete", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-closedpnl-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir);
    eng.s.symbols = ["BTCUSDT"];
    const now = Date.now() / 1000;
    eng.privateClient = {
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    eng.trades.push({
      id: 1, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "open", entry_mode: "taker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 1, notional: 50000, risk_usd: 10, ev_r: 0.2,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: "sl", tp_order_id: "tp", reconciled: true, protection_verified: true,
    } as any);
    await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 0 },
      [],
      [],
      []
    );
    const t = eng.trades[0];
    assert.equal(t.status, "closed");
    assert.equal(t.pnl_usdt, null);
    assert.equal(t.reconciled, false);
    assert.equal(eng.riskState.accounting_state, "INCOMPLETE");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stale maker cancel failure keeps trade uncertain", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-maker-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir);
    const now = Date.now() / 1000;
    let protectedCalled = false;
    eng.privateClient = {
      getPositions: async () => [],
      getOpenOrders: async () => [{ order_id: "oid", client_order_id: "cid" }],
      getOrder: async () => ({ order_id: "oid", status: "New", executed_qty: 0 }),
      cancelOrder: async () => { throw new Error("network"); },
      placeProtectiveOrders: async () => { protectedCalled = true; return { slOrder: { order_id: "sl" }, tpOrder: { order_id: "tp" }, verified: true }; },
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    const tr = {
      id: 1, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "opening", entry_mode: "maker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 0, notional: 50000, risk_usd: 10, ev_r: 0.2,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: null, tp_order_id: null, reconciled: false, protection_verified: false,
      order_state: "new", client_order_id: "cid", order_id: "oid",
    } as any;
    eng.trades.push(tr);
    await (eng as any).reconcileMakerEntry(tr);
    assert.equal(tr.status, "opening");
    assert.equal(tr.order_state, "uncertain");
    assert.equal(protectedCalled, false);
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stale maker cancel success marks unfilled", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-maker-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir);
    const now = Date.now() / 1000;
    eng.privateClient = {
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getOrder: async () => null,
      cancelOrder: async () => ({ status: "Cancelled", executed_qty: 0 }),
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl" }, tpOrder: { order_id: "tp" }, verified: true }),
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    const tr = {
      id: 2, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "opening", entry_mode: "maker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 0, notional: 50000, risk_usd: 10, ev_r: 0.1,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: null, tp_order_id: null, reconciled: false, protection_verified: false,
      order_state: "new", client_order_id: "cid2", order_id: "oid2",
    } as any;
    eng.trades.push(tr);
    await (eng as any).reconcileMakerEntry(tr);
    assert.equal(tr.status, "unfilled");
    assert.equal(tr.order_state, "expired");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("stale maker partial fill protects position", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-maker-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir);
    const now = Date.now() / 1000;
    let protectedCalled = false;
    eng.privateClient = {
      getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "LONG", size: 0.5, entry_price: 50000 }],
      getOpenOrders: async () => [],
      getOrder: async () => ({ status: "Cancelled", executed_qty: 0.5 }),
      cancelOrder: async () => ({ status: "Cancelled", executed_qty: 0.5 }),
      placeProtectiveOrders: async () => { protectedCalled = true; return { slOrder: { order_id: "sl" }, tpOrder: { order_id: "tp" }, verified: true }; },
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    const tr = {
      id: 3, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "opening", entry_mode: "maker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 1, notional: 50000, risk_usd: 10, ev_r: 0.2,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: null, tp_order_id: null, reconciled: false, protection_verified: false,
      order_state: "new", client_order_id: "cid3", order_id: "oid3",
    } as any;
    eng.trades.push(tr);
    await (eng as any).reconcileMakerEntry(tr);
    assert.equal(tr.status, "open");
    assert.equal(protectedCalled, true);
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("kill epoch during maker fallback prevents order placement", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-kill-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const { eng } = makeFreshEngine(dir, { maker_fallback_taker: true, min_edge_r: 0, max_spread_bp: 1000, max_entry_slip_bp: 100 } as any);
    const now = Date.now() / 1000;
    let placeOrderCalled = false;
    eng.privateClient = {
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getOrder: async () => null,
      cancelOrder: async () => ({ status: "Cancelled", executed_qty: 0 }),
      getVenueBbo: async () => {
        (eng as any).killEpoch++;
        return { bid1: 50000, ask1: 50001 };
      },
      placeOrder: async () => { placeOrderCalled = true; return { order_id: "fb" }; },
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl" }, tpOrder: { order_id: "tp" }, verified: true }),
    } as any;
    (eng as any).getInstrumentFilters = () => ({ tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5 });
    (eng as any).getVenueBbo = async () => {
      (eng as any).killEpoch++;
      return { bid1: 50000, ask1: 50001 };
    };
    const tr = {
      id: 4, run_id: 1, decision_id: 1, symbol: "BTCUSDT", side: "long", position_side: "LONG",
      mode: "strict", status: "opening", entry_mode: "maker", opened_ts: now - 100, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      requested_qty: 1, qty: 0, notional: 50000, risk_usd: 10, ev_r: 0.5,
      sl_price: 49900, tp_price: 50100, exchange_sl_price: 49900, horizon_min: 30,
      fees: 0, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null, entry_wait_ms: 0, entry_latency_ms: 5,
      sl_order_id: null, tp_order_id: null, reconciled: false, protection_verified: false,
      order_state: "new", client_order_id: "cid4", order_id: "oid4",
    } as any;
    eng.trades.push(tr);
    await (eng as any).reconcileMakerEntry(tr);
    assert.equal(placeOrderCalled, false);
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
