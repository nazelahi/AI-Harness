# CREDENTIAL MIGRATION VERIFICATION

**Classification: FIXED AND VERIFIED by automated tests in the final repair run. Authoritative summary: [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).**

Files: `server/secrets.ts` — `readLegacyMasterKey()`, `migrateLegacyVault()`,
`SecretVault.ensureMigrated()`, `readVault()`, `getAll()`, `setMany()`;
errors `SecretMigrationError`, `VaultCorruptError`.

## Root cause repaired

`readLegacyMasterKey()` previously returned `null` for a missing legacy key and also for an existing key that was malformed or unreadable. Migration therefore treated a damaged key as “nothing to migrate”, which could let a vault appear empty or get replaced instead of failing safely.

## Current legacy-key states

`readLegacyMasterKey()` now distinguishes:

1. **Absent** — `lstatSync` returns `ENOENT`. Migration is a no-op, so fresh installs work normally.
2. **Valid** — regular readable file containing exactly 64 hexadecimal characters (surrounding whitespace trimmed).
3. **Malformed** — file exists and is readable but content is not 64 hexadecimal characters.
4. **Unreadable** — path exists but cannot be inspected/read, or is not a readable regular file.

## Migration contract now enforced

1. Malformed or unreadable legacy keys throw `SecretMigrationError` with a clear reason and set migration status to failed.
2. This happens before `readVault`, `writeVault`, or key retirement. Existing ciphertext and key material stay untouched.
3. Error messages never contain key contents, secret values, or API credentials.
4. A genuinely missing legacy key remains a no-op for fresh installations.
5. An existing encrypted vault with a missing legacy key fails decryption with `VaultCorruptError`; it is not returned as empty and its ciphertext is not replaced.
6. Valid migration decrypts every entry with the legacy key, re-encrypts with the resolved backend key, verifies every entry in memory before writing, writes the vault, then renames `.master.key` (never deletes it).
7. The old key remains available until write and verification complete; a failure before retirement preserves it for retry.
8. `ensureMigrated()` marks the vault migrated only after success. On failure every vault operation (`getAll`, `setMany`) throws a redacted `SecretMigrationError` and retries on the next call.
9. `setMany` cannot overwrite legacy/corrupt data after a failed migration.
10. Repeated startups after successful migration are idempotent.
11. `readVault()` still throws `VaultCorruptError` for unreadable/corrupt stored vaults instead of substituting an empty vault.
12. `getAll()` still throws when every entry fails authentication; partial failure still returns valid entries.

## Test evidence

`tests/credentialStorage.test.ts`: **18 tests, 18 pass**.
Full suite: `npm test` → **149 tests, 149 pass, 0 fail, 0 skipped** (exit 0).

| Required scenario | Test | Result |
|---|---|---|
| Missing legacy key | `missing legacy key is a normal fresh install` | PASS |
| Valid legacy key | `legacy .master.key + secrets.enc.json migrates without data loss` | PASS |
| Malformed legacy key | `malformed legacy key throws SecretMigrationError, preserves data, and retries after repair` | PASS |
| Unreadable legacy key | `unreadable legacy key throws SecretMigrationError before reading or writing the vault` | PASS |
| Existing encrypted vault with missing legacy key | `existing encrypted vault with missing legacy key fails safely and stays unchanged` | PASS |
| Migration failure followed by successful retry | malformed-key test plus `failed migration throws, preserves data, and blocks vault ops` | PASS |
| Successful migration preserving every credential | valid-key test (3 entries) | PASS |
| Existing credentials readable after migration | valid-key restart check plus recovered-migration check | PASS |
| Failed decryption | `failed migration throws, preserves data, and blocks vault ops` | PASS |
| Failed write during migration | verify-before-write ordering in `migrateLegacyVault`; no fs fault injection | Code-verified only |
| Failed roundtrip verification | in-memory verify precedes `writeVault` | Code-verified only |
| Corrupt vault file / wrong shape | `corrupt vault file...` and `vault with wrong shape...` | PASS |
| All-undecryptable vs partial | `all-undecryptable entries throw; partial failure still returns good entries` | PASS |
| Repeated startup after success | `repeated startup after successful migration is idempotent` | PASS |

## Honest limitations

- “Failed write during migration” is prevented by verify-before-write ordering but was not fault-injected at the filesystem layer.
- `writeVault()` writes SQLite then the file non-atomically across the two stores; the already-migrated self-heal check handles the crash window between them.
- Unreadable-key testing uses a non-readable path (a directory at `.master.key`). OS permission-denied file access was not separately simulated.
- Electron `safeStorage` Keychain prompt behavior was not manually exercised.
