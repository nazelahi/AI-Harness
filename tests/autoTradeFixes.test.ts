/**
 * Regression tests for auto-trade Long/Short execution, ALGO_UPDATE WS handling,
 * partial maker fill protection, entry-anchored SL/TP, dynamic filter resolution,
 * fail-closed position-mode checks, GTX->IOC immediate fallback, and BNB fee accounting.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { closeDb } from "../server/db.ts";
import {
  BinanceError,
  BinancePrivateStream,
  parseInstrumentFilters,
} from "../server/binancePrivate.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

class MockWebSocket extends EventEmitter {
  static OPEN = 1;
  readyState = 0;
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  ping() {}
  close() {
    this.readyState = 3;
    this.emit("close", 1000, Buffer.from(""));
  }
  terminate() {
    this.readyState = 3;
  }
}

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function tmpDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeEngine(dir: string, overrides: Partial<Settings> = {}) {
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  const s = new Settings();
  s.trading_enabled = true;
  s.venue = "binance-testnet";
  s.symbols = ["BTCUSDT"];
  s.entry_mode = "taker";
  s.allow_short = true;
  s.maker_fallback_taker = true;
  s.max_positions = 3;
  s.max_same_side = 3;
  s.risk_per_trade_pct = 0.5;
  s.max_open_risk_pct = 5;
  s.max_notional_usdt = 2000;
  s.max_leverage = 5;
  s.signal_max_age_s = 60;
  s.max_signal_drift_bp = 100;
  Object.assign(s, overrides);
  const eng = new Engine(s, { persistenceDir: dir });
  (eng as any).reconciliationPending = false;
  (eng as any).haltedReason = null;
  eng.riskState.halt_origin = null;
  eng.s.trading_enabled = true;
  (eng.feed as any).pollVenueTicker = async () => {};
  return { s, eng };
}

function seedMarket(eng: Engine, sym = "BTCUSDT", price = 50000, opts: { withFilters?: boolean } = {}) {
  const nowSec = Date.now() / 1000;
  const half = Math.max(price * 0.0001, 0.5);
  const st = eng.store.get(sym);
  st.ticker = {
    symbol: sym,
    lastPrice: String(price),
    markPrice: String(price),
    bid1Price: String(price - half),
    ask1Price: String(price + half),
  };
  st.ticker_ts = nowSec - 1;
  st.testnet_ticker = {
    lastPrice: String(price),
    bid1Price: String(price - half),
    ask1Price: String(price + half),
  };
  st.testnet_ticker_ts = nowSec - 1;
  st.bids = [[price - half, 10]];
  st.asks = [[price + half, 10]];
  st.book_ts = nowSec - 1;
  if (opts.withFilters !== false) {
    st.instrument = {
      symbol: sym,
      filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.01", minPrice: "0.01", maxPrice: "1000000" },
        { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
        { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
        { filterType: "MIN_NOTIONAL", notional: "5" },
      ],
    };
  }
  return st;
}

function mkDecision(id: number, symbol = "BTCUSDT", action: "long" | "short" = "long", price = 50000, eng?: Engine) {
  const dec = {
    id,
    run_id: 1,
    ts: Date.now() / 1000,
    symbol,
    timeframe: "5",
    price,
    action,
    sl_bp: 50,
    tp_bp: 100,
    horizon_min: 30,
    p_long: action === "long" ? 0.65 : 0.2,
    p_short: action === "short" ? 0.65 : 0.2,
    p_flat: 0.15,
    model_ev_long_r: 0.25,
    model_ev_short_r: action === "short" ? 0.25 : -0.2,
    cal_ev_long_r: 0.25,
    cal_ev_short_r: action === "short" ? 0.25 : -0.2,
    reason: "auto-trade-fix-test",
    latency_ms: 5,
    decision_json: {
      ev_long_r: action === "long" ? 0.25 : -0.2,
      ev_short_r: action === "short" ? 0.25 : -0.2,
    },
    state_json: { close: price },
  };
  return eng ? withApprovedTestSignalContract(eng, dec) : dec;
}

function baseClient(overrides: Record<string, any> = {}) {
  return {
    getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0, currency: "USDT" }),
    getPositions: async () => [],
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    getDualSidePosition: async () => false,
    getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
    getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 1_000_000, maintMarginRatio: 0.004 }),
    setLeverage: async () => ({}),
    placeOrder: async (ord: any) => ({
      order_id: `o-${Math.random().toString(36).slice(2, 8)}`,
      client_order_id: ord.clientOrderId,
      symbol: ord.symbol,
      side: ord.side,
      order_type: ord.orderType,
      qty: Number(ord.qty),
      executed_qty: Number(ord.qty),
      avg_price: ord.refPrice || 50000,
      price: ord.price ? Number(ord.price) : ord.refPrice || 50000,
      status: "Filled",
    }),
    placeProtectiveOrders: async () => ({ slOrder: { order_id: "algo:7001" }, tpOrder: { order_id: "algo:7002" }, verified: true }),
    cancelOrder: async () => ({ status: "Cancelled" }),
    cancelAll: async () => ({ cancelledSymbols: [] }),
    ...overrides,
  } as any;
}

test("BinancePrivateStream decodes ALGO_UPDATE frames (NEW, TRIGGERED with spawnedOrderId, CANCELED)", async () => {
  const orders: any[] = [];
  const sockets: MockWebSocket[] = [];
  const stream = new BinancePrivateStream(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com", private_ws: "wss://stream.binancefuture.com/ws" },
    {
      onStatus: () => {},
      onWallet: () => {},
      onExecution: () => {},
      onOrder: (rows) => orders.push(...rows),
      onPosition: () => {},
    },
    {
      fetchImpl: async () => jsonResponse({ listenKey: "lk_algo_test" }),
      wsFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as any;
      },
      renewIntervalMs: 60_000,
      pingIntervalMs: 60_000,
    }
  );
  await stream.start();
  sockets[0].open();

  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ALGO_UPDATE",
        o: { aid: 7001, caid: "cb_sl_1", s: "BTCUSDT", S: "SELL", ps: "LONG", R: true, X: "NEW", q: "0.02", aq: "0" },
      })
    )
  );
  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ALGO_UPDATE",
        o: { aid: 7001, caid: "cb_sl_1", s: "BTCUSDT", S: "SELL", ps: "LONG", R: true, X: "TRIGGERED", ai: 998811, q: "0.02", aq: "0.02", ap: "49750" },
      })
    )
  );
  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ALGO_UPDATE",
        o: { aid: 7002, caid: "cb_tp_1", s: "BTCUSDT", S: "SELL", ps: "LONG", R: true, X: "CANCELED", rm: "User cancelled" },
      })
    )
  );

  assert.equal(orders.length, 3);
  assert.equal(orders[0].isAlgo, true);
  assert.equal(orders[0].orderId, "algo:7001");
  assert.equal(orders[0].orderStatus, "New");
  assert.equal(orders[0].spawnedOrderId, undefined);

  assert.equal(orders[1].orderStatus, "Triggered");
  assert.equal(orders[1].spawnedOrderId, "998811");
  assert.equal(orders[1].positionSide, "LONG");
  assert.equal(orders[1].reduceOnly, true);

  assert.equal(orders[2].orderId, "algo:7002");
  assert.equal(orders[2].orderStatus, "Cancelled");
  assert.equal(orders[2].rejectReason, "User cancelled");

  stream.stop();
});

test("handlePrivateExecution immediately protects a partial maker fill and ALGO_UPDATE cancellation triggers re-protection + closed matching", async () => {
  const dir = tmpDir("cal-fix-partial-");
  const { eng } = makeEngine(dir, { entry_mode: "maker" });
  seedMarket(eng, "BTCUSDT", 50000);

  let protCalls = 0;
  let syncCalls = 0;
  let activeSl: string | null = null;
  let activeTp: string | null = null;
  eng.privateClient = baseClient({
    getPositions: async () => [
      {
        symbol: "BTCUSDT",
        side: "long",
        positionSide: "BOTH",
        size: 0.01,
        entry_price: 49990,
        mark_price: 50000,
        stop_loss: activeSl ? 49740 : null,
        take_profit: activeTp ? 50490 : null,
        sl_order_id: activeSl,
        tp_order_id: activeTp,
      },
    ],
    placeProtectiveOrders: async () => {
      protCalls++;
      activeSl = "algo:7001";
      activeTp = "algo:7002";
      return { slOrder: { order_id: activeSl }, tpOrder: { order_id: activeTp }, verified: true };
    },
    getOpenOrders: async () => [
      ...(activeSl ? [{ order_id: activeSl, symbol: "BTCUSDT", side: "Sell", order_type: "StopMarket" }] : []),
      ...(activeTp ? [{ order_id: activeTp, symbol: "BTCUSDT", side: "Sell", order_type: "TakeProfitMarket" }] : []),
    ],
  });
  const origSync = eng.syncAccount.bind(eng);
  eng.syncAccount = async () => {
    syncCalls++;
    return origSync();
  };

  const trade: any = {
    id: 101,
    run_id: 1,
    decision_id: 1,
    symbol: "BTCUSDT",
    side: "long",
    position_side: "BOTH",
    order_state: "new",
    mode: "strict",
    status: "opening",
    entry_mode: "maker",
    opened_ts: Date.now() / 1000 - 1,
    closed_ts: null,
    ref_price: 50000,
    decision_price: 50000,
    entry_price: 49990,
    exit_price: null,
    requested_qty: 0.02,
    qty: 0,
    notional: 0,
    risk_usd: 2.5,
    ev_r: 0.25,
    sl_price: 49740,
    tp_price: 50490,
    exchange_sl_price: 49740,
    horizon_min: 30,
    horizon_ts: Date.now() / 1000 + 1800,
    fees: 0,
    pnl_usdt: null,
    realized_pnl: null,
    r_multiple: null,
    r_mult: null,
    close_reason: null,
    entry_slip_bp: 0,
    exit_slip_bp: null,
    exit_fills: null,
    entry_wait_ms: 0,
    entry_latency_ms: 5,
    order_id: "334455",
    client_order_id: "cb_maker_part",
    sl_order_id: null,
    tp_order_id: null,
    reconciled: false,
    protection_verified: false,
  };
  eng.trades.unshift(trade);

  // Partial maker fill arrives via WebSocket while resting remainder is still open
  eng.handlePrivateExecution([
    {
      symbol: "BTCUSDT",
      orderId: "334455",
      clientOrderId: "cb_maker_part",
      tradeId: "t-1",
      side: "Buy",
      positionSide: "BOTH",
      status: "PartiallyFilled",
      lastQty: 0.01,
      lastPrice: 49990,
      execQty: 0.01,
      execPrice: 49990,
      execFee: 0.1,
      feeAsset: "USDT",
      closedSize: 0,
      reduceOnly: false,
    },
  ]);

  await new Promise((r) => setTimeout(r, 30));
  assert.equal(trade.status, "open");
  assert.equal(trade.order_state, "partially_filled");
  assert.equal(protCalls, 1, "partial maker fill must trigger immediate SL/TP protection");
  assert.equal(trade.sl_order_id, "algo:7001");
  assert.equal(trade.protection_verified, true);

  // If Algo SL order is cancelled via ALGO_UPDATE, trade marks protection unverified synchronously and sync repairs it
  const syncBeforeCancel = syncCalls;
  activeSl = null;
  eng.handlePrivateOrder([
    {
      isAlgo: true,
      symbol: "BTCUSDT",
      orderId: "algo:7001",
      clientOrderId: "cb_sl_1",
      orderStatus: "Cancelled",
    },
  ]);
  assert.equal(trade.sl_order_id, null);
  assert.equal(trade.protection_verified, false);
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(syncCalls > syncBeforeCancel, "cancelled Algo SL must trigger immediate sync/repair");
  assert.equal(protCalls, 2, "cancelled Algo SL must be repaired by syncAccount");
  assert.equal(trade.sl_order_id, "algo:7001");
  assert.equal(trade.protection_verified, true);

  // Triggered Algo SL records spawned orderId so closed-trade reconciliation maps it to close_reason="stop"
  trade.sl_order_id = "algo:7005";
  trade.protection_verified = true;
  eng.handlePrivateOrder([
    {
      isAlgo: true,
      symbol: "BTCUSDT",
      orderId: "algo:7005",
      spawnedOrderId: "991122",
      orderStatus: "Triggered",
    },
  ]);
  assert.equal(trade.sl_spawned_order_id, "991122");
  assert.ok(trade.exit_order_ids?.includes("991122"));

  const rec = await eng.reconcileWithExchange(
    { total: 4995, available: 4995, equity: 4995, unrealized_pnl: 0 },
    [],
    [],
    [
      {
        order_id: "991122",
        symbol: "BTCUSDT",
        side: "Sell",
        positionSide: "BOTH",
        exit_price: 49740,
        closed_pnl: -2.5,
        close_fee: 0.2,
        exec_qty: 0.01,
        fill_count: 1,
        updated_ms: Date.now(),
      },
    ]
  );
  assert.equal(rec.reconciledAny, true);
  assert.equal(trade.status, "closed");
  assert.equal(trade.close_reason, "stop");
  assert.equal(trade.pnl_usdt, -2.5);
});

test("SL/TP brackets anchor to actual entry/fill price (for both Long and Short), not stale signal price", async () => {
  const dir = tmpDir("cal-fix-anchor-");
  const { eng } = makeEngine(dir, { entry_mode: "taker", exit_mode: "exchange" });
  seedMarket(eng, "BTCUSDT", 50080);

  const capturedStops: Array<{ side: string; stopLoss: number; takeProfit: number }> = [];
  eng.privateClient = baseClient({
    placeOrder: async (ord: any) => ({
      order_id: `ord-${ord.side}`,
      client_order_id: ord.clientOrderId,
      symbol: ord.symbol,
      side: ord.side,
      order_type: "Market",
      qty: Number(ord.qty),
      executed_qty: Number(ord.qty),
      avg_price: ord.side === "Buy" ? 50100 : 49900,
      price: ord.side === "Buy" ? 50100 : 49900,
      status: "Filled",
    }),
    placeProtectiveOrders: async (p: any) => {
      capturedStops.push({ side: p.positionSide, stopLoss: Number(p.stopLoss), takeProfit: Number(p.takeProfit) });
      return { slOrder: { order_id: `sl-${p.positionSide}` }, tpOrder: { order_id: `tp-${p.positionSide}` }, verified: true };
    },
  });

  // 1. Long signal generated at 50000, fills at 50100 (+0.2%): sl=50bp -> 49849.50, tp=100bp -> 50601.00
  await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, eng));
  const longTrade = eng.trades.find((t) => t.side === "long")!;
  assert.ok(longTrade);
  assert.equal(longTrade.entry_price, 50100);
  assert.equal(longTrade.sl_price, 49849.5);
  assert.equal(longTrade.tp_price, 50601);
  assert.equal(capturedStops[0].stopLoss, 49849.5);
  assert.equal(capturedStops[0].takeProfit, 50601);

  // Close long cleanly so One-Way short can enter next
  longTrade.status = "closed";
  longTrade.closed_ts = Date.now() / 1000;

  // 2. Short signal generated at 50000, live market at 49920, fills at 49900: sl=50bp -> 50149.50, tp=100bp -> 49401.00
  seedMarket(eng, "BTCUSDT", 49920);
  await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "short", 50000, eng));
  const shortTrade = eng.trades.find((t) => t.side === "short")!;
  assert.ok(shortTrade);
  assert.equal(shortTrade.entry_price, 49900);
  assert.equal(shortTrade.sl_price, 50149.5);
  assert.equal(shortTrade.tp_price, 49401);
  assert.equal(capturedStops[1].side, "short");
  assert.equal(capturedStops[1].stopLoss, 50149.5);
  assert.equal(capturedStops[1].takeProfit, 49401);
});

test("executeSignal fails closed on getDualSidePosition error, logs One-Way opposite-side skip, and dynamically resolves filters", async () => {
  const dir = tmpDir("cal-fix-gates-");
  const { eng } = makeEngine(dir, { entry_mode: "taker" });
  // Seed market WITHOUT filters to exercise dynamic resolveInstrumentFilters
  seedMarket(eng, "BTCUSDT", 50000, { withFilters: false });

  // 1. Position-mode lookup error must fail closed (zero placeOrder calls)
  let placed = 0;
  eng.privateClient = baseClient({
    getDualSidePosition: async () => {
      throw new Error("503 positionSide/dual unavailable");
    },
    placeOrder: async () => {
      placed++;
      return {};
    },
  });
  await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, eng));
  assert.equal(placed, 0);
  assert.ok(eng.diagnostics.some((d) => d.message.includes("position-mode lookup failed")));

  // 2. One-Way mode active LONG blocks SHORT with diagnostic message
  eng.privateClient = baseClient({
    getDualSidePosition: async () => false,
    getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.01, mark_price: 50000 }],
    placeOrder: async () => {
      placed++;
      return {};
    },
  });
  await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "short", 50000, eng));
  assert.equal(placed, 0);
  assert.ok(eng.diagnostics.some((d) => d.message.includes("One-Way mode has active LONG position; opposite SHORT signal skipped")));

  // 3. No conflicting position & store missing filters -> dynamically calls resolveInstrumentFilters
  let resolvedCalled = 0;
  eng.privateClient = baseClient({
    getDualSidePosition: async () => false,
    getPositions: async () => [],
    resolveInstrumentFilters: async (sym: string) => {
      resolvedCalled++;
      return parseInstrumentFilters({
        symbol: sym,
        filters: [
          { filterType: "PRICE_FILTER", tickSize: "0.10", minPrice: "1", maxPrice: "1000000" },
          { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
          { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
          { filterType: "MIN_NOTIONAL", notional: "5" },
        ],
      });
    },
    placeOrder: async (ord: any) => {
      placed++;
      return baseClient().placeOrder(ord);
    },
  });
  await (eng as any).executeSignal(mkDecision(3, "BTCUSDT", "short", 50000, eng));
  assert.equal(resolvedCalled, 1);
  assert.equal(placed, 1);
});

test("maker entry refreshes BBO before GTX submission and immediately falls back to IOC on -5022 or Expired GTX for Long and Short", async () => {
  const dir = tmpDir("cal-fix-gtx-");
  const { eng } = makeEngine(dir, { entry_mode: "maker", maker_fallback_taker: true });
  seedMarket(eng, "BTCUSDT", 50000);

  const submitted: any[] = [];
  let liveShortQty = 0;
  let liveLongQty = 0;
  eng.privateClient = baseClient({
    setLeverage: async () => {
      // Market moves between sizing and order submission; engine should re-sample latest BBO for maker limit price
      const st = eng.store.state.BTCUSDT;
      st.bids = [[50004, 10]];
      st.asks = [[50006, 10]];
      st.testnet_ticker = { lastPrice: "50005", bid1Price: "50004", ask1Price: "50006" };
      return {};
    },
    getPositions: async () => {
      const rows: any[] = [];
      if (liveLongQty > 0) rows.push({ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: liveLongQty, entry_price: 50006, mark_price: 50006, stop_loss: null, take_profit: null });
      if (liveShortQty > 0) rows.push({ symbol: "BTCUSDT", side: "short", positionSide: "BOTH", size: liveShortQty, entry_price: 50004, mark_price: 50004, stop_loss: null, take_profit: null });
      return rows;
    },
    placeOrder: async (ord: any) => {
      submitted.push(ord);
      if (ord.timeInForce === "PostOnly" && ord.side === "Buy") {
        // Immediate -5022 GTX reject on Long
        throw new BinanceError(-5022, "Post Only order would immediately match", { httpStatus: 400 });
      }
      if (ord.timeInForce === "PostOnly" && ord.side === "Sell") {
        // Immediate Expired 0-fill response on Short
        return {
          order_id: "gtx-exp-1",
          client_order_id: ord.clientOrderId,
          symbol: ord.symbol,
          side: ord.side,
          order_type: "Limit",
          qty: Number(ord.qty),
          executed_qty: 0,
          avg_price: 0,
          price: Number(ord.price),
          status: "Expired",
        };
      }
      // IOC fallback fills
      if (ord.side === "Buy") liveLongQty = Number(ord.qty);
      if (ord.side === "Sell") liveShortQty = Number(ord.qty);
      return {
        order_id: `ioc-${ord.side}`,
        client_order_id: ord.clientOrderId,
        symbol: ord.symbol,
        side: ord.side,
        order_type: "Limit",
        qty: Number(ord.qty),
        executed_qty: Number(ord.qty),
        avg_price: ord.side === "Buy" ? 50006 : 50004,
        price: Number(ord.price),
        status: "Filled",
      };
    },
  });

  // Long: GTX uses refreshed bid 50004, throws -5022, immediately falls back to IOC
  await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, eng));
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0].timeInForce, "PostOnly");
  assert.equal(submitted[0].price, "50004", "GTX maker price must reflect post-setLeverage BBO");
  assert.equal(submitted[1].timeInForce, "IOC");
  assert.equal(eng.trades[0].entry_mode, "taker_fallback");
  assert.equal(eng.trades[0].status, "open");
  assert.equal(eng.trades[0].protection_verified, true);

  // Reset position for Short test
  liveLongQty = 0;
  eng.trades[0].status = "closed";
  eng.trades[0].closed_ts = Date.now() / 1000;
  submitted.length = 0;

  // Short: GTX returns Expired (0 fill), immediately falls back to IOC
  await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "short", 50005, eng));
  assert.equal(submitted.length, 2);
  assert.equal(submitted[0].timeInForce, "PostOnly");
  assert.equal(submitted[0].side, "Sell");
  assert.equal(submitted[1].timeInForce, "IOC");
  assert.equal(submitted[1].side, "Sell");
  assert.equal(eng.trades[0].side, "short");
  assert.equal(eng.trades[0].entry_mode, "taker_fallback");
  assert.equal(eng.trades[0].status, "open");
  assert.equal(eng.trades[0].protection_verified, true);
});

test("reconcileDailyAccounting allows BNB COMMISSION / COMMISSION_REBATE while still failing closed on non-USD REALIZED_PNL", async () => {
  const dir = tmpDir("cal-fix-bnb-");
  const { eng } = makeEngine(dir);
  seedMarket(eng, "BTCUSDT", 50000);

  let mode: "bnb_fee" | "bnb_pnl" = "bnb_fee";
  let placed = 0;
  eng.privateClient = baseClient({
    getIncomeHistory: async () => ({
      rows:
        mode === "bnb_fee"
          ? [
              { id: "inc-1", tran_id: "1", symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 10, asset: "USDT", time: Date.now(), info: "" },
              { id: "inc-2", tran_id: "2", symbol: "BTCUSDT", income_type: "COMMISSION", income: -0.002, asset: "BNB", time: Date.now(), info: "" },
              { id: "inc-3", tran_id: "3", symbol: "BTCUSDT", income_type: "COMMISSION_REBATE", income: 0.0005, asset: "BNB", time: Date.now(), info: "" },
            ]
          : [
              { id: "inc-4", tran_id: "4", symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 0.1, asset: "BNB", time: Date.now(), info: "" },
            ],
      complete: true,
      truncated: false,
      warning: null,
    }),
    placeOrder: async (ord: any) => {
      placed++;
      return baseClient().placeOrder(ord);
    },
  });

  await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, eng));
  assert.equal(eng.riskState.accounting_state, "COMPLETE");
  assert.equal(placed, 1, "BNB fee discount / rebate rows must NOT lock auto-trading");

  mode = "bnb_pnl";
  await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "short", 50000, eng));
  assert.equal(eng.riskState.accounting_state, "INCOMPLETE", "non-USD REALIZED_PNL must still fail closed");
  assert.equal(placed, 1);
});
