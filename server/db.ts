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

export function getDataDir(): string {
  return process.env.CALIBRAIN_DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

export function initDb(): SqliteDb | null {
  if (db) return db;
  try {
    // Node 22.5+ / 24 built-in SQLite (no native C++ rebuild needed for Electron)
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (p: string) => SqliteDb };
    const dir = getDataDir();
    fs.mkdirSync(dir, { recursive: true });
    const dbPath = path.join(dir, "calibrain.db");
    db = new DatabaseSync(dbPath);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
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
    return db;
  } catch {
    return null;
  }
}

export function syncSnapshotToDb(state: PersistedEngineState): void {
  const conn = initDb();
  if (!conn) return;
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
        upsertTrade.run(
          t.id,
          t.symbol ?? null,
          t.side ?? null,
          t.status ?? null,
          typeof t.pnl === "number" ? t.pnl : null,
          typeof t.opened_at === "number" ? t.opened_at : null,
          typeof t.closed_at === "number" ? t.closed_at : null,
          JSON.stringify(t)
        );
      }
    }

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
    conn.exec("COMMIT");
  } catch {
    try {
      conn.exec("ROLLBACK");
    } catch {
      // ignore rollback errors
    }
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
  writeKvToDb("secrets_vault", vaultJson);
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
