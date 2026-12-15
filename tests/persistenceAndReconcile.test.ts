import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { closeDb, writeKvToDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { StatePersistence, validatePersistedState } from "../server/persistence.ts";
import { SecretVault } from "../server/secrets.ts";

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
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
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
    // No random consistency probes: they would add model calls and make the counts flaky.
    eng.probe_rate = 0;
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

    // Test computeMetrics empty spearman null-safety, pending labels ETA, and filtered renderReport
    const dir2 = makeTempDir();
    try {
      process.env.CALIBRAIN_DATA_DIR = dir2;
      closeDb();
      const unlabelledEng = new Engine(s, { persistenceDir: dir2 });
      const emptyMetrics = unlabelledEng.computeMetrics({});
      assert.equal(emptyMetrics.edge.spearman_ev_vs_realised_r, null);
      assert.equal(emptyMetrics.pending_labels, 0);
      unlabelledEng.decisions.push({
        id: 99,
        run_id: 1,
        ts: Date.now() / 1000 - 300,
        symbol: "ETHUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "flat",
        price: 3000,
        sl_bp: 40,
        tp_bp: 60,
        horizon_min: 120,
        latency_ms: 150,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: {},
        state_json: null,
        label_json: null,
        attempts: 2,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });
      const pendingMetrics = unlabelledEng.computeMetrics({ symbol: "ETHUSDT" });
      assert.equal(pendingMetrics.pending_labels, 1);
      assert.ok(typeof pendingMetrics.next_label_eta_s === "number" && pendingMetrics.next_label_eta_s > 0);
      assert.equal(pendingMetrics.ops.retried_requests, 1);
      assert.equal(pendingMetrics.per_symbol.length, 1);
      assert.equal(pendingMetrics.per_symbol[0].symbol, "ETHUSDT");
      const md = unlabelledEng.renderReport({ symbol: "ETHUSDT", model: "gemini" });
      assert.ok(md.includes("symbol=ETHUSDT"));
      assert.ok(md.includes("1 pending"));

      // Verify computeValidation scopes execution/trades by tf/model/runId and averages gross_edge_r per decision
      unlabelledEng.persistence.flushNow();
      assert.ok(unlabelledEng.persistence.diagnostics.saves_ok >= 1);
      const baseTs = Math.floor(Date.now() / 1000) - 20_000;
      unlabelledEng.decisions.push(
        {
          id: 101,
          run_id: 1,
          ts: baseTs,
          symbol: "BTCUSDT",
          decision_tf: "5",
          model_provider: "gemini",
          action: "long",
          price: 60000,
          sl_bp: 50,
          tp_bp: 75,
          horizon_min: 15,
          latency_ms: 100,
          error_kind: null,
          error_msg: null,
          issues_json: [],
          parsed_json: { long_bracket: { type: "choice", probs: { target_first: 0.5, stop_first: 0.3, neither: 0.2 } } },
          decision_json: { ev_long_r: 0.2, ev_short_r: -0.2, meta: { base_rates: {} } },
          state_json: null,
          label_json: { long_r: 0.5, short_r: -0.5, long_bracket: "target_first", short_bracket: "stop_first" },
          attempts: 1,
          probe: null,
          probe_of: null,
          qset_version: "perp-v2",
        },
        {
          id: 102,
          run_id: 2,
          ts: baseTs + 3600,
          symbol: "BTCUSDT",
          decision_tf: "15",
          model_provider: "gemini",
          action: "long",
          price: 60000,
          sl_bp: 100,
          tp_bp: 150,
          horizon_min: 15,
          latency_ms: 120,
          error_kind: null,
          error_msg: null,
          issues_json: [],
          parsed_json: { long_bracket: { type: "choice", probs: { target_first: 0.5, stop_first: 0.3, neither: 0.2 } } },
          decision_json: { ev_long_r: 0.2, ev_short_r: -0.2, meta: { base_rates: {} } },
          state_json: null,
          label_json: { long_r: 0.5, short_r: -0.5, long_bracket: "target_first", short_bracket: "stop_first" },
          attempts: 1,
          probe: null,
          probe_of: null,
          qset_version: "perp-v2",
        }
      );
      unlabelledEng.trades.push(
        {
          id: 201,
          run_id: 1,
          decision_id: 101,
          symbol: "BTCUSDT",
          side: "long",
          mode: "strict",
          status: "closed",
          entry_mode: "taker",
          opened_ts: baseTs,
          closed_ts: baseTs + 300,
          ref_price: 60000,
          decision_price: 60000,
          entry_price: 60000,
          exit_price: 60300,
          requested_qty: 0.1,
          qty: 0.1,
          notional: 6000,
          risk_usd: 30,
          ev_r: 0.2,
          sl_price: 59700,
          tp_price: 60450,
          exchange_sl_price: 59700,
          horizon_min: 15,
          horizon_ts: baseTs + 900,
          fees: 6,
          pnl_usdt: 24,
          realized_pnl: 24,
          r_multiple: 0.8,
          r_mult: 0.8,
          close_reason: "target",
          entry_slip_bp: 2,
          exit_slip_bp: 0,
          exit_fills: 1,
          entry_wait_ms: 0,
          entry_latency_ms: 100,
          order_id: null,
          client_order_id: null,
          sl_order_id: null,
          tp_order_id: null,
          reconciled: true,
          protection_verified: true,
        },
        {
          id: 202,
          run_id: 2,
          decision_id: 102,
          symbol: "BTCUSDT",
          side: "long",
          mode: "strict",
          status: "closed",
          entry_mode: "taker",
          opened_ts: baseTs + 3600,
          closed_ts: baseTs + 3900,
          ref_price: 60000,
          decision_price: 60000,
          entry_price: 60000,
          exit_price: 59400,
          requested_qty: 0.1,
          qty: 0.1,
          notional: 6000,
          risk_usd: 60,
          ev_r: 0.2,
          sl_price: 59400,
          tp_price: 60900,
          exchange_sl_price: 59400,
          horizon_min: 15,
          horizon_ts: baseTs + 4500,
          fees: 6,
          pnl_usdt: -66,
          realized_pnl: -66,
          r_multiple: -1.1,
          r_mult: -1.1,
          close_reason: "stop",
          entry_slip_bp: 4,
          exit_slip_bp: 3,
          exit_fills: 1,
          entry_wait_ms: 0,
          entry_latency_ms: 120,
          order_id: null,
          client_order_id: null,
          sl_order_id: null,
          tp_order_id: null,
          reconciled: true,
          protection_verified: true,
        }
      );
      const valTf5 = unlabelledEng.computeValidation({ tf: "5" });
      assert.equal(valTf5.execution.trades, 1);
      assert.equal(valTf5.execution.closed, 1);
      assert.equal(valTf5.execution.entry_latency_ms?.mean, 100);
      const valAll = unlabelledEng.computeValidation({});
      assert.equal(valAll.execution.trades, 2);
      const expectedGrossR = Math.round(((0.5 + valAll.edge_vs_cost.model_side_all_bars.cost_bp / 50 + (0.5 + valAll.edge_vs_cost.model_side_all_bars.cost_bp / 100)) / 2) * 1000) / 1000;
      assert.equal(valAll.edge_vs_cost.model_side_all_bars.gross_edge_r, expectedGrossR);
    } finally {
      closeDb();
      process.env.CALIBRAIN_DATA_DIR = dir;
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Settings restores persisted symbols from DB and SecretVault loads encrypted entries from DB without disk file", () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  const prevSymbols = process.env.CTB_SYMBOLS;
  try {
    delete process.env.CTB_SYMBOLS;
    process.env.CALIBRAIN_DATA_DIR = dir;
    closeDb();

    writeKvToDb("settings_env", JSON.stringify({ CTB_SYMBOLS: "SOLUSDT,DOGEUSDT" }));
    const restored = new Settings();
    assert.deepEqual(restored.symbols, ["SOLUSDT", "DOGEUSDT"]);

    const vault1 = new SecretVault(dir);
    vault1.setMany({ GEMINI_API_KEY: "AIzaSyVaultTestKey123456" });
    const vaultFile = path.join(dir, "secrets.enc.json");
    assert.equal(fs.existsSync(vaultFile), true);
    fs.unlinkSync(vaultFile);

    const vault2 = new SecretVault(dir);
    const loaded = vault2.getAll();
    assert.equal(loaded.GEMINI_API_KEY, "AIzaSyVaultTestKey123456");
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    if (prevSymbols !== undefined) process.env.CTB_SYMBOLS = prevSymbols;
    else delete process.env.CTB_SYMBOLS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Engine.executeSignal serializes concurrent entries and prevents false orphan halts during provisional opening", async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const s = new Settings();
    s.venue = "binance";
    s.symbols = ["BTCUSDT", "ETHUSDT"];
    s.entry_mode = "taker";
    s.max_positions = 1;
    s.max_same_side = 2;
    s.risk_per_trade_pct = 0.5;
    s.max_open_risk_pct = 5;
    s.max_notional_usdt = 2000;
    s.max_leverage = 5;
    s.trading_enabled = true;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};
    let livePositions: any[] = [];
    let placeCalls = 0;
    let releaseFirstOrder!: () => void;
    const firstOrderStarted = new Promise<void>((resolve) => {
      const origCheck = resolve;
      let resolved = false;
      eng.privateClient = {
        getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
        getPositions: async () => [...livePositions],
        getOpenOrders: async () => [],
        getClosedPnl: async () => [],
        setLeverage: async () => {},
        placeOrder: async (ord: any) => {
          placeCalls++;
          if (placeCalls === 1) {
            if (!resolved) {
              resolved = true;
              origCheck();
            }
            // Simulate exchange position appearing mid-flight while placeOrder is still awaiting response
            livePositions = [{ symbol: ord.symbol, side: "long", size: Number(ord.qty), entry_price: 50000, mark_price: 50000, unrealised_pnl: 0 }];
            await new Promise<void>((r) => {
              releaseFirstOrder = r;
            });
          }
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
      } as any;
    });

    const mkDec = (id: number, symbol: string, price: number) => ({
      id,
      run_id: 1,
      ts: Date.now() / 1000,
      symbol,
      decision_tf: "5",
      model_provider: "gemini",
      action: "long" as const,
      price,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 15,
      latency_ms: 50,
      error_kind: null,
      error_msg: null,
      issues_json: [],
      parsed_json: null,
      decision_json: { ev_long_r: 0.25 },
      state_json: null,
      label_json: null,
      attempts: 1,
      probe: null,
      probe_of: null,
      qset_version: "perp-v2",
    });

    const p1 = (eng as any).executeSignal(mkDec(1, "BTCUSDT", 50000));
    const p2 = (eng as any).executeSignal(mkDec(2, "ETHUSDT", 3000));
    await firstOrderStarted;

    // While first order is in-flight, provisional "opening" trade prevents reconcileWithExchange from halting as orphan
    assert.equal(eng.trades.some((t) => t.symbol === "BTCUSDT" && t.status === "opening"), true);
    const rec = await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 0 },
      livePositions,
      [],
      []
    );
    assert.equal(eng.haltedReason, null);
    assert.equal(rec.discrepancies.some((d) => d.includes("Orphaned")), false);

    releaseFirstOrder();
    await Promise.all([p1, p2]);

    // Second concurrent entry saw max_positions=1 after serialized mutex wait and did NOT place a second order
    assert.equal(placeCalls, 1);
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
