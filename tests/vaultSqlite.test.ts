import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDb, getDbPath } from "../server/db.ts";
import { SecretVault } from "../server/secrets.ts";

test("vault: SQLite unavailable but file writable succeeds", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-vault-"));
  const dataDir = path.join(dir, "db-as-file");
  fs.writeFileSync(dataDir, "not a dir");
  const prev = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dataDir;
  closeDb();
  try {
    const vault = new SecretVault(dir);
    vault.setMany({ K: "v" });
    assert.equal(vault.getAll().K, "v");
    assert.equal(fs.existsSync(path.join(dir, "secrets.enc.json")), true);
  } finally {
    closeDb();
    if (prev === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prev;
  }
});

test("vault: file write failure throws", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-vault-"));
  const baseFile = path.join(dir, "not-a-dir");
  fs.writeFileSync(baseFile, "x");
  assert.throws(() => {
    const vault = new SecretVault(baseFile);
    vault.setMany({ K: "v" });
  });
});

test("vault: DB write failure with valid file reads newer file vault", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-vault-"));
  const prev = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    const vault = new SecretVault(dir);
    vault.setMany({ K: "v1" });
    const dbPath = getDbPath();
    try { fs.chmodSync(dbPath, 0o444); } catch {}
    closeDb();
    vault.setMany({ K: "v2" });
    assert.equal(vault.getAll().K, "v2");
  } finally {
    try { fs.chmodSync(getDbPath(), 0o644); } catch {}
    closeDb();
    if (prev === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prev;
  }
});