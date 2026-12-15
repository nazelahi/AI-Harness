import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readVaultFromDb, writeVaultToDb } from "./db.ts";

const SECRETS_DIR = process.env.CALIBRAIN_DATA_DIR?.trim() || path.resolve(process.cwd(), ".data");
const MASTER_KEY_FILE = path.join(SECRETS_DIR, ".master.key");
const VAULT_FILE = path.join(SECRETS_DIR, "secrets.enc.json");

export interface EncryptedVault {
  version: 1;
  updated_at: number;
  entries: Record<string, { iv: string; tag: string; data: string }>;
}

function getOrCreateMasterKey(dir = SECRETS_DIR): Buffer {
  const envKey = (process.env.CALIBRAIN_MASTER_KEY || "").trim();
  if (envKey) {
    return crypto.createHash("sha256").update(envKey).digest();
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyPath = path.join(dir, ".master.key");
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, "utf-8").trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, "hex");
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString("hex") + "\n", { mode: 0o600 });
  return key;
}

export class SecretVault {
  private dir: string;
  private vaultPath: string;

  constructor(baseDir = SECRETS_DIR, fileName = "secrets.enc.json") {
    this.dir = baseDir;
    this.vaultPath = path.join(baseDir, fileName);
  }

  private readVault(): EncryptedVault {
    try {
      const dbRaw = readVaultFromDb();
      if (dbRaw) {
        const parsed = JSON.parse(dbRaw);
        if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === "object") {
          return parsed as EncryptedVault;
        }
      }
      if (!fs.existsSync(this.vaultPath)) {
        return { version: 1, updated_at: Date.now() / 1000, entries: {} };
      }
      const raw = fs.readFileSync(this.vaultPath, "utf-8");
      const parsed = JSON.parse(raw);
      if (parsed?.version === 1 && parsed.entries && typeof parsed.entries === "object") {
        return parsed as EncryptedVault;
      }
    } catch {
      // fall through to empty vault
    }
    return { version: 1, updated_at: Date.now() / 1000, entries: {} };
  }

  private writeVault(vault: EncryptedVault): void {
    const json = JSON.stringify(vault, null, 2);
    writeVaultToDb(json);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.vaultPath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, json, { mode: 0o600 });
    fs.renameSync(tmp, this.vaultPath);
  }

  setMany(updates: Record<string, string>): void {
    const key = getOrCreateMasterKey(this.dir);
    const vault = this.readVault();
    for (const [name, value] of Object.entries(updates)) {
      const trimmed = String(value ?? "").trim();
      if (!trimmed) {
        delete vault.entries[name];
        continue;
      }
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(trimmed, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      vault.entries[name] = {
        iv: iv.toString("hex"),
        tag: tag.toString("hex"),
        data: encrypted.toString("hex"),
      };
    }
    vault.updated_at = Date.now() / 1000;
    this.writeVault(vault);
  }

  getAll(): Record<string, string> {
    const out: Record<string, string> = {};
    const vault = this.readVault();
    const entries = Object.entries(vault.entries);
    if (!entries.length) return out;
    const key = getOrCreateMasterKey(this.dir);
    for (const [name, entry] of entries) {
      try {
        const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(entry.iv, "hex"));
        decipher.setAuthTag(Buffer.from(entry.tag, "hex"));
        const plain = Buffer.concat([
          decipher.update(Buffer.from(entry.data, "hex")),
          decipher.final(),
        ]).toString("utf8");
        if (plain) out[name] = plain;
      } catch {
        // skip unreadable entry
      }
    }
    return out;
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
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_GEMINI_KEY]");

  return out;
}
