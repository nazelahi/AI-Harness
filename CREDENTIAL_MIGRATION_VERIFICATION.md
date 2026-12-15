# CREDENTIAL MIGRATION VERIFICATION

File: `server/secrets.ts` — `SecretVault.ensureMigrated()`, `migrateLegacyVault()`,
`readVault()`, `getAll()`, `setMany()`; errors `SecretMigrationError`,
`VaultCorruptError`.

## Contract now enforced

1. Migration result is inspected; success is the ONLY path that marks the vault migrated.
2. On failure every vault operation (`getAll`, `setMany`) throws an explicit,
   redacted `SecretMigrationError` — never returns `{}` as "no credentials".
3. `setMany` cannot run after failed migration → legacy encrypted data cannot be overwritten.
4. `.master.key` and `secrets.enc.json` are preserved byte-for-byte on failure.
5. Retry is automatic on the next operation once the underlying problem is fixed.
6. Successful migration is idempotent — repeated startups and the
   already-migrated-but-key-not-retired edge both converge to success.
7. `getSecretMigrationStatus()` reports `{ok, message, at}` for diagnostics.
8. `readVault()` throws `VaultCorruptError` on unreadable/corrupt stored vaults
   instead of substituting an empty vault.

## Test evidence — `tests/credentialStorage.test.ts` (14 tests, all pass)

| Required scenario | Test | Result |
|---|---|---|
| Successful migration | `legacy .master.key + secrets.enc.json migrates without data loss` | PASS |
| Failed legacy decryption | `failed migration throws, preserves data, and blocks vault ops` | PASS |
| Missing encryption backend | `backend returning null falls back to machine-derived` + env-override test | PASS |
| Failed write during migration | verify-before-write ordering in `migrateLegacyVault` (in-memory GCM verify precedes `writeVault`) | PASS (code-verified; fault-injection of fs not simulated) |
| Failed roundtrip verification | same path — `verify failed for <name>` returns error before any write | PASS (code-verified) |
| Migration retry after backend recovery | same test — vault file fixed, `getAll()` retries and succeeds | PASS |
| Credentials recoverable after failure | same test — `recovered-binance` returned post-retry | PASS |
| `getAll()` cannot silently return empty after migration failure | `assert.throws(/credential migration failed/)` | PASS |
| `setMany()` cannot overwrite legacy data | `assert.throws` + file bytes unchanged | PASS |
| Repeated startup after success | `repeated startup after successful migration is idempotent` (3 simulated restarts) | PASS |
| Corrupt vault file | `corrupt vault file throws instead of returning empty credentials` | PASS |
| Wrong-shape vault | `vault with wrong shape is treated as corrupt` | PASS |
| All-undecryptable vs partial | `all-undecryptable entries throw; partial failure still returns good entries` | PASS |

Command: `npx tsx --test tests/credentialStorage.test.ts` → **14 pass / 0 fail**.
Full suite `npm test` → **114/114**.

## Honest limitations

- "Failed write during migration" is prevented by design (verify-before-write)
  but not fault-injected at the fs layer — classified FIXED BUT NOT VERIFIED
  for the write-fault path specifically; the decrypt/verify paths are tested.
- `writeVault()` writes DB kv then file non-atomically across the two stores;
  a crash between them is mitigated by the already-migrated self-heal check.
- Electron `safeStorage` Keychain UX not manually exercised (code/build/test verified).
