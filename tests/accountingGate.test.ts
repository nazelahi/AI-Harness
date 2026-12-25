/**
 * Critical-repair regression tests:
 *  - Daily accounting state machine (SYNCING/COMPLETE/INCOMPLETE/UNAVAILABLE/ERROR)
 *  - Automatic-entry gate: income_complete=false / unavailable / error must block ALL new entries
 *  - Open-order sync state: failed fetch is UNKNOWN, never "zero orders"
 *  - Recovery after successful reconciliation
 *  - Kill switch refuses killed=true when open orders are unverifiable
 * All exchange interactions are mocked — no real orders.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { closeDb, initDb } from "../server/db.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEngine(dir: string) {
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  initDb();
  const s = new Settings();
  s.trading_enabled = true;
  s.venue = "binance-testnet";
  s.symbols = ["BTCUSDT"];
  s.entry_mode = "taker";
  s.max_positions = 3;
  s.max_same_side = 3;
  s.risk_per_trade_pct = 0.5;
  s.max_open_risk_pct = 5;
  s.max_notional_usdt = 2000;
  s.max_leverage = 5;
  s.signal_max_age_s = 60;
  const eng = new Engine(s, { persistenceDir: dir });
  (eng as any).reconciliationPending = false;
  (eng as any).haltedReason = null;
  eng.riskState.halt_origin = null;
  eng.s.trading_enabled = true;
  (eng.feed as any).pollVenueTicker = async () => {};
  return { s, eng };
}

function seedMarket(eng: Engine, sym = "BTCUSDT", price = 50000) {
  const nowSec = Date.now() / 1000;
  const half = Math.max(price * 0.0001, 0.0001);
  const st = eng.store.get(sym);
  st.ticker = { symbol: sym, lastPrice: String(price), markPrice: String(price), bid1Price: String(price - half), ask1Price: String(price + half) };
  st.ticker_ts = nowSec - 1;
  st.testnet_ticker = { lastPrice: String(price), bid1Price: String(price - half), ask1Price: String(price + half) };
  st.testnet_ticker_ts = nowSec - 1;
  st.bids = [[price - half, 10]];
  st.asks = [[price + half, 10]];
  st.book_ts = nowSec - 1;
  st.instrument = {
    symbol: sym,
    filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.01", minPrice: "0.01", maxPrice: "1000000" },
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
      { filterType: "MIN_NOTIONAL", notional: "5" },
    ],
  };
  return st;
}

function mkDecision(eng: Engine, id: number, symbol = "BTCUSDT", action: "long" | "short" = "long", price = 50000) {
  return withApprovedTestSignalContract(eng, {
    id,
    run_id: 1,
    ts: Date.now() / 1000,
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
    reason: "acct-gate-test",
    latency_ms: 5,
    decision_json: {
      ev_long_r: action === "long" ? 0.25 : -0.2,
      ev_short_r: action === "short" ? 0.25 : -0.2,
      strategy_id: "trend-momentum-v1",
      strategy_version: "1.0.0",
      strategy_config_version: "1.0.0",
      strategy_selection_status: "SELECTED",
      strategy_selection_ts: Date.now(),
      strategy_directional_preference: action === "long" ? "LONG" : "SHORT",
    },
    state_json: { close: price },
  });
}

const COMPLETE_INCOME = async () => ({ rows: [] as any[], complete: true, truncated: false, warning: null as string | null });

function baseClient(overrides: Record<string, any> = {}) {
  return {
    getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0, currency: "USDT" }),
    getPositions: async () => [],
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    getDualSidePosition: async () => false,
    getIncomeHistory: COMPLETE_INCOME,
    getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 1_000_000, maintMarginRatio: 0.004 }),
    setLeverage: async () => ({}),
    placeOrder: async (ord: any) => ({
      order_id: `o-${Math.random().toString(36).slice(2, 8)}`,
      client_order_id: ord.clientOrderId,
      symbol: ord.symbol,
      side: ord.side,
      order_type: "Market",
      qty: Number(ord.qty),
      executed_qty: Number(ord.qty),
      avg_price: ord.refPrice || 50000,
      price: ord.refPrice || 50000,
    }),
    placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl-1" }, tpOrder: { order_id: "tp-1" }, verified: true }),
    cancelAll: async () => ({ cancelledSymbols: [] }),
    ...overrides,
  } as any;
}

test("accounting gate: COMPLETE income allows entry (control)", async () => {
  const dir = tmpDir("cal-acct-ok-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  eng.privateClient = baseClient({ placeOrder: async (o: any) => { placed++; return baseClient().placeOrder(o); } });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  assert.equal(placed, 1, "complete accounting must permit automatic entry");
  assert.equal(eng.riskState.accounting_state, "COMPLETE");
});

test("accounting gate: INCOMPLETE income (complete=false) blocks every automatic entry", async () => {
  const dir = tmpDir("cal-acct-inc-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  eng.privateClient = baseClient({
    getIncomeHistory: async () => ({ rows: [], complete: false, truncated: true, warning: "page limit reached" }),
    placeOrder: async () => { placed++; return {}; },
  });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  await (eng as any).executeSignal(mkDecision(eng, 2, "BTCUSDT", "short"));
  assert.equal(placed, 0, "income_complete=false must block ALL new automatic entries");
  assert.equal(eng.riskState.accounting_state, "INCOMPLETE");
  assert.ok(eng.diagnostics.some((d) => d.message.includes("accounting INCOMPLETE")));
  assert.equal(eng.s.trading_enabled, true, "gate must not halt trading — only block entries");
});

test("accounting gate: income fetch ERROR blocks entries; UNAVAILABLE (no endpoint) blocks entries", async () => {
  const dir = tmpDir("cal-acct-err-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  eng.privateClient = baseClient({
    getIncomeHistory: async () => { throw new Error("HTTP 429 rate limited"); },
    placeOrder: async () => { placed++; return {}; },
  });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  assert.equal(placed, 0);
  assert.equal(eng.riskState.accounting_state, "ERROR");

  // No income endpoint at all -> UNAVAILABLE
  const noIncome = baseClient({ placeOrder: async () => { placed++; return {}; } });
  delete (noIncome as any).getIncomeHistory;
  eng.privateClient = noIncome;
  await (eng as any).executeSignal(mkDecision(eng, 2));
  assert.equal(placed, 0);
  assert.equal(eng.riskState.accounting_state, "UNAVAILABLE");
});

test("accounting gate: recovery — entries resume after a COMPLETE sync", async () => {
  const dir = tmpDir("cal-acct-rec-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  let fail = true;
  eng.privateClient = baseClient({
    getIncomeHistory: async () => {
      if (fail) return { rows: [], complete: false, truncated: true, warning: "partial" };
      return { rows: [], complete: true, truncated: false, warning: null };
    },
    placeOrder: async (o: any) => { placed++; return baseClient().placeOrder(o); },
  });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  assert.equal(placed, 0);
  fail = false;
  await (eng as any).executeSignal(mkDecision(eng, 2));
  assert.equal(placed, 1, "entries must resume once accounting is COMPLETE");
});

test("open-order gate: failed getOpenOrders blocks entry as UNKNOWN, never treated as zero", async () => {
  const dir = tmpDir("cal-oo-unk-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  eng.privateClient = baseClient({
    getOpenOrders: async () => { throw new Error("HTTP 503 service unavailable"); },
    placeOrder: async () => { placed++; return {}; },
  });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  assert.equal(placed, 0, "unknown open-order state must block automatic entry");
  assert.ok(eng.diagnostics.some((d) => d.message.includes("open-order sync ERROR")));
});

test("open-order gate: confirmed empty order list allows entry", async () => {
  const dir = tmpDir("cal-oo-ok-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  let placed = 0;
  eng.privateClient = baseClient({ placeOrder: async (o: any) => { placed++; return baseClient().placeOrder(o); } });
  await (eng as any).executeSignal(mkDecision(eng, 1));
  assert.equal(placed, 1);
});

test("open-order sync: syncAccount reports ERROR state and null count, never zero", async () => {
  const dir = tmpDir("cal-oo-sync-");
  const { eng } = makeEngine(dir);
  eng.privateClient = baseClient({
    getOpenOrders: async () => { throw new Error("timeout"); },
  });
  await eng.syncAccount();
  const sync = (eng.accountState as any)?.sync;
  assert.equal(sync?.open_orders?.state, "ERROR");
  assert.equal(sync?.open_orders?.count, null, "unknown count must be null, not 0");
  assert.equal((eng.accountState as any)?.open_orders, null);
  assert.equal(sync?.accounting_state, "COMPLETE");
});

test("kill switch: unverifiable open orders => killed=false (never claims flat)", async () => {
  const dir = tmpDir("cal-kill-oo-");
  const { eng } = makeEngine(dir);
  eng.privateClient = baseClient({
    getOpenOrders: async () => { throw new Error("exchange unreachable"); },
  });
  const res = await eng.killAll("test unverifiable orders");
  assert.equal(res.killed, false, "kill switch must not report killed when orders cannot be verified");
  assert.equal(res.verified_flat, false);
});

test("positions stay protected during accounting failure: exits/management unaffected", async () => {
  const dir = tmpDir("cal-protect-");
  const { eng } = makeEngine(dir);
  seedMarket(eng);
  // Existing open trade with missing protection; accounting INCOMPLETE
  eng.trades.push({
    id: 1, run_id: 1, symbol: "BTCUSDT", side: "long", status: "open",
    qty: 0.01, entry_price: 50000, decision_price: 50000, sl_price: 49000,
    tp_price: 52000, opened_ts: Date.now() / 1000 - 60, order_state: "filled",
    pnl_usdt: null, fees: 0, close_reason: null, reconciled: true,
  } as any);
  let protectiveCalls = 0;
  eng.privateClient = baseClient({
    getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "LONG", size: 0.01, entry_price: 50000, mark_price: 50100, unrealised_pnl: 1, stop_loss: null, take_profit: null, notional: 501 }],
    getIncomeHistory: async () => ({ rows: [], complete: false, truncated: true, warning: "partial" }),
    placeProtectiveOrders: async () => { protectiveCalls++; return { slOrder: { order_id: "sl-r" }, tpOrder: { order_id: "tp-r" }, verified: true }; },
    setTradingStop: async () => ({ verified: true, slOrder: { order_id: "sl-r" }, tpOrder: { order_id: "tp-r" } }),
  });
  await eng.syncAccount();
  assert.equal(eng.riskState.accounting_state, "INCOMPLETE");
  assert.ok(protectiveCalls > 0, "protective-order repair must continue despite incomplete accounting");
});
