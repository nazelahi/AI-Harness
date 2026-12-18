# FINAL REPAIR CHANGELOG

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> The 99-test count and Testnet claims in this changelog belong to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

All changes made across Phases 4–7 (working tree vs `39cce6f`, plus commit
`35e51e4`). Grouped by file.

## server/binancePublic.ts
- WS `aggTrade` deduplication by aggregate trade id via shared `lastAggId`
  (REST fallback already deduped; WS path did not).

## server/store.ts
- `flowWindow`/`liqWindow`/`liquidations` made robust to out-of-order timestamps.
- `upsertBar`: closed candles are immutable — conflicting closed updates can no
  longer overwrite OHLCV (deterministic historical inputs).

## server/engine.ts
- `labelPendingDecisions`: only bars **closing at or before** horizon end are
  read (was including the bar opening at horizon end — up to ~60s look-ahead);
  contiguity gate (>90s gap defers labelling) and tail-coverage gate added.
- `manageOpenTrades`: price-triggered exits require `ticker_age_s ≤ 45s`
  (fresh derivs required for MarkPrice mode); time-based horizon exits exempt.
- `managedClose`: `mergeClosedRows` aggregates multi-order chase exits —
  weighted exit price, summed PnL/fees/fills (was crediting only first row).
- Per-symbol `win_rate` uses net PnL consistent with other analytics.
- `rps_uniform` corrected to exact K=7 uniform constant 4/21 ≈ 0.1905.
- Uncertain-order / provisional-trade / reconciliation gating (Phases 1–3,
  re-verified in Phase 7).

## server/binancePrivate.ts / reconciliation
- `findMatchingClosedRow` merges exact order-id matches for reconciliation.

## server/db.ts (rewritten)
- `schema_migrations` ledger + `PRAGMA user_version`; transactional idempotent
  migrations; `foreign_keys=ON`; indexes on trades/events.
- Retention: non-terminal trades (`open|opening|uncertain`) never trimmed;
  terminal capped at 50,000.
- `getDbHealth()`/`dbLastError` surface silent-failure causes;
  `syncSnapshotToDb` throws so flush reports errors (deduplicated).
- `backupDatabase()` (`VACUUM INTO`, verified standalone-valid) and
  `checkDatabaseIntegrity()` (`PRAGMA integrity_check`).

## server/persistence.ts
- `migratePersistedState()` single entry for JSON primary/`.bak`/SQLite:
  accepts v1, normalizes optional arrays, rejects newer versions.
- Diagnostics (≤300) included in snapshot/restore with monotonic `nextId.diag`.
- `StatePersistence.backupCopy()` timestamped forensic copies.

## server/auth.ts
- **Removed `?token=` query-string authentication** from `extractBearer` —
  tokens in URLs leak into history/proxy logs/Referer. Bearer header,
  `X-Calibrain-Token`, and WS `cbauth.*` subprotocol remain.

## server/app.ts
- Unknown `/api/*` routes now return JSON 404 `{error:"unknown API route"}`
  instead of the SPA `index.html` fallback (200).

## server.ts
- `closeDb()` added to SIGINT/SIGTERM shutdown (Electron path already had it).

## electron/main.ts
- `sandbox: true` in webPreferences.
- `will-navigate` handler: only same-origin navigation allowed.
- `will-attach-webview` prevented.
- `setPermissionRequestHandler` denies all web permissions.

## src/lib/data.ts
- Initial chart `tf` only adopted from `decision_tf_minutes` when it is a real
  chart timeframe (1/5/15/60/240) — env `CTB_DECISION_TF=D|W` no longer yields
  a dead `"1440"` tf.

## package.json / package-lock.json (commit 35e51e4)
- Added committed `package-lock.json`.
- `esbuild` devDep `^0.25.0` → `^0.28.0` to satisfy vite 8.4.2 peer range
  (was an invalid/unstable resolution).

## Tests added/updated
- `tests/marketAndQuant.test.ts` — Phase 4 deterministic suites (bar ordering,
  live-state, indicators/EV/base-rates, flow window bounds, WS lifecycle,
  candle integrity, aggTrade dedup, reconnect subscription restore, freshness,
  stale-exit guard, label look-ahead, determinism).
- `tests/persistencePhase5.test.ts` — new; 9 tests (schema/migrations, migrate
  on copy, retention, corruption, backup, state migration, restart gating,
  secret preservation).
- `tests/securityApi.test.ts` — WS auth test moved from `?token=` to
  `Authorization` header; new test for query-token rejection + `/api` 404.
- `tests/frontendLib.test.ts` — new; 7 tests (format rules, venueOf, safeHref,
  modal store, API auth/CSRF headers, 401 token clearing, WS subprotocol).
- `scripts/testnet-verify.ts` — new; read-only Binance testnet verification.

## Reports added
`PHASE_4_*`, `PHASE_5_*`, `PHASE_6_*`, `FINAL_*` markdown at repo root.

---

## Addendum — Latest Repository Audit pass (post-`e1ebcc0`)

| Finding | File | Repair | Status |
|---|---|---|---|
| F1: `getSymbolLeverageBracket` failure silently skipped leverage-ceiling and notional-cap checks | `server/engine.ts` `executeSignalUnlocked()` | Fail closed: null bracket result now `rejectSignal("gate_skip", ...)` before sizing | FIXED AND VERIFIED |
| F2: `cancelOrder("algo:<clientAlgoId>")` always sent `algoId` param | `server/binancePrivate.ts` `cancelOrder()` | Numeric suffix → `algoId`; otherwise → `clientAlgoId` | FIXED AND VERIFIED |

Re-verified: 99/99 tests, `tsc --noEmit` clean, vite + electron-main builds
green, testnet lifecycle re-run 11/11 PASS after changes. Full details in
`LATEST_REPOSITORY_AUDIT.md`.
