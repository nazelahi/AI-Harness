# PHASE 2 — TEST RESULTS

> **SUPERSEDED HISTORICAL PHASE REPORT — not current verification.**
> Counts in this report belong to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

## Verification Summary

| Check | Command | Result | Notes |
| :--- | :--- | :--- | :--- |
| **TypeScript Typecheck** | `npm run lint` (`tsc --noEmit`) | **PASS (0 errors)** | Verified after all Phase 2 server, frontend, and test changes. |
| **Full Unit & Integration Suite** | `npx tsx --test tests/*.test.ts` | **PASS (51 / 51 tests)** | Includes all 44 baseline/Phase 1 tests plus 7 comprehensive Phase 2 test scenarios covering all 12 required Phase 2 cases using deterministic mocked transports (0 live orders submitted). |
| **Frontend Vite Build** | `npm run build` | **PASS** | Compiled client bundle via `vite build`. |
| **Electron Main Bundle** | `npm run electron:build-main` | **PASS** | Bundled `dist-electron/main.cjs` via `esbuild`. |

---

## Phase 2 Regression Matrix (`tests/riskAndAccounting.test.ts`)

All 12 required Phase 2 risk and accounting scenarios are verified in `tests/riskAndAccounting.test.ts` against `Engine`, `BinancePrivateClient`, and `StatePersistence` with isolated temporary `CALIBRAIN_DATA_DIR` storage so `.data/` user records remain untouched:

1. **Daily loss threshold (`Phase 2 [1]`)**:
   - Combines negative exchange `REALIZED_PNL`, `FUNDING_FEE`, `COMMISSION`, and live negative `unrealized_pnl` inside `executeSignalUnlocked()`.
   - Verifies automatic `daily_loss` halt triggers immediately pre-order (`placeOrder` called `0` times, `trading_enabled = false`, `halt_origin = "daily_loss"`).
2. **Funding fees (`Phase 2 [1-4, 6]`, `Phase 2 [1]`)**:
   - Reconciles `/fapi/v1/income` `FUNDING_FEE` records into `riskState.day_funding_fees` and `daily_pnl`.
3. **Commission accounting (`Phase 2 [1-4, 6]`)**:
   - Reconciles `COMMISSION` and `COMMISSION_REBATE` rows into `riskState.day_commissions` and net daily PnL.
4. **Manual exchange trades & missing history (`Phase 2 [1-4, 6]`)**:
   - Classifies unmatched `REALIZED_PNL` events as external `day_manual_pnl`, updates `daily_pnl` accurately, adjusts `peak_equity` for `TRANSFER` withdrawals without triggering fake drawdown, and verifies `income_complete = false` + explicit warning when history is truncated/incomplete.
5. **UTC date rollover (`Phase 2 [5, 7]`)**:
   - Verifies crossing UTC midnight resets daily PnL accumulators and clears yesterday's `daily_loss` halt while preserving `peak_equity` and surviving `drawdown` halts.
6. **Duplicate income events (`Phase 2 [1-4, 6]`)**:
   - Replays duplicate `tranId` records both within the same API page and across subsequent `reconcileDailyAccounting()` polls; verifies zero double-counting.
7. **Restart recovery (`Phase 2 [5, 7]`)**:
   - Flushes `PersistedEngineState.risk_state` cleanly via `StatePersistence`, restarts `Engine`, and confirms `day_realized_pnl`, `seen_income_ids`, `peak_equity`, and active `drawdown` halt restore intact.
8. **Maximum leverage & symbol exposure (`Phase 2 [8, 9]`)**:
   - Verifies configured `max_leverage > exchange bracket ceiling` rejects order placement pre-submission.
   - Verifies per-symbol gross exposure (`max_symbol_exposure_usdt`) blocks oversized additional legs and strict precision step flooring keeps notional within `max_notional_usdt`.
9. **Insufficient margin (`Phase 2 [8, 9]`)**:
   - Verifies `wallet.available < requiredInitialMargin + estFeeBuffer` aborts pre-trade without calling `placeOrder`.
10. **Stale signal rejection (`Phase 2 [10]`)**:
    - Verifies pre-execution rejection for all 5 staleness vectors: (a) expired `decision_json.expires_at`, (b) signal age `> signal_max_age_s`, (c) stale market ticker (`ticker_age_s > 45s`), (d) price drift `> max_signal_drift_bp`, and (e) excessive spread (`> max_spread_bp`).
11. **Missing & mis-sized SL/TP (`Phase 2 [11]`)**:
    - Verifies `normalizePositionRisk()` and `reconcileWithExchange()` detect fixed-qty mis-sized SL orders (`sl_qty: 0.8` vs `size: 2.0`), auto-repair them via `setTradingStop()`, and execute side-targeted `emergencyCloseExposedPosition()` (`LONG`) when protective SL placement fails.
12. **Emergency halt (`Phase 2 [12]`)**:
    - Verifies `max_drawdown_pct` (`drawdown` halt origin) and `max_consec_losses` (`consec_losses` halt origin) immediately halt trading pre-execution and block queued entries (`placeOrder` called `0` times).
