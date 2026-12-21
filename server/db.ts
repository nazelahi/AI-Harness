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

export function syncSnapshotToDb(state: PersistedEngineState): void {
  const conn = initDb();
  if (!conn) {
    throw new Error(`SQLite unavailable${dbLastError ? `: ${dbLastError}` : ""}`);
  }
  try {
    conn.exec("BEGIN");
    conn
      .prepare("INSERT OR REPLACE INTO kv_state (key, value, updated_at) VALUES (?, ?, ?)")
      .run("engine_state", JSON.stringify(state), Date.now());

    const upsertTrade = conn.prepare(
      "INSERT OR REPLACE INTO trades (id, symbol, side, status, pnl, opened_at, closed_at, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    );
    for (const t of state.trades) {
      if (t && typeof t.id === "number") {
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
          JSON.stringify(t)
        );
      }
    }
    conn.exec(
      `DELETE FROM trades WHERE status IN ${TERMINAL_TRADE_STATUSES} AND id NOT IN (SELECT id FROM trades WHERE status IN ${TERMINAL_TRADE_STATUSES} ORDER BY id DESC LIMIT ${TERMINAL_TRADE_CAP})`
    );

    const upsertEvent = conn.prepare(
      "INSERT OR REPLACE INTO events (id, ts, level, msg, payload) VALUES (?, ?, ?, ?, ?)"
    );
    for (const ev of state.events) {
      if (ev && typeof ev.id === "number") {
        upsertEvent.run(
          ev.id,
          typeof ev.ts === "number" ? ev.ts : null,
          ev.level ?? null,
          ev.msg ?? null,
          JSON.stringify(ev)
        );
      }
    }
    conn.exec(`DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT ${EVENT_CAP})`);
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
  if (!db) return;
  try {
    db.close();
  } catch {
    // ignore close errors
  }
  db = null;
}
