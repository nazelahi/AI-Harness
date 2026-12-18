# FINAL PATCH CHANGELOG

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> The 114-test count and the real Binance Testnet claim in this file belong to an earlier phase and are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 tests passed, 0 failed; no Binance Testnet or live order was executed in that run.

Scope: three targeted repairs from the latest independent audit — credential
migration fail-safety, testnet lifecycle ownership safety, reproducible
installs. No architecture/UI/trading-module changes.

## FIX 1 — Credential migration must fail safely (`server/secrets.ts`)

| Change | Detail |
|---|---|
| `ensureMigrated()` | No longer latches `migrated=true` before verifying. Calls `migrateLegacyVault()`, inspects the result, and **throws `SecretMigrationError`** on failure — retried automatically on the next vault operation (safe retry). |
| New error types | `SecretMigrationError` (migration failed — ops blocked) and `VaultCorruptError` (stored vault unreadable). Both exported. |
| `readVault()` | No longer swallows corruption into an empty vault. Distinguishes "nothing stored" (legit empty) from "stored but unparseable/wrong-shape" → throws `VaultCorruptError`. DB kv preferred when valid; file fallback when DB absent/invalid. |
| `getAll()` | Throws `VaultCorruptError` when **every** stored entry fails GCM authentication (previously returned `{}` — indistinguishable from "no credentials"). Partial failures still return good entries. |
| `setMany()` | Blocked by `ensureMigrated()` throw — can never overwrite legacy/corrupt vault data after a failed migration. |
| `migrateLegacyVault()` | Added self-heal/idempotency: if all entries already decrypt under the NEW backend key (prior run wrote vault but died before retiring `.master.key`), it finishes retirement and reports success. Verification of all re-encrypted entries now happens **in memory BEFORE `writeVault`** — a failed write can't leave a half-migrated vault. |
| Originals preserved | `.master.key` and `secrets.enc.json` untouched on any failure path (verified by tests). |

## FIX 2 — Testnet lifecycle ownership safety

| File | Change |
|---|---|
| `scripts/testnet-lifecycle-core.ts` | NEW — testable core: `assertTestnetConfig()` (venue=binance-testnet + `CONFIRM_TESTNET_LIFECYCLE=YES` + creds), `preflightFlat()` (refuses on ANY BTCUSDT position or open order, regular or algo), `LifecycleRun` tracker (clientOrderId, entry orderId, side, positionSide, executed/reduced qty, protective+reduce order ids), `cleanupRun()` (ownership-verified flatten + protective-order cancel + sweep + final flat/order verification). |
| `scripts/testnet-lifecycle.ts` | Rewritten on the core. Prints testnet-order warning; preflight step; tracks every id; `finally` calls `cleanupRun` which closes ONLY tracked exposure and **halts with recovery instructions on ambiguity** instead of guessing. |
| `tests/testnetLifecycle.test.ts` | NEW — 11 mocked tests: config gate, flat/LONG/SHORT/regular-order/algo-order preflight refusal, owned cleanup, ambiguous-position no-close, entry-timeout recovery via clientOrderId, rejected/partial entries, cleanup failure reporting, residual-order verification, unrelated-symbol isolation, protective tracking. |

## FIX 3 — Reproducible installation

- `package-lock.json` already committed (`35e51e4`); `npm ci` re-verified clean (478 packages).
- All commands executed with real output — see `DEPENDENCY_REPRODUCIBILITY_REPORT.md`.
- Native Apple Intelligence bridge rebuilt via `npm run build:native` (node-gyp) — `gyp info ok`.

## Regression

`npm test`: **114/114 pass** (was 99; +11 lifecycle, +4 net new credential tests — one existing test updated for the new throw-on-failure contract). `tsc --noEmit` clean; vite + electron-main builds green; real testnet lifecycle re-run **11/11 PASS** with the new safety gates (`CONFIRM_TESTNET_LIFECYCLE=YES` required; refusal verified without it).
