/**
 * Electron main-process credential backend.
 *
 * The vault master key is generated once as 32 random bytes, then stored ONLY
 * as a safeStorage-encrypted blob (`master.key.bin`) inside the data dir.
 * safeStorage delegates to the macOS Keychain (or the platform equivalent), so
 * the wrapping key never exists in plaintext on disk. Decryption happens solely
 * inside this trusted main process — the renderer has no IPC surface for
 * credentials and never sees key material.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import { registerMasterKeyBackend, type MasterKeyBackend } from "../server/secrets.ts";

const KEY_BLOB = "master.key.bin";

export function electronSecretBackend(dataDir: string): MasterKeyBackend {
  const blobPath = path.join(dataDir, KEY_BLOB);
  return {
    id: "electron-safe-storage",
    securityLevel: "Electron safeStorage (macOS Keychain-backed)",
    getKey(): Buffer | null {
      if (!safeStorage.isEncryptionAvailable()) return null;
      try {
        fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
        if (fs.existsSync(blobPath)) {
          const plain = safeStorage.decryptString(fs.readFileSync(blobPath));
          const key = Buffer.from(plain.trim(), "hex");
          return key.length === 32 ? key : null;
        }
        const key = crypto.randomBytes(32);
        const blob = safeStorage.encryptString(key.toString("hex"));
        const tmp = `${blobPath}.tmp.${process.pid}`;
        fs.writeFileSync(tmp, blob, { mode: 0o600 });
        fs.renameSync(tmp, blobPath);
        return key;
      } catch {
        return null;
      }
    },
  };
}

export function registerElectronSecrets(dataDir: string): void {
  registerMasterKeyBackend(electronSecretBackend(dataDir));
}
