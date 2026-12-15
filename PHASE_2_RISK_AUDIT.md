# PHASE 2 — RISK MANAGEMENT AND ACCOUNT RECONCILIATION AUDIT

## Executive Summary

Phase 2 repaired daily account PnL reconciliation, pre-trade quantitative risk enforcement, queued/stale signal protection, and exchange protective order verification across the Binance Futures trading harness. All existing user risk settings and database schemas were preserved in backward-compatible form.

---

## 1. Root Causes Discovered Before Repair

| Area | Original Defect | Impact |
| :--- | :--- | :--- |
| **Daily PnL Accounting** | `Engine.syncAccount()` computed `daily_pnl` exclusively from local closed `this.trades` plus `wallet.unrealized_pnl` without querying Binance `/fapi/v1/income`. | Ignored funding fees, exchange commission adjustments/rebates, manual external trades, opening unrealized PnL baseline at UTC midnight, and account transfers; silently masked missing history. |
| **UTC Boundaries & Persistence** | `day_key` reset existed minimally at snapshot level without a persistent `risk_state` baseline (`day_start_equity`, `day_start_unrealized_pnl`, deduplicated income IDs, or `halt_origin`). | Daily PnL shifted on restarts; non-daily halts (drawdown/consecutive losses/reconciliation) could not be separated cleanly from UTC daily-loss halts. |
| **Pre-Trade Risk Enforcement** | `Engine.executeSignalUnlocked()` checked positions, open risk, and basic notional caps, but lacked `/fapi/v1/leverageBracket` tier checks, per-symbol gross exposure caps (`max_symbol_exposure_usdt`), exchange available margin + fee buffer checks, `max_drawdown_pct` emergency halt, and `max_consec_losses` streak halt. Precision rounding could also push notional slightly past cap if not floored strictly. | Queued/delayed decisions or multi-leg hedge entries could violate exchange bracket leverage, over-allocate symbol exposure, exceed available margin after fee reserves, or continue trading through deep drawdowns/loss streaks. |
| **Stale Signal Protection** | `executeSignalUnlocked()` did not re-validate signal timestamp bounds, `expires_at`, signal age (`signal_max_age_s`), post-mutex price drift (`max_signal_drift_bp`), orderbook age, or spread limits immediately before `placeOrder()`. | A queued decision delayed behind prior mutex execution or volatile latency could execute at stale or slipped prices. |
| **Position Protection** | `normalizePositionRisk()`, `reconcileWithExchange()`, and `ensureTradeProtection()` checked existence of SL/TP orders (`stop_loss` / `take_profit`), but did not inspect whether non-`closePosition` protective orders had matching quantities after partial fills or manual exchange edits. | A partially filled or manually resized position could appear "protected" by an under-sized fixed-qty SL/TP order. |

---

## 2. Implemented Repairs & Changed Files

### 2.1 Configuration & Settings Preservation (`server/config.ts`, `server/app.ts`)
- Preserved all existing risk defaults (`risk_per_trade_pct`, `max_open_risk_pct`, `max_notional_usdt`, `max_leverage`, `max_positions`, `max_same_side`, `daily_loss_limit_pct`, `dd_throttle_pct`).
- Added five backward-compatible risk controls to `Settings`, `EDITABLE_LIST`, and `publicView()`:
  - `max_symbol_exposure_usdt` (`CTB_MAX_SYMBOL_EXPOSURE_USDT`, default `15000`, `0` disables)
  - `max_drawdown_pct` (`CTB_MAX_DRAWDOWN_PCT`, default `15.0`, `0` disables)
  - `max_consec_losses` (`CTB_MAX_CONSEC_LOSSES`, default `5`, `0` disables)
  - `signal_max_age_s` (`CTB_SIGNAL_MAX_AGE_S`, default `60`)
  - `max_signal_drift_bp` (`CTB_MAX_SIGNAL_DRIFT_BP`, default `50`)
- Expanded `/api/settings` editable allowlist in `server/app.ts` so UI/API updates flow cleanly with existing validation bounds.

### 2.2 Persistent Risk Accounting Schema (`server/persistence.ts`)
- Added `PersistedIncomeRecord` and `PersistedRiskState` (`risk_state?: PersistedRiskState` on `PersistedEngineState`) storing:
  - `day_key`, `day_start_ts`, `day_start_equity`, `day_start_unrealized_pnl`
  - `day_realized_pnl`, `day_bot_realized_pnl`, `day_manual_pnl`, `day_commissions`, `day_funding_fees`, `day_other_adjustments`, `day_transfers`
  - `income_complete`, `income_warning`, `last_income_sync_ms`
  - `seen_income_ids` (bounded 2000-entry deduplication log) and `income_ledger` (bounded 1000-entry audit log)
  - `peak_equity`, `max_drawdown_pct`, `consecutive_losses`, `halt_origin`

### 2.3 Binance Income & Leverage Bracket Client (`server/binancePrivate.ts`)
- **`getIncomeHistory()` (`/fapi/v1/income`)**:
  - Paginates chronologically across `[startTime, endTime]`, deduplicates records via Binance `tranId` (with deterministic composite fallback ID), and normalizes row types (`REALIZED_PNL`, `COMMISSION`, `COMMISSION_REBATE`, `FUNDING_FEE`, `TRANSFER`, etc.).
  - Never assumes truncated or failed history is complete: explicitly returns `{ rows, complete, truncated, warning }`.
- **`getSymbolLeverageBracket()` (`/fapi/v1/leverageBracket`)**:
  - Fetches symbol notional-tier bracket limits with 60s caching and resolves `maxLeverage`, `notionalCap`, and `maintMarginRatio` for target notional.
- **`getWalletBalance()` (`/fapi/v2/balance` + `/fapi/v2/account`)**:
  - Surfaces `equity`, `available`, `unrealized_pnl`, `initial_margin`, `maint_margin`, and `max_withdraw`.
- **`normalizePositionRisk()`**:
  - Retains `sl_qty`, `sl_close_position`, `sl_reduce_only`, `tp_qty`, `tp_close_position`, `tp_reduce_only`, and prefers `closePosition` or qty-matched protective orders so mis-sized fixed-qty SL/TP orders are reliably flagged.

### 2.4 Quantitative Accounting, Risk Enforcement, Stale-Signal Gates & Protection Repair (`server/engine.ts`)
- **UTC Rollover (`rolloverRiskUtcDay()`)**:
  - Transitions cleanly on UTC midnight boundaries (both live during sync and across restarts in `restorePersistedState()`).
  - Resets daily PnL accumulators and resets `daily_loss` halts at midnight while preserving `peak_equity` and non-daily halts (`drawdown`, `consec_losses`, `order`, `reconciliation`, `halt`).
- **Exchange-Reconciled Daily PnL (`reconcileDailyAccounting()`)**:
  - Syncs exchange `/fapi/v1/income` ledger with duplicate `seen_income_ids` suppression.
  - Attributes `REALIZED_PNL` events matched against bot trade order IDs / open-close windows to `day_bot_realized_pnl`, and unmatched exchange closes to `day_manual_pnl`.
  - Tracks `COMMISSION` / `COMMISSION_REBATE`, `FUNDING_FEE`, and other adjustments while excluding `TRANSFER` / `INTERNAL_TRANSFER` from trading PnL and adjusting `peak_equity` for capital transfers so withdrawals never trigger false drawdowns.
  - Computes equity delta divergence checks (`equity - day_start_equity - transfers`) and marks `income_complete = false` with explicit diagnostic warnings whenever history is incomplete, truncated, missing (`localRealizedToday` without exchange `REALIZED_PNL`), non-USD denominated, or unavailable.
- **Pre-Trade Execution Gate (`executeSignalUnlocked()` under execution mutex)**:
  1. Re-validates signal timestamp bounds (`dec.ts > 0 && dec.ts <= nowSec + 15`), explicit `decision_json.expires_at`, and `signal_max_age_s`.
  2. Verifies market ticker/orderbook freshness (`ticker_age_s <= 45`, maker `book_age_s`), live drift (`<= max_signal_drift_bp`), book spread (`<= max_spread_bp`), venue spread (`<= max_testnet_spread_bp`), and venue divergence (`<= max_venue_divergence_bp`).
  3. Fetches live wallet balance, exchange positions, open orders, hedge/one-way mode, and symbol leverage bracket.
  4. Runs `reconcileDailyAccounting(wallet)` immediately prior to sizing and halts/aborts if `daily_loss_limit_pct`, `max_drawdown_pct`, or `max_consec_losses` is reached.
  5. Enforces position count (`max_positions`, `max_same_side`), symbol bracket max leverage vs `s.max_leverage`, gross symbol exposure (`max_symbol_exposure_usdt` including open + opening orders), dynamic risk + drawdown half-risk throttle (`dd_throttle_pct`), `max_open_risk_pct`, strict precision flooring (`formatStep(..., "floor")` without exceeding `maxNotional`), minimum notional/qty constraints, and `wallet.available >= requiredInitialMargin + estFeeBuffer`.
- **Protective Order Reconciliation (`reconcileWithExchange()` & `ensureTradeProtection()`)**:
  - Detects missing OR mis-sized (`!sl_close_position && Math.abs(sl_qty - livePos.size) > qtyTol`) SL/TP orders on open positions.
  - Automatically repairs via `setTradingStop()` / `placeProtectiveOrders()`.
  - Triggers targeted side-scoped `emergencyCloseExposedPosition()` if critical SL placement or repair fails on an exposed position.

### 2.5 Frontend Surfacing (`src/components/Monitor.tsx`)
- Displays daily PnL breakdown (`realized`, `commissions`, `funding`), peak/current equity drawdown subtitle, consecutive loss streak alongside risk-per-trade, and an explicit warning banner whenever `daily_pnl_breakdown.income_complete === false`.
