/**
 * Phase: secure credential storage.
 * Covers first-time store/retrieve, replacement, invalid ciphertext, backend
 * reporting, legacy .master.key migration (success + failure), Electron
 * unavailability fallback, and the absence of any renderer credential surface.
 * Never prints secret values.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { closeDb } from "../server/db.ts";
import {
  SecretVault,
  registerMasterKeyBackend,
  resetSecretKeyCache,
  getSecretMigrationStatus,
  redactSecrets,
  type EncryptedVault,
} from "../server/secrets.ts";

/** Fresh isolated data dir for BOTH the vault files and the SQLite kv store. */
function tmpDir(prefix = "calvault-"): string {
  closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.CALIBRAIN_DATA_DIR = dir;
  return dir;
}

function legacyEncrypt(keyHex: string, value: string) {
  const key = Buffer.from(keyHex, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("hex") };
}

test("credentials: first-time store, retrieve, replace roundtrip", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const vault = new SecretVault(dir);
  vault.setMany({ BINANCE_API_KEY: "key-one", GEMINI_API_KEY: "gem-one" });
  let all = vault.getAll();
  assert.equal(all.BINANCE_API_KEY, "key-one");
  assert.equal(all.GEMINI_API_KEY, "gem-one");

  vault.setMany({ BINANCE_API_KEY: "key-two" });
  all = vault.getAll();
  assert.equal(all.BINANCE_API_KEY, "key-two");
  assert.equal(all.GEMINI_API_KEY, "gem-one"); // untouched entries preserved

  vault.setMany({ GEMINI_API_KEY: "" });
  all = vault.getAll();
  assert.equal(all.GEMINI_API_KEY, undefined);
  assert.equal(all.BINANCE_API_KEY, "key-two");
});

test("credentials: invalid ciphertext entries are skipped, not fatal", () => {
  resetSecretKeyCache();
  const prev = process.env.CALIBRAIN_MASTER_KEY;
  process.env.CALIBRAIN_MASTER_KEY = "fixed-test-key-for-cipher-test";
  try {
    const dir = tmpDir();
    const vault = new SecretVault(dir);
    vault.setMany({ GOOD: "visible" });

    const vaultPath = path.join(dir, "secrets.enc.json");
    const raw = JSON.parse(fs.readFileSync(vaultPath, "utf8"));
    raw.entries.BAD = { iv: "00".repeat(12), tag: "00".repeat(16), data: "deadbeef" };
    fs.writeFileSync(vaultPath, JSON.stringify(raw));

    // Point the vault at a dir whose DB has no vault so the tampered file is authoritative
    closeDb();
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "calvault-file-"));
    process.env.CALIBRAIN_DATA_DIR = dir2;
    fs.copyFileSync(vaultPath, path.join(dir2, "secrets.enc.json"));
    const vault2 = new SecretVault(dir2);
    const all = vault2.getAll();
    assert.equal(all.GOOD, "visible");
    assert.equal(all.BAD, undefined);
  } finally {
    if (prev === undefined) delete process.env.CALIBRAIN_MASTER_KEY;
    else process.env.CALIBRAIN_MASTER_KEY = prev;
    resetSecretKeyCache();
  }
});

test("credentials: backend info reports real security level (never claims Keychain in plain node)", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const vault = new SecretVault(dir);
  vault.setMany({ K: "v" });
  const info = vault.backendInfo();
  assert.equal(info.id, "machine-derived");
  assert.match(info.securityLevel, /NOT OS Keychain/i);
});

test("credentials: CALIBRAIN_MASTER_KEY env takes precedence and is reported as env", () => {
  resetSecretKeyCache();
  const prev = process.env.CALIBRAIN_MASTER_KEY;
  process.env.CALIBRAIN_MASTER_KEY = "test-master-material";
  try {
    const dir = tmpDir();
    const vault = new SecretVault(dir);
    vault.setMany({ K: "v" });
    assert.equal(vault.backendInfo().id, "env");
    assert.equal(vault.getAll().K, "v");
  } finally {
    if (prev === undefined) delete process.env.CALIBRAIN_MASTER_KEY;
    else process.env.CALIBRAIN_MASTER_KEY = prev;
    resetSecretKeyCache();
  }
});

test("credentials: registered backend (Electron safeStorage stand-in) is used and reported", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const fakeKey = crypto.randomBytes(32);
  registerMasterKeyBackend({
    id: "electron-safe-storage",
    securityLevel: "Electron safeStorage (macOS Keychain-backed)",
    getKey: () => fakeKey,
  });
  try {
    const vault = new SecretVault(dir);
    vault.setMany({ K: "v" });
    assert.equal(vault.backendInfo().id, "electron-safe-storage");
    assert.equal(vault.getAll().K, "v");
    // ciphertext on disk must not contain plaintext value or raw key hex
    const disk = fs.readFileSync(path.join(dir, "secrets.enc.json"), "utf8");
    assert.ok(!disk.includes(fakeKey.toString("hex")));
  } finally {
    resetSecretKeyCache();
  }
});

test("credentials: backend returning null falls back to machine-derived (documented, not plaintext)", () => {
  resetSecretKeyCache();
  registerMasterKeyBackend({ id: "broken", securityLevel: "unavailable", getKey: () => null });
  try {
    const dir = tmpDir();
    const vault = new SecretVault(dir);
    vault.setMany({ K: "v" });
    assert.equal(vault.backendInfo().id, "machine-derived");
    assert.equal(vault.getAll().K, "v");
  } finally {
    resetSecretKeyCache();
  }
});

test("credentials: legacy .master.key + secrets.enc.json migrates without data loss", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const legacyKeyHex = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(dir, ".master.key"), legacyKeyHex + "\n", { mode: 0o600 });
  const vaultFile: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: {
      BINANCE_API_KEY: legacyEncrypt(legacyKeyHex, "legacy-binance"),
      GEMINI_API_KEY: legacyEncrypt(legacyKeyHex, "legacy-gemini"),
    },
  };
  fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify(vaultFile, null, 2), { mode: 0o600 });

  const vault = new SecretVault(dir);
  const all = vault.getAll(); // triggers migration
  assert.equal(all.BINANCE_API_KEY, "legacy-binance");
  assert.equal(all.GEMINI_API_KEY, "legacy-gemini");

  const status = getSecretMigrationStatus();
  assert.equal(status.ok, true);
  assert.match(status.message || "", /migrated 2 credential/);

  assert.ok(!fs.existsSync(path.join(dir, ".master.key")));
  const retired = fs.readdirSync(dir).filter((f) => f.startsWith(".master.key.migrated-"));
  assert.equal(retired.length, 1);

  const vault2 = new SecretVault(dir);
  assert.equal(vault2.getAll().BINANCE_API_KEY, "legacy-binance");
});

test("credentials: failed migration preserves old key file and reports error", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const legacyKeyHex = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(dir, ".master.key"), legacyKeyHex + "\n", { mode: 0o600 });
  const vaultFile: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: {
      BINANCE_API_KEY: { iv: "00".repeat(12), tag: "00".repeat(16), data: "deadbeef" }, // undecryptable
    },
  };
  const vaultPath = path.join(dir, "secrets.enc.json");
  fs.writeFileSync(vaultPath, JSON.stringify(vaultFile), { mode: 0o600 });
  const before = fs.readFileSync(vaultPath, "utf8");

  const vault = new SecretVault(dir);
  vault.getAll(); // triggers failed migration attempt

  const status = getSecretMigrationStatus();
  assert.equal(status.ok, false);
  assert.ok(fs.existsSync(path.join(dir, ".master.key")));
  assert.equal(fs.readFileSync(vaultPath, "utf8"), before);
});

test("credentials: renderer has no IPC/preload surface for secrets", () => {
  const mainSrc = fs.readFileSync(path.join(process.cwd(), "electron/main.ts"), "utf8");
  assert.ok(!mainSrc.includes("ipcMain"), "electron/main.ts must not expose ipcMain credential handlers");
  assert.ok(!mainSrc.includes("preload"), "no preload bridge should be required for credentials");
  const dir = path.join(process.cwd(), "electron");
  for (const f of fs.readdirSync(dir)) {
    if (f.endsWith(".ts")) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      assert.ok(!src.includes("contextBridge"), `${f} must not expose contextBridge`);
    }
  }
});

test("credentials: redactSecrets masks key material patterns", () => {
  const msg = redactSecrets("signature=abc123 Bearer tok.secret.value AIzaSyD-1234567890abcdefghijklmnop api_key=SECRETVAL123456");
  assert.ok(!msg.includes("abc123"));
  assert.ok(!msg.includes("tok.secret.value"));
  assert.ok(!msg.includes("AIzaSyD-1234567890abcdefghijklmnop"));
  assert.ok(!msg.includes("SECRETVAL123456"));
  assert.ok(msg.includes("[REDACTED"));
});
