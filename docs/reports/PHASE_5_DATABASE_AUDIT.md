# PHASE 5 — DATABASE & PERSISTENCE AUDIT

Scope: `server/db.ts` (SQLite layer), `server/persistence.ts` (JSON snapshot + .bak +
SQLite mirror), `server/secrets.ts` (encrypted vault), `server/config.ts`/`auth.ts`
(kv consumers), engine snapshot/restore/reconciliation (`server/engine.ts`).

Legend: **[FIXED]** = defect found and repaired · **[OK]** = verified correct ·
**[NOTE]** = limitation documented.

---

## 1. Database integrity

### 1.1 Schema — [FIXED]
- Tables: `kv_state` (PK key), `trades` (PK id + payload), `events` (PK id + payload).
  Key/value rows store `settings_env`, `engine_state`, `secrets_vault`,
  `session_signing_secret` — settings and encrypted credentials live in the same DB and
  are preserved by every migration (verified on a copied DB).
- [FIXED] Added `schema_migrations` ledger + `PRAGMA user_version`, indexes on
  `trades(symbol,status)`, `trades(opened_at)`, `events(ts)`, and
  `PRAGMA foreign_keys = ON`. All DDL is `IF NOT EXISTS` — idempotent.

### 1.2 Foreign keys — [OK]
- Tables are independent aggregates (no relational joins needed); `foreign_keys=ON` now
  set defensively for future constraints.

### 1.3 Transactions — [OK]
- `syncSnapshotToDb` wraps kv upsert + trade upserts + event upserts + retention deletes
  in a single `BEGIN…COMMIT` with `ROLLBACK` on error — the mirror is never left
  half-written. Migrations each run in their own transaction; `user_version` only
  advances on commit → interrupted migration re-runs cleanly (tested).
- `node:sqlite` `DatabaseSync` is synchronous → no interleaved writers within the
  process; WAL mode permits concurrent readers.

### 1.4 Indexes — [FIXED]
- Previously none beyond PKs. Added covering indexes for the access patterns
  (symbol+status lookups, opened_at ordering, event time ordering).

### 1.5 Migrations — [FIXED]
- [FIXED] No migration framework existed; schema was `CREATE TABLE IF NOT EXISTS` only.
  Added `migrateDb()`: reads `schema_migrations` + `user_version`, applies pending
  migrations transactionally, records each. Existing databases (user_version=0) migrate
  in place — **tested on a byte-copy of a populated DB: all kv rows, trades, events and
  the encrypted vault survived**.
- State-file side: `migratePersistedState()` is now the single entry point for both the
  JSON primary and `.bak`/SQLite fallbacks — accepts `version <= STATE_VERSION`,
  normalizes optional arrays (`emergency_failures`, `diagnostics`, `risk_state`), and
  **rejects newer versions** rather than silently downgrading (forensic copy preserved).

### 1.6 Concurrent writes — [OK]
- Single-process, synchronous driver; `flushNow` is the only multi-write path and is
  atomic per above. Debounced `scheduleSave(1500)` coalesces writes; `flushNow()` on
  critical events (halt, trade close, stop) forces immediate persistence.

### 1.7 Duplicate records — [OK]
- `INSERT OR REPLACE` upserts keyed by trade/event/id and kv key — replayed snapshots
  cannot duplicate rows.

### 1.8 Data consistency & retention — [FIXED]
- [FIXED] **Critical**: the trades table previously deleted *any* row beyond the newest
  2,000 by id — including unresolved `open`/`opening`/`uncertain` executions, which
  could silently vanish from persistent history. Retention now **never trims
  non-terminal statuses**; terminal rows (`closed/unfilled/cancelled/failed/expired`)
  are kept to 50,000 — far beyond realistic lifetime (tested with 50,005 seeded rows).
- [FIXED] `initDb()` swallowed **all** errors and returned `null` — total SQLite failure
  was invisible. Now `dbLastError`/`getDbHealth()` surface the cause; `syncSnapshotToDb`
  **throws** when the DB is unavailable so `flushNow` reports it (deduplicated by
  message) instead of silently dropping the mirror; engine startup records a
  `persistence` diagnostic when SQLite is unavailable or `integrity_check` fails.

---

## 2. Trading persistence coverage

| Requirement | Where persisted | Status |
|---|---|---|
| Trade intents / orders / fills / positions / protective orders | inside `TradeRecord` payload (`order_id`, `client_order_id`, `sl_order_id`, `tp_order_id`, `exchange_sl_price`, `position_side`, `order_state`, `entry/exit_fills`, slippage, latency) → `trades` table + JSON snapshot | [OK] |
| AI decisions + provider metadata | `decisions[]` (parsed_json, decision_json incl. weights/meta/costs, latency, attempts, usage) → snapshot (≤2000) | [OK] |
| Risk events / kill-switch | `events[]` (≤400), `emergency_failures` (≤100, `resolved` flag), `halted_reason` + `risk_state.halt_origin` | [OK] |
| Reconciliation results | trade `reconciled`/`close_reason`/`close_error`, `risk_state` income ledger, `day_*` accumulators | [OK] |
| Diagnostics | [FIXED] `diagnostics` (≤300) now included in snapshot + restored on boot with `nextId.diag` monotonic bump — previously lost every restart | [FIXED] |
| Engine counters | `next_id` (run/dec/trade/event/reading/diag via spread) + post-restore monotonic max() against restored rows — no id reuse | [OK] |

Critical execution events: order submission creates the provisional `TradeRecord`
*before* the API call; `haltTrading`, trade close and emergency paths call
`scheduleSave(true)` → synchronous flush. A crash between exchange fill and flush is
covered by restart reconciliation (below), not by hoping the snapshot landed.

---

## 3. Restart recovery

- `restorePersistedState()`: restores all collections, normalizes `risk_state`, rolls
  over UTC day, re-applies halt semantics (same-day or non-daily origins).
- **Reconciliation gate**: any restored `open`/`opening` trade or unresolved emergency
  failure ⇒ `reconciliationPending = true`, `trading_enabled = false`, trades marked
  `reconciled = false`, halt reason recorded. `executeSignalUnlocked` and
  `manageOpenTrades`-adjacent paths refuse automation while pending; only
  `reconcileWithExchange()` (exchange positions/orders/closed-PnL as source of truth)
  clears it. Verified by Phase-2 suite + new restart test.
- Local state is **never** trusted over exchange state: restored trades get
  `reconciled=false`; orphan exchange positions/emergency failures halt trading.
- [NOTE] Crash *during* `syncSnapshotToDb` → transaction rolls back → DB stays at last
  committed snapshot; file snapshot (written first, atomically) is the primary source
  anyway. Crash *during* file write → `.tmp.*` orphan ignored on load, `.bak` fallback.

---

## 4. Migration safety

- All schema changes are additive/idempotent DDL inside transactions; `user_version`
  gates application; `schema_migrations` records applied versions.
- No `DROP`, no `DELETE` of user data in any migration; kv rows (settings, vault,
  session secret) untouched.
- `migratePersistedState` never downgrades: `version > STATE_VERSION` → reject →
  forensic `.corrupt.<ts>` copy + `.bak`/SQLite fallback.
- Legacy dir detection (`data/calibrain.db` → `data/`, else `.data/`) preserved.
- **Tested**: populated DB copied to a new directory, migration ledger dropped +
  `user_version` reset to simulate a pre-migration install → reopen migrates cleanly,
  all rows intact, integrity `ok`.

---

## 5. Backup & recovery

- **JSON state**: atomic tmp→fsync→rename write; previous valid primary rotated to
  `.bak` (0600) before each save; corrupt primary preserved as `.corrupt.<ts>`;
  load order primary → .bak → SQLite `engine_state` kv; schema-validated at every hop.
- **SQLite**: [FIXED-added] `backupDatabase(dest)` via `VACUUM INTO` — consistent
  snapshot including committed WAL content; verified as a standalone DB with
  `integrity_check = ok` and full kv/trade contents.
- **StatePersistence.backupCopy()**: timestamped forensic copy of the valid state file.
- **Corruption**: `checkDatabaseIntegrity()` (`PRAGMA integrity_check`) runs at engine
  startup; unreadable/corrupt DB → `getDbHealth().available=false` + error surfaced,
  reads return null, writes no-op — never throws into settings/secrets/auth callers.
- **Interrupted migration**: transactional per-migration; `user_version` only advances
  on commit → safe re-run (verified by design + idempotent re-open test).

---

## 6. Files changed

- `server/db.ts` — migration framework (`schema_migrations`, `user_version`, indexes,
  `foreign_keys`), non-terminal-trade retention guarantee, `getDbHealth`,
  `backupDatabase` (VACUUM INTO), `checkDatabaseIntegrity`, `syncSnapshotToDb` now
  reports unavailability instead of silently skipping.
- `server/persistence.ts` — `migratePersistedState` (single migration entry point),
  `diagnostics` field, `backupCopy()`, deduplicated DB-sync warnings.
- `server/engine.ts` — diagnostics included in snapshot & restored; startup DB
  health + integrity diagnostics.
- `tests/persistencePhase5.test.ts` — 9 deterministic tests (see
  PHASE_5_TEST_RESULTS.md).
