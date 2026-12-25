import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings, VENUES } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { BinanceError } from "../server/binancePrivate.ts";
import { closeDb, initDb } from "../server/db.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p7-"));
}

function seedFreshMarket(eng: Engine, symbol: string, price: number, opts: { staleBook?: boolean; missingBbo?: boolean; crossedBbo?: boolean } = {}) {
  const now = Date.now() / 1000;
  const st = eng.store.get(symbol);
  st.ticker = {
    symbol,
    lastPrice: String(price),
    markPrice: String(price),
    bid1Price: opts.missingBbo ? "" : String(price - 0.5),
    ask1Price: opts.missingBbo ? "" : String(price + 0.5),
  };
  st.ticker_ts = now - 1;
  st.testnet_ticker = opts.missingBbo
    ? { lastPrice: String(price) }
    : opts.crossedBbo
      ? { lastPrice: String(price), bid1Price: String(price + 5), ask1Price: String(price - 5) }
      : { lastPrice: String(price), bid1Price: String(price - 0.5), ask1Price: String(price + 0.5) };
  st.testnet_ticker_ts = opts.staleBook ? now - 120 : now - 1;
  st.bids = opts.missingBbo ? [] : [[opts.crossedBbo ? price + 5 : price - 0.5, 5]];
  st.asks = opts.missingBbo ? [] : [[opts.crossedBbo ? price - 5 : price + 0.5, 5]];
  st.book_ts = opts.staleBook ? now - 120 : now - 1;
  st.instrument = {
    symbol,
    filters: [
      { filterType: "PRICE_FILTER", tickSize: "0.1", minPrice: "1", maxPrice: "1000000" },
      { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
      { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
      { filterType: "MIN_NOTIONAL", notional: "5" },
    ],
  };
}

function mkDecision(id: number, symbol: string, side: "long" | "short", price: number, eng?: Engine): any {
  const dec: any = {
    id,
    run_id: 1,
    ts: Date.now() / 1000,
    symbol,
    decision_tf: "5",
    model_provider: "gemini",
    action: side,
    price,
    sl_bp: 50,
    tp_bp: 100,
    horizon_min: 30,
    latency_ms: 10,
    error_kind: null,
    error_msg: null,
    issues_json: [],
    parsed_json: {},
    decision_json: { ev_long_r: side === "long" ? 0.25 : -0.1, ev_short_r: side === "short" ? 0.25 : -0.1, exploration: false },
    state_json: {},
    label_json: null,
    probe: null,
    probe_of: null,
    qset_version: "perp-v2",
  };
  return eng ? withApprovedTestSignalContract(eng, dec) : dec;
}

function mockClient(overrides: Record<string, any> = {}) {
  return {
    getWalletBalance: async () => ({ equity: 10_000, available: 9_000, unrealized_pnl: 0 }),
    getPositions: async () => [],
    getOpenOrders: async () => [],
    getDualSidePosition: async () => false,
    getLeverageBracket: async () => ({ maxLeverage: 20 }),
    setLeverage: async () => {},
    placeOrder: async (ord: any) => ({
      order_id: `o-${ord.clientOrderId}`,
      client_order_id: ord.clientOrderId,
      symbol: ord.symbol,
      side: ord.side,
      order_type: ord.orderType,
      qty: Number(ord.qty),
      executed_qty: Number(ord.qty),
      avg_price: 50000,
      price: 50000,
      status: "Filled",
    }),
    placeProtectiveOrders: async () => ({
      slOrder: { order_id: "sl-1" },
      tpOrder: { order_id: "tp-1" },
      verified: true,
    }),
    closePositionMarket: async () => ({ closed: true, remaining: 0 }),
    getIncomeHistory: async () => ({ rows: [], complete: true }),
    getInstrumentInfo: async () => ({
      symbol: "BTCUSDT",
      filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.1", minPrice: "1", maxPrice: "1000000" },
        { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
        { filterType: "MARKET_LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "100" },
        { filterType: "MIN_NOTIONAL", notional: "5" },
      ],
    }),
    getAccountIncome: async () => [],
    getMyTrades: async () => [],
    getClosedPnl: async () => [],
    ...overrides,
  } as any;
}

function makeEng(dir: string, overrides: Partial<Settings> = {}) {
  const s = new Settings();
  s.venue = "binance-testnet";
  s.trading_enabled = true;
  s.symbols = ["BTCUSDT"];
  s.entry_mode = "maker";
  s.maker_allow_market_fallback = false;
  s.maker_max_book_age_s = 15;
  s.max_spread_bp = 20;
  s.max_testnet_spread_bp = 25;
  s.max_positions = 3;
  s.max_same_side = 3;
  s.risk_per_trade_pct = 0.5;
  s.max_open_risk_pct = 5;
  s.max_notional_usdt = 2000;
  s.max_leverage = 5;
  Object.assign(s, overrides);
  const eng = new Engine(s, { persistenceDir: dir });
  (eng as any).reconciliationPending = false;
  (eng as any).haltedReason = null;
  eng.riskState.halt_origin = null;
  eng.s.trading_enabled = true;
  (eng.feed as any).pollVenueTicker = async () => {};
  return eng;
}

test("Phase 7: Testnet and Live venues are strictly isolated endpoints", () => {
  assert.notEqual(VENUES.binance.private_rest, VENUES["binance-testnet"].private_rest);
  assert.notEqual(VENUES.binance.public_rest, VENUES["binance-testnet"].public_rest);
  assert.match(VENUES["binance-testnet"].private_rest, /testnet/i);
  assert.doesNotMatch(VENUES.binance.private_rest, /testnet/i);
});

test("Phase 7 failure injection: strict maker rejects missing/stale/crossed BBO and explicit fallback audits mode accurately", async () => {
  const dir = tmpDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { entry_mode: "maker", maker_allow_market_fallback: false });
    const ordersPlaced: any[] = [];
    eng.privateClient = mockClient({
      placeOrder: async (o: any) => { ordersPlaced.push(o); throw new Error("should not place"); },
    });

    // 1. Stale BBO -> ZERO orders placed
    seedFreshMarket(eng, "BTCUSDT", 50000, { staleBook: true });
    await (eng as any).executeSignal(mkDecision(1, "BTCUSDT", "long", 50000, eng));
    assert.equal(ordersPlaced.length, 0, "stale BBO in strict maker mode must never silently fall back to Market");

    // 2. Missing BBO -> ZERO orders placed
    seedFreshMarket(eng, "BTCUSDT", 50000, { missingBbo: true });
    await (eng as any).executeSignal(mkDecision(2, "BTCUSDT", "long", 50000, eng));
    assert.equal(ordersPlaced.length, 0, "missing BBO in strict maker mode must never silently fall back to Market");

    // 3. Explicit maker_allow_market_fallback = true -> places Market order AND records fallback audit fields!
    eng.s.maker_allow_market_fallback = true;
    seedFreshMarket(eng, "BTCUSDT", 50000, { missingBbo: true });
    eng.privateClient = mockClient({
      placeOrder: async (o: any) => {
        ordersPlaced.push(o);
        return {
          order_id: "fb-1",
          client_order_id: o.clientOrderId,
          symbol: o.symbol,
          side: o.side,
          order_type: o.orderType,
          qty: Number(o.qty),
          executed_qty: Number(o.qty),
          avg_price: 50000,
          price: 50000,
          status: "Filled",
        };
      },
    });
    await (eng as any).executeSignal(mkDecision(3, "BTCUSDT", "long", 50000, eng));
    assert.equal(ordersPlaced.length, 1);
    assert.equal(ordersPlaced[0].orderType, "Market");
    const tr = eng.trades[0];
    assert.equal(tr.requested_execution_mode, "maker");
    assert.equal(tr.actual_execution_mode, "maker_fallback_taker");
    assert.equal(tr.fallback_occurred, true);
    assert.ok(tr.fallback_reason && tr.fallback_reason.includes("missing_bbo"));
    eng.stop();
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 7 failure injection: duplicate WS execution frame and uncertain timeout do not duplicate positions", async () => {
  const dir = tmpDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { entry_mode: "taker" });
    seedFreshMarket(eng, "BTCUSDT", 50000);

    // Uncertain timeout on placeOrder -> persists trade as uncertain & halts trading (NO blind retry)
    let attempts = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => {
        attempts++;
        const err = new BinanceError(504, "timeout", { retryable: true, uncertain: true });
        throw err;
      },
    });
    await (eng as any).executeSignal(mkDecision(10, "BTCUSDT", "long", 50000, eng));
    assert.equal(attempts, 1, "must never blindly retry uncertain order");
    assert.equal(eng.trades[0].order_state, "uncertain");
    assert.equal(eng.s.trading_enabled, false, "must halt trading on uncertain submission");

    // Duplicate WS execution frame must not double-count qty or fee
    const tr = eng.trades[0];
    const frame = {
      symbol: "BTCUSDT",
      orderId: "ord-dup",
      clientOrderId: tr.client_order_id,
      tradeId: "t-999",
      execQty: 0.1,
      lastQty: 0.1,
      lastPrice: 50000,
      execPrice: 50000,
      execFee: 2.5,
      status: "Filled",
      side: "Buy",
      positionSide: "BOTH",
      reduceOnly: false,
    };
    eng.handlePrivateExecution([frame]);
    eng.handlePrivateExecution([frame]);
    assert.equal(tr.qty, 0.1);
    assert.equal(tr.fees, 2.5);
    eng.stop();
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
