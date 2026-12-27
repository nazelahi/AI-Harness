import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readVaultFromDb, writeVaultToDb, resolveDataDir } from "./db.ts";
const LEGACY_MASTER_KEY_FILE = ".master.key";
const SAFE_STORAGE_KEY_FILE = "master.key.bin";

export interface EncryptedVault {
  version: 1;
  updated_at: number;
  entries: Record<string, { iv: string; tag: string; data: string }>;
}

/**
 * A master-key backend produces the 32-byte AES key that protects the vault.
 * Backends never expose the key to the renderer or to logs.
 */
export interface MasterKeyBackend {
  /** Stable identifier, e.g. "env", "electron-safe-storage", "machine-derived". */
  id: string;
  /** Human-readable security level for diagnostics/UI. */
  securityLevel: string;
  /** Return the raw 32-byte key, or null when this backend is unavailable. */
  getKey(): Buffer | null;
}

let registeredBackend: MasterKeyBackend | null = null;
let migrationStatus: { ok: boolean | null; message: string | null; at: number | null } = {
  ok: null,
  message: null,
  at: null,
};

/** Called once at process start (Electron main) before any vault access. */
export function registerMasterKeyBackend(backend: MasterKeyBackend): void {
  registeredBackend = backend;
}

export function getMasterKeyBackendInfo(): { id: string; securityLevel: string } | null {
  return registeredBackend ? { id: registeredBackend.id, securityLevel: registeredBackend.securityLevel } : null;
}

export function getSecretMigrationStatus() {
  return { ...migrationStatus };
}

function sha256Key(material: string): Buffer {
  return crypto.createHash("sha256").update(material).digest();
}

type LegacyMasterKeyState =
  | { status: "absent" }
  | { status: "valid"; key: Buffer }
  | { status: "malformed"; reason: string }
  | { status: "unreadable"; reason: string };

/**
 * Distinguish a genuinely absent legacy key from an existing key that is
 * malformed or unreadable. A damaged key must never look like a fresh install.
 * Error reasons never include key contents.
 */
function readLegacyMasterKey(dir: string): LegacyMasterKeyState {
  const keyPath = path.join(dir, LEGACY_MASTER_KEY_FILE);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(keyPath);
  } catch (err: any) {
    if (err?.code === "ENOENT") return { status: "absent" };
    return { status: "unreadable", reason: `legacy master key file cannot be inspected (${err?.code || "I/O error"})` };
  }
  if (!stat.isFile() && !stat.isSymbolicLink()) {
    return { status: "unreadable", reason: "legacy master key path is unreadable (not a regular file)" };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(keyPath, "utf-8");
  } catch (err: any) {
    return { status: "unreadable", reason: `legacy master key file cannot be read (${err?.code || "I/O error"})` };
  }
  const trimmed = raw.trim();
  if (!/^[0-9a-f]{64}$/i.test(trimmed)) {
    return { status: "malformed", reason: "legacy master key file is malformed (expected 64 hexadecimal characters)" };
  }
  return { status: "valid", key: Buffer.from(trimmed, "hex") };
}

/** Best-effort OS machine identifier. Never throws; "" when unavailable. */
function machineId(): string {
  try {
    if (process.platform === "darwin") {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (m) return m[1];
    } else if (process.platform === "linux") {
      for (const p of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
        try {
          const v = fs.readFileSync(p, "utf8").trim();
          if (v) return v;
        } catch { /* try next */ }
      }
    } else if (process.platform === "win32") {
      const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], {
        encoding: "utf8",
        timeout: 3000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = out.match(/MachineGuid\s+REG_SZ\s+([0-9a-f-]+)/i);
      if (m) return m[1];
    }
  } catch {
    // fall through
  }
  return "";
}

/**
 * Non-Electron fallback: derive the vault key from the OS machine identity and
 * the data directory. The key is NEVER written to disk — it is recomputed at
 * each start. Security level: protects the vault against data-directory-only
 * exfiltration; does NOT protect against full compromise of the machine
 * (attacker on the same host can re-derive it). This is explicitly NOT
 * OS-Keychain protection.
 */
function machineDerivedBackend(dir: string): MasterKeyBackend {
  return {
    id: "machine-derived",
    securityLevel: "machine-derived key (non-Electron; data-dir exfiltration resistant, NOT OS Keychain)",
    getKey() {
      const mid = machineId();
      // Machine identity only — deliberately NOT the data dir, so a copied or
      // relocated .data directory keeps working on the same machine while the
      // key still never exists on disk.
      let material: string;
      if (mid) {
        material = `calibrain|${mid}|vault`;
      } else {
        let user = "unknown";
        try {
          user = os.userInfo().username || "unknown";
        } catch {
          user = process.env.USER || process.env.LOGNAME || "unknown";
        }
        material = `calibrain|${os.hostname()}|${user}|vault`;
      }
      return crypto.scryptSync(material, "calibrain-vault-salt", 32);
    },
  };
}

function resolveBackendKey(dir: string): { key: Buffer; backendId: string } {
  const envKey = (process.env.CALIBRAIN_MASTER_KEY || "").trim();
  if (envKey) return { key: sha256Key(envKey), backendId: "env" };
  if (registeredBackend) {
    const k = registeredBackend.getKey();
    if (!k || k.length !== 32) {
      throw new Error("Registered credential backend is unavailable or returned an invalid key");
    }
    return { key: k, backendId: registeredBackend.id };
  }
  const k = machineDerivedBackend(dir).getKey();
  if (k) return { key: k, backendId: "machine-derived" };
  throw new Error("No credential encryption backend available (set CALIBRAIN_MASTER_KEY or run under Electron)");
}

const keyCache = new Map<string, { key: Buffer; backendId: string }>();

function getMasterKey(dir: string): { key: Buffer; backendId: string } {
  const cached = keyCache.get(dir);
  if (cached) return cached;
  const resolved = resolveBackendKey(dir);
  keyCache.set(dir, resolved);
  return resolved;
}

/** Test hook: clear cached keys and backend registration. */
export function resetSecretKeyCache(): void {
  keyCache.clear();
  registeredBackend = null;
  migrationStatus = { ok: null, message: null, at: null };
}

function decryptEntry(key: Buffer, entry: { iv: string; tag: string; data: string }): string | null {
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "hex"));
    decipher.setAuthTag(Buffer.from(entry.tag, "hex"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(entry.data, "hex")),
      decipher.final(),
    ]).toString("utf8");
    return plain || null;
  } catch {
    return null;
  }
}

function encryptEntry(key: Buffer, value: string): { iv: string; tag: string; data: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: encrypted.toString("hex") };
}

/**
 * One-time migration: legacy `.master.key` file + `secrets.enc.json` vault ->
 * resolved backend key. Decrypts every entry with the legacy key, re-encrypts
 * with the new key, verifies a full roundtrip, and only then renames the old
 * key file (never deletes it). Safe to call on every start — it no-ops once
 * `.master.key` is gone.
 */
export function migrateLegacyVault(dir: string, readVault: () => EncryptedVault, writeVault: (v: EncryptedVault) => void): { migrated: boolean; entries: number; error: string | null } {
  const legacy = readLegacyMasterKey(dir);
  if (legacy.status === "absent") return { migrated: false, entries: 0, error: null };
  if (legacy.status !== "valid") {
    const message = `${legacy.reason}; legacy encrypted credentials were not modified`;
    migrationStatus = { ok: false, message, at: Date.now() / 1000 };
    throw new SecretMigrationError(message);
  }
  const legacyKey = legacy.key;

  try {
    const vault = readVault();
    const names = Object.keys(vault.entries || {});

    if (!names.length) {
      // No credentials to migrate; retire the stray key file anyway after verifying vault is empty
      const retired = path.join(dir, `${LEGACY_MASTER_KEY_FILE}.migrated-${Date.now()}`);
      fs.renameSync(path.join(dir, LEGACY_MASTER_KEY_FILE), retired);
      migrationStatus = { ok: true, message: "legacy key retired (vault empty)", at: Date.now() / 1000 };
      return { migrated: true, entries: 0, error: null };
    }

    const { key: newKey } = getMasterKey(dir);

    // Self-heal / idempotency: if every entry already decrypts under the NEW
    // backend key, a previous run wrote the vault but failed before retiring
    // the legacy key file. Finish the retirement instead of failing forever.
    const alreadyNew = names.every((n) => decryptEntry(newKey, vault.entries[n]) != null);
    if (alreadyNew) {
      try {
        const retired = path.join(dir, `${LEGACY_MASTER_KEY_FILE}.migrated-${Date.now()}`);
        fs.renameSync(path.join(dir, LEGACY_MASTER_KEY_FILE), retired);
      } catch { /* key file may already be gone */ }
      migrationStatus = { ok: true, message: "vault already on new backend; legacy key retired", at: Date.now() / 1000 };
      return { migrated: true, entries: names.length, error: null };
    }

    const migratedEntries: EncryptedVault["entries"] = {};
    for (const name of names) {
      const plain = decryptEntry(legacyKey, vault.entries[name]);
      if (plain == null) {
        migrationStatus = { ok: false, message: `entry "${name}" failed legacy decrypt`, at: Date.now() / 1000 };
        return { migrated: false, entries: 0, error: `entry ${name} failed legacy decrypt` };
      }
      migratedEntries[name] = encryptEntry(newKey, plain);
    }

    // Verify EVERY entry decrypts under the NEW key BEFORE touching storage —
    // a failed write must never leave a half-migrated vault behind.
    for (const name of names) {
      if (decryptEntry(newKey, migratedEntries[name]) == null) {
        migrationStatus = { ok: false, message: `post-migration verify failed for "${name}"`, at: Date.now() / 1000 };
        return { migrated: false, entries: 0, error: `verify failed for ${name}` };
      }
    }

    const next: EncryptedVault = { ...vault, entries: migratedEntries, updated_at: Date.now() / 1000 };
    writeVault(next);

    const retired = path.join(dir, `${LEGACY_MASTER_KEY_FILE}.migrated-${Date.now()}`);
    fs.renameSync(path.join(dir, LEGACY_MASTER_KEY_FILE), retired);
    keyCache.delete(dir); // force re-resolve is unnecessary; key already resolved, but keep cache coherent
    migrationStatus = { ok: true, message: `migrated ${names.length} credential(s) to ${getMasterKey(dir).backendId}`, at: Date.now() / 1000 };
    return { migrated: true, entries: names.length, error: null };
  } catch (err: any) {
    migrationStatus = { ok: false, message: `migration failed: ${String(err?.message || err)}`, at: Date.now() / 1000 };
    return { migrated: false, entries: 0, error: String(err?.message || err) };
  }
}

/** Credential storage is corrupt or unreadable — never treat as an empty vault. */
export class VaultCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultCorruptError";
  }
}

/** Legacy-vault migration failed; normal credential operations are blocked. */
export class SecretMigrationError extends Error {
  constructor(message: string) {
    super(`credential migration failed: ${message}`);
    this.name = "SecretMigrationError";
  }
}

export class SecretVault {
  private dir: string;
  private vaultPath: string;
  private migrated = false;
  private onDiagnostic: (msg: string) => void;

  constructor(baseDir = resolveDataDir(), fileName = "secrets.enc.json", onDiagnostic?: (msg: string) => void) {
    this.dir = baseDir;
    this.vaultPath = path.join(baseDir, fileName);
    this.onDiagnostic = onDiagnostic || ((m) => console.warn(m));
  }

  /**
   * Runs the legacy `.master.key` migration. Retries on every call until it
   * succeeds (safe: migration is idempotent), and THROWS on failure so callers
   * can never mistake "migration failed" for "no credentials stored".
   */
  private ensureMigrated(): void {
    if (this.migrated) return;
    const res = migrateLegacyVault(this.dir, () => this.readVault(), (v) => this.writeVault(v));
    if (res.error) {
      migrationStatus = { ok: false, message: res.error, at: Date.now() / 1000 };
      throw new SecretMigrationError(res.error);
    }
    this.migrated = true;
  }

  private isVaultShape(v: any): v is EncryptedVault {
    return v?.version === 1 && v.entries != null && typeof v.entries === "object";
  }

  private readVault(): EncryptedVault {
    const empty = (): EncryptedVault => ({ version: 1, updated_at: Date.now() / 1000, entries: {} });
    let dbVault: EncryptedVault | null = null;
    let dbBad = false;
    let fileVault: EncryptedVault | null = null;
    let fileBad = false;
    try {
      const dbRaw = readVaultFromDb();
      if (dbRaw) {
        const parsed = JSON.parse(dbRaw);
        if (this.isVaultShape(parsed)) dbVault = parsed;
        else dbBad = true;
      }
    } catch {
      dbBad = true;
    }
    try {
      if (fs.existsSync(this.vaultPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.vaultPath, "utf-8"));
        if (this.isVaultShape(parsed)) fileVault = parsed;
        else fileBad = true;
      }
    } catch {
      fileBad = true;
    }
    if (dbVault && fileVault) {
      return Number(fileVault.updated_at || 0) >= Number(dbVault.updated_at || 0) ? fileVault : dbVault;
    }
    if (dbVault) return dbVault;
    if (fileVault) return fileVault;
    // Stored credential material exists but cannot be read — refuse to silently
    // substitute an empty vault (that would look like "no credentials" and let
    // setMany() overwrite the real data).
    if (dbBad || fileBad) {
      throw new VaultCorruptError("stored credential vault is unreadable or corrupt");
    }
    return empty();
  }

  private writeVault(vault: EncryptedVault): void {
    const json = JSON.stringify(vault, null, 2);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.vaultPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    fs.renameSync(tmp, this.vaultPath);
    // Persist to SQLite last so a DB failure leaves the newer file authoritative.
    // SQLite is best-effort: an unavailable or failing DB must not break credential saves.
    try {
      writeVaultToDb(json);
    } catch (err: any) {
      this.onDiagnostic(`SQLite vault write failed: ${String(err?.message || err)}`);
    }
  }

  setMany(updates: Record<string, string>): void {
    this.ensureMigrated();
    const { key } = getMasterKey(this.dir);
    const vault = this.readVault();
    for (const [name, value] of Object.entries(updates)) {
      const trimmed = String(value ?? "").trim();
      if (!trimmed) {
        delete vault.entries[name];
        continue;
      }
      vault.entries[name] = encryptEntry(key, trimmed);
    }
    vault.updated_at = Date.now() / 1000;
    this.writeVault(vault);
  }

  getAll(): Record<string, string> {
    this.ensureMigrated();
    const out: Record<string, string> = {};
    const vault = this.readVault();
    const entries = Object.entries(vault.entries);
    if (!entries.length) return out;
    const { key } = getMasterKey(this.dir);
    let failed = 0;
    const failedNames: string[] = [];
    for (const [name, entry] of entries) {
      const plain = decryptEntry(key, entry);
      if (plain != null) out[name] = plain;
      else {
        failed++;
        failedNames.push(name);
      }
    }
    // If EVERY stored credential fails authentication the vault is unusable —
    // surface corruption instead of returning what looks like "no credentials".
    if (failed > 0 && failed === entries.length) {
      throw new VaultCorruptError(`all ${entries.length} stored credential(s) failed decryption`);
    }
    if (failed > 0) {
      this.onDiagnostic(`credential vault skipped ${failed} undecryptable entry(ies): ${failedNames.join(", ")}`);
    }
    return out;
  }

  /** Exposed for diagnostics/UI: which backend protects this vault. */
  backendInfo(): { id: string; securityLevel: string } {
    const { backendId } = getMasterKey(this.dir);
    if (registeredBackend && backendId === registeredBackend.id) {
      return { id: registeredBackend.id, securityLevel: registeredBackend.securityLevel };
    }
    if (backendId === "env") return { id: "env", securityLevel: "CALIBRAIN_MASTER_KEY environment variable" };
    return { id: backendId, securityLevel: machineDerivedBackend(this.dir).securityLevel };
  }
}

export const defaultVault = new SecretVault();

const SENSITIVE_ENV_NAMES = [
  "GEMINI_API_KEY",
  "BINANCE_API_KEY",
  "BINANCE_API_SECRET",
  "BINANCE_TESTNET_API_KEY",
  "BINANCE_TESTNET_API_SECRET",
  // Legacy names written by older builds; keep redacting if still present.
  "BINANCE_BINANCE_API_KEY",
  "BINANCE_BINANCE_API_SECRET",
  "BINANCE_BINANCE_TESTNET_API_KEY",
  "BINANCE_BINANCE_TESTNET_API_SECRET",
  "CALIBRAIN_ACCESS_TOKEN",
  "CALIBRAIN_MASTER_KEY",
  "CTB_SECONDARY_AI_API_KEY",
  "CTB_APPLE_BRIDGE_TOKEN",
];

export function redactSecrets(input: string, extraSecrets: string[] = []): string {
  let out = String(input || "");
  if (!out) return out;

  // Mask explicit secret values present in process.env or passed in
  const candidates = new Set<string>(extraSecrets.filter((s) => s && s.length >= 6));
  for (const name of SENSITIVE_ENV_NAMES) {
    const val = (process.env[name] || "").trim();
    if (val && val.length >= 6 && val !== "MY_GEMINI_API_KEY") candidates.add(val);
  }
  for (const secret of candidates) {
    out = out.split(secret).join("[REDACTED]");
  }

  // Mask common query/header patterns (signature=..., X-MBX-APIKEY, Bearer tokens, AIza keys)
  out = out
    .replace(/(signature=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(api[_-]?key["':=\s]+)[^\s"',;&]+/gi, "$1[REDACTED]")
    .replace(/(api[_-]?secret["':=\s]+)[^\s"',;&]+/gi, "$1[REDACTED]")
    .replace(/(x-calibrain-token["':=\s]+)[^\s"',;&]+/gi, "$1[REDACTED]")
    .replace(/(passcode["':=\s]+)[^\s"',;&]+/gi, "$1[REDACTED]")
    .replace(/([?&]token=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_GEMINI_KEY]");

  return out;
}
