# FINAL CRITICAL REPAIR PLAN

Baseline verified before planning: `git status` clean at `b45d09c`; `tsc
--noEmit` clean; `npx tsx --test tests/*.test.ts` → 80/80; `vite build`,
`electron:build-main`, native bridge build, `electron-builder --mac` all pass;
lockfile committed (`35e51e4`). Prior-phase claims spot-checked in source and
confirmed present.

## Confirmed defects (verified in source, not just docs)

### FIX A — Credential storage (CRITICAL)
`server/secrets.ts`: AES-256-GCM vault keyed by `.master.key` — a random 32-byte
hex file written next to `secrets.enc.json` in the same data dir. Anyone copying
the data dir gets key+ciphertext = plaintext-equivalent. `CALIBRAIN_MASTER_KEY`
env is the only stronger option and is opt-in. No Electron `safeStorage`
integration exists; `electron/main.ts` has no preload/IPC (renderer never
touches secrets — verified, zero `ipcMain` usage).

**Plan**: backend-agnostic `MasterKeyBackend` registry in `secrets.ts`.
Resolution order: (1) `CALIBRAIN_MASTER_KEY` env (explicit user key),
(2) registered backend — Electron `safeStorage` (key blob `master.key.bin`
encrypted via `safeStorage.encryptString`, generated once, 0600),
(3) non-Electron machine-derived key (scrypt over OS machine-id + data dir;
never written to disk; documented as machine-bound, NOT keychain).
Legacy `.master.key` + vault entries → decrypt with legacy key → re-encrypt
with resolved key → verify `getAll()` roundtrip → rename old key to
`.master.key.migrated-<ts>` (never deleted before verification). Failure keeps
old files and records a redacted warning. `SecretVault` throws a clear error
when no backend can produce a key — no plaintext path. `electron/main.ts`
registers the safeStorage backend before engine start. No IPC needed: crypto
stays in the trusted main-process backend; renderer has no credential surface
(documented as the narrowest possible scope).

Files: `server/secrets.ts`, `electron/main.ts` (new `electron/secretsBackend.ts`
helper), `tests/` new `credentialStorage.test.ts`.

### FIX B — Daily PnL accounting gate (CRITICAL)
`server/engine.ts` `reconcileDailyAccounting()` sets `income_complete=false` on
partial/failed/unavailable income sync, but `executeSignalUnlocked()` only
checks `haltedReason`/`trading_enabled` afterwards — **incomplete accounting
does not block entries**, and `dailyPnl` silently falls back to
`localNetToday + unrealizedDelta` (partial ledger treated as risk truth).

**Plan**: explicit `AccountingState = "SYNCING"|"COMPLETE"|"INCOMPLETE"|
"UNAVAILABLE"|"ERROR"` on the engine, set inside `reconcileDailyAccounting`
(SYNCING during fetch; ERROR on throw — currently indistinguishable from
INCOMPLETE; UNAVAILABLE when no income endpoint; INCOMPLETE when
`res.complete=false` or equity-divergence flips it; COMPLETE otherwise).
Persist `accounting_state`/`accounting_error` in `riskState` (normalized,
defaults safe). Gate in `executeSignalUnlocked` immediately after
`reconcileDailyAccounting`: `state !== "COMPLETE"` → `rejectSignal` with the
exact reason; positions/protective management and manual close/kill unaffected
(they don't pass through this gate). Surface state in `accountState.
 daily_pnl_breakdown.accounting_state` + top-level `accountState.sync`.
Test mocks lacking `getIncomeHistory` get the complete-history stub added
(mechanical, honest).

Files: `server/engine.ts`, `tests/riskAndAccounting.test.ts`,
`tests/persistenceAndReconcile.test.ts` (mock updates), new tests.

### FIX C — Open-order unknown state (HIGH)
`getOpenOrders().catch(() => [])` at `engine.ts:1990` (syncAccount →
reconcileWithExchange) and `:3032` (executeSignalUnlocked entry conflict check)
converts exchange failure into "zero orders". Also `killAll` (`:4093`) ignores
openOrders fetch failure when computing `verifiedFlat`, and managed-exit
leftover cancel (`:3811`) silently skips on failure.

**Plan**: engine tracks `openOrdersSync = {state:"SYNCING"|"COMPLETE"|
"UNKNOWN"|"ERROR", error, count, ts}` per sync. `syncAccount` fetches with
explicit try/catch — failure → state UNKNOWN/ERROR, orders treated as unknown
(not empty) for reconciliation decisions; per-order `getOrder` lookups (already
failure-safe) remain the fallback for opening trades. `executeSignalUnlocked`
blocks entries when the symbol's open-order fetch fails ("open_orders_unknown").
`killAll` treats unverifiable open orders as `verifiedFlat=false`. Managed-exit
cancel failure logs a critical diagnostic (exit itself already executed).
`accountState.sync.open_orders` exposed → dashboard shows
unknown/error distinctly (TopBar alerts + StatusLine), never green-on-unknown.

Files: `server/engine.ts`, `server/binancePrivate.ts` (typed error already via
BinanceError — no change needed unless classification helper added),
`src/components/TopBar.tsx` (status display), tests.

### FIX E — Test infrastructure
`package.json` lacks `test`/`typecheck` scripts (lint exists). Add
`"test": "tsx --test tests/*.test.ts"`, `"typecheck": "tsc --noEmit"`, keep
`lint` as alias. Verify `npm ci`-style clean install reproducibility.

## Regression risks
- Accounting gate may break existing entry tests → mitigate by adding
  `getIncomeHistory` complete stubs to mocks; run full suite after each stage.
- Secret-key backend change must keep `persistencePhase5` secret-preservation
  test passing (temp dirs use machine-derived backend).
- `riskState` schema additions must survive `normalizeRiskState` roundtrip.

## Verification
`npx tsc --noEmit`, `npx tsx --test tests/*.test.ts`, `npm run build`,
`electron:build-main`, native build, `electron-builder --mac` (already proven),
`scripts/testnet-verify.ts` + new read-only/lifecycle checks where safe.
