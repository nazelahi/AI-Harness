import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  backupDatabase,
  checkDatabaseIntegrity,
  closeDb,
  getDbHealth,
  getDbPath,
  initDb,
  readKvFromDb,
  syncSnapshotToDb,
  writeKvToDb,
} from "../server/db.ts";
import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { StatePersistence, migratePersistedState, type PersistedEngineState } from "../server/persistence.ts";
import { SecretVault } from "../server/secrets.ts";

const require = createRequire(import.meta.url);

function tmpDir(prefix: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function useDir(dir: string) {
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
}

function minimalState(overrides: Partial<PersistedEngineState> = {}): PersistedEngineState {
  return {
    version: 1,
    saved_at: Date.now() / 1000,
    next_id: { run: 2, dec: 2, trade: 2, event: 2, reading: 2 },
    current_run_id: 1,
    runs: [{ id: 1, name: "r", started_ts: 1, ended_ts: null }],
    decisions: [],
    trades: [],
    events: [{ id: 7, ts: 1, level: "info", msg: "hello", payload: {} }],
    news_forecasts: [],
    readings: [],
    calibrator: { weights: {}, fitted_at: null, overrides: {}, report: {} },
    ...overrides,
  } as PersistedEngineState;
}

test("Phase 5 [schema]: initDb creates WAL schema, migrations ledger, indexes; reopen is idempotent", () => {
  const dir = tmpDir("calibrain-p5-schema-");
  try {
    useDir(dir);
    const conn = initDb();
    assert.ok(conn, "initDb should succeed on a fresh dir");
    const tables = new Set(
      (conn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name)
    );
    for (const t of ["kv_state", "trades", "events", "schema_migrations"]) assert.ok(tables.has(t), `missing table ${t}`);
    const indexes = new Set(
      (conn.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as any[]).map((r) => r.name)
    );
    assert.ok(indexes.has("idx_trades_symbol_status"));
    assert.ok(indexes.has("idx_events_ts"));
    const uv = (conn.prepare("PRAGMA user_version").get() as any).user_version;
    assert.equal(uv, 7);
    for (const t of ["risk_incidents", "execution_audit", "strategy_registry", "strategy_health_events", "neural_core_events", "consensus_records", "provider_health_latest", "provider_health_history", "signals", "signal_outcomes"]) assert.ok(tables.has(t), `missing migrated table ${t}`);
    assert.ok(indexes.has("idx_neural_events_symbol_ts"));
    assert.ok(indexes.has("idx_consensus_symbol_ts"));
    assert.ok(indexes.has("idx_prov_health_hist_provider_ts"));
    assert.ok(indexes.has("idx_prov_health_hist_ts"));
    assert.ok(indexes.has("idx_signals_symbol_ts"));
    assert.ok(indexes.has("idx_signals_lifecycle_ts"));
    assert.ok(indexes.has("idx_signals_strategy_ts"));
    assert.ok(indexes.has("idx_signal_outcomes_signal"));
    assert.ok(indexes.has("idx_signal_outcomes_ts"));
    const journal = (conn.prepare("PRAGMA journal_mode").get() as any).journal_mode;
    assert.equal(String(journal).toLowerCase(), "wal");

    // Reopen: migration ledger prevents re-application; data persists
    writeKvToDb("probe", "42");
    closeDb();
    const conn2 = initDb();
    assert.ok(conn2);
    assert.equal(readKvFromDb("probe"), "42");
    assert.equal(getDbHealth().available, true);
    assert.equal(checkDatabaseIntegrity(), "ok");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [migration]: running migrations on a copy of an existing database preserves all data", () => {
  const src = tmpDir("calibrain-p5-src-");
  const dst = tmpDir("calibrain-p5-dst-");
  try {
    useDir(src);
    initDb();
    writeKvToDb("settings_env", JSON.stringify({ SYMBOLS: "BTCUSDT" }));
    writeKvToDb("secrets_vault", JSON.stringify({ version: 1, entries: { k: { iv: "a", tag: "b", data: "c" } } }));
    syncSnapshotToDb(
      minimalState({
        trades: [
          { id: 11, symbol: "BTCUSDT", side: "long", status: "closed", pnl_usdt: 12.5, opened_ts: 100, closed_ts: 200 },
          { id: 12, symbol: "ETHUSDT", side: "short", status: "open", opened_ts: 150 },
        ],
      })
    );
    closeDb();

    // Simulate an older install: drop migration ledger & reset user_version, keep data
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (p: string) => any };
    const legacy = new DatabaseSync(getDbPath());
    legacy.exec("DROP TABLE IF EXISTS schema_migrations; PRAGMA user_version = 0;");
    legacy.close();

    // Copy the "existing" database directory and open it elsewhere
    fs.cpSync(src, dst, { recursive: true });
    useDir(dst);
    const conn = initDb();
    assert.ok(conn, "migration must not fail on a pre-migration database");
    assert.equal(readKvFromDb("settings_env"), JSON.stringify({ SYMBOLS: "BTCUSDT" }));
    assert.ok(readKvFromDb("secrets_vault")?.includes("entries"), "encrypted vault kv must survive migration");
    const tradeRows = conn.prepare("SELECT id, status FROM trades ORDER BY id").all() as any[];
    assert.deepEqual(tradeRows.map((r) => [r.id, r.status]), [
      [11, "closed"],
      [12, "open"],
    ]);
    const evRows = conn.prepare("SELECT id FROM events").all() as any[];
    assert.equal(evRows.length, 1);
    assert.equal((conn.prepare("PRAGMA user_version").get() as any).user_version, 7);
    assert.equal(checkDatabaseIntegrity(), "ok");
  } finally {
    closeDb();
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dst, { recursive: true, force: true });
  }
});

test("Phase 5 [retention]: non-terminal trades are never trimmed; terminal trades capped at 50k", () => {
  const dir = tmpDir("calibrain-p5-ret-");
  try {
    useDir(dir);
    const conn = initDb()!;
    // Seed: one unresolved 'opening' trade + 50,005 terminal trades
    conn.exec("BEGIN");
    conn
      .prepare("INSERT INTO trades (id, symbol, side, status, payload) VALUES (?, ?, ?, ?, ?)")
      .run(1, "BTCUSDT", "long", "opening", "{}");
    const ins = conn.prepare("INSERT INTO trades (id, symbol, side, status, payload) VALUES (?, ?, ?, ?, ?)");
    for (let i = 0; i < 50_005; i++) ins.run(100 + i, "BTCUSDT", "long", "closed", "{}");
    conn.exec("COMMIT");

    syncSnapshotToDb(minimalState());
    const opening = conn.prepare("SELECT id, status FROM trades WHERE id = 1").get() as any;
    assert.ok(opening, "unresolved opening trade must never be trimmed from persistent history");
    const terminalCount = (conn.prepare("SELECT COUNT(*) c FROM trades WHERE status = 'closed'").get() as any).c;
    assert.equal(terminalCount, 50_000);
    const minTerminal = (conn.prepare("SELECT MIN(id) m FROM trades WHERE status = 'closed'").get() as any).m;
    assert.equal(minTerminal, 105, "oldest terminal trades trimmed first");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [corruption]: corrupt database is detected, never silently trusted, and recovers after removal", () => {
  const dir = tmpDir("calibrain-p5-corrupt-");
  try {
    useDir(dir);
    initDb();
    writeKvToDb("k", "v");
    closeDb();

    fs.writeFileSync(getDbPath(), "this is not a sqlite database".repeat(100));
    // Remove WAL sidecars so the corrupt primary is what gets opened
    for (const suffix of ["-wal", "-shm"]) {
      try {
        fs.unlinkSync(`${getDbPath()}${suffix}`);
      } catch {}
    }
    const health = getDbHealth();
    assert.equal(health.available, false, "corrupt DB must not report available");
    assert.ok(health.error, "corruption reason must be surfaced");
    assert.notEqual(checkDatabaseIntegrity(), "ok");
    // Reads degrade gracefully (return null), writes are no-ops — never throw into callers
    assert.equal(readKvFromDb("k"), null);
    writeKvToDb("k2", "v2"); // must not throw

    // Remove corrupt file -> fresh init works again
    fs.unlinkSync(getDbPath());
    assert.equal(getDbHealth().available, true);
    assert.equal(checkDatabaseIntegrity(), "ok");
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [backup]: VACUUM INTO backup is a valid standalone database containing committed data", () => {
  const dir = tmpDir("calibrain-p5-backup-");
  const dest = path.join(dir, "backups", "calibrain-backup.db");
  try {
    useDir(dir);
    initDb();
    syncSnapshotToDb(
      minimalState({
        trades: [{ id: 5, symbol: "BTCUSDT", side: "long", status: "closed", pnl_usdt: 3.2, opened_ts: 1, closed_ts: 2 }],
      })
    );
    writeKvToDb("probe_key", "snap-marker");
    const out = backupDatabase(dest);
    assert.equal(out, dest);
    assert.ok(fs.existsSync(dest) && fs.statSync(dest).size > 0);

    // Open the backup independently and verify contents + integrity
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (p: string) => any };
    const b = new DatabaseSync(dest);
    const integ = b.prepare("PRAGMA integrity_check").all() as any[];
    assert.equal(integ[0].integrity_check, "ok");
    const kv = b.prepare("SELECT value FROM kv_state WHERE key='probe_key'").get() as any;
    assert.equal(kv?.value, "snap-marker");
    const snap = b.prepare("SELECT value FROM kv_state WHERE key='engine_state'").get() as any;
    assert.ok(snap?.value?.includes('"version":1'));
    const trades = b.prepare("SELECT COUNT(*) c FROM trades").get() as any;
    assert.equal(trades.c, 1);
    b.close();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [state migration]: migratePersistedState accepts v1, normalizes optionals, rejects newer/invalid", () => {
  const good = minimalState();
  assert.ok(migratePersistedState(good));
  const older = { ...good } as any;
  delete older.emergency_failures;
  delete older.diagnostics;
  delete older.risk_state;
  const migrated = migratePersistedState(older)!;
  assert.deepEqual(migrated.emergency_failures, []);
  assert.deepEqual(migrated.diagnostics, []);
  assert.equal(migratePersistedState({ ...good, version: 2 }), null, "newer state must not be silently downgraded");
  assert.equal(migratePersistedState({ ...good, version: 0 }), null);
  assert.equal(migratePersistedState(null), null);
  assert.equal(migratePersistedState("junk"), null);
});

test("Phase 5 [persistence]: atomic save -> load roundtrip, .bak recovery, backupCopy, tmp-file tolerance", () => {
  const dir = tmpDir("calibrain-p5-persist-");
  try {
    const p = new StatePersistence(dir);
    const snap = minimalState({ diagnostics: [{ id: 3, ts: 5, category: "persistence", severity: "warn", symbol: null, message: "m" }] });
    p.bind(() => snap);
    assert.equal(p.flushNow(), true);
    const loaded = p.load();
    assert.ok(loaded);
    assert.equal(loaded!.diagnostics!.length, 1);

    // backupCopy produces a loadable forensic copy
    const bak = p.backupCopy();
    assert.ok(bak && fs.existsSync(bak));

    // Stray tmp file from an interrupted write must not affect load
    fs.writeFileSync(`${p.filePath}.tmp.99999`, "{partial json");
    assert.ok(p.load());

    // Corrupt primary -> recovers from .bak
    fs.writeFileSync(p.filePath, "{corrupted");
    const recovered = p.load();
    assert.ok(recovered, "must recover from .bak");
    assert.equal(p.diagnostics.recovered_from_backup, true);
    assert.ok(p.diagnostics.corrupt_backup_path, "corrupt primary preserved for forensics");
    assert.ok(fs.existsSync(p.diagnostics.corrupt_backup_path!));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [restart recovery]: crash with open trade -> restart gates automation until exchange reconciliation", () => {
  const dir = tmpDir("calibrain-p5-restart-");
  try {
    useDir(dir);
    const s = new Settings();
    s.venue = "binance-testnet";
    s.trading_enabled = true;
    const eng1 = new Engine(s, { persistenceDir: dir });
    eng1.trades.push({
      id: 42, run_id: 1, decision_id: null, symbol: "BTCUSDT", side: "long", mode: "strict",
      status: "open", entry_mode: "taker", opened_ts: Date.now() / 1000 - 30, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      qty: 0.1, notional: 5000, risk_usd: 100, ev_r: 0.2,
      sl_price: 49000, tp_price: 52000, exchange_sl_price: 49000, horizon_ts: null, horizon_min: 60,
      fees: 5, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null,
      entry_wait_ms: 0, entry_latency_ms: 10, order_id: "ord-1", be_moved: false,
    } as any);
    eng1.recordDiagnostic("reconciliation", "warn", "protective orders placed");
    eng1.stop(); // flushes snapshot synchronously

    const eng2 = new Engine(s, { persistenceDir: dir });
    try {
      assert.equal(eng2.trades.length, 1, "confirmed trade must survive restart");
      assert.equal(eng2.trades[0].id, 42);
      assert.equal(eng2.trades[0].reconciled, false, "restored trade must not be trusted until reconciled");
      assert.equal(eng2.reconciliationPending, true);
      assert.equal(eng2.s.trading_enabled, false, "automation must stay gated until exchange verification");
      assert.ok(eng2.haltedReason, "halt reason must explain the gate");
      // Diagnostics (reconciliation/risk events) survive restart too
      assert.ok(eng2.diagnostics.some((d) => d.message.includes("protective orders")));
      // SQLite mirror contains the same trade
      const row = initDb()!.prepare("SELECT payload FROM trades WHERE id = 42").get() as any;
      assert.ok(row?.payload?.includes("ord-1"), "execution must be mirrored in SQLite");
    } finally {
      eng2.stop();
    }
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 5 [secrets]: encrypted credentials survive DB migration on a copied data directory", () => {
  const src = tmpDir("calibrain-p5-sec-src-");
  const dst = tmpDir("calibrain-p5-sec-dst-");
  try {
    useDir(src);
    initDb();
    const vault = new SecretVault(src);
    vault.setMany({ BINANCE_API_KEY: "key-abc-123", BINANCE_API_SECRET: "secret-xyz-789" });
    closeDb();

    fs.cpSync(src, dst, { recursive: true });
    useDir(dst);
    initDb();
    const vault2 = new SecretVault(dst);
    const all = vault2.getAll();
    assert.equal(all.BINANCE_API_KEY, "key-abc-123");
    assert.equal(all.BINANCE_API_SECRET, "secret-xyz-789");
    // vault is also readable through the DB kv mirror after migration
    assert.ok(readKvFromDb("secrets_vault")?.includes("entries"));
  } finally {
    closeDb();
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dst, { recursive: true, force: true });
  }
});
