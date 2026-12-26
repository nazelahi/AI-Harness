import fs from "node:fs";
import path from "node:path";
import { readKvFromDb, syncSnapshotToDb, resolveDataDir } from "./db.ts";

export interface PersistedIncomeRecord {
  id: string;
  tran_id: string;
  time: number;
  symbol: string;
  income_type: string;
  income: number;
  asset: string;
  manual?: boolean;
}

export interface PersistedRiskState {
  venue?: string;
  halted_reason?: string | null;
  day_key: string;
  day_start_ts: number;
  day_start_equity: number | null;
  day_start_unrealized_pnl: number;
  day_realized_pnl: number;
  day_bot_realized_pnl: number;
  day_manual_pnl: number;
  day_commissions: number;
  day_funding_fees: number;
  day_other_adjustments: number;
  day_transfers: number;
  income_complete: boolean;
  income_warning: string | null;
  accounting_state?: "SYNCING" | "COMPLETE" | "INCOMPLETE" | "UNAVAILABLE" | "ERROR";
  accounting_error?: string | null;
  last_income_sync_ms: number | null;
  seen_income_ids: string[];
  income_ledger: PersistedIncomeRecord[];
  peak_equity: number;
  max_drawdown_pct: number;
  consecutive_losses: number;
  halt_origin: "daily_loss" | "drawdown" | "consec_losses" | "reconciliation" | "order" | "halt" | null;
}

export interface PersistedEngineState {
  version: 1;
  saved_at: number;
  day_key?: string;
  halted_reason?: string | null;
  next_id: {
    run: number;
    dec: number;
    trade: number;
    event: number;
    reading: number;
  };
  current_run_id: number | null;
  runs: any[];
  decisions: any[];
  trades: any[];
  events: any[];
  news_forecasts: any[];
  readings: [string, any[]][];
  calibrator: {
    weights: Record<string, { model: number; base: number }>;
    fitted_at: number | null;
    overrides: Record<string, boolean>;
    report: Record<string, any>;
  };
  emergency_failures?: any[];
  diagnostics?: any[];
  risk_state?: PersistedRiskState;
  risk_state_by_venue?: Record<string, PersistedRiskState>;
}

export interface PersistenceDiagnostics {
  last_save_at: number | null;
  last_save_ok: boolean;
  last_save_error: string | null;
  saves_ok: number;
  save_failures: number;
  recovered_from_backup: boolean;
  corrupt_backup_path: string | null;
  last_load_error: string | null;
  last_db_sync_error?: string | null;
}

export const STATE_VERSION = 1;

export function validatePersistedState(parsed: unknown): parsed is PersistedEngineState {
  if (!parsed || typeof parsed !== "object") return false;
  const p = parsed as Record<string, any>;
  if (p.version !== STATE_VERSION) return false;
  if (!p.next_id || typeof p.next_id !== "object") return false;
  const idKeys = ["run", "dec", "trade", "event", "reading"];
  for (const k of idKeys) {
    if (typeof p.next_id[k] !== "number" || !Number.isFinite(p.next_id[k]) || p.next_id[k] < 1) {
      return false;
    }
  }
  if (!Array.isArray(p.runs) || !Array.isArray(p.decisions) || !Array.isArray(p.trades) || !Array.isArray(p.events)) {
    return false;
  }
  if (!Array.isArray(p.news_forecasts) || !Array.isArray(p.readings)) return false;
  if (!p.calibrator || typeof p.calibrator !== "object" || !p.calibrator.weights || typeof p.calibrator.weights !== "object") {
    return false;
  }
  return true;
}

/**
 * Backward-compatible state migration. Only versions <= STATE_VERSION are
 * readable; newer files are rejected (the caller preserves them for forensics
 * and falls back to .bak / SQLite). v1 is current — future versions get an
 * explicit upgrader appended here, never a silent downgrade.
 */
export function migratePersistedState(parsed: unknown): PersistedEngineState | null {
  if (!parsed || typeof parsed !== "object") return null;
  const raw = parsed as Record<string, any>;
  const v = Number(raw.version);
  if (!Number.isFinite(v) || v < 1 || v > STATE_VERSION) return null;
  const out: Record<string, any> = { ...raw, version: STATE_VERSION };
  out.runs ??= [];
  out.decisions ??= [];
  out.trades ??= [];
  out.events ??= [];
  out.news_forecasts ??= [];
  out.readings ??= [];
  out.emergency_failures ??= [];
  out.diagnostics ??= [];
  return validatePersistedState(out) ? (out as PersistedEngineState) : null;
}

export class StatePersistence {
  readonly dir: string;
  readonly filePath: string;
  readonly backupPath: string;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private lastSavedStat: { mtimeMs: number; size: number } | null = null;
  private lastDbSyncError: string | null = null;
  private getSnapshot: (() => PersistedEngineState) | null = null;
  private onDiagnostic?: (msg: string, level: "warn" | "error") => void;
  diagnostics: PersistenceDiagnostics = {
    last_save_at: null,
    last_save_ok: true,
    last_save_error: null,
    saves_ok: 0,
    save_failures: 0,
    recovered_from_backup: false,
    corrupt_backup_path: null,
    last_load_error: null,
    last_db_sync_error: null,
  };

  constructor(
    baseDir = resolveDataDir(),
    fileName = "harness-state.json",
    onDiagnostic?: (msg: string, level: "warn" | "error") => void
  ) {
    this.dir = baseDir;
    this.filePath = path.join(baseDir, fileName);
    this.backupPath = `${this.filePath}.bak`;
    this.onDiagnostic = onDiagnostic;
  }

  bind(snapshotFn: () => PersistedEngineState, onDiagnostic?: (msg: string, level: "warn" | "error") => void) {
    this.getSnapshot = snapshotFn;
    if (onDiagnostic) this.onDiagnostic = onDiagnostic;
  }

  private tryReadAndValidate(targetPath: string): { state: PersistedEngineState | null; error: string | null } {
    try {
      if (!fs.existsSync(targetPath)) return { state: null, error: null };
      const raw = fs.readFileSync(targetPath, "utf-8");
      if (!raw.trim()) return { state: null, error: "empty state file" };
      const parsed = JSON.parse(raw);
      const migrated = migratePersistedState(parsed);
      if (!migrated) {
        return { state: null, error: "schema validation failed" };
      }
      return { state: migrated, error: null };
    } catch (err: any) {
      return { state: null, error: String(err?.message || err) };
    }
  }

  private tryReadFromDb(): PersistedEngineState | null {
    try {
      const raw = readKvFromDb("engine_state");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return migratePersistedState(parsed);
    } catch {
      return null;
    }
  }

  load(): PersistedEngineState | null {
    this.lastSavedStat = null;
    this.diagnostics.recovered_from_backup = false;
    this.diagnostics.corrupt_backup_path = null;
    this.diagnostics.last_load_error = null;

    if (!fs.existsSync(this.filePath)) {
      const bak = this.tryReadAndValidate(this.backupPath);
      if (bak.state) {
        this.diagnostics.recovered_from_backup = true;
        return bak.state;
      }
      const dbState = this.tryReadFromDb();
      if (dbState) {
        this.diagnostics.recovered_from_backup = true;
        return dbState;
      }
      return null;
    }

    const primary = this.tryReadAndValidate(this.filePath);
    if (primary.state) return primary.state;

    // Primary file exists but is corrupted or invalid schema -> preserve for forensics and recover from .bak or SQLite
    this.diagnostics.last_load_error = primary.error || "corrupted state file";
    try {
      const corruptPath = `${this.filePath}.corrupt.${Date.now()}`;
      fs.copyFileSync(this.filePath, corruptPath);
      this.diagnostics.corrupt_backup_path = corruptPath;
      const base = path.basename(this.filePath) + ".corrupt.";
      const corruptFiles = fs
        .readdirSync(this.dir)
        .filter((f) => f.startsWith(base))
        .sort();
      for (const old of corruptFiles.slice(0, Math.max(0, corruptFiles.length - 5))) {
        try {
          fs.unlinkSync(path.join(this.dir, old));
        } catch {
          // ignore cleanup failure
        }
      }
    } catch {
      // ignore forensic copy failure
    }

    const bak = this.tryReadAndValidate(this.backupPath);
    if (bak.state) {
      this.diagnostics.recovered_from_backup = true;
      return bak.state;
    }
    const dbState = this.tryReadFromDb();
    if (dbState) {
      this.diagnostics.recovered_from_backup = true;
      return dbState;
    }
    return null;
  }

  scheduleSave(delayMs = 1500) {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushNow();
    }, delayMs);
  }

  flushNow(): boolean {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.getSnapshot) return false;
    const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const snap = this.getSnapshot();
      const serialized = JSON.stringify(snap);

      // Backup existing valid primary state before replacing
      if (fs.existsSync(this.filePath)) {
        let alreadyValid = false;
        if (this.lastSavedStat) {
          try {
            const curStat = fs.statSync(this.filePath);
            alreadyValid = curStat.mtimeMs === this.lastSavedStat.mtimeMs && curStat.size === this.lastSavedStat.size;
          } catch {
            alreadyValid = false;
          }
        }
        const curValid = alreadyValid || Boolean(this.tryReadAndValidate(this.filePath).state);
        if (curValid) {
          const bakTmp = `${this.backupPath}.tmp.${process.pid}`;
          fs.copyFileSync(this.filePath, bakTmp);
          try {
            fs.chmodSync(bakTmp, 0o600);
          } catch {
            // Best-effort permissions on filesystems that disallow chmod
          }
          fs.renameSync(bakTmp, this.backupPath);
        }
      }

      const fd = fs.openSync(tmp, "w", 0o600);
      try {
        fs.writeFileSync(fd, serialized, "utf-8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.filePath);
      try {
        const nextStat = fs.statSync(this.filePath);
        this.lastSavedStat = { mtimeMs: nextStat.mtimeMs, size: nextStat.size };
      } catch {
        this.lastSavedStat = null;
      }
      try {
        syncSnapshotToDb(snap);
        this.lastDbSyncError = null;
        this.diagnostics.last_db_sync_error = null;
      } catch (dbErr: any) {
        const msg = String(dbErr?.message || dbErr).slice(0, 200);
        this.diagnostics.last_db_sync_error = msg;
        if (msg !== this.lastDbSyncError) {
          this.lastDbSyncError = msg;
          this.onDiagnostic?.(`SQLite snapshot sync failed: ${msg}`, "warn");
        }
      }
      this.dirty = false;
      this.diagnostics.last_save_at = Date.now() / 1000;
      this.diagnostics.last_save_ok = true;
      this.diagnostics.last_save_error = null;
      this.diagnostics.saves_ok += 1;
      return true;
    } catch (err: any) {
      const msg = String(err?.message || err);
      this.lastSavedStat = null;
      this.diagnostics.last_save_ok = false;
      this.diagnostics.last_save_error = msg;
      this.diagnostics.save_failures += 1;
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {}
      this.onDiagnostic?.(`State save failed: ${msg}`, "error");
      if (this.dirty) {
        this.scheduleSave(5000);
      }
      return false;
    }
  }

  /** Write a timestamped forensic backup copy of the current valid state file. */
  backupCopy(): string | null {
    const primary = this.tryReadAndValidate(this.filePath);
    if (!primary.state || !fs.existsSync(this.filePath)) return null;
    const dest = `${this.filePath}.backup.${Date.now()}`;
    fs.copyFileSync(this.filePath, dest);
    try {
      fs.chmodSync(dest, 0o600);
    } catch {
      // ignore chmod failures on filesystems that don't support POSIX modes
    }
    return dest;
  }

  clear(): void {
    this.dirty = false;
    this.lastSavedStat = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    for (const p of [this.filePath, this.backupPath]) {
      try {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch {
        // ignore
      }
    }
  }

  isDirty(): boolean {
    return this.dirty;
  }
}
