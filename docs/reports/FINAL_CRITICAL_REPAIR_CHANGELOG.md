# FINAL CRITICAL REPAIR — CHANGELOG

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> The 99-test count and the real Binance Testnet order-execution claims in this changelog belong to an earlier phase and are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 tests passed, 0 failed; no Binance Testnet or live order was executed in that run.

Repository: AI Harness / Calibrain
Branch: `main`
Scope: Critical repairs only — credential storage, daily-accounting entry gate,
open-order unknown state, test infrastructure, and a real Binance Algo Order API
defect discovered during testnet verification. No UI redesign, no architecture
replacement, no feature removal.

---

## 1. Secure credential storage (CRITICAL FIX A)

| File | Change |
|---|---|
| `server/secrets.ts` | Replaced single `.master.key`-file design with a `MasterKeyBackend` abstraction. Backends: `env` (`CALIBRAIN_MASTER_KEY`), registered backend (Electron `safeStorage`), and `machine-derived` (non-Electron fallback). Added `migrateLegacyVault()` — decrypts every entry with the legacy `.master.key`, re-encrypts under the resolved backend key, verifies a full roundtrip, renames (never deletes) the old key file, and reports status via `getSecretMigrationStatus()`. No plaintext fallback; failure throws. |
| `electron/secretsBackend.ts` | NEW. Electron `safeStorage`-backed `MasterKeyBackend`: encrypts the vault master key with `safeStorage.encryptString`, stores ciphertext in `master.key.bin` inside `userData`. |
| `electron/main.ts` | Calls `registerElectronSecrets(CALIBRAIN_DATA_DIR)` before backend start so the Keychain backend is registered prior to any vault access. |
| `server/persistence.ts` | `PersistedRiskState` gains `accounting_state` / `accounting_error` (see §2). |
| `tests/credentialStorage.test.ts` | NEW — 10 tests: first-time store, retrieval, replacement, invalid ciphertext, missing backend, migration success/failure, Electron-unavailable path, machine-derived fallback, secret redaction. No secrets printed. |

**Honest security levels**
- Electron/macOS: AES-256-GCM vault key wrapped by `safeStorage` → macOS Keychain-backed. VERIFIED at code level; Keychain prompt behavior is OS-managed.
- Non-Electron Node: `machine-derived` backend — key recomputed from OS machine identity at each start, never written to disk. Protects against data-directory-only exfiltration; does **not** protect against full same-host compromise. Explicitly documented as NOT Keychain.
- `CALIBRAIN_MASTER_KEY` env remains an explicit override.

## 2. Daily PnL accounting state machine + entry gate (CRITICAL FIX B)

| File | Function / area | Change |
|---|---|---|
| `server/engine.ts` | `reconcileDailyAccounting()` | Sets explicit `accounting_state`: `SYNCING` at start → `COMPLETE` / `INCOMPLETE` / `UNAVAILABLE` / `ERROR`. `INCOMPLETE` when income history is truncated or the equity-divergence gap check fails; `UNAVAILABLE` when the income endpoint is missing/auth-fails; `ERROR` on unexpected failure. `income_complete` retained for backward compatibility. |
| `server/engine.ts` | `executeSignalUnlocked()` | **Mandatory gate before every automatic order submission**: rejects with `accounting_incomplete` when `accounting_state !== "COMPLETE"`, and `open_orders_unknown` when open-order sync state is `UNKNOWN`/`ERROR`. Positions keep being monitored; protective management continues; no auto-liquidation on accounting failure. |
| `server/engine.ts` | kill switch / `accountState()` | Kill switch counts unverifiable open orders as failure; `accountState` now emits `accounting_state`, `accounting_error`, `open_orders_state`, `open_orders_count`, `accounting_complete`, `accounting_warning`. |
| `server/persistence.ts` | `PersistedRiskState` | Persists `accounting_state` / `accounting_error` across restarts. |
| `src/components/TopBar.tsx` | Alerts + StatusLine | Surfaces accounting-incomplete and open-orders-error states; never shows a green synced status when exchange state is unknown. |
| `tests/accountingGate.test.ts` | NEW — 9 tests | Complete/incomplete/error/unavailable accounting, recovery after reconciliation, open-order gate, `syncAccount` ERROR state, kill-switch unverifiable orders, position protection during accounting failure. |
| `tests/riskAndAccounting.test.ts`, `tests/persistenceAndReconcile.test.ts` | mocks | Added `getIncomeHistory` to private-client mocks; equity-jump scenario now models a TRANSFER income row so accounting stays COMPLETE. |

**Acceptance criterion met**: `income_complete = false` / `accounting_state != COMPLETE`
blocks all new automatic entries through the single execution path
(`executeSignalUnlocked`); there is no alternate automatic entry path.

## 3. Open-order UNKNOWN state (CRITICAL FIX C)

| File | Change |
|---|---|
| `server/engine.ts` `syncAccount()` | `getOpenOrders()` failure no longer `.catch(() => [])`. Typed `openOrdersSync` result: `SYNCING`/`COMPLETE`/`UNKNOWN`/`ERROR` with error text (secret-redacted). `open_orders` is `null` (not `0`) when state ≠ COMPLETE. |
| `server/binancePrivate.ts` `getPositions()` | Removed `.catch(() => [])` on the open-order fetch — a failure now propagates instead of making every position look unprotected (duplicate SL/TP risk). |
| `server/binancePrivate.ts` `closePositionMarket()` | Post-close leftover-order fetch failure logs a critical diagnostic instead of silently skipping cleanup. |
| `server/binancePrivate.ts` `getOpenOrders()` | Now merges `/fapi/v1/openOrders` + `/fapi/v1/openAlgoOrders` (see §5); either list failing throws → engine records UNKNOWN. |

## 4. Test infrastructure (Stage E)

- `package.json`: added `typecheck` (`tsc --noEmit`), `test` (`tsx --test tests/*.test.ts`); `lint` already existed.
- `package-lock.json` committed earlier (`35e51e4`); `npm ci` clean-install verified.
- Actual runner output: **99 tests, 99 pass, 0 fail** across 8 test files (was 80 before this repair).

## 5. Binance Algo Order API migration — defect found by real testnet run (NEW)

Real testnet execution of `scripts/testnet-lifecycle.ts` exposed that Binance had
migrated conditional orders (effective ~2025-12-09): `POST /fapi/v1/order` with
`STOP_MARKET`/`TAKE_PROFIT_MARKET`/`STOP`/`TAKE_PROFIT`/`TRAILING_STOP_MARKET`
returns **-4120** and requires the Algo Order API.

| File | Change |
|---|---|
| `server/binancePrivate.ts` | `NormalizedOrder` gains `is_algo`. New `ALGO_ORDER_TYPE_MAP`, `isAlgoOrderType()`, `normalizeAlgoOrderStatus()`, `normalizeBinanceAlgoOrder()`. `placeOrder()` intercepts conditional types → `placeAlgoOrder()` → `POST /fapi/v1/algoOrder` with `algoType=CONDITIONAL`, `type`, `triggerPrice` (not `stopPrice`), `clientAlgoId`, tick/step-rounded via `resolveInstrumentFilters()` (exchangeInfo fallback), `workingType` sanitized to `MARK_PRICE`/`CONTRACT_PRICE`. `getOpenOrders()` merges `openAlgoOrders`. `cancelOrder()` routes `algo:<id>` order ids to `DELETE /fapi/v1/algoOrder`. `cancelAll()` also clears `DELETE /fapi/v1/algoOpenOrders`. |
| `tests/binancePrivate.test.ts` | 3 mocks updated to model algo endpoints; assertions updated for `algo:` order ids. All protective-order verification/cancel-order semantics preserved. |
| `scripts/testnet-lifecycle.ts` | NEW — real testnet lifecycle: time sync → position mode → wallet → market price → market entry → position confirm → SL/TP placement → open-order verify → partial reduce → emergency flatten → flat verify. |

## Testnet evidence (real Binance Futures Testnet, env credentials)

- `scripts/testnet-verify.ts` (read-only): **6/6 PASS**.
- `scripts/testnet-lifecycle.ts`: **11/11 PASS** — including real SL/TP placement
  through the Algo Order API, partial reduce, emergency flatten, and flat-state
  verification. No live credentials or live orders used.

## Verification commands actually run

| Command | Result |
|---|---|
| `npm ci` | clean install OK |
| `npm run typecheck` / `npx tsc --noEmit` | 0 errors |
| `npm test` | 99/99 pass |
| `npm run lint` | = typecheck, 0 errors |
| `npm run build` (vite) | OK |
| `npm run electron:build-main` | OK (dist-electron/main.cjs) |
| `npx tsx scripts/testnet-verify.ts` | 6/6 PASS |
| `npx tsx scripts/testnet-lifecycle.ts` | 11/11 PASS |

## Remaining limitations (honest)

- Electron `safeStorage` Keychain path verified at code/build level; interactive
  Keychain prompt UX not manually exercised.
- Non-Electron `machine-derived` backend is weaker than Keychain — documented,
  not hidden.
- Algo-order idempotent re-placement after an ambiguous network failure relies
  on `clientAlgoId` reconciliation via `getOpenOrders()` merge; no dedicated
  `GET /fapi/v1/algoOrder?clientAlgoId=` lookup path yet.
- `TRAILING_STOP_MARKET` param mapping (`callbackRate`/`activatePrice`) is
  implemented only at the type-map level; not exercised on testnet.
- Live trading remains disabled by default; no live orders were placed.
