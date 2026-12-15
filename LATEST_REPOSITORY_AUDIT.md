# LATEST REPOSITORY AUDIT

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> The 99-test baseline and real Testnet claims in this audit belong to an earlier commit and are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

Scope: full reassessment of AI Harness / Calibrain at commit `e1ebcc0` (+ working
tree fixes from this pass). Prior phases 1–7 and the Final Critical Repair were
re-verified against source — not trusted from reports. Baseline: `npm test`
99/99, `tsc --noEmit` clean, vite + electron-main builds green,
testnet lifecycle 11/11 re-run after changes.

## Verification of previously reported fixes (source-checked)

| Prior claim | Verified |
|---|---|
| safeStorage credential backend + migration | YES — `electron/secretsBackend.ts`, `registerElectronSecrets()` called before `createApp` in `electron/main.ts`; `migrateLegacyVault()` runs on first `SecretVault` access; old `.master.key` renamed `.migrated-<ts>`, never deleted |
| No IPC credential surface | YES — no `ipcMain`/`ipcRenderer` credential channels exist; renderer cannot reach key material (stronger than "narrowly scoped IPC") |
| `accounting_state` machine + entry gate | YES — `reconcileDailyAccounting()` sets SYNCING→COMPLETE/INCOMPLETE/UNAVAILABLE/ERROR; `executeSignalUnlocked()` rejects `accounting_incomplete` unless COMPLETE |
| Gate covers ALL automatic entry paths | YES — `executeSignal` is the only caller of `executeSignalUnlocked`; all `placeOrder` entry calls live inside it; closes/kill/manual paths intentionally ungated |
| Open-order UNKNOWN state | YES — `syncAccount()` typed `openOrdersSync`; `open_orders=null` when not COMPLETE; entry gate rejects `open_orders_unknown`; TopBar Alerts + StatusLine render both states |
| Algo Order API (-4120) | YES — `placeOrder()` intercepts conditional types → `placeAlgoOrder()` → `/fapi/v1/algoOrder`; `getOpenOrders()` merges `openAlgoOrders`; `algo:`-prefixed `cancelOrder`; `cancelAll` clears `algoOpenOrders`; real testnet SL/TP verified |
| 99 tests / builds | YES — re-run this session |

## New findings this pass

### F1 — Leverage-bracket fetch failure silently disabled local risk ceilings
- **Severity**: Medium (defense-in-depth bypass; exchange still enforces)
- **File**: `server/engine.ts`, `executeSignalUnlocked()` ~line 3090–3180
- **Root cause**: `getSymbolLeverageBracket(...).catch(() => null)` → `bracketInfo=null` skipped BOTH the `max_leverage` ceiling check AND the `notionalCap` check (`?? Infinity`). A transient timeout/auth/rate-limit silently removed two pre-trade risk checks.
- **Reproduction**: make `GET /fapi/v1/leverageBracket` fail while everything else succeeds → entry proceeds with only `s.max_leverage` (≤20) and no notional cap.
- **Repair**: fail closed — if the bracket function exists and returned null, `rejectSignal("gate_skip", "exchange leverage bracket unavailable — risk ceilings unverifiable")`.
- **Regression risk**: symbols genuinely lacking brackets now block entries (they would fail at the exchange anyway); verified 99/99 tests still pass.
- **Status**: FIXED AND VERIFIED (unit suite + typecheck; testnet unaffected — bracket endpoint healthy there).

### F2 — `cancelOrder("algo:<clientAlgoId>")` sent the wrong parameter
- **Severity**: Low
- **File**: `server/binancePrivate.ts`, `cancelOrder()` ~line 1193
- **Root cause**: `normalizeBinanceAlgoOrder` emits `algo:<clientAlgoId>` when `algoId` is absent, but the cancel path always sent `algoId=<value>` — a clientAlgoId would be rejected by the exchange.
- **Repair**: numeric suffix → `algoId` param; otherwise → `clientAlgoId` param; fallback normalize handles both.
- **Status**: FIXED AND VERIFIED (typecheck + suite; edge case not hit on testnet since algoId is always returned).

## Audited and confirmed safe (no change needed)

- **Secrets**: vault AES-256-GCM; key backends never touch renderer; migration verifies roundtrip before retiring legacy key; failure preserves originals; `CALIBRAIN_MASTER_KEY` env override explicit; non-Electron `machine-derived` backend honestly documented as non-Keychain.
- **Accounting**: income dedup via `seen_income_ids`, pagination with stall/page-limit → `complete=false`, non-array response → incomplete, fetch error → `accounting_state=ERROR`, equity-divergence gap check → `INCOMPLETE`, UTC day boundary via `day_start_ts`, persisted across restart.
- **Open orders**: every failure path in `syncAccount`/`executeSignalUnlocked`/`getPositions`/`closePositionMarket` propagates or records UNKNOWN — no remaining `.catch(() => [])` on order-state fetches that affect safety decisions. Remaining `catch(() => [])` sites are `getClosedPnl` lookups (PnL attribution fallback, not order state) and deliberate best-effort cancels with diagnostics.
- **Hedge-mode**: `placeOrder` re-fetches `getDualSidePosition()` authoritatively; engine-side `dualSide` only affects conservative conflict guards (false-block direction, safe).
- **Frontend**: `sync.accounting_state`/`sync.open_orders.state` field names match `accountState()` emit; alerts render only on non-COMPLETE; `sync_error` surfaces via `executor_error` alert.
- **UI/UX**: no controls removed; TopBar additions are additive alerts only.

## Known limitations (documented, not defects)

- `TRAILING_STOP_MARKET` algo type mapped but `callbackRate`/`activatePrice` params not implemented — engine never requests it.
- No dedicated `GET /fapi/v1/algoOrder?clientAlgoId=` lookup for ambiguous algo-placement retries; reconciliation relies on `openAlgoOrders` merge + `clientAlgoId`.
- `accountState.sync` retains last successful values when `syncAccount` throws; `sync_error` is separately surfaced — display may lag one cycle, safety gates always re-fetch live.
- safeStorage Keychain prompt UX not manually exercised (code/build/test verified).
- Live trading remains disabled; never verified with real funds.
