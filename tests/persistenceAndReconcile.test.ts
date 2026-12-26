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
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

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

test("stale reconciliation halt clears only after a complete clean exchange reconciliation", async () => {
  const dir = makeTempDir();
  try {
    const s = new Settings();
    s.trading_enabled = false;
    const eng = new Engine(s, { persistenceDir: dir });
    (eng as any).haltedReason = "Reconciliation mismatch: HYPEUSDT missing protection repair failed: Binance Error -4120";
    eng.riskState.halt_origin = "reconciliation";

    // Incomplete open-order snapshot must NOT clear the halt.
    await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 0 },
      [],
      [],
      [],
      { exchangeSnapshotComplete: false }
    );
    assert.ok(eng.haltedReason?.includes("Reconciliation mismatch"));

    // A complete snapshot with a remaining discrepancy must NOT clear it either.
    await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 0 },
      [{ symbol: "HYPEUSDT", side: "long", size: 1, entry_price: 30, mark_price: 30, unrealised_pnl: 0, stop_loss: null, take_profit: null }],
      [],
      [],
      { exchangeSnapshotComplete: true }
    );
    assert.ok(eng.haltedReason?.includes("Orphaned exchange position"));

    // A complete clean snapshot clears the stale reconciliation halt but keeps trading paused.
    (eng as any).haltedReason = "Reconciliation mismatch: HYPEUSDT missing protection repair failed: Binance Error -4120";
    eng.riskState.halt_origin = "reconciliation";
    s.trading_enabled = false;
    const res = await eng.reconcileWithExchange(
      { total: 1000, available: 900, equity: 1000, unrealized_pnl: 0 },
      [],
      [],
      [],
      { exchangeSnapshotComplete: true }
    );
    assert.equal(res.discrepancies.length, 0);
    assert.equal(eng.haltedReason, null);
    assert.equal(eng.riskState.halt_origin, null);
    assert.equal(s.trading_enabled, false);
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
    s.gemini_only_mode = false;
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
      const wave = Math.sin(i * 0.9) * (i < 160 ? 60 : 18);
      const p = 60_000 + i * 22 + wave;
      st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 25, l: p - 25, c: p, v: 100, turnover: p * 100, closed: true });
    }
    st.ticker = { lastPrice: 63980 };
    // Stale ticker > 45s old
    st.ticker_ts = Date.now() / 1000 - 120;

    let modelCalls = 0;
    s.consensus_mode = "CONSENSUS_DISABLED";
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
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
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
        getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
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

    const mkDec = (id: number, symbol: string, price: number) =>
      withApprovedTestSignalContract(eng, {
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
        decision_json: {
          ev_long_r: 0.25,
          strategy_id: "trend-momentum-v1",
          strategy_version: "1.0.0",
          strategy_config_version: "1.0.0",
          strategy_directional_preference: "LONG",
          strategy_selection_status: "SELECTED",
          strategy_risk_scale: 1,
        },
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

function makeTestDecision(id: number, symbol: string, action: "long" | "short", price: number, eng?: Engine) {
  const dec = {
    id,
    run_id: 1,
    ts: Date.now() / 1000,
    symbol,
    decision_tf: "5",
    model_provider: "gemini",
    action,
    price,
    sl_bp: 50,
    tp_bp: 100,
    horizon_min: 15,
    latency_ms: 40,
    error_kind: null,
    error_msg: null,
    issues_json: [],
    parsed_json: null,
    decision_json: { ev_long_r: action === "long" ? 0.3 : -0.2, ev_short_r: action === "short" ? 0.3 : -0.2 },
    state_json: null,
    label_json: null,
    attempts: 1,
    probe: null,
    probe_of: null,
    qset_version: "perp-v2",
  };
  return eng ? withApprovedTestSignalContract(eng, dec) : dec;
}

test("Phase 1: Hedge Mode simultaneous LONG/SHORT, LONG-only & SHORT-only closures, partial closure guard, and full verified closure", async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const s = new Settings();
    s.venue = "binance-testnet";
    s.symbols = ["BTCUSDT"];
    s.entry_mode = "taker";
    s.max_positions = 4;
    s.max_same_side = 2;
    s.risk_per_trade_pct = 0.5;
    s.max_open_risk_pct = 5;
    s.max_notional_usdt = 5000;
    s.max_leverage = 5;
    s.trading_enabled = true;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};
    const st = eng.store.get("BTCUSDT");
    st.ticker = { lastPrice: 50000 };
    st.ticker_ts = Date.now() / 1000;

    // Stateful mocked Hedge Mode exchange
    let orderSeq = 100;
    const exchangePositions: any[] = [];
    const closedRows: any[] = [];
    let forcePartialOnShort = false;
    let tamperVerification = false;

    eng.privateClient = {
      getDualSidePosition: async () => true,
      getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => exchangePositions.map((p) => ({ ...p })),
      getOpenOrders: async () => [],
      getClosedPnl: async () => [...closedRows],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      setLeverage: async () => {},
      cancelAll: async () => ({ cancelledSymbols: [] }),
      placeOrder: async (ord: any) => {
        const oid = String(++orderSeq);
        const posSide = ord.positionSide || (ord.side === "Buy" ? "LONG" : "SHORT");
        const side = posSide === "LONG" ? "long" : "short";
        const px = ord.refPrice || 50000;
        const qty = Number(ord.qty);
        exchangePositions.push({
          symbol: ord.symbol,
          side,
          positionSide: posSide,
          size: qty,
          entry_price: px,
          mark_price: px,
          unrealised_pnl: 0,
          stop_loss: null,
          take_profit: null,
        });
        return {
          order_id: oid,
          client_order_id: ord.clientOrderId,
          symbol: ord.symbol,
          side: ord.side,
          positionSide: posSide,
          order_type: "Market",
          qty,
          executed_qty: qty,
          avg_price: px,
          status: "Filled",
        };
      },
      placeProtectiveOrders: async ({ symbol, positionSide, stopLoss, takeProfit }: any) => {
        const p = exchangePositions.find((x) => x.symbol === symbol && x.positionSide === positionSide);
        if (p) {
          p.stop_loss = stopLoss;
          p.take_profit = takeProfit;
        }
        return {
          slOrder: { order_id: `sl_${positionSide}` },
          tpOrder: { order_id: `tp_${positionSide}` },
          verified: true,
        };
      },
      closePositionMarket: async (symbol: string, _filters: any, _cid: string, opts: any = {}) => {
        const idx = exchangePositions.findIndex(
          (p) =>
            p.symbol === symbol &&
            (!opts.preferredSide || p.side === opts.preferredSide) &&
            (!opts.positionSide || opts.positionSide === "BOTH" || p.positionSide === opts.positionSide)
        );
        if (idx < 0) return { closed: false, remainingSize: 0, order: null, prevPosition: null };
        const prev = { ...exchangePositions[idx] };
        if (prev.positionSide === "SHORT" && forcePartialOnShort) {
          const rem = Number((prev.size / 2).toFixed(4));
          exchangePositions[idx].size = rem;
          return {
            closed: false,
            remainingSize: rem,
            order: { order_id: `cls_part_${prev.positionSide}`, avg_price: 50010, executed_qty: prev.size - rem, status: "PartiallyFilled" },
            prevPosition: prev,
          };
        }
        if (prev.positionSide === "SHORT" && tamperVerification) {
          // Simulates exchange claiming closed in order response while getPositions(false) still reports remaining size!
          const rem = Number((prev.size / 4).toFixed(4));
          exchangePositions[idx].size = rem;
          return {
            closed: true,
            remainingSize: 0,
            order: { order_id: `cls_tamper`, avg_price: 50000, executed_qty: prev.size - rem, status: "Filled" },
            prevPosition: prev,
          };
        }
        exchangePositions.splice(idx, 1);
        closedRows.unshift({
          symbol,
          order_id: `cls_${prev.positionSide}`,
          positionSide: prev.positionSide,
          exit_price: 50100,
          exec_qty: prev.size,
          closed_pnl: 12,
          open_fee: 0,
          close_fee: 0.4,
          fill_count: 1,
          updated_ms: Date.now(),
        });
        return {
          closed: true,
          remainingSize: 0,
          order: { order_id: `cls_${prev.positionSide}`, avg_price: 50100, executed_qty: prev.size, status: "Filled" },
          prevPosition: prev,
        };
      },
    } as any;

    // 1. Open simultaneous LONG and SHORT on BTCUSDT
    await (eng as any).executeSignal(makeTestDecision(1, "BTCUSDT", "long", 50000, eng));
    await (eng as any).executeSignal(makeTestDecision(2, "BTCUSDT", "short", 50000, eng));

    const openTrades = eng.trades.filter((t) => t.status === "open");
    assert.equal(openTrades.length, 2, "must allow simultaneous LONG and SHORT in Hedge Mode");
    const longTr = openTrades.find((t) => t.side === "long")!;
    const shortTr = openTrades.find((t) => t.side === "short")!;
    assert.equal(longTr.position_side, "LONG");
    assert.equal(shortTr.position_side, "SHORT");
    assert.equal(eng.accountState?.positions.length, 2);

    // 2. LONG-only closure leaves SHORT open locally and on exchange
    const longClosed = await eng.closePosition("BTCUSDT", "manual", { side: "long", positionSide: "LONG" });
    assert.equal(longClosed, true);
    assert.equal(longTr.status, "closed");
    assert.equal(shortTr.status, "open", "SHORT local trade MUST stay open when closing LONG");
    assert.equal(exchangePositions.length, 1);
    assert.equal(exchangePositions[0].positionSide, "SHORT");

    // 3. Partial closure on SHORT refuses to mark local trade closed & updates remaining qty
    forcePartialOnShort = true;
    const shortPart = await eng.closePosition("BTCUSDT", "manual", { side: "short", positionSide: "SHORT" });
    assert.equal(shortPart, false);
    assert.equal(shortTr.status, "open", "partial close must NOT mark trade closed");
    assert.equal(shortTr.qty, exchangePositions[0].size);
    assert.ok(shortTr.close_error?.includes("incomplete"));

    // 4. Independent getPositions check catches discrepancy even if closePositionMarket reported closed=true
    forcePartialOnShort = false;
    tamperVerification = true;
    const shortTamper = await eng.closePosition("BTCUSDT", "manual", { side: "short", positionSide: "SHORT" });
    assert.equal(shortTamper, false);
    assert.equal(shortTr.status, "open", "must NEVER mark trade closed while getPositions reports exposure");
    assert.equal(shortTr.qty, exchangePositions[0].size);

    // 5. Verified full SHORT closure succeeds and clears close_error
    tamperVerification = false;
    const shortFull = await eng.closePosition("BTCUSDT", "manual", { side: "short", positionSide: "SHORT" });
    assert.equal(shortFull, true);
    assert.equal(shortTr.status, "closed");
    assert.equal(shortTr.close_error, null);
    assert.equal(exchangePositions.length, 0);
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 1: Uncertain order submission preserves provisional trade, halts, and recovers reliably on restart", async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const s = new Settings();
    s.venue = "binance-testnet";
    s.symbols = ["BTCUSDT"];
    s.entry_mode = "taker";
    s.trading_enabled = true;
    s.max_positions = 2;

    const eng1 = new Engine(s, { persistenceDir: dir });
    (eng1.feed as any).pollVenueTicker = async () => {};
    eng1.store.get("BTCUSDT").ticker = { lastPrice: 50000 };
    eng1.store.get("BTCUSDT").ticker_ts = Date.now() / 1000;

    let placeAttempts = 0;
    eng1.privateClient = {
      getDualSidePosition: async () => false,
      getWalletBalance: async () => ({ total: 2000, available: 1800, equity: 2000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      setLeverage: async () => {},
      placeOrder: async () => {
        placeAttempts++;
        const err: any = new Error("Binance Error -1007: Timeout and order lookup failed");
        err.uncertain = true;
        err.retryable = false;
        err.code = -1007;
        throw err;
      },
    } as any;

    await (eng1 as any).executeSignal(makeTestDecision(1, "BTCUSDT", "long", 50000, eng1));
    assert.equal(placeAttempts, 1, "uncertain order must NOT be retried blindly");
    assert.equal(eng1.s.trading_enabled, false);
    assert.ok(eng1.haltedReason?.includes("Uncertain order submission"));
    const uncertainTr = eng1.trades.find((t) => t.symbol === "BTCUSDT")!;
    assert.ok(uncertainTr, "provisional trade must be preserved, NOT deleted");
    assert.equal(uncertainTr.status, "opening");
    assert.equal(uncertainTr.order_state, "uncertain");
    assert.ok(uncertainTr.client_order_id);

    // Flush & reboot a fresh Engine (simulates crash recovery from harness-state.json)
    eng1.persistence.flushNow();

    const eng2 = new Engine(new Settings(), { persistenceDir: dir });
    assert.equal(eng2.reconciliationPending, true);
    let lookupAvailable = false;
    let protectedSide: any = null;
    eng2.privateClient = {
      getOrder: async (_sym: string, q: any) => {
        if (!lookupAvailable) throw new Error("Exchange order lookup 503");
        return {
          order_id: "rec_777",
          client_order_id: q.clientOrderId,
          symbol: "BTCUSDT",
          side: "Buy",
          order_type: "Market",
          qty: uncertainTr.requested_qty,
          executed_qty: uncertainTr.requested_qty,
          avg_price: 50050,
          status: "Filled",
        };
      },
      placeProtectiveOrders: async ({ positionSide }: any) => {
        protectedSide = positionSide;
        return { slOrder: { order_id: "sl_rec" }, tpOrder: { order_id: "tp_rec" }, verified: true };
      },
    } as any;

    // 1. Lookup unavailable -> MUST NOT mark unfilled; stays uncertain & halted
    const rFail = await eng2.reconcileWithExchange(
      { total: 2000, available: 1800, equity: 2000, unrealized_pnl: 0 },
      [],
      [],
      []
    );
    const t2 = eng2.trades.find((t) => t.id === uncertainTr.id)!;
    assert.equal(t2.status, "opening", "unavailable lookup MUST NOT mark uncertain order unfilled");
    assert.equal(t2.order_state, "uncertain");
    assert.equal(eng2.reconciliationPending, true);
    assert.ok(rFail.discrepancies.some((d) => d.includes("lookup failed")));

    // 2. Subsequent lookup succeeds with exchange Filled + position -> restores open trade cleanly & places protection
    lookupAvailable = true;
    await eng2.reconcileWithExchange(
      { total: 2000, available: 1800, equity: 2000, unrealized_pnl: 0 },
      [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: uncertainTr.requested_qty, entry_price: 50050, mark_price: 50050, unrealised_pnl: 0, stop_loss: null, take_profit: null }],
      [],
      []
    );
    assert.equal(t2.status, "open");
    assert.equal(t2.order_id, "rec_777");
    assert.equal(t2.entry_price, 50050);
    assert.equal(t2.position_side, "BOTH");
    assert.ok(protectedSide === "long" || protectedSide === "BOTH");
    assert.equal(eng2.reconciliationPending, false);
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 1: Partial fill + duplicate execution frame + cancellation locks filled qty and ensures protection", async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const s = new Settings();
    s.symbols = ["BTCUSDT"];
    const eng = new Engine(s, { persistenceDir: dir });
    let protCalls = 0;
    let lastProtQty: number | null = null;
    eng.privateClient = {
      getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.06, entry_price: 50020, mark_price: 50050, unrealised_pnl: 1.8, stop_loss: null, take_profit: null }],
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 1.8, currency: "USDT" }),
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      placeProtectiveOrders: async ({ symbol }: any) => {
        protCalls++;
        const tr = eng.trades.find((t) => t.symbol === symbol && t.status === "open");
        lastProtQty = tr?.qty ?? null;
        return { slOrder: { order_id: "sl_pf" }, tpOrder: { order_id: "tp_pf" }, verified: true };
      },
    } as any;

    const tr: any = {
      id: 10,
      run_id: 1,
      decision_id: 1,
      symbol: "BTCUSDT",
      side: "long",
      position_side: "BOTH",
      mode: "strict",
      status: "opening",
      order_state: "new",
      entry_mode: "maker_then_taker",
      opened_ts: Date.now() / 1000,
      closed_ts: null,
      ref_price: 50000,
      decision_price: 50000,
      entry_price: 50000,
      exit_price: null,
      requested_qty: 0.1,
      qty: 0,
      notional: 0,
      risk_usd: 25,
      ev_r: 0.2,
      sl_price: 49750,
      tp_price: 50500,
      exchange_sl_price: null,
      horizon_min: 15,
      horizon_ts: Date.now() / 1000 + 900,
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
      entry_latency_ms: 50,
      order_id: "mk_100",
      client_order_id: "cb_mk_100",
      sl_order_id: null,
      tp_order_id: null,
      reconciled: false,
      protection_verified: false,
    };
    eng.trades.push(tr);

    // 1. Two WS partial fills + duplicate of first fill tradeId
    eng.handlePrivateExecution([
      { symbol: "BTCUSDT", orderId: "mk_100", clientOrderId: "cb_mk_100", tradeId: "tid_1", side: "Buy", positionSide: "BOTH", status: "PartiallyFilled", lastQty: 0.04, lastPrice: 50000, execQty: 0.04, execPrice: 50000, execFee: 0.4 },
      { symbol: "BTCUSDT", orderId: "mk_100", clientOrderId: "cb_mk_100", tradeId: "tid_1", side: "Buy", positionSide: "BOTH", status: "PartiallyFilled", lastQty: 0.04, lastPrice: 50000, execQty: 0.04, execPrice: 50000, execFee: 0.4 },
      { symbol: "BTCUSDT", orderId: "mk_100", clientOrderId: "cb_mk_100", tradeId: "tid_2", side: "Buy", positionSide: "BOTH", status: "PartiallyFilled", lastQty: 0.02, lastPrice: 50060, execQty: 0.06, execPrice: 50020, execFee: 0.2 },
    ]);

    assert.equal(tr.status, "open");
    assert.equal(tr.order_state, "partially_filled");
    assert.equal(tr.qty, 0.06);
    assert.equal(tr.entry_price, 50020);
    assert.equal(tr.fees, 0.6, "duplicate tradeId tid_1 MUST NOT double-count entry fee");

    // 2. Remainder of resting order is Cancelled on WS -> transitions order_state to cancelled, preserves filled qty, triggers protection
    eng.handlePrivateOrder([
      { symbol: "BTCUSDT", orderId: "mk_100", clientOrderId: "cb_mk_100", positionSide: "BOTH", orderStatus: "Cancelled", cumExecQty: 0.06, avgPrice: 50020 },
    ]);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(tr.status, "open");
    assert.equal(tr.order_state, "cancelled");
    assert.equal(tr.qty, 0.06);
    assert.equal(protCalls >= 1, true);
    assert.equal(lastProtQty, 0.06);
    assert.equal(tr.protection_verified, true);
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 1: Protective failure triggers side-targeted emergency close; failed emergency close halts & surfaces visibly; killAll verifies exposure", async () => {
  const dir = makeTempDir();
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const s = new Settings();
    s.venue = "binance-testnet";
    s.symbols = ["BTCUSDT", "ETHUSDT"];
    s.entry_mode = "taker";
    s.max_positions = 4;
    s.trading_enabled = true;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};
    eng.store.get("BTCUSDT").ticker = { lastPrice: 50000 };
    eng.store.get("BTCUSDT").ticker_ts = Date.now() / 1000;
    eng.store.get("ETHUSDT").ticker = { lastPrice: 3000 };
    eng.store.get("ETHUSDT").ticker_ts = Date.now() / 1000;

    // Pre-existing SHORT position on BTCUSDT in Hedge Mode that MUST NOT be disturbed
    const exchangePositions: any[] = [
      { symbol: "BTCUSDT", side: "short", positionSide: "SHORT", size: 0.05, entry_price: 50100, mark_price: 50000, unrealised_pnl: 5, stop_loss: 50500, take_profit: 49500 },
    ];
    eng.trades.push({
      id: 50,
      run_id: 1,
      decision_id: 50,
      symbol: "BTCUSDT",
      side: "short",
      position_side: "SHORT",
      mode: "strict",
      status: "open",
      order_state: "filled",
      entry_mode: "taker",
      opened_ts: Date.now() / 1000 - 60,
      closed_ts: null,
      ref_price: 50100,
      decision_price: 50100,
      entry_price: 50100,
      exit_price: null,
      requested_qty: 0.05,
      qty: 0.05,
      notional: 2505,
      risk_usd: 20,
      ev_r: 0.2,
      sl_price: 50500,
      tp_price: 49500,
      exchange_sl_price: 50500,
      horizon_min: 15,
      horizon_ts: Date.now() / 1000 + 840,
      fees: 1,
      pnl_usdt: null,
      realized_pnl: null,
      r_multiple: null,
      r_mult: null,
      close_reason: null,
      entry_slip_bp: 0,
      exit_slip_bp: null,
      exit_fills: null,
      entry_wait_ms: 0,
      entry_latency_ms: 50,
      order_id: "short_ok",
      client_order_id: "cb_short_ok",
      sl_order_id: "sl_short",
      tp_order_id: "tp_short",
      reconciled: true,
      protection_verified: true,
    });

    const targetedCloses: any[] = [];
    let allowEmergencyClose = true;
    let secondaryOrderCalled = false;

    eng.privateClient = {
      getDualSidePosition: async () => true,
      getWalletBalance: async () => ({ total: 5000, available: 4500, equity: 5000, unrealized_pnl: 5, currency: "USDT" }),
      getPositions: async () => exchangePositions.map((p) => ({ ...p })),
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      getIncomeHistory: async () => ({ rows: [], complete: true, truncated: false, warning: null }),
      setLeverage: async () => {},
      cancelAll: async () => ({ cancelledSymbols: ["BTCUSDT"] }),
      placeOrder: async (ord: any) => {
        if (ord.symbol === "ETHUSDT") secondaryOrderCalled = true;
        const qty = Number(ord.qty);
        exchangePositions.push({
          symbol: ord.symbol,
          side: "long",
          positionSide: "LONG",
          size: qty,
          entry_price: 50000,
          mark_price: 50000,
          unrealised_pnl: 0,
        });
        return {
          order_id: `long_unprot_${Date.now()}`,
          client_order_id: ord.clientOrderId,
          symbol: ord.symbol,
          side: ord.side,
          positionSide: "LONG",
          order_type: "Market",
          qty,
          executed_qty: qty,
          avg_price: 50000,
          status: "Filled",
        };
      },
      placeProtectiveOrders: async () => {
        throw new Error("STOP_MARKET rejected: price would trigger immediately");
      },
      closePositionMarket: async (symbol: string, _f: any, _cid: string, opts: any = {}) => {
        targetedCloses.push({ symbol, opts });
        const idx = exchangePositions.findIndex(
          (p) => p.symbol === symbol && (!opts.preferredSide || p.side === opts.preferredSide)
        );
        if (idx < 0) return { closed: false, remainingSize: 0, order: null, prevPosition: null };
        const prev = { ...exchangePositions[idx] };
        if (!allowEmergencyClose) {
          return { closed: false, remainingSize: prev.size, order: null, prevPosition: prev };
        }
        exchangePositions.splice(idx, 1);
        return { closed: true, remainingSize: 0, order: { order_id: "em_cls", avg_price: 49990, status: "Filled" }, prevPosition: prev };
      },
    } as any;

    // 1. Protective failure triggers targeted emergency close of BTCUSDT LONG ONLY (SHORT remains intact!)
    await (eng as any).executeSignal(makeTestDecision(101, "BTCUSDT", "long", 50000, eng));
    assert.equal(targetedCloses.length, 1);
    assert.equal(targetedCloses[0].opts.preferredSide, "long");
    assert.equal(targetedCloses[0].opts.positionSide, "LONG");
    assert.equal(exchangePositions.length, 1);
    assert.equal(exchangePositions[0].positionSide, "SHORT", "emergency close MUST NOT close unaffected SHORT leg");
    assert.equal(eng.trades.find((t) => t.id === 50)?.status, "open");

    // 2. When emergency close FAILS on unprotected LONG: failure is visible in state, trade stays open, and new entries are blocked
    allowEmergencyClose = false;
    eng.haltedReason = null;
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(makeTestDecision(102, "BTCUSDT", "long", 50000, eng));

    assert.ok(eng.emergencyFailures.some((f) => !f.resolved && f.symbol === "BTCUSDT" && f.side === "long"));
    assert.ok((eng.accountState?.emergency_failures?.length ?? 0) >= 1);
    assert.ok(eng.haltedReason, "new entries MUST be halted after failed emergency close");
    assert.equal(eng.s.trading_enabled, false);

    // Reconciliation must NOT clear halt while unresolved emergency failure remains
    await eng.reconcileWithExchange(
      { total: 5000, available: 4500, equity: 5000, unrealized_pnl: 0 },
      exchangePositions,
      [],
      []
    );
    assert.ok(eng.haltedReason);

    // New signal on ETHUSDT must be blocked while halted / emergency failure unresolved
    eng.s.trading_enabled = true;
    await (eng as any).executeSignal(makeTestDecision(103, "ETHUSDT", "long", 3000, eng));
    assert.equal(secondaryOrderCalled, false);

    // 3. Kill switch stops active maker timers and returns verified_flat=false when remaining positions cannot close
    const timerHandle = setTimeout(() => {}, 60_000);
    (eng as any).makerTimers.set(999, timerHandle);
    const killRes = await eng.killAll("test kill remaining");
    assert.equal((eng as any).makerTimers.size, 0, "kill switch must clear all maker timers immediately");
    assert.equal(eng.s.trading_enabled, false);
    assert.equal(killRes.killed, false);
    assert.equal(killRes.verified_flat, false);
    assert.equal(killRes.remaining_positions.length, exchangePositions.length);
    assert.ok(killRes.failures.length >= 1);
    assert.equal(eng.trades.find((t) => t.id === 50)?.status, "open", "remaining position trade must NOT be marked closed");
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

