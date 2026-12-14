import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { StatePersistence, validatePersistedState } from "../server/persistence.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-test-"));
}

test("StatePersistence saves atomically with .bak, validates schema, and recovers from corrupted primary file", () => {
  const dir = makeTempDir();
  try {
    let diagMsgs: string[] = [];
    const p1 = new StatePersistence(dir, "state.json", (msg) => diagMsgs.push(msg));
    let snapshot = {
      version: 1 as const,
      saved_at: Date.now() / 1000,
      day_key: new Date().toISOString().slice(0, 10),
      halted_reason: null,
      next_id: { run: 2, dec: 5, trade: 3, event: 4, reading: 2 },
      current_run_id: 1,
      runs: [{ id: 1, name: "Run 1", started_ts: 1, ended_ts: null, venue: "binance-testnet", model_provider: "gemini", decision_tf: "5", notes: null, strategy_json: {} }],
      decisions: [{ id: 1 }],
      trades: [{ id: 1, symbol: "BTCUSDT", status: "closed", pnl_usdt: 12.5 }],
      events: [],
      news_forecasts: [],
      readings: [] as [string, any[]][],
      calibrator: { weights: { bracket: { model: 0.5, base: 0.5 } }, fitted_at: null, overrides: {}, report: {} },
    };

    p1.bind(() => snapshot);
    assert.equal(p1.flushNow(), true);
    assert.equal(fs.existsSync(p1.filePath), true);

    // Second save creates .bak backup of first valid state
    snapshot = { ...snapshot, next_id: { ...snapshot.next_id, dec: 6 } };
    assert.equal(p1.flushNow(), true);
    assert.equal(fs.existsSync(p1.backupPath), true);

    // Corrupt primary state file
    fs.writeFileSync(p1.filePath, "{broken_json", "utf-8");

    const p2 = new StatePersistence(dir, "state.json");
    const recovered = p2.load();
    assert.ok(recovered, "must recover valid state from .bak");
    assert.equal(p2.diagnostics.recovered_from_backup, true);
    assert.ok(p2.diagnostics.corrupt_backup_path && fs.existsSync(p2.diagnostics.corrupt_backup_path));
    assert.equal(recovered!.next_id.dec, 5);

    // Reject invalid schema even if valid JSON
    assert.equal(validatePersistedState({ version: 2 }), false);
    assert.equal(validatePersistedState({ version: 1, next_id: { run: -1 } }), false);
    assert.equal(diagMsgs.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Engine startup reconciliation gates automation, reconciles closed/partial/external edits, repairs or halts on orphan/missing protection", async () => {
  const dir = makeTempDir();
  try {
    // Seed persisted state with an open trade before instantiating Engine
    const seedPersistence = new StatePersistence(dir, "harness-state.json");
    const now = Date.now() / 1000;
    const seededState = {
      version: 1 as const,
      saved_at: now,
      day_key: new Date().toISOString().slice(0, 10),
      halted_reason: null,
      next_id: { run: 2, dec: 2, trade: 4, event: 2, reading: 1 },
      current_run_id: 1,
      runs: [{ id: 1, name: "Run 1", started_ts: now - 1000, ended_ts: null, venue: "binance-testnet", model_provider: "gemini", decision_tf: "5", notes: null, strategy_json: {} }],
      decisions: [],
      trades: [
        {
          id: 1,
          run_id: 1,
          decision_id: 1,
          symbol: "ETHUSDT",
          side: "long",
          mode: "strict",
          status: "open",
          entry_mode: "taker",
          opened_ts: now - 300,
          closed_ts: null,
          ref_price: 3000,
          decision_price: 3000,
          entry_price: 3000,
          exit_price: null,
          requested_qty: 0.5,
          qty: 0.5,
          notional: 1500,
          risk_usd: 30,
          ev_r: 0.2,
          sl_price: 2940,
          tp_price: 3090,
          exchange_sl_price: 2940,
          fees: 1.5,
          pnl_usdt: null,
          realized_pnl: null,
          r_multiple: null,
          r_mult: null,
          close_reason: null,
          entry_slip_bp: 0,
          exit_slip_bp: null,
          exit_fills: null,
          entry_wait_ms: 0,
          entry_latency_ms: 100,
          reconciled: true,
        },
        {
          id: 2,
          run_id: 1,
          decision_id: 2,
          symbol: "SOLUSDT",
          side: "long",
          mode: "strict",
          status: "open",
          entry_mode: "taker",
          opened_ts: now - 300,
          closed_ts: null,
          ref_price: 150,
          decision_price: 150,
          entry_price: 150,
          exit_price: null,
          requested_qty: 10,
          qty: 10,
          notional: 1500,
          risk_usd: 15,
          ev_r: 0.2,
          sl_price: 148.5,
          tp_price: 152.5,
          exchange_sl_price: 148.5,
          fees: 1.2,
          pnl_usdt: null,
          realized_pnl: null,
          r_multiple: null,
          r_mult: null,
          close_reason: null,
          entry_slip_bp: 0,
          exit_slip_bp: null,
          exit_fills: null,
          entry_wait_ms: 0,
          entry_latency_ms: 100,
          reconciled: true,
        },
      ],
      events: [],
      news_forecasts: [],
      readings: [] as [string, any[]][],
      calibrator: { weights: { bracket: { model: 0.5, base: 0.5 } }, fitted_at: null, overrides: {}, report: {} },
    };
    seedPersistence.bind(() => seededState);
    seedPersistence.flushNow();

    const s = new Settings();
    s.trading_enabled = true;
    const eng = new Engine(s, { persistenceDir: dir });

    // On restore with open trades, engine MUST pause automation and flag reconciliationPending
    assert.equal(eng.reconciliationPending, true);
    assert.equal(eng.s.trading_enabled, false);
    assert.ok(eng.haltedReason?.includes("Startup reconciliation pending"));

    // 1. ETHUSDT manually closed on exchange; SOLUSDT still open with partial fill qty=6 & externally modified SL=149.0
    const res1 = await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 5 },
      [{ symbol: "SOLUSDT", side: "long", size: 6, entry_price: 150, mark_price: 151, unrealised_pnl: 6, stop_loss: 149.0, take_profit: 152.5, sl_order_id: "sl_1", tp_order_id: "tp_1" }],
      [],
      [{ symbol: "ETHUSDT", order_id: "o_eth_close", exit_price: 3090, exec_qty: 0.5, closed_pnl: 45, open_fee: 0, close_fee: 0.8, fill_count: 1, updated_ms: now * 1000 }]
    );

    assert.equal(res1.discrepancies.length, 0);
    assert.equal(eng.reconciliationPending, false);
    const eth = eng.trades.find((t) => t.symbol === "ETHUSDT")!;
    assert.equal(eth.status, "closed");
    assert.equal(eth.close_reason, "target");
    assert.equal(eth.pnl_usdt, 45);

    const sol = eng.trades.find((t) => t.symbol === "SOLUSDT")!;
    assert.equal(sol.status, "open");
    assert.equal(sol.qty, 6);
    assert.equal(sol.exchange_sl_price, 149.0);

    // 2. Orphaned exchange position on XRPUSDT MUST halt trading
    const res2 = await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 5 },
      [
        { symbol: "SOLUSDT", side: "long", size: 6, entry_price: 150, mark_price: 151, unrealised_pnl: 6, stop_loss: 149.0, take_profit: 152.5 },
        { symbol: "XRPUSDT", side: "short", size: 100, entry_price: 0.6, mark_price: 0.6, unrealised_pnl: 0, stop_loss: null, take_profit: null },
      ],
      [],
      []
    );
    assert.ok(res2.discrepancies.some((d) => d.includes("Orphaned exchange position on XRPUSDT")));
    assert.ok(eng.haltedReason?.includes("Orphaned exchange position"));
    assert.equal(eng.s.trading_enabled, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Engine prevents duplicate bar decisions, skips stale ticker execution, halts on failed killAll, and scores return_distribution validation", async () => {
  const dir = makeTempDir();
  try {
    const s = new Settings();
    s.symbols = ["BTCUSDT"];
    s.decision_tf = "5";
    s.trade_trigger = "every_bar";
    s.trading_enabled = true;
    s.symmetrize = false;
    s.prefilter_quiet_bars = false;
    s.min_edge_r = 0.05;
    s.min_setup_quality = 1;
    s.min_direction_margin = 0.01;
    s.require_big_move = false;

    const eng = new Engine(s, { persistenceDir: dir });
    const st = eng.store.get("BTCUSDT");
    const t0 = Date.now() - 210 * 300_000;
    for (let i = 0; i < 200; i++) {
      const p = 60_000 + i * 20;
      st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 20, l: p - 20, c: p, v: 100, turnover: p * 100, closed: true });
    }
    st.ticker = { lastPrice: 63980 };
    // Stale ticker > 45s old
    st.ticker_ts = Date.now() / 1000 - 120;

    let modelCalls = 0;
    eng.kairos = {
      configured: true,
      provider: "gemini",
      model: "gemini-mock",
      spec: s.model_spec,
      systemOne: async () => {
        modelCalls++;
        return {
          latencyMs: 12,
          raw: {
            long_bracket: { target_first: 0.65, stop_first: 0.25, neither: 0.1 },
            short_bracket: { target_first: 0.2, stop_first: 0.65, neither: 0.15 },
            return_distribution: { huge_down: 0.05, big_down: 0.05, small_down: 0.1, flat: 0.1, small_up: 0.35, big_up: 0.25, huge_up: 0.1 },
            direction: { choice: "true", p: 0.72 },
            big_move: { choice: "true", p: 0.7 },
            mean_reversion: { choice: "false", p: 0.2 },
            setup_quality: { score: 3 },
          },
        };
      },
    } as any;

    let orderPlaced = false;
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [{ symbol: "BTCUSDT", side: "long", size: 0.05, entry_price: 60000, mark_price: 60000, unrealised_pnl: 0 }],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      cancelAll: async () => ({ cancelledSymbols: [] }),
      closePositionMarket: async () => ({ closed: false, order: null, remainingSize: 0.05, prevPosition: { symbol: "BTCUSDT", mark_price: 60000, unrealised_pnl: 0 } }),
      placeOrder: async () => {
        orderPlaced = true;
        throw new Error("should not execute on stale ticker");
      },
    } as any;

    const barT = t0 + 74 * 300_000;
    const dec1 = await eng.decide("BTCUSDT", false, { manual: false, barTimeMs: barT });
    const dec2 = await eng.decide("BTCUSDT", false, { manual: false, barTimeMs: barT });
    assert.ok(dec1);
    assert.equal(dec2, null, "duplicate barTimeMs must not trigger second model call or decision");
    assert.equal(modelCalls, 1);
    assert.equal(orderPlaced, false, "stale ticker (>45s) must prevent trade execution");
    assert.ok(eng.diagnostics.some((d) => d.category === "market_data" && d.message.includes("stale market ticker")));

    // Test killAll halts trading if exchange positions remain open
    await eng.killAll("test incomplete kill");
    assert.equal(eng.s.trading_enabled, false);
    assert.ok(eng.haltedReason?.includes("Kill switch incomplete"));

    // Test return_distribution RPS validation skill
    if (dec1) {
      dec1.label_json = {
        long_bracket: "target_first",
        short_bracket: "stop_first",
        direction: true,
        big_move: true,
        return_bin: 4,
        long_r: 1.4,
        short_r: -1,
      };
      const val = eng.computeValidation({});
      assert.equal(val.overall.return_distribution.independent_windows, 1);
      assert.ok(val.overall.return_distribution.brier_model != null);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
