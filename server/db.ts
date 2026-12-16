import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { PersistedEngineState } from "./persistence.ts";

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

export function getDataDir(): string {
  const envDir = process.env.CALIBRAIN_DATA_DIR?.trim();
  if (envDir) return envDir;
  const legacyDir = path.join(process.cwd(), "data");
  if (fs.existsSync(path.join(legacyDir, "calibrain.db"))) return legacyDir;
  return path.resolve(process.cwd(), ".data");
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
  if (db) return db;
  try {
    // Node 22.5+ / 24 built-in SQLite (no native C++ rebuild needed for Electron)
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDb };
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
  } catch {
    // ignore db write errors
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
