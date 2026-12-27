import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { PersistedEngineState } from "./persistence.ts";
import type { NeuralCoreEvent, NeuralCoreStage, NeuralCoreStatus, NeuralCoreEventType } from "./neuralCore.ts";

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: any[]): any;
    get(...params: any[]): any;
    all(...params: any[]): any[];
  };
  close(): void;
}

let db: SqliteDb | null = null;
let dbLastError: string | null = null;
let dbPathResolved: string | null = null;
let signalWrites = 0;
let signalOutcomeWrites = 0;
let consensusWrites = 0;
let providerHealthWrites = 0;

export function resolveDataDir(): string {
  const envDir = process.env.CALIBRAIN_DATA_DIR?.trim();
  if (envDir) return envDir;
  const cwd = process.cwd();
  if (path.parse(cwd).root === cwd) return path.join(os.homedir(), ".ai-harness", "data");
  const legacyDir = path.join(cwd, "data");
  if (fs.existsSync(path.join(legacyDir, "calibrain.db"))) return legacyDir;
  return path.resolve(cwd, ".data");
}

export function getDataDir(): string {
  return resolveDataDir();
}

export function getDbPath(): string {
  return path.join(getDataDir(), "calibrain.db");
}

export function getDbHealth(): { available: boolean; path: string; error: string | null } {
  initDb();
  return { available: db !== null, path: dbPathResolved || getDbPath(), error: dbLastError };
}

interface Migration {
  version: number;
  statements: string[];
}

/**
 * Backward-compatible schema migrations. Each migration runs inside its own
 * transaction and is recorded in `schema_migrations`; `PRAGMA user_version`
 * only advances after every pending migration has committed, so an interrupted
 * migration simply re-runs on next open. All statements are idempotent DDL —
 * no existing row is ever modified or deleted.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_trades_symbol_status ON trades(symbol, status)`,
      `CREATE INDEX IF NOT EXISTS idx_trades_opened_at ON trades(opened_at)`,
      `CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts)`,
    ],
  },
  {
    version: 2,
    statements: [
      `CREATE TABLE IF NOT EXISTS risk_incidents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts REAL NOT NULL,
        symbol TEXT NOT NULL,
        trade_id INTEGER,
        kind TEXT NOT NULL,
        severity TEXT NOT NULL,
        authorized_risk_usd REAL,
        actual_risk_usd REAL,
        authorized_notional REAL,
        actual_notional REAL,
        action_taken TEXT,
        message TEXT NOT NULL,
        resolved INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_risk_incidents_ts ON risk_incidents(ts)`,
      `CREATE TABLE IF NOT EXISTS execution_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts REAL NOT NULL,
        symbol TEXT NOT NULL,
        trade_id INTEGER,
        client_order_id TEXT,
        requested_mode TEXT NOT NULL,
        actual_mode TEXT NOT NULL,
        fallback_occurred INTEGER NOT NULL DEFAULT 0,
        fallback_reason TEXT,
        bbo_age_s REAL,
        bbo_spread_bp REAL,
        authorized_risk_usd REAL,
        actual_risk_usd REAL,
        status TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_execution_audit_ts ON execution_audit(ts)`,
    ],
  },
  {
    version: 3,
    statements: [
      `CREATE TABLE IF NOT EXISTS strategy_registry (
        strategy_id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        name TEXT NOT NULL,
        lifecycle_state TEXT NOT NULL,
        config_json TEXT NOT NULL,
        symbols_json TEXT NOT NULL,
        markets_json TEXT NOT NULL,
        timeframes_json TEXT NOT NULL,
        risk_profile_json TEXT NOT NULL,
        validation_history_json TEXT NOT NULL,
        performance_summary_json TEXT NOT NULL,
        suspended_reason TEXT,
        updated_at REAL NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS strategy_health_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts REAL NOT NULL,
        strategy_id TEXT NOT NULL,
        prev_state TEXT NOT NULL,
        next_state TEXT NOT NULL,
        suspend_entries INTEGER NOT NULL,
        reasons_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_strategy_health_ts ON strategy_health_events(ts)`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE IF NOT EXISTS neural_core_events (
        seq INTEGER NOT NULL,
        event_id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        symbol TEXT NOT NULL,
        stage TEXT NOT NULL,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        duration_ms INTEGER,
        provider TEXT,
        direction TEXT,
        confidence REAL,
        expected_value REAL,
        integrity_state TEXT,
        message TEXT NOT NULL,
        metadata_json TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_neural_events_ts ON neural_core_events(ts DESC, seq DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_neural_events_symbol_ts ON neural_core_events(symbol, ts DESC, seq DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_neural_events_decision ON neural_core_events(decision_id)`,
    ],
  },
  {
    version: 5,
    statements: [
      `CREATE TABLE IF NOT EXISTS consensus_records (
        consensus_id TEXT PRIMARY KEY,
        decision_id INTEGER,
        snapshot_id TEXT,
        symbol TEXT NOT NULL,
        timeframe TEXT,
        ts INTEGER NOT NULL,
        operating_mode TEXT NOT NULL,
        status TEXT NOT NULL,
        direction TEXT NOT NULL,
        disagreement_score REAL,
        combined_ev_r REAL,
        gemini_forecast_id TEXT,
        apple_forecast_id TEXT,
        strategy_id TEXT,
        strategy_version TEXT,
        calibrated INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_consensus_symbol_ts ON consensus_records(symbol, ts DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_consensus_decision_id ON consensus_records(decision_id)`,
      `CREATE INDEX IF NOT EXISTS idx_consensus_ts ON consensus_records(ts DESC)`,
    ],
  },
  {
    version: 6,
    statements: [
      `CREATE TABLE IF NOT EXISTS provider_health_latest (
        provider_id TEXT PRIMARY KEY,
        model_id TEXT,
        state TEXT NOT NULL,
        connectivity_ok INTEGER,
        model_available INTEGER,
        last_checked_at INTEGER,
        last_successful_inference_at INTEGER,
        last_failure_at INTEGER,
        verified_at INTEGER,
        expires_at INTEGER,
        latency_ms REAL,
        last_error TEXT,
        failure_reason TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        total_requests INTEGER NOT NULL DEFAULT 0,
        total_successes INTEGER NOT NULL DEFAULT 0,
        total_failures INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS provider_health_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        provider_id TEXT NOT NULL,
        model_id TEXT,
        source TEXT NOT NULL,
        state TEXT NOT NULL,
        available INTEGER NOT NULL DEFAULT 0,
        verified INTEGER NOT NULL DEFAULT 0,
        connectivity_ok INTEGER,
        model_available INTEGER,
        latency_ms REAL,
        error TEXT,
        failure_reason TEXT,
        total_requests INTEGER NOT NULL DEFAULT 0,
        total_successes INTEGER NOT NULL DEFAULT 0,
        total_failures INTEGER NOT NULL DEFAULT 0,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        last_successful_inference_at INTEGER
      )`,
      `CREATE INDEX IF NOT EXISTS idx_prov_health_hist_provider_ts ON provider_health_history(provider_id, ts DESC, id DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_prov_health_hist_ts ON provider_health_history(ts DESC, id DESC)`,
    ],
  },
  {
    version: 7,
    statements: [
      `CREATE TABLE IF NOT EXISTS signals (
        signal_id TEXT PRIMARY KEY,
        decision_id INTEGER,
        snapshot_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        market_type TEXT NOT NULL,
        direction TEXT NOT NULL,
        proposed_side TEXT NOT NULL,
        strategy_id TEXT,
        strategy_version TEXT,
        market_regime TEXT,
        forecast_horizon INTEGER NOT NULL,
        forecast_ts INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        probability_up REAL NOT NULL,
        probability_down REAL NOT NULL,
        probability_neutral REAL NOT NULL,
        expected_return REAL,
        expected_value REAL,
        uncertainty REAL,
        confidence REAL,
        validation_status TEXT NOT NULL,
        authorization_status TEXT NOT NULL,
        lifecycle_state TEXT NOT NULL,
        calibrated INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_signals_symbol_ts ON signals(symbol, forecast_ts DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_signals_lifecycle_ts ON signals(lifecycle_state, forecast_ts DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_signals_strategy_ts ON signals(strategy_id, forecast_ts DESC)`,
      `CREATE TABLE IF NOT EXISTS signal_outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        signal_id TEXT NOT NULL,
        trade_id INTEGER UNIQUE,
        symbol TEXT NOT NULL,
        strategy_id TEXT,
        strategy_version TEXT,
        side TEXT NOT NULL,
        horizon_min INTEGER,
        entry_price REAL,
        exit_price REAL,
        fees_usdt REAL,
        slippage_bp REAL,
        funding_usdt REAL,
        realized_net_pnl_usdt REAL,
        realized_r REAL,
        outcome_label TEXT NOT NULL,
        forecast_correct INTEGER,
        trade_profitable INTEGER,
        eval_ts INTEGER NOT NULL,
        payload_json TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_signal_outcomes_signal ON signal_outcomes(signal_id)`,
      `CREATE INDEX IF NOT EXISTS idx_signal_outcomes_ts ON signal_outcomes(eval_ts DESC)`,
    ],
  },
];

function migrateDb(conn: SqliteDb): void {
  conn.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set<number>();
  try {
    for (const row of conn.prepare("SELECT version FROM schema_migrations").all()) {
      const v = Number((row as any)?.version);
      if (Number.isFinite(v)) applied.add(v);
    }
  } catch {
    // table was just created; treat as empty
  }
  let userVersion = 0;
  try {
    const row = conn.prepare("PRAGMA user_version").get() as any;
    userVersion = Number(row?.user_version ?? 0);
  } catch {
    userVersion = 0;
  }
  const target = MIGRATIONS.length ? MIGRATIONS[MIGRATIONS.length - 1].version : 0;
  for (const m of MIGRATIONS) {
    if (applied.has(m.version) || m.version <= userVersion) continue;
    conn.exec("BEGIN");
    try {
      for (const sql of m.statements) conn.exec(sql);
      conn
        .prepare("INSERT OR REPLACE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(m.version, Date.now());
      conn.exec(`PRAGMA user_version = ${m.version}`);
      conn.exec("COMMIT");
    } catch (err) {
      try {
        conn.exec("ROLLBACK");
      } catch {
        // ignore rollback errors
      }
      throw err;
    }
  }
  if (userVersion !== target) {
    try {
      conn.exec(`PRAGMA user_version = ${target}`);
    } catch {
      // non-fatal
    }
  }
}

export function initDb(): SqliteDb | null {
  const desiredPath = getDbPath();
  if (db) {
    if (dbPathResolved === desiredPath) return db;
    try {
      db.close();
    } catch {
      // ignore close errors during path switch
    }
    db = null;
    dbPathResolved = null;
  }
  try {
    // Node 22.5+ / 24 built-in SQLite (no native C++ rebuild needed for Electron)
    const req =
      typeof require === "function"
        ? require
        : createRequire(import.meta.url || path.resolve(process.cwd(), "package.json"));
    const { DatabaseSync } = req("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDb };
    const dir = getDataDir();
    fs.mkdirSync(dir, { recursive: true });
    const filePath = getDbPath();
    dbPathResolved = filePath;
    dbLastError = null;
    db = new DatabaseSync(filePath);
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS kv_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS trades (
        id INTEGER PRIMARY KEY,
        symbol TEXT,
        side TEXT,
        status TEXT,
        pnl REAL,
        opened_at INTEGER,
        closed_at INTEGER,
        payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        ts INTEGER,
        level TEXT,
        msg TEXT,
        payload TEXT NOT NULL
      );
    `);
    migrateDb(db);
    return db;
  } catch (err: any) {
    dbLastError = String(err?.message || err).slice(0, 240);
    try {
      db?.close();
    } catch {
      // ignore
    }
    db = null;
    return null;
  }
}

const TERMINAL_TRADE_STATUSES = "('closed','unfilled','cancelled','failed','expired')";
// Non-terminal executions (open/opening/uncertain) are NEVER trimmed: an
// unresolved trade must survive no matter how much newer history accumulates.
// Terminal rows are retained far beyond any realistic bot lifetime.
const TERMINAL_TRADE_CAP = 50_000;
const EVENT_CAP = 5_000;

let syncedTradeCache = new Map<number, string>();
let syncedEventCache = new Map<number, string>();
let lastSyncedDb: any = null;

function payloadDigest(payload: string): string {
  return crypto.createHash("sha256").update(payload).digest("base64");
}

function resetSyncCaches(): void {
  syncedTradeCache = new Map();
  syncedEventCache = new Map();
  lastSyncedDb = null;
}

export function syncSnapshotToDb(state: PersistedEngineState): void {
  const conn = initDb();
  if (!conn) {
    throw new Error(`SQLite unavailable${dbLastError ? `: ${dbLastError}` : ""}`);
  }
  const isFirstSyncForDb = lastSyncedDb !== conn;
  if (isFirstSyncForDb) {
    syncedTradeCache = new Map();
    syncedEventCache = new Map();
  }
  try {
    conn.exec("BEGIN");
    conn
      .prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES (?, ?, ?)")
      .run("engine_state", JSON.stringify(state), Date.now());

    const upsertTrade = conn.prepare(
      "INSERT OR REPLACE INTO trades (id, symbol, side, status, pnl, opened_at, closed_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    const nextTradeCache = new Map<number, string>();
    let tradesInsertedOrChanged = false;
    for (const t of state.trades) {
      if (t && typeof t.id === "number") {
        const payload = JSON.stringify(t);
        const digest = payloadDigest(payload);
        nextTradeCache.set(t.id, digest);
        if (syncedTradeCache.get(t.id) === digest) continue;
        tradesInsertedOrChanged = true;
        const pnl =
          typeof t.pnl_usdt === "number"
            ? t.pnl_usdt
            : typeof t.realized_pnl === "number"
              ? t.realized_pnl
              : typeof t.pnl === "number"
                ? t.pnl
                : null;
        const openedAt =
          typeof t.opened_ts === "number"
            ? t.opened_ts
            : typeof t.opened_at === "number"
              ? t.opened_at
              : null;
        const closedAt =
          typeof t.closed_ts === "number"
            ? t.closed_ts
            : typeof t.closed_at === "number"
              ? t.closed_at
              : null;
        upsertTrade.run(
          t.id,
          t.symbol ?? null,
          t.side ?? null,
          t.status ?? null,
          pnl,
          openedAt,
          closedAt,
          payload
        );
      }
    }
    if (isFirstSyncForDb || tradesInsertedOrChanged) {
      conn.exec(
        `DELETE FROM trades WHERE status IN ${TERMINAL_TRADE_STATUSES} AND id NOT IN (SELECT id FROM trades WHERE status IN ${TERMINAL_TRADE_STATUSES} ORDER BY id DESC LIMIT ${TERMINAL_TRADE_CAP})`
      );
    }

    const upsertEvent = conn.prepare(
      "INSERT OR REPLACE INTO events (id, ts, level, msg, payload) VALUES (?, ?, ?, ?, ?)"
    );
    const nextEventCache = new Map<number, string>();
    let eventsInsertedOrChanged = false;
    for (const ev of state.events) {
      if (ev && typeof ev.id === "number") {
        const payload = JSON.stringify(ev);
        const digest = payloadDigest(payload);
        nextEventCache.set(ev.id, digest);
        if (syncedEventCache.get(ev.id) === digest) continue;
        eventsInsertedOrChanged = true;
        upsertEvent.run(
          ev.id,
          typeof ev.ts === "number" ? ev.ts : null,
          ev.level ?? null,
          ev.msg ?? null,
          payload
        );
      }
    }
    if (isFirstSyncForDb || eventsInsertedOrChanged) {
      conn.exec(`DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT ${EVENT_CAP})`);
    }
    conn.exec("COMMIT");
    syncedTradeCache = nextTradeCache;
    syncedEventCache = nextEventCache;
    lastSyncedDb = conn;
  } catch (err) {
    try {
      conn.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
    throw err;
  }
}

export function readKvFromDb(key: string): string | null {
  const conn = initDb();
  if (!conn) return null;
  try {
    const row = conn.prepare("SELECT value FROM kv_state WHERE key = ?").get(key);
    return row && typeof row.value === "string" ? row.value : null;
  } catch {
    return null;
  }
}

export function writeKvToDb(key: string, value: string): void {
  const conn = initDb();
  if (!conn) return;
  try {
    conn
      .prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES (?, ?, ?)")
      .run(key, value, Date.now());
  } catch (err: any) {
    console.warn(`writeKvToDb(${key}) failed: ${String(err?.message || err)}`);
  }
}

export function readVaultFromDb(): string | null {
  return readKvFromDb("secrets_vault");
}

export function writeVaultToDb(vaultJson: string): void {
  const conn = initDb();
  if (!conn) return; // SQLite unavailable: file is authoritative; best-effort only
  try {
    conn.prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES (?, ?, ?)").run("secrets_vault", vaultJson, Date.now());
  } catch (err: any) {
    throw new Error(`SQLite vault write failed: ${String(err?.message || err)}`);
  }
}

export interface RiskIncidentRow {
  id?: number;
  ts: number;
  symbol: string;
  trade_id: number | null;
  kind: string;
  severity: "warn" | "error" | "critical";
  authorized_risk_usd: number | null;
  actual_risk_usd: number | null;
  authorized_notional: number | null;
  actual_notional: number | null;
  action_taken: string | null;
  message: string;
  resolved: boolean;
}

export function recordRiskIncidentDb(inc: RiskIncidentRow): void {
  const conn = initDb();
  if (!conn) return;
  try {
    conn
      .prepare(
        `INSERT INTO risk_incidents (
          ts, symbol, trade_id, kind, severity,
          authorized_risk_usd, actual_risk_usd, authorized_notional, actual_notional,
          action_taken, message, resolved
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        inc.ts,
        inc.symbol,
        inc.trade_id,
        inc.kind,
        inc.severity,
        inc.authorized_risk_usd,
        inc.actual_risk_usd,
        inc.authorized_notional,
        inc.actual_notional,
        inc.action_taken,
        inc.message,
        inc.resolved ? 1 : 0
      );
  } catch {
    // non-fatal best-effort audit write
  }
}

export function readRiskIncidentsDb(limit = 100): RiskIncidentRow[] {
  const conn = initDb();
  if (!conn) return [];
  try {
    const rows = conn
      .prepare("SELECT * FROM risk_incidents ORDER BY ts DESC LIMIT ?")
      .all(Math.max(1, Math.min(limit, 500))) as any[];
    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      symbol: String(r.symbol),
      trade_id: r.trade_id == null ? null : Number(r.trade_id),
      kind: String(r.kind),
      severity: (r.severity === "critical" || r.severity === "error" ? r.severity : "warn"),
      authorized_risk_usd: r.authorized_risk_usd == null ? null : Number(r.authorized_risk_usd),
      actual_risk_usd: r.actual_risk_usd == null ? null : Number(r.actual_risk_usd),
      authorized_notional: r.authorized_notional == null ? null : Number(r.authorized_notional),
      actual_notional: r.actual_notional == null ? null : Number(r.actual_notional),
      action_taken: r.action_taken == null ? null : String(r.action_taken),
      message: String(r.message),
      resolved: Boolean(r.resolved),
    }));
  } catch {
    return [];
  }
}

export interface PersistedSignalRow {
  signal_id: string;
  decision_id: number | null;
  snapshot_id: string;
  symbol: string;
  market_type: string;
  direction: string;
  proposed_side: string;
  strategy_id: string | null;
  strategy_version: string | null;
  market_regime: string | null;
  forecast_horizon: number;
  forecast_ts: number;
  expires_at: number;
  probability_up: number;
  probability_down: number;
  probability_neutral: number;
  expected_return: number | null;
  expected_value: number | null;
  uncertainty: number | null;
  confidence: number | null;
  validation_status: string;
  authorization_status: string;
  lifecycle_state: string;
  calibrated: boolean;
  payload: Record<string, any>;
  updated_at: number;
}

export interface SignalOutcomeRow {
  id?: number;
  signal_id: string;
  trade_id: number | null;
  symbol: string;
  strategy_id: string | null;
  strategy_version: string | null;
  side: string;
  horizon_min: number | null;
  entry_price: number | null;
  exit_price: number | null;
  fees_usdt: number | null;
  slippage_bp: number | null;
  funding_usdt: number | null;
  realized_net_pnl_usdt: number | null;
  realized_r: number | null;
  outcome_label: string;
  forecast_correct: boolean | null;
  trade_profitable: boolean | null;
  eval_ts: number;
  payload?: Record<string, any> | null;
}

export function recordSignalDb(row: Omit<PersistedSignalRow, "updated_at">): boolean {
  const conn = initDb();
  if (!conn) return false;
  try {
    conn
      .prepare(
        `INSERT OR REPLACE INTO signals (
          signal_id, decision_id, snapshot_id, symbol, market_type, direction, proposed_side,
          strategy_id, strategy_version, market_regime, forecast_horizon, forecast_ts, expires_at,
          probability_up, probability_down, probability_neutral, expected_return, expected_value,
          uncertainty, confidence, validation_status, authorization_status, lifecycle_state,
          calibrated, payload_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.signal_id,
        row.decision_id,
        row.snapshot_id,
        row.symbol,
        row.market_type,
        row.direction,
        row.proposed_side,
        row.strategy_id,
        row.strategy_version,
        row.market_regime,
        row.forecast_horizon,
        row.forecast_ts,
        row.expires_at,
        row.probability_up,
        row.probability_down,
        row.probability_neutral,
        row.expected_return,
        row.expected_value,
        row.uncertainty,
        row.confidence,
        row.validation_status,
        row.authorization_status,
        row.lifecycle_state,
        row.calibrated ? 1 : 0,
        JSON.stringify(row.payload ?? {}),
        Date.now()
      );
    signalWrites++;
    if (signalWrites % 100 === 0) {
      try {
        // Keep table bounded to latest 10,000 signals
        conn
          .prepare(
            `DELETE FROM signals WHERE signal_id IN (
              SELECT signal_id FROM signals ORDER BY forecast_ts DESC LIMIT -1 OFFSET 10000
            )`
          )
          .run();
      } catch {
        // trimming is best-effort; never block the insert path
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function updateSignalLifecycleDb(
  signalId: string,
  lifecycleState: string,
  reason?: string | null,
  opts?: { authorizationStatus?: string | null; reasons?: string[] | null }
): boolean {
  const conn = initDb();
  if (!conn || !signalId) return false;
  try {
    const existing = conn
      .prepare("SELECT lifecycle_state, authorization_status, payload_json FROM signals WHERE signal_id = ?")
      .get(signalId) as any;
    if (!existing) return false;
    let payload: Record<string, any> = {};
    try {
      payload = JSON.parse(String(existing.payload_json || "{}"));
    } catch {
      payload = {};
    }
    const prevState = String(existing.lifecycle_state || payload.lifecycleState || "UNKNOWN");
    const nextAuth = opts?.authorizationStatus || String(existing.authorization_status || payload.authorizationStatus || "");
    payload.lifecycleState = lifecycleState;
    if (opts?.authorizationStatus) {
      payload.authorizationStatus = opts.authorizationStatus;
    }
    const allReasons: string[] = [];
    if (reason && String(reason).trim()) allReasons.push(String(reason).trim());
    if (Array.isArray(opts?.reasons)) {
      for (const r of opts.reasons) {
        if (r && String(r).trim()) allReasons.push(String(r).trim());
      }
    }
    if (allReasons.length > 0) {
      const reasons = Array.isArray(payload.rejectionReasons) ? [...payload.rejectionReasons] : [];
      for (const r of allReasons) {
        if (!reasons.includes(r)) reasons.push(r);
      }
      payload.rejectionReasons = reasons;
    }
    const history = Array.isArray(payload.lifecycleHistory) ? [...payload.lifecycleHistory] : [];
    history.push({
      from: prevState,
      to: lifecycleState,
      ts: Date.now(),
      reason: allReasons[0] ?? null,
    });
    payload.lifecycleHistory = history.slice(-40);
    conn
      .prepare(
        "UPDATE signals SET lifecycle_state = ?, authorization_status = ?, payload_json = ?, updated_at = ? WHERE signal_id = ?"
      )
      .run(lifecycleState, nextAuth || existing.authorization_status, JSON.stringify(payload), Date.now(), signalId);
    return true;
  } catch {
    return false;
  }
}

function mapSignalRow(r: any): PersistedSignalRow {
  let payload: Record<string, any> = {};
  try {
    payload = JSON.parse(String(r.payload_json || "{}"));
  } catch {
    payload = {};
  }
  return {
    signal_id: String(r.signal_id),
    decision_id: r.decision_id != null ? Number(r.decision_id) : null,
    snapshot_id: String(r.snapshot_id),
    symbol: String(r.symbol),
    market_type: String(r.market_type),
    direction: String(r.direction),
    proposed_side: String(r.proposed_side),
    strategy_id: r.strategy_id != null ? String(r.strategy_id) : null,
    strategy_version: r.strategy_version != null ? String(r.strategy_version) : null,
    market_regime: r.market_regime != null ? String(r.market_regime) : null,
    forecast_horizon: Number(r.forecast_horizon || 0),
    forecast_ts: Number(r.forecast_ts || 0),
    expires_at: Number(r.expires_at || 0),
    probability_up: Number(r.probability_up || 0),
    probability_down: Number(r.probability_down || 0),
    probability_neutral: Number(r.probability_neutral || 0),
    expected_return: r.expected_return != null ? Number(r.expected_return) : null,
    expected_value: r.expected_value != null ? Number(r.expected_value) : null,
    uncertainty: r.uncertainty != null ? Number(r.uncertainty) : null,
    confidence: r.confidence != null ? Number(r.confidence) : null,
    validation_status: String(r.validation_status),
    authorization_status: String(r.authorization_status),
    lifecycle_state: String(r.lifecycle_state),
    calibrated: Boolean(r.calibrated),
    payload,
    updated_at: Number(r.updated_at || 0),
  };
}

export function readSignalsDb(opts?: {
  symbol?: string;
  lifecycleState?: string;
  strategyId?: string;
  limit?: number;
}): PersistedSignalRow[] {
  const conn = initDb();
  if (!conn) return [];
  const limit = Math.max(1, Math.min(500, Math.trunc(opts?.limit ?? 100)));
  const where: string[] = [];
  const params: any[] = [];
  if (opts?.symbol) {
    where.push("symbol = ?");
    params.push(opts.symbol.toUpperCase());
  }
  if (opts?.lifecycleState) {
    where.push("lifecycle_state = ?");
    params.push(opts.lifecycleState.toUpperCase());
  }
  if (opts?.strategyId) {
    where.push("strategy_id = ?");
    params.push(opts.strategyId);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  try {
    const rows = conn
      .prepare(`SELECT * FROM signals ${clause} ORDER BY forecast_ts DESC LIMIT ?`)
      .all(...params, limit) as any[];
    return rows.map(mapSignalRow);
  } catch {
    return [];
  }
}

export function readSignalByIdDb(signalId: string): PersistedSignalRow | null {
  const conn = initDb();
  if (!conn || !signalId) return null;
  try {
    const row = conn.prepare("SELECT * FROM signals WHERE signal_id = ?").get(signalId) as any;
    return row ? mapSignalRow(row) : null;
  } catch {
    return null;
  }
}

export function recordSignalOutcomeDb(row: SignalOutcomeRow): boolean {
  const conn = initDb();
  if (!conn || !row.signal_id) return false;
  try {
    conn
      .prepare(
        `INSERT OR REPLACE INTO signal_outcomes (
          signal_id, trade_id, symbol, strategy_id, strategy_version, side, horizon_min,
          entry_price, exit_price, fees_usdt, slippage_bp, funding_usdt,
          realized_net_pnl_usdt, realized_r, outcome_label, forecast_correct,
          trade_profitable, eval_ts, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        row.signal_id,
        row.trade_id,
        row.symbol,
        row.strategy_id,
        row.strategy_version,
        row.side,
        row.horizon_min,
        row.entry_price,
        row.exit_price,
        row.fees_usdt,
        row.slippage_bp,
        row.funding_usdt,
        row.realized_net_pnl_usdt,
        row.realized_r,
        row.outcome_label,
        row.forecast_correct == null ? null : row.forecast_correct ? 1 : 0,
        row.trade_profitable == null ? null : row.trade_profitable ? 1 : 0,
        row.eval_ts,
        JSON.stringify(row.payload ?? {})
      );
    signalOutcomeWrites++;
    if (signalOutcomeWrites % 100 === 0) {
      try {
        conn
          .prepare(
            `DELETE FROM signal_outcomes WHERE id IN (
              SELECT id FROM signal_outcomes ORDER BY eval_ts DESC, id DESC LIMIT -1 OFFSET 20000
            )`
          )
          .run();
      } catch {
        // trimming is best-effort; never block the insert path
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function readSignalOutcomesDb(opts?: { signalId?: string; symbol?: string; limit?: number }): SignalOutcomeRow[] {
  const conn = initDb();
  if (!conn) return [];
  const limit = Math.max(1, Math.min(500, Math.trunc(opts?.limit ?? 100)));
  const where: string[] = [];
  const params: any[] = [];
  if (opts?.signalId) {
    where.push("signal_id = ?");
    params.push(opts.signalId);
  }
  if (opts?.symbol) {
    where.push("symbol = ?");
    params.push(opts.symbol.toUpperCase());
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  try {
    const rows = conn
      .prepare(`SELECT * FROM signal_outcomes ${clause} ORDER BY eval_ts DESC LIMIT ?`)
      .all(...params, limit) as any[];
    return rows.map((r) => {
      let payload: Record<string, any> = {};
      try {
        payload = JSON.parse(String(r.payload_json || "{}"));
      } catch {
        payload = {};
      }
      return {
        id: Number(r.id),
        signal_id: String(r.signal_id),
        trade_id: r.trade_id != null ? Number(r.trade_id) : null,
        symbol: String(r.symbol),
        strategy_id: r.strategy_id != null ? String(r.strategy_id) : null,
        strategy_version: r.strategy_version != null ? String(r.strategy_version) : null,
        side: String(r.side),
        horizon_min: r.horizon_min != null ? Number(r.horizon_min) : null,
        entry_price: r.entry_price != null ? Number(r.entry_price) : null,
        exit_price: r.exit_price != null ? Number(r.exit_price) : null,
        fees_usdt: r.fees_usdt != null ? Number(r.fees_usdt) : null,
        slippage_bp: r.slippage_bp != null ? Number(r.slippage_bp) : null,
        funding_usdt: r.funding_usdt != null ? Number(r.funding_usdt) : null,
        realized_net_pnl_usdt: r.realized_net_pnl_usdt != null ? Number(r.realized_net_pnl_usdt) : null,
        realized_r: r.realized_r != null ? Number(r.realized_r) : null,
        outcome_label: String(r.outcome_label),
        forecast_correct: r.forecast_correct == null ? null : Boolean(r.forecast_correct),
        trade_profitable: r.trade_profitable == null ? null : Boolean(r.trade_profitable),
        eval_ts: Number(r.eval_ts),
        payload,
      };
    });
  } catch {
    return [];
  }
}

export function recordExecutionAuditDb(entry: {
  ts: number;
  symbol: string;
  trade_id: number | null;
  client_order_id: string | null;
  requested_mode: string;
  actual_mode: string;
  fallback_occurred: boolean;
  fallback_reason: string | null;
  bbo_age_s: number | null;
  bbo_spread_bp: number | null;
  authorized_risk_usd: number | null;
  actual_risk_usd: number | null;
  status: string;
}): void {
  const conn = initDb();
  if (!conn) return;
  try {
    conn
      .prepare(
        `INSERT INTO execution_audit (
          ts, symbol, trade_id, client_order_id, requested_mode, actual_mode,
          fallback_occurred, fallback_reason, bbo_age_s, bbo_spread_bp,
          authorized_risk_usd, actual_risk_usd, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.ts,
        entry.symbol,
        entry.trade_id,
        entry.client_order_id,
        entry.requested_mode,
        entry.actual_mode,
        entry.fallback_occurred ? 1 : 0,
        entry.fallback_reason,
        entry.bbo_age_s,
        entry.bbo_spread_bp,
        entry.authorized_risk_usd,
        entry.actual_risk_usd,
        entry.status
      );
  } catch {
    // non-fatal best-effort audit write
  }
}


// ------------------------------------------------------------------ Neural Core durable event history
const NEURAL_CORE_EVENT_CAP = 20_000;
let neuralEventWrites = 0;

function serializeNeuralMetadata(metadata: unknown): string | null {
  if (metadata == null) return null;
  try {
    return JSON.stringify(metadata);
  } catch {
    return null;
  }
}

function rowToNeuralEvent(r: any): NeuralCoreEvent {
  let metadata: Record<string, unknown> | undefined;
  if (typeof r?.metadata_json === "string" && r.metadata_json) {
    try {
      const parsed = JSON.parse(r.metadata_json);
      if (parsed && typeof parsed === "object") metadata = parsed as Record<string, unknown>;
    } catch {
      metadata = undefined;
    }
  }
  const ev: NeuralCoreEvent = {
    eventId: String(r.event_id),
    seq: Number(r.seq),
    decisionId: String(r.decision_id),
    timestamp: Number(r.ts),
    symbol: String(r.symbol),
    stage: String(r.stage) as NeuralCoreStage,
    eventType: String(r.event_type) as NeuralCoreEventType,
    status: String(r.status) as NeuralCoreStatus,
    durationMs: r.duration_ms == null ? null : Number(r.duration_ms),
    provider: r.provider == null ? null : String(r.provider),
    direction: (r.direction ?? null) as NeuralCoreEvent["direction"],
    confidence: r.confidence == null ? null : Number(r.confidence),
    expectedValue: r.expected_value == null ? null : Number(r.expected_value),
    integrityState: (r.integrity_state ?? null) as NeuralCoreEvent["integrityState"],
    message: String(r.message ?? ""),
  };
  if (metadata) ev.metadata = metadata;
  return ev;
}

/** Write-through persistence for one live Neural Core event. Best-effort; never throws. */
export function recordNeuralCoreEventDb(ev: NeuralCoreEvent): void {
  const conn = initDb();
  if (!conn || !ev || !ev.eventId) return;
  try {
    conn
      .prepare(
        `INSERT OR IGNORE INTO neural_core_events (
          seq, event_id, decision_id, ts, symbol, stage, event_type, status,
          duration_ms, provider, direction, confidence, expected_value,
          integrity_state, message, metadata_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.seq,
        ev.eventId,
        ev.decisionId,
        ev.timestamp,
        ev.symbol,
        ev.stage,
        ev.eventType,
        ev.status,
        ev.durationMs,
        ev.provider,
        ev.direction,
        ev.confidence,
        ev.expectedValue,
        ev.integrityState,
        ev.message,
        serializeNeuralMetadata(ev.metadata)
      );
    neuralEventWrites++;
    if (neuralEventWrites % 250 === 0) {
      try {
        conn
          .prepare(
            "DELETE FROM neural_core_events WHERE rowid IN (SELECT rowid FROM neural_core_events ORDER BY ts DESC, seq DESC LIMIT -1 OFFSET ?)"
          )
          .run(NEURAL_CORE_EVENT_CAP);
      } catch {
        // trimming is best-effort; never block the insert path
      }
    }
  } catch {
    // non-fatal best-effort persistence
  }
}

export interface NeuralCoreHistoryQuery {
  symbol?: string | null;
  stage?: string | null;
  status?: string | null;
  decisionId?: string | null;
  beforeTs?: number | null;
  beforeSeq?: number | null;
  limit?: number;
}

export interface NeuralCoreHistoryPage {
  events: NeuralCoreEvent[];
  hasMore: boolean;
  nextCursor: { beforeTs: number; beforeSeq: number } | null;
  total: number;
  available: boolean;
}

/**
 * Read persisted Neural Core events, newest-first internally, returned ascending
 * within the page so clients can append/merge chronologically. Paging cursor is
 * the (ts, seq) tuple of the oldest event returned.
 */
export function readNeuralCoreHistoryDb(query: NeuralCoreHistoryQuery): NeuralCoreHistoryPage {
  const empty: NeuralCoreHistoryPage = { events: [], hasMore: false, nextCursor: null, total: 0, available: false };
  const conn = initDb();
  if (!conn) return empty;
  try {
    const limit = Math.max(1, Math.min(Math.trunc(Number(query.limit) || 100), 500));
    const filters: string[] = [];
    const filterParams: any[] = [];
    if (query.symbol) {
      filters.push("symbol = ?");
      filterParams.push(String(query.symbol).toUpperCase());
    }
    if (query.stage) {
      filters.push("stage = ?");
      filterParams.push(String(query.stage));
    }
    if (query.status) {
      filters.push("status = ?");
      filterParams.push(String(query.status));
    }
    if (query.decisionId) {
      filters.push("decision_id = ?");
      filterParams.push(String(query.decisionId));
    }
    const baseWhere = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
    let total = 0;
    try {
      const countRow = conn.prepare(`SELECT COUNT(*) AS c FROM neural_core_events ${baseWhere}`).get(...filterParams) as any;
      total = Number(countRow?.c || 0);
    } catch {
      total = 0;
    }

    const pageFilters = [...filters];
    const pageParams = [...filterParams];
    if (
      query.beforeTs != null &&
      Number.isFinite(Number(query.beforeTs)) &&
      query.beforeSeq != null &&
      Number.isFinite(Number(query.beforeSeq))
    ) {
      pageFilters.push("(ts < ? OR (ts = ? AND seq < ?))");
      pageParams.push(Number(query.beforeTs), Number(query.beforeTs), Number(query.beforeSeq));
    }
    const where = pageFilters.length ? `WHERE ${pageFilters.join(" AND ")}` : "";
    const rows = conn
      .prepare(`SELECT * FROM neural_core_events ${where} ORDER BY ts DESC, seq DESC LIMIT ?`)
      .all(...pageParams, limit + 1) as any[];
    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const oldest = pageRows.length ? pageRows[pageRows.length - 1] : null;
    const events = pageRows.map(rowToNeuralEvent).reverse();
    return {
      events,
      hasMore,
      nextCursor: oldest ? { beforeTs: Number(oldest.ts), beforeSeq: Number(oldest.seq) } : null,
      total,
      available: true,
    };
  } catch {
    return empty;
  }
}

/** Highest persisted event sequence (used to keep new event ids collision-free). */
export function readNeuralCoreMaxSeqDb(): number {
  const conn = initDb();
  if (!conn) return 0;
  try {
    const row = conn.prepare("SELECT MAX(seq) AS m FROM neural_core_events").get() as any;
    const n = Number(row?.m);
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  } catch {
    return 0;
  }
}

/**
 * Load the most recent events belonging to completed decisions (those with a
 * FINAL_DECISION stage event) for in-memory hydration on startup, oldest first.
 * Incomplete crash leftovers stay in the durable history but never masquerade
 * as an in-flight pipeline run.
 */
export function readNeuralCoreHydrationDb(limit = 400): NeuralCoreEvent[] {
  const conn = initDb();
  if (!conn) return [];
  try {
    const cap = Math.max(1, Math.min(Math.trunc(Number(limit) || 400), 2000));
    const rows = conn
      .prepare(
        `SELECT e.* FROM neural_core_events e
         WHERE EXISTS (
           SELECT 1 FROM neural_core_events f
           WHERE f.decision_id = e.decision_id AND f.stage = 'FINAL_DECISION'
         )
         ORDER BY e.ts DESC, e.seq DESC
         LIMIT ?`
      )
      .all(cap) as any[];
    return rows.map(rowToNeuralEvent).reverse();
  } catch {
    return [];
  }
}

export interface ConsensusRecordDbRow {
  consensus_id: string;
  decision_id: number | null;
  snapshot_id: string | null;
  symbol: string;
  timeframe: string | null;
  ts: number;
  operating_mode: string;
  status: string;
  direction: string;
  disagreement_score: number | null;
  combined_ev_r: number | null;
  gemini_forecast_id: string | null;
  apple_forecast_id: string | null;
  strategy_id: string | null;
  strategy_version: string | null;
  calibrated: boolean;
  payload: Record<string, any>;
}

/** Persist a Phase 2 dual-AI consensus record (metadata only, never API keys). */
export function recordConsensusDb(row: ConsensusRecordDbRow): boolean {
  const conn = initDb();
  if (!conn) return false;
  try {
    conn
      .prepare(
        `INSERT OR REPLACE INTO consensus_records (
          consensus_id, decision_id, snapshot_id, symbol, timeframe, ts,
          operating_mode, status, direction, disagreement_score, combined_ev_r,
          gemini_forecast_id, apple_forecast_id, strategy_id, strategy_version,
          calibrated, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        String(row.consensus_id),
        row.decision_id != null && Number.isFinite(row.decision_id) ? Math.trunc(row.decision_id) : null,
        row.snapshot_id ?? null,
        String(row.symbol),
        row.timeframe ?? null,
        Number.isFinite(row.ts) ? Math.trunc(row.ts) : Date.now(),
        String(row.operating_mode),
        String(row.status),
        String(row.direction),
        row.disagreement_score != null && Number.isFinite(row.disagreement_score) ? row.disagreement_score : null,
        row.combined_ev_r != null && Number.isFinite(row.combined_ev_r) ? row.combined_ev_r : null,
        row.gemini_forecast_id ?? null,
        row.apple_forecast_id ?? null,
        row.strategy_id ?? null,
        row.strategy_version ?? null,
        row.calibrated ? 1 : 0,
        JSON.stringify(row.payload ?? {})
      );
    consensusWrites++;
    if (consensusWrites % 100 === 0) {
      try {
        conn
          .prepare(
            `DELETE FROM consensus_records WHERE consensus_id IN (
              SELECT consensus_id FROM consensus_records ORDER BY ts DESC LIMIT -1 OFFSET 10000
            )`
          )
          .run();
      } catch {
        // trimming is best-effort; never block the insert path
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Read recent persisted Phase 2 dual-AI consensus records, newest first. */
export function readConsensusDb(opts?: { symbol?: string; limit?: number }): ConsensusRecordDbRow[] {
  const conn = initDb();
  if (!conn) return [];
  try {
    const limit = Math.max(1, Math.min(Math.trunc(Number(opts?.limit) || 50), 500));
    const sym = opts?.symbol ? String(opts.symbol).trim().toUpperCase() : null;
    const rows = sym
      ? (conn
          .prepare(`SELECT * FROM consensus_records WHERE symbol = ? ORDER BY ts DESC LIMIT ?`)
          .all(sym, limit) as any[])
      : (conn
          .prepare(`SELECT * FROM consensus_records ORDER BY ts DESC LIMIT ?`)
          .all(limit) as any[]);
    return rows.map((r) => {
      let payload: Record<string, any> = {};
      try {
        payload = JSON.parse(String(r.payload_json || "{}"));
      } catch {
        payload = {};
      }
      return {
        consensus_id: String(r.consensus_id),
        decision_id: r.decision_id != null ? Number(r.decision_id) : null,
        snapshot_id: r.snapshot_id != null ? String(r.snapshot_id) : null,
        symbol: String(r.symbol),
        timeframe: r.timeframe != null ? String(r.timeframe) : null,
        ts: Number(r.ts),
        operating_mode: String(r.operating_mode),
        status: String(r.status),
        direction: String(r.direction),
        disagreement_score: r.disagreement_score != null ? Number(r.disagreement_score) : null,
        combined_ev_r: r.combined_ev_r != null ? Number(r.combined_ev_r) : null,
        gemini_forecast_id: r.gemini_forecast_id != null ? String(r.gemini_forecast_id) : null,
        apple_forecast_id: r.apple_forecast_id != null ? String(r.apple_forecast_id) : null,
        strategy_id: r.strategy_id != null ? String(r.strategy_id) : null,
        strategy_version: r.strategy_version != null ? String(r.strategy_version) : null,
        calibrated: Boolean(r.calibrated),
        payload,
      };
    });
  } catch {
    return [];
  }
}

export interface PersistedProviderHealthRow {
  provider_id: string;
  model_id: string | null;
  state: string;
  connectivity_ok: boolean | null;
  model_available: boolean | null;
  last_checked_at: number | null;
  last_successful_inference_at: number | null;
  last_failure_at: number | null;
  verified_at: number | null;
  expires_at: number | null;
  latency_ms: number | null;
  last_error: string | null;
  failure_reason: string | null;
  consecutive_failures: number;
  total_requests: number;
  total_successes: number;
  total_failures: number;
  updated_at: number;
}

export interface ProviderHealthHistoryRow {
  id: number;
  ts: number;
  provider_id: string;
  model_id: string | null;
  source: string;
  state: string;
  available: boolean;
  verified: boolean;
  connectivity_ok: boolean | null;
  model_available: boolean | null;
  latency_ms: number | null;
  error: string | null;
  failure_reason: string | null;
  total_requests: number;
  total_successes: number;
  total_failures: number;
  consecutive_failures: number;
  last_successful_inference_at: number | null;
}

export function recordProviderHealthDb(input: {
  provider_id: string;
  model_id?: string | null;
  source: "connectivity_check" | "test_inference" | "consensus_inference" | "config_reset";
  state: string;
  available: boolean;
  verified: boolean;
  connectivity_ok?: boolean | null;
  model_available?: boolean | null;
  last_checked_at?: number | null;
  last_successful_inference_at?: number | null;
  last_failure_at?: number | null;
  verified_at?: number | null;
  expires_at?: number | null;
  latency_ms?: number | null;
  last_error?: string | null;
  failure_reason?: string | null;
  consecutive_failures: number;
  total_requests: number;
  total_successes: number;
  total_failures: number;
  ts?: number;
}): boolean {
  const conn = initDb();
  if (!conn) return false;
  const ts = Math.trunc(input.ts ?? Date.now());
  const providerId = String(input.provider_id || "").trim().toLowerCase();
  if (!providerId) return false;
  try {
    conn
      .prepare(
        `INSERT OR REPLACE INTO provider_health_latest (
          provider_id, model_id, state, connectivity_ok, model_available,
          last_checked_at, last_successful_inference_at, last_failure_at,
          verified_at, expires_at, latency_ms, last_error, failure_reason,
          consecutive_failures, total_requests, total_successes, total_failures, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        providerId,
        input.model_id ?? null,
        String(input.state || "NOT_VERIFIED"),
        input.connectivity_ok == null ? null : input.connectivity_ok ? 1 : 0,
        input.model_available == null ? null : input.model_available ? 1 : 0,
        input.last_checked_at ?? null,
        input.last_successful_inference_at ?? null,
        input.last_failure_at ?? null,
        input.verified_at ?? null,
        input.expires_at ?? null,
        input.latency_ms ?? null,
        input.last_error ?? null,
        input.failure_reason ?? null,
        Math.max(0, Math.trunc(input.consecutive_failures || 0)),
        Math.max(0, Math.trunc(input.total_requests || 0)),
        Math.max(0, Math.trunc(input.total_successes || 0)),
        Math.max(0, Math.trunc(input.total_failures || 0)),
        ts
      );
    conn
      .prepare(
        `INSERT INTO provider_health_history (
          ts, provider_id, model_id, source, state, available, verified,
          connectivity_ok, model_available, latency_ms, error, failure_reason,
          total_requests, total_successes, total_failures, consecutive_failures,
          last_successful_inference_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ts,
        providerId,
        input.model_id ?? null,
        input.source,
        String(input.state || "NOT_VERIFIED"),
        input.available ? 1 : 0,
        input.verified ? 1 : 0,
        input.connectivity_ok == null ? null : input.connectivity_ok ? 1 : 0,
        input.model_available == null ? null : input.model_available ? 1 : 0,
        input.latency_ms ?? null,
        input.last_error ?? null,
        input.failure_reason ?? null,
        Math.max(0, Math.trunc(input.total_requests || 0)),
        Math.max(0, Math.trunc(input.total_successes || 0)),
        Math.max(0, Math.trunc(input.total_failures || 0)),
        Math.max(0, Math.trunc(input.consecutive_failures || 0)),
        input.last_successful_inference_at ?? null
      );
    providerHealthWrites++;
    if (providerHealthWrites % 100 === 0) {
      try {
        // Keep history bounded at 1000 rows per provider
        conn
          .prepare(
            `DELETE FROM provider_health_history
             WHERE provider_id = ?
               AND id NOT IN (
                 SELECT id FROM provider_health_history
                 WHERE provider_id = ?
                 ORDER BY ts DESC, id DESC
                 LIMIT 1000
               )`
          )
          .run(providerId, providerId);
      } catch {
        // trimming is best-effort; never block the insert path
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function readProviderHealthLatestDb(): PersistedProviderHealthRow[] {
  const conn = initDb();
  if (!conn) return [];
  try {
    const rows = conn.prepare(`SELECT * FROM provider_health_latest ORDER BY provider_id ASC`).all() as any[];
    return rows.map((r) => ({
      provider_id: String(r.provider_id),
      model_id: r.model_id != null ? String(r.model_id) : null,
      state: String(r.state),
      connectivity_ok: r.connectivity_ok == null ? null : Boolean(r.connectivity_ok),
      model_available: r.model_available == null ? null : Boolean(r.model_available),
      last_checked_at: r.last_checked_at != null ? Number(r.last_checked_at) : null,
      last_successful_inference_at: r.last_successful_inference_at != null ? Number(r.last_successful_inference_at) : null,
      last_failure_at: r.last_failure_at != null ? Number(r.last_failure_at) : null,
      verified_at: r.verified_at != null ? Number(r.verified_at) : null,
      expires_at: r.expires_at != null ? Number(r.expires_at) : null,
      latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
      last_error: r.last_error != null ? String(r.last_error) : null,
      failure_reason: r.failure_reason != null ? String(r.failure_reason) : null,
      consecutive_failures: Number(r.consecutive_failures || 0),
      total_requests: Number(r.total_requests || 0),
      total_successes: Number(r.total_successes || 0),
      total_failures: Number(r.total_failures || 0),
      updated_at: Number(r.updated_at || 0),
    }));
  } catch {
    return [];
  }
}

export function readProviderHealthHistoryDb(opts?: {
  providerId?: string | null;
  limit?: number;
}): ProviderHealthHistoryRow[] {
  const conn = initDb();
  if (!conn) return [];
  try {
    const limit = Math.max(1, Math.min(Math.trunc(Number(opts?.limit) || 100), 500));
    const pid = opts?.providerId ? String(opts.providerId).trim().toLowerCase() : null;
    const rows = pid
      ? (conn
          .prepare(`SELECT * FROM provider_health_history WHERE provider_id = ? ORDER BY ts DESC, id DESC LIMIT ?`)
          .all(pid, limit) as any[])
      : (conn
          .prepare(`SELECT * FROM provider_health_history ORDER BY ts DESC, id DESC LIMIT ?`)
          .all(limit) as any[]);
    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      provider_id: String(r.provider_id),
      model_id: r.model_id != null ? String(r.model_id) : null,
      source: String(r.source),
      state: String(r.state),
      available: Boolean(r.available),
      verified: Boolean(r.verified),
      connectivity_ok: r.connectivity_ok == null ? null : Boolean(r.connectivity_ok),
      model_available: r.model_available == null ? null : Boolean(r.model_available),
      latency_ms: r.latency_ms != null ? Number(r.latency_ms) : null,
      error: r.error != null ? String(r.error) : null,
      failure_reason: r.failure_reason != null ? String(r.failure_reason) : null,
      total_requests: Number(r.total_requests || 0),
      total_successes: Number(r.total_successes || 0),
      total_failures: Number(r.total_failures || 0),
      consecutive_failures: Number(r.consecutive_failures || 0),
      last_successful_inference_at: r.last_successful_inference_at != null ? Number(r.last_successful_inference_at) : null,
    }));
  } catch {
    return [];
  }
}

/**
 * Consistent SQLite backup via VACUUM INTO (includes committed WAL content).
 * Returns the destination path. Throws on failure — callers must handle.
 */
export function backupDatabase(destPath: string): string {
  const conn = initDb();
  if (!conn) throw new Error(`SQLite unavailable${dbLastError ? `: ${dbLastError}` : ""}`);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const escaped = destPath.replace(/'/g, "''");
  conn.exec(`VACUUM INTO '${escaped}'`);
  return destPath;
}

/** Returns 'ok' or the first corruption report line(s) from PRAGMA integrity_check. */
export function checkDatabaseIntegrity(): string {
  const conn = initDb();
  if (!conn) return `unavailable${dbLastError ? `: ${dbLastError}` : ""}`;
  try {
    const rows = conn.prepare("PRAGMA integrity_check").all() as any[];
    const msgs = rows.map((r) => String(r?.integrity_check ?? "")).filter(Boolean);
    return msgs.length ? msgs.join("; ") : "ok";
  } catch (err: any) {
    return `check failed: ${String(err?.message || err).slice(0, 200)}`;
  }
}

export function closeDb(): void {
  resetSyncCaches();
  dbPathResolved = null;
  neuralEventWrites = 0;
  signalWrites = 0;
  signalOutcomeWrites = 0;
  consensusWrites = 0;
  providerHealthWrites = 0;
  if (!db) return;
  try {
    db.close();
  } catch {
    // ignore close errors
  }
  db = null;
}
