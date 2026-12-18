# Phase 1 — Critical Execution and Cost Accuracy Report

**Status**: COMPLETE (all targeted Phase 1 tests + affected existing suites pass)

## Repairs Implemented

### 1.1 Take-Profit Fee & Execution Cost Modeling (`server/quant.ts`, `server/config.ts`, `server/app.ts`)
- **Defect fixed**: `computeCosts` previously hardcoded `targetExit = s.maker_fee_bp` with zero slippage, contradicting `placeProtectiveOrders` (`server/binancePrivate.ts:1382`), which submits `TakeProfitMarket` orders (market execution semantics). `GET /api/strategy` also duplicated the stale formula.
- **Change**:
  - Default `target_exit_mode` is `"market"` (matches `TakeProfitMarket`), applying taker fee + `target_slip_bp` + half-spread crossing.
  - Explicit `target_exit_mode: "limit_maker"` applies maker fee with zero slippage and zero spread crossing.
  - Added `market_type: "futures" | "spot"` with separate `spot_maker_fee_bp` / `spot_taker_fee_bp`.
  - Added live half-spread crossing (`computeSpreadCrossingBp`) and configurable `spread_crossing_bp`.
  - Added Futures funding accrual over holding horizon (`futures_funding_rate_bp`, signed by side when provided).
  - Returned full auditable `breakdown` alongside backward-compatible `entry_bp`, `target_bp`, `stop_bp`, `neither_bp`, and `round_trip_bp` fields with zero double counting.
  - Updated `GET /api/strategy` in `server/app.ts` to call `computeCosts(s)` directly.

### 1.2 Strict Maker Execution (`server/engine.ts`, `server/config.ts`)
- **Defect fixed**: `executeSignalUnlocked` silently downgraded `entry_mode === "maker"` to Market orders whenever BBO was missing or invalid, and skipped book-age checks when `book_age_s` was `null`.
- **Change**:
  - Added pure `validateMakerBbo(bbo, bookAgeS, maxBookAgeS, maxSpreadBp)` rejecting `missing_bbo`, `invalid_bbo` (crossed/non-finite), `stale_bbo` (including missing timestamp), and `spread_exceeded`.
  - Added `getVenueBboWithAge(symbol, refreshIfTestnet)` tracking exact source and timestamp age.
  - Maker mode now rejects/defers when BBO fails validation unless `maker_allow_market_fallback` is **explicitly** enabled (default `false`).
  - Added separate audit fields on `TradeRecord` (`requested_execution_mode`, `actual_execution_mode`, `fallback_occurred`, `fallback_reason`, `bbo_age_s`, `bbo_spread_bp`) and persisted them to SQLite `execution_audit`.

### 1.3 Post-Fill Risk Authorization (`server/engine.ts`, `server/db.ts`)
- **Defect fixed**: Filled trades recalculated `risk_usd` but never checked actual exposure against the authorized risk budget.
- **Change**:
  - Tracked `authorized_risk_usd` (anchored to `finalEntryAnchor`, never stale `dec.price`), `authorized_notional`, and `risk_breach` on `TradeRecord`.
  - Implemented `authorizePostFillRisk(tr, filters)`: when actual risk or notional exceeds authorized budget beyond `risk_budget_tolerance_pct`, it records an incident in SQLite `risk_incidents`, sets `risk_breach = true`, halts new entries via `haltTrading`, attempts safe partial `reduceOnly` Market risk reduction (when executable above `minQty`/`minNotional`) without raising the budget, and emits a critical event.

### 1.4 Database Migration v2 (`server/db.ts`)
- Added idempotent migration `version: 2` creating `risk_incidents` and `execution_audit` tables with indexes and parameterized helper functions (`recordRiskIncidentDb`, `readRiskIncidentsDb`, `recordExecutionAuditDb`).

### 1.5 Execution Idempotency
- Existing `clientOrderId` pre-check, `-4116` duplicate handling, `entry_exec_keys` dedup, provisional trade persistence before `placeOrder`, and post-fill protection verification are preserved and wired through the new audit/incident path.

## Verification Results
- `tests/phase1Execution.test.ts`: **3 / 3 passed**
- `tests/autoTradeFixes.test.ts`: **6 / 6 passed**
- `tests/marketAndQuant.test.ts` (updated `target_bp` assertion from stale `9` to repaired `14` for `TakeProfitMarket` + verified explicit `limit_maker` returns `9`): **passed**
- `tests/riskAndAccounting.test.ts`: **passed**
- Note: 1 initial regression in `tests/autoTradeFixes.test.ts` (SL/TP anchoring test) revealed `authorized_risk_usd` was computed against stale `dec.price` instead of `finalEntryAnchor`; fixed immediately and re-verified green.

## Files Modified
- `server/config.ts`
- `server/quant.ts`
- `server/db.ts`
- `server/app.ts`
- `server/engine.ts`
- `tests/marketAndQuant.test.ts`
- `tests/phase1Execution.test.ts` (new)
