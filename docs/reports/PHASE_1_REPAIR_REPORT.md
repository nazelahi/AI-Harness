# PHASE 1 — BINANCE TRADING ENGINE REPAIR REPORT

## 1. Executive Summary

Phase 1 repaired all core Binance Futures execution, position lifecycle, emergency safety, order-idempotency, partial-fill synchronization, and kill-switch paths across the backend execution engine, Binance REST/WS private client, HTTP API routes, persistence schema, and Monitor/TopBar UI controls.

All **44** automated unit and integration tests (using deterministic mocked Binance REST/WS transports, with zero live orders submitted), `tsc --noEmit`, Vite frontend build (`npm run build`), and Electron main-process build (`npm run electron:build-main`) passed after all edits.

---

## 2. Root Causes & Implemented Fixes by Requirement

### 2.1 Hedge Mode & Side-Aware Position Management
- **Root Causes**:
  - `Engine.closePosition()` and `BinancePrivateClient.closePositionMarket()` matched positions and cancelled open orders primarily by `symbol`, without validating or scoping `positionSide` (`LONG` / `SHORT` / `BOTH`).
  - When both `LONG` and `SHORT` positions existed on the same symbol in Hedge Mode (`dualSidePosition = true`), a manual close could target an unintended side, mark the opposite side's local trade `"closed"`, or cancel open protective stops belonging to the opposite leg.
  - `POST /api/close` and `src/components/Monitor.tsx` only passed `{ symbol }`, and React list keys in `Monitor.tsx` used `x.symbol`, colliding in Hedge Mode.
  - `Engine.closingSymbols` locked on `symbol` rather than `(symbol, side)`, blocking independent leg closures.
  - `reconcileWithExchange()` keyed positions and orphan checks by `symbol` alone instead of `${symbol}:${side}`.
- **Fixes**:
  - Updated `BinancePrivateClient.closePositionMarket()` (`/server/binancePrivate.ts`) to accept `{ preferredSide?, positionSide?, preserveStopsIfPartial? }`:
    - Throws `BinanceValidationError` if both `LONG` and `SHORT` exist on a symbol and neither `preferredSide` nor `positionSide` is specified.
    - Matches open position, post-close remaining exposure, and leftover open-order cancellation strictly by side & `positionSide`.
    - When `preserveStopsIfPartial: true`, keeps protective orders intact if `remainingSize > 0`.
  - Updated `BinancePrivateClient.setTradingStop()` and `placeProtectiveOrders()` to require explicit `positionSide` when multiple legs exist and validate `positionSide` on open-order verification in Hedge Mode.
  - Propagated `positionSide` and `side` in `ClosedPnlRow` / `aggregateClosedPnl()` (`/server/binancePrivate.ts`) and WS execution/order events (`BinancePrivateStream`).
  - Updated `Engine` (`/server/engine.ts`):
    - Added `position_side` on `TradeRecord`.
    - Scoped `closingSymbols` locks to `${symbol}:${side || "ANY"}` (`closingKey`, `isClosingSide`).
    - Made `executeSignalUnlocked()`, `reconcileWithExchange()`, `maybeMoveBreakEven()`, `managedClose()`, and `closePosition(symbol, reason, opts)` fully side- and `positionSide`-aware.
    - Enforced post-close exchange exposure verification (`getPositions(false)`) and never marks local trades `"closed"` when `remainingSize > 0`.
  - Updated `POST /api/close` (`/server/app.ts`) to validate optional `side` (`long` | `short`) and `position_side` / `positionSide` (`BOTH` | `LONG` | `SHORT`), reject conflicting pairs or `BinanceValidationError` with HTTP `400`, and surface failure reasons clearly.
  - Updated `src/components/Monitor.tsx` to key rows by `${x.symbol}:${x.positionSide || x.side}`, display Hedge Mode side tags, and send `side` & `position_side` on manual closure.

### 2.2 Emergency Closure & Protective-Order Failure Handling
- **Root Causes**:
  - Emergency closures after SL/TP failure could miss targeting the affected side, lacked independent post-close verification, and failed closures were logged transiently without durable unresolved tracking in persisted state / `accountState`.
- **Fixes**:
  - Added `EmergencyFailureRecord` tracking in `Engine.emergencyFailures`, persisted in `/server/persistence.ts` (`PersistedEngineState.emergency_failures`) and exposed in `accountState.emergency_failures`.
  - Unified protective-order failure recovery across taker entries, resting partial fills, IOC fallbacks, and maker fills through `Engine.ensureTradeProtection()` and `Engine.emergencyCloseExposedPosition()`:
    - Cancels any resting entry order first if active.
    - Closes strictly the affected `(symbol, side, position_side)` using `preserveStopsIfPartial: true`.
    - Independently verifies remaining exchange exposure via `getPositions(false)`.
    - On any close error, partial close, or verification error, records an unresolved `EmergencyFailureRecord`, stamps `trade.close_error`, preserves the trade open, flushes state, and calls `haltTrading()` to block new entries.
    - `reconcileWithExchange()` refuses to auto-clear `haltedReason` while any `emergencyFailures` remain unresolved.
  - Updated `src/components/Monitor.tsx` (`Account`) to render unresolved `emergency_failures` and `uncertain_orders` visibly inline.

### 2.3 Uncertain Order Submission, Crash Durability, and Startup Recovery
- **Root Causes**:
  - `BinancePrivateClient.getOrder()` swallowed generic HTTP 400 and other errors into `null`, allowing an unavailable lookup to be misinterpreted as "order does not exist".
  - Timeout / 5xx error recovery in `placeOrder()` risked either swallowing lookup failures or retrying blindly, and `-4116` duplicate `clientOrderId` responses were not cleanly resolved via idempotent `getOrder()` lookup.
  - Provisional trades were not flushed atomically to disk prior to `placeOrder`, and failed lookups could still leave uncertain trades unresolved or misclassified on restart.
- **Fixes**:
  - Added `BinanceError.uncertain`, `BinanceError.lookupError`, and `isBinanceOrderNotFoundError()` (`-2013` / "order does not exist" / "unknown order" only) in `/server/binancePrivate.ts`.
  - `getOrder()` now throws on transport/5xx/non-`-2013` errors instead of returning `null`.
  - `placeOrder()`:
    - Resolves `-4116` (duplicate `clientOrderId`) via `getOrder()` lookup without re-POSTing.
    - On retryable errors/timeouts, executes `getOrder(symbol, { clientOrderId })`; if lookup fails, throws non-retryable `BinanceError` with `uncertain: true` (never blindly re-POSTs); only retries once with the exact `clientOrderId` when exchange affirmatively confirms `-2013` (not found).
  - `Engine.executeSignalUnlocked()` (`/server/engine.ts`):
    - Writes provisional `TradeRecord` (`status: "opening"`, `order_state: "submitting"`) via `scheduleSave(true)` (`flushNow()`) **before** `placeOrder()`.
    - On uncertain errors (`uncertain === true` or lookup ambiguity), preserves provisional trade with `order_state = "uncertain"`, flushes to disk, halts trading, and exposes `accountState.uncertain_orders`.
  - `Engine.reconcileWithExchange()` restores persisted `submitting`/`uncertain` trades on startup recovery:
    - Queries `getOrder()` cleanly when needed and backfills `order_id` even if live exposure already exists.
    - Never marks an order `"unfilled"` if `getOrder()` lookup fails; keeps `order_state = "uncertain"` and halts trading.

### 2.4 Partial-Fill Synchronization
- **Root Causes**:
  - WebSocket `ORDER_TRADE_UPDATE` execution/order events lacked `tradeId`, `positionSide`, and `reduceOnly`, risking duplicate fill accounting on re-delivered frames, missed side disambiguation, or overwriting accumulated WS fees with REST estimates.
  - Partial fills followed by cancellation on maker/resting orders could terminate early or fail to place/repair protective orders for the filled remainder.
- **Fixes**:
  - `BinancePrivateStream` (`/server/binancePrivate.ts`) now forwards `tradeId`, `positionSide`, and `reduceOnly` on `ORDER_TRADE_UPDATE` events.
  - `Engine.handlePrivateExecution()` and `Engine.handlePrivateOrder()` (`/server/engine.ts`):
    - Deduplicate fills using `tradeId` (`entry_exec_keys`), preserve weighted entry prices and accumulated `ws_entry_fee`, ignore protective stop/target `order_id`s, handle sequential partial fills across `opening`/`open` (`order_state === "partially_filled"`), and invoke `ensureTradeProtection()` when partial fills finish or cancel with `cumExecQty > 0`.
  - Fixed `reconcileMakerEntry()` to continue monitoring/protecting partially filled maker trades cleanly and avoid duplicate IOC fallback orders when partial fills exist or `cancelOrder` captures remaining fills.

### 2.5 Verified Kill Switch
- **Root Causes**:
  - `Engine.killAll()` returned `void` and `POST /api/kill` unconditionally returned `{ killed: true }`, masking failed cancellations, unclosed positions, or active maker fallback timers firing concurrently.
- **Fixes**:
  - `Engine.killAll()` (`/server/engine.ts`) now returns `KillResult` (`{ ok, killed, verified_flat, cancelled_orders, closed_positions, remaining_positions, failures, trading_enabled, halted_reason }`):
    - Immediately sets `trading_enabled = false`, sets `haltedReason`, and clears all `makerTimers` before awaiting exchange I/O.
    - Cancels open orders and attempts side-scoped closures independently per position so one failure does not abort remaining positions.
    - Re-queries `getPositions(false)` and `getOpenOrders()` to verify flat exposure; sets `killed = true` / `verified_flat = true` **only** when verification passes with zero remaining positions and zero failures.
  - Updated `POST /api/kill` (`/server/app.ts`) to return the full `KillResult` without claiming `killed: true` when exposure remains.
  - Updated `onKill()` in `/src/components/TopBar.tsx` to verify `res.verified_flat` after refreshing UI state and report remaining exposure / failures if unverified.

---

## 3. Changed Files

| File | Summary of Changes |
|---|---|
| `server/binancePrivate.ts` | Idempotent `placeOrder` + explicit `-2013` / `-4116` / `uncertain` semantics in `getOrder`; Hedge Mode `positionSide` scoping in `closePositionMarket`, `setTradingStop`, `placeProtectiveOrders`, `aggregateClosedPnl`; `tradeId`/`positionSide`/`reduceOnly` in `BinancePrivateStream`. |
| `server/persistence.ts` | Added optional `emergency_failures` field to `PersistedEngineState`. |
| `server/engine.ts` | Side-aware Hedge Mode execution & reconciliation; pre-submit crash persistence & uncertain-order startup recovery; unified `ensureTradeProtection` & `emergencyCloseExposedPosition`; WS execution dedup (`handlePrivateExecution`/`handlePrivateOrder`); maker partial-fill sync; verified `KillResult` in `killAll` & post-close exchange verification in `closePosition`. |
| `server/app.ts` | Added `side`/`position_side` validation & `BinanceValidationError` 400 handling to `POST /api/close`; updated `POST /api/kill` to return verified `KillResult`. |
| `src/components/Monitor.tsx` | Side-keyed position list & Hedge Mode tags; side-targeted `/api/close` requests with post-close verification check; visible inline alerts for `emergency_failures` and `uncertain_orders`. |
| `src/components/TopBar.tsx` | Verified `res.verified_flat` on `/api/kill` and surfaced remaining-exposure failure messages in UI modal. |
| `tests/binancePrivate.test.ts` | Added unit/transport tests for failed order lookup (`uncertain`), `-4116` duplicate `clientOrderId`, Hedge Mode `closePositionMarket` ambiguity/scoping/partial stop preservation, and WS `tradeId`/`positionSide`/`reduceOnly`. |
| `tests/persistenceAndReconcile.test.ts` | Added deterministic `Engine` tests covering simultaneous LONG & SHORT, LONG-only closure, partial/tampered/full closure verification, uncertain order halt + restart crash recovery, WS partial fill + dedup + cancellation protection, protective-failure emergency close, emergency failure visibility/blocking, and incomplete `killAll`. |
| `tests/securityApi.test.ts` | Added HTTP tests for `/api/close` side validation & scoping and `/api/kill` `verified_flat=false` / `killed=false` reporting. |

---

## 4. Verification Summary

All verification commands were executed after final code edits with mocked exchange transports only (zero live orders submitted):

- **TypeScript Lint (`npm run lint` / `tsc --noEmit`)**: Passed (0 errors).
- **Frontend Production Build (`npm run build` / `vite build`)**: Passed.
- **Electron Main Build (`npm run electron:build-main`)**: Passed.
- **Automated Test Suite (`npx tsx --test tests/*.test.ts`)**: **44 / 44 passed** (`0 failed`), covering all existing suites (`appleModel`, `binancePrivate`, `marketAndQuant`, `persistenceAndReconcile`, `securityApi`) plus all 12 required Phase 1 regression scenarios and crash-recovery checks.

**Phase 1 is complete. Waiting for authorization before starting Phase 2.**
