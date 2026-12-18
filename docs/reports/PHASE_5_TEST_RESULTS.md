# PHASE 5 — TEST RESULTS & VERIFICATION REPORT

> **SUPERSEDED HISTORICAL PHASE REPORT — not current verification.**
> Counts in this report belong to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

## Overview
Verification of the Phase 5 database & persistence repair: schema/migrations, retention,
corruption handling, backup/restore, state migration, restart recovery gating, and
credential preservation — all on deterministic temp-directory fixtures.

---

## 1. Commands executed

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | PASS — 0 errors |
| Phase-5 suite | `npx tsx --test tests/persistencePhase5.test.ts` | PASS — **9/9** |
| Full regression | `npx tsx --test tests/*.test.ts` | PASS — **72/72** (was 63; +9) |

---

## 2. Phase-5 test inventory (`tests/persistencePhase5.test.ts`)

| # | Test | Verifies |
|---|---|---|
| 1 | Schema & idempotent reopen | WAL mode, all tables incl. `schema_migrations`, indexes present, `user_version=1`, kv data survives close/reopen, `integrity_check=ok` |
| 2 | Migration on copied DB | Pre-migration DB (ledger dropped, `user_version=0`) copied to new dir → migrates cleanly; `settings_env`, `secrets_vault`, trades, events all intact; integrity ok |
| 3 | Retention safety | 50,005 seeded terminal trades + 1 `opening` trade → sync trims terminal to exactly 50,000 (oldest first) and **never** deletes the unresolved trade |
| 4 | Corruption detection | Garbage written over `calibrain.db` → `getDbHealth().available=false` with error, `integrity_check` fails, reads return null, writes don't throw; removal → clean recovery |
| 5 | Backup | `VACUUM INTO` produces standalone valid DB; opened independently → `integrity_check=ok`, kv rows and trade rows present |
| 6 | State migration | `migratePersistedState` accepts v1 + normalizes missing optional arrays; rejects `version:2` (no silent downgrade), `version:0`, null, junk |
| 7 | Persistence roundtrip | atomic `flushNow`→`load` incl. diagnostics; `backupCopy()` produces loadable copy; stray `.tmp` file tolerated; corrupted primary → `.bak` recovery + `.corrupt.<ts>` forensic preserved |
| 8 | Restart recovery | engine with open trade → `stop()` (flush) → new `Engine` on same dir → trade restored with `reconciled=false`, `reconciliationPending=true`, `trading_enabled=false`, halt reason set, diagnostics persisted, SQLite mirror contains the execution (`order_id` in payload) |
| 9 | Secrets preservation | AES-256-GCM vault written → DB dir copied → migration → `getAll()` decrypts both credentials; `secrets_vault` kv mirror intact |

All tests use `fs.mkdtempSync` fixtures and `CALIBRAIN_DATA_DIR` isolation — no shared state,
no network, no real credentials.

---

## 3. Regression status

Full suite: **72 passed / 0 failed**.

Previously-existing persistence/reconciliation tests that exercise the changed paths and
still pass:
- `StatePersistence saves atomically with .bak, validates schema, and recovers from
  corrupted primary file`
- `Engine startup reconciliation gates automation, reconciles closed/partial/external
  edits, repairs or halts on orphan/missing protection`
- `Engine prevents duplicate bar decisions, skips stale ticker execution…`
- `Settings restores persisted symbols from DB and SecretVault loads encrypted entries
  from DB without disk file`
- Phase-2 restart-persistence (`risk_state` restore) tests.

## 4. Acceptance criteria check

| Criterion | Status |
|---|---|
| No confirmed trade execution may disappear from persistent history | ✅ non-terminal trades are never trimmed; terminal cap raised 2,000→50,000; trade payload mirrors to both JSON snapshot and SQLite |
| No recovered local state may be trusted over conflicting exchange state | ✅ restored trades forced `reconciled=false`; `reconciliationPending` gates all automation until `reconcileWithExchange` verifies against Binance (positions/orders/closed-PnL authoritative) |
| Reliable storage of intents/orders/fills/positions/protective orders/decisions/provider metadata/risk events/reconciliation/kill-switch | ✅ all inside persisted `TradeRecord`/`DecisionRecord`/`events`/`emergency_failures`/`risk_state`; diagnostics now persisted too |
| Restart recovery during order submission / partial fill / open / protection / close / emergency shutdown | ✅ provisional-trade-before-order design + reconciliation gate + unresolved-emergency gate (covered by Phase-1/2 suites + new restart test) |
| Backward-compatible migrations; never delete/reset user data; preserve settings & credentials | ✅ transactional `schema_migrations`/`user_version` framework, additive-only DDL, `migratePersistedState` rejects newer versions, kv vault/settings untouched — verified on copied DB |
| Backup / restore / interrupted-migration / corruption / consistency | ✅ `.bak` rotation + forensic `.corrupt` + `VACUUM INTO` backup + `integrity_check` + atomic tmp→rename writes + transactional migrations |

## 5. Known limitations (documented)

- `trades`/`events` SQLite tables remain write-only mirrors (per FUNCTIONAL_AUDIT) — the
  JSON snapshot + `engine_state` kv are the read path; tables exist for durability/forensics.
- `synchronous=NORMAL` (WAL) survives process crashes; a machine power-loss could lose the
  last committed transaction — mitigated by exchange-side reconciliation on restart.
- `diagnostics` capped at 300 in snapshot (same bound as in-memory ring).
