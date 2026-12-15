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

import { closeDb, writeKvToDb } from "../server/db.ts";
import {
  SecretVault,
  SecretMigrationError,
  VaultCorruptError,
  migrateLegacyVault,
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

test("credentials: missing legacy key is a normal fresh install", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const vault = new SecretVault(dir);
  assert.deepEqual(vault.getAll(), {}, "fresh install with no legacy key has no credentials");
  vault.setMany({ GEMINI_API_KEY: "fresh-value" });
  assert.equal(vault.getAll().GEMINI_API_KEY, "fresh-value");
  assert.ok(!fs.existsSync(path.join(dir, ".master.key")), "fresh install never creates a legacy key");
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
      BINANCE_API_SECRET: legacyEncrypt(legacyKeyHex, "legacy-secret"),
      GEMINI_API_KEY: legacyEncrypt(legacyKeyHex, "legacy-gemini"),
    },
  };
  fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify(vaultFile, null, 2), { mode: 0o600 });

  const vault = new SecretVault(dir);
  const all = vault.getAll(); // triggers migration
  assert.equal(all.BINANCE_API_KEY, "legacy-binance");
  assert.equal(all.BINANCE_API_SECRET, "legacy-secret");
  assert.equal(all.GEMINI_API_KEY, "legacy-gemini");

  const status = getSecretMigrationStatus();
  assert.equal(status.ok, true);
  assert.match(status.message || "", /migrated 3 credential/);

  assert.ok(!fs.existsSync(path.join(dir, ".master.key")));
  const retired = fs.readdirSync(dir).filter((f) => f.startsWith(".master.key.migrated-"));
  assert.equal(retired.length, 1);

  const vault2 = new SecretVault(dir);
  const afterRestart = vault2.getAll();
  assert.equal(afterRestart.BINANCE_API_KEY, "legacy-binance");
  assert.equal(afterRestart.BINANCE_API_SECRET, "legacy-secret");
  assert.equal(afterRestart.GEMINI_API_KEY, "legacy-gemini");
});

test("credentials: malformed legacy key throws SecretMigrationError, preserves data, and retries after repair", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const legacyKeyHex = crypto.randomBytes(32).toString("hex");
  const keyPath = path.join(dir, ".master.key");
  const vaultPath = path.join(dir, "secrets.enc.json");
  const badKeyContents = "not-a-valid-hex-key\n";
  fs.writeFileSync(keyPath, badKeyContents, { mode: 0o600 });
  const vaultFile: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: { BINANCE_API_KEY: legacyEncrypt(legacyKeyHex, "still-encrypted") },
  };
  fs.writeFileSync(vaultPath, JSON.stringify(vaultFile, null, 2), { mode: 0o600 });
  const vaultBefore = fs.readFileSync(vaultPath, "utf8");

  const vault = new SecretVault(dir);
  for (const call of [() => vault.getAll(), () => vault.setMany({ GEMINI_API_KEY: "new" })]) {
    assert.throws(call, (e: any) =>
      e instanceof SecretMigrationError &&
      /malformed/.test(e.message) &&
      !e.message.includes("not-a-valid-hex-key")
    );
  }
  assert.equal(fs.readFileSync(vaultPath, "utf8"), vaultBefore, "encrypted vault must stay byte-identical");
  assert.equal(fs.readFileSync(keyPath, "utf8"), badKeyContents, "malformed key file must be preserved");
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".master.key.migrated-")).length, 0);
  assert.equal(getSecretMigrationStatus().ok, false);

  // Repair the key and retry using the same vault instance.
  fs.writeFileSync(keyPath, legacyKeyHex + "\n", { mode: 0o600 });
  assert.equal(vault.getAll().BINANCE_API_KEY, "still-encrypted");
  assert.equal(getSecretMigrationStatus().ok, true);
});

test("credentials: unreadable legacy key throws SecretMigrationError before reading or writing the vault", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const keyPath = path.join(dir, ".master.key");
  fs.mkdirSync(keyPath); // exists, but cannot be read as a key file
  let readVaultCalled = false;
  let writeVaultCalled = false;
  assert.throws(
    () => migrateLegacyVault(dir, () => { readVaultCalled = true; throw new Error("must not read vault"); }, () => { writeVaultCalled = true; }),
    (e: any) => e instanceof SecretMigrationError && /unreadable/.test(e.message)
  );
  assert.equal(readVaultCalled, false, "vault must not be read when the legacy key is unreadable");
  assert.equal(writeVaultCalled, false, "vault must not be written when the legacy key is unreadable");
  assert.ok(fs.statSync(keyPath).isDirectory(), "unreadable key path must remain untouched");
  assert.ok(!fs.existsSync(path.join(dir, "secrets.enc.json")), "no replacement vault may be created");
});

test("credentials: existing encrypted vault with missing legacy key fails safely and stays unchanged", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const legacyKeyHex = crypto.randomBytes(32).toString("hex");
  const vaultPath = path.join(dir, "secrets.enc.json");
  const vaultFile: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: {
      BINANCE_API_KEY: legacyEncrypt(legacyKeyHex, "orphaned-binance"),
      GEMINI_API_KEY: legacyEncrypt(legacyKeyHex, "orphaned-gemini"),
    },
  };
  fs.writeFileSync(vaultPath, JSON.stringify(vaultFile, null, 2), { mode: 0o600 });
  const before = fs.readFileSync(vaultPath, "utf8");
  const vault = new SecretVault(dir);
  assert.throws(
    () => vault.getAll(),
    (e: any) => e instanceof VaultCorruptError && /failed decryption/.test(e.message)
  );
  assert.equal(fs.readFileSync(vaultPath, "utf8"), before, "orphaned ciphertext must not be replaced");
  assert.ok(!fs.existsSync(path.join(dir, ".master.key")), "missing legacy key must not be fabricated");
});

test("credentials: failed migration throws, preserves data, and blocks vault ops", () => {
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
  // getAll must NOT silently return {} — migration failure is an explicit error
  assert.throws(() => vault.getAll(), /credential migration failed/);
  // setMany must not overwrite legacy data after a failed migration
  assert.throws(() => vault.setMany({ NEW_KEY: "x" }), /credential migration failed/);
  assert.equal(fs.readFileSync(vaultPath, "utf8"), before);

  const status = getSecretMigrationStatus();
  assert.equal(status.ok, false);
  assert.ok(fs.existsSync(path.join(dir, ".master.key")));

  // Recovery: replace the vault with a properly legacy-encrypted one, retry succeeds
  const fixed: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: {
      BINANCE_API_KEY: legacyEncrypt(legacyKeyHex, "recovered-binance"),
      GEMINI_API_KEY: legacyEncrypt(legacyKeyHex, "recovered-gemini"),
    },
  };
  fs.writeFileSync(vaultPath, JSON.stringify(fixed), { mode: 0o600 });
  const all = vault.getAll(); // retries migration automatically
  assert.equal(all.BINANCE_API_KEY, "recovered-binance");
  assert.equal(all.GEMINI_API_KEY, "recovered-gemini");
  assert.equal(getSecretMigrationStatus().ok, true);
  assert.equal(new SecretVault(dir).getAll().GEMINI_API_KEY, "recovered-gemini", "credentials stay readable after migration");
});

test("credentials: corrupt vault file throws instead of returning empty credentials", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "secrets.enc.json"), "{not valid json!!!", { mode: 0o600 });
  const vault = new SecretVault(dir);
  assert.throws(() => vault.getAll(), /corrupt|unreadable/i);
  assert.throws(() => vault.setMany({ K: "v" }), /corrupt|unreadable/i);
  // original corrupt file is preserved, not overwritten
  assert.equal(fs.readFileSync(path.join(dir, "secrets.enc.json"), "utf8"), "{not valid json!!!");
});

test("credentials: vault with wrong shape is treated as corrupt, not empty", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify({ version: 2, entries: {} }), { mode: 0o600 });
  const vault = new SecretVault(dir);
  assert.throws(() => vault.getAll(), /corrupt|unreadable/i);
});

test("credentials: all-undecryptable entries throw; partial failure still returns good entries", () => {
  resetSecretKeyCache();
  const prev = process.env.CALIBRAIN_MASTER_KEY;
  process.env.CALIBRAIN_MASTER_KEY = "fixed-test-key-for-cipher-test";
  try {
    const dir = tmpDir();
    const vault = new SecretVault(dir);
    vault.setMany({ GOOD: "visible", ALSO_BAD: "x" });

    const vaultPath = path.join(dir, "secrets.enc.json");
    const raw = JSON.parse(fs.readFileSync(vaultPath, "utf8"));
    // Corrupt EVERY entry and write it back before copying to the isolated dir
    for (const k of Object.keys(raw.entries)) {
      raw.entries[k] = { iv: "00".repeat(12), tag: "00".repeat(16), data: "deadbeef" };
    }
    fs.writeFileSync(vaultPath, JSON.stringify(raw));
    closeDb();
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "calvault-allbad-"));
    process.env.CALIBRAIN_DATA_DIR = dir2;
    fs.copyFileSync(vaultPath, path.join(dir2, "secrets.enc.json"));
    const vault2 = new SecretVault(dir2);
    assert.throws(() => vault2.getAll(), /failed decryption/);

    // Partial: one good + one bad still returns the good one
    const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "calvault-partial-"));
    process.env.CALIBRAIN_DATA_DIR = dir3;
    const vault3 = new SecretVault(dir3);
    vault3.setMany({ GOOD: "visible" });
    const vp3 = path.join(dir3, "secrets.enc.json");
    const raw3 = JSON.parse(fs.readFileSync(vp3, "utf8"));
    raw3.entries.BAD = { iv: "00".repeat(12), tag: "00".repeat(16), data: "deadbeef" };
    const tamperedJson = JSON.stringify(raw3);
    fs.writeFileSync(vp3, tamperedJson);
    // DB kv is authoritative when present — write the same tampered vault there
    writeKvToDb("secrets_vault", tamperedJson);
    closeDb();
    process.env.CALIBRAIN_DATA_DIR = dir3;
    const vault4 = new SecretVault(dir3);
    const all = vault4.getAll();
    assert.equal(all.GOOD, "visible");
    assert.equal(all.BAD, undefined);
  } finally {
    if (prev === undefined) delete process.env.CALIBRAIN_MASTER_KEY;
    else process.env.CALIBRAIN_MASTER_KEY = prev;
    resetSecretKeyCache();
  }
});

test("credentials: repeated startup after successful migration is idempotent", () => {
  resetSecretKeyCache();
  const dir = tmpDir();
  const legacyKeyHex = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(dir, ".master.key"), legacyKeyHex + "\n", { mode: 0o600 });
  const vaultFile: EncryptedVault = {
    version: 1,
    updated_at: Date.now() / 1000,
    entries: { K: legacyEncrypt(legacyKeyHex, "v1") },
  };
  fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify(vaultFile), { mode: 0o600 });

  let firstStatusOk: boolean | null = null;
  for (let i = 0; i < 3; i++) {
    resetSecretKeyCache(); // simulate restart
    const vault = new SecretVault(dir);
    assert.equal(vault.getAll().K, "v1");
    const st = getSecretMigrationStatus();
    if (i === 0) firstStatusOk = st.ok;
    else assert.notEqual(st.ok, false, "post-migration restarts must not report failure");
  }
  assert.equal(firstStatusOk, true);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith(".master.key.migrated-")).length, 1);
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
