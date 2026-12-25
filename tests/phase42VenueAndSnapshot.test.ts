import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { closeDb, initDb, readSignalByIdDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p42-"));
}

function makeEng(dir: string, overrides: Partial<Settings> = {}) {
  const s = new Settings();
  s.venue = "binance-testnet";
  s.symbols = ["BTCUSDT"];
  s.entry_mode = "taker";
  s.trading_enabled = true;
  Object.assign(s, overrides);
  const eng = new Engine(s, { persistenceDir: dir });
  (eng.feed as any).pollVenueTicker = async () => {};
  const st = eng.store.get("BTCUSDT");
  st.ticker = { lastPrice: "50000", bid1Price: "49995", ask1Price: "50005" };
  st.ticker_ts = Date.now() / 1000;
  st.testnet_ticker = { lastPrice: "50000", bid1Price: "49995", ask1Price: "50005" };
  st.testnet_ticker_ts = Date.now() / 1000;
  st.bids = [[49995, 10]];
  st.asks = [[50005, 10]];
  st.book_ts = Date.now() / 1000;
  eng.haltedReason = null;
  eng.riskState.halted_reason = null;
  eng.riskState.day_start_equity = 10000;
  eng.riskState.income_complete = true;
  eng.riskState.income_warning = null;
  return eng;
}

function mockClient(overrides: Record<string, any> = {}) {
  return {
    getDualSidePosition: async () => false,
    getWalletBalance: async () => ({ total: 10000, available: 9000, equity: 10000, unrealized_pnl: 0, currency: "USDT" }),
    getPositions: async () => [],
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
    setLeverage: async () => {},
    placeOrder: async (ord: any) => ({
      order_id: "ord-mock-1",
      client_order_id: ord.clientOrderId,
      symbol: ord.symbol,
      side: ord.side,
      positionSide: ord.positionSide || "BOTH",
      order_type: ord.orderType || "Market",
      qty: Number(ord.qty),
      executed_qty: Number(ord.qty),
      avg_price: 50000,
      status: "Filled",
    }),
    placeProtectiveOrders: async () => ({
      slOrder: { order_id: "sl-1" },
      tpOrder: { order_id: "tp-1" },
      verified: true,
    }),
    ...overrides,
  };
}

function makeDec(
  eng: Engine,
  id: number,
  action: "long" | "short",
  djOverrides: Record<string, any> = {},
  scOverrides: Partial<SignalContract> = {}
) {
  return withApprovedTestSignalContract(
    eng,
    {
      id,
      run_id: 1,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      action,
      price: 50000,
      sl_bp: 50,
      tp_bp: 100,
      decision_json: {
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        strategy_config_version: "1.0.0",
        strategy_selection_status: "SELECTED",
        strategy_selection_ts: Date.now(),
        strategy_directional_preference: action === "long" ? "LONG" : "SHORT",
        ev_long_r: action === "long" ? 0.25 : -0.1,
        ev_short_r: action === "short" ? 0.25 : -0.1,
        ...djOverrides,
      },
    },
    scOverrides
  );
}

test("Phase 4.2 Test 1: Binance Live rejects AUTHORIZED_TESTNET", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "binance" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 1, "long", {}, { authorizationStatus: "AUTHORIZED_TESTNET" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Binance Live must reject AUTHORIZED_TESTNET signal");
    const sig = readSignalByIdDb(dec.decision_json.signal_id);
    assert.equal(sig?.lifecycle_state, "REJECTED");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 2: Binance Live rejects AUTHORIZED_PAPER", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "binance" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 2, "long", {}, { authorizationStatus: "AUTHORIZED_PAPER" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Binance Live must reject AUTHORIZED_PAPER signal");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 3: Binance Live executes AUTHORIZED_LIVE", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "binance" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return { order_id: "live-1", client_order_id: "cb-1", symbol: "BTCUSDT", side: "Buy", executed_qty: 0.1, avg_price: 50000, status: "Filled" }; },
    });
    const dec = makeDec(eng, 3, "long", {}, { authorizationStatus: "AUTHORIZED_LIVE" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 1, "Binance Live must execute AUTHORIZED_LIVE");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 4: Binance Testnet rejects AUTHORIZED_LIVE", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "binance-testnet" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 4, "long", {}, { authorizationStatus: "AUTHORIZED_LIVE" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Binance Testnet must reject AUTHORIZED_LIVE");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 5: Binance Testnet executes AUTHORIZED_TESTNET", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "binance-testnet" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return { order_id: "tn-1", client_order_id: "cb-tn-1", symbol: "BTCUSDT", side: "Buy", executed_qty: 0.1, avg_price: 50000, status: "Filled" }; },
    });
    const dec = makeDec(eng, 5, "long", {}, { authorizationStatus: "AUTHORIZED_TESTNET" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 1, "Binance Testnet must execute AUTHORIZED_TESTNET");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 6: AUTHORIZED_PAPER never submits a private exchange order", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "paper" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 6, "long", {}, { authorizationStatus: "AUTHORIZED_PAPER" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "AUTHORIZED_PAPER must never invoke private exchange order submission");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 7: Unknown or missing venue fails closed", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { venue: "unknown-exchange" });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 7, "long", {}, {});

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Unknown venue must fail closed");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 8: Missing SignalContract blocks new entry", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = {
      id: 8,
      run_id: 1,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      action: "long" as const,
      price: 50000,
      decision_json: {},
    };

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Missing SignalContract must block execution");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 9: Corrupted or failed hard quality gates block execution", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 9, "long", {}, {
      qualityGates: [
        { gate: "net_expected_value", passed: false, hard: true, value: 0.01, threshold: 0.05, reason: "edge too low" },
      ],
    });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Failed hard quality gate must block execution");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 10: Snapshot change / invalidation blocks execution and records INVALIDATED", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 10, "long", {}, { snapshotId: "snap-old-1" });

    // Record a newer snapshot for BTCUSDT
    eng.recordMarketSnapshot("BTCUSDT", "snap-new-2");

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Mismatched snapshot must invalidate signal and block execution");
    const sig = readSignalByIdDb(dec.decision_json.signal_id);
    assert.equal(sig?.lifecycle_state, "INVALIDATED");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 11: Stale snapshot age blocks execution even if ticker is polled fresh", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir, { signal_max_age_s: 10 });
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const oldTs = Date.now() - 30_000; // 30s ago (> 10s max)
    const dec = makeDec(eng, 11, "long", {}, { forecastTimestamp: oldTs, snapshotTimestamp: oldTs });
    (dec as any).ts = oldTs / 1000;

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Stale snapshot age must block execution");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 12: Strategy version or config version mismatch blocks execution", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async () => { placeCalls++; return {}; },
    });
    const dec = makeDec(eng, 12, "long", {}, { strategyId: "trend-momentum-v1", strategyVersion: "9.9.9" });

    await (eng as any).executeSignal(dec);
    assert.equal(placeCalls, 0, "Strategy version mismatch must block execution");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 13: Symmetric BUY & SELL execution succeed on Testnet", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    const placedOrders: any[] = [];
    eng.privateClient = mockClient({
      placeOrder: async (ord: any) => {
        placedOrders.push(ord);
        return { order_id: `ord-${placedOrders.length}`, client_order_id: ord.clientOrderId, symbol: ord.symbol, side: ord.side, executed_qty: Number(ord.qty), avg_price: 50000, status: "Filled" };
      },
    });

    const decLong = makeDec(eng, 131, "long");
    await (eng as any).executeSignal(decLong);

    const decShort = makeDec(eng, 132, "short");
    await (eng as any).executeSignal(decShort);

    assert.equal(placedOrders.length, 2);
    assert.equal(placedOrders[0].side, "Buy");
    assert.equal(placedOrders[1].side, "Sell");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 14: Protective exits succeed when new entry authorization is blocked", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let closeCalled = false;
    eng.privateClient = mockClient({
      closePositionMarket: async () => {
        closeCalled = true;
        return { closed: true, remainingSize: 0, order: { order_id: "cls-1" } };
      },
    });
    eng.haltedReason = "Emergency risk halt active";

    const closeRes = await eng.closePosition("BTCUSDT", "manual", { side: "long", positionSide: "LONG" });
    assert.equal(closeCalled, true, "Protective exits must bypass entry authorization halts");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4.2 Test 15: Concurrent duplicate signal execution is serialized and executes at most once", async () => {
  const dir = tmpDir();
  closeDb();
  initDb();
  try {
    const eng = makeEng(dir);
    let placeCalls = 0;
    eng.privateClient = mockClient({
      placeOrder: async (ord: any) => {
        placeCalls++;
        await new Promise((r) => setTimeout(r, 50));
        return { order_id: "dup-1", client_order_id: ord.clientOrderId, symbol: ord.symbol, side: ord.side, executed_qty: Number(ord.qty), avg_price: 50000, status: "Filled" };
      },
    });

    const dec = makeDec(eng, 15, "long");

    await Promise.all([
      (eng as any).executeSignal(dec),
      (eng as any).executeSignal(dec),
    ]);

    assert.equal(placeCalls, 1, "Concurrent duplicate signal submission must execute exactly once");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
