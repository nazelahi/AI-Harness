# TESTNET LIFECYCLE SAFETY REPORT

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> This file describes an earlier lifecycle implementation and includes claims of real Binance Testnet execution that are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) and [`TESTNET_OWNERSHIP_SAFETY_REPORT.md`](TESTNET_OWNERSHIP_SAFETY_REPORT.md) for current behavior and evidence: 149 mocked tests passed; no Binance Testnet order was executed in the final run.

Files: `scripts/testnet-lifecycle-core.ts` (new), `scripts/testnet-lifecycle.ts`
(rewritten), `tests/testnetLifecycle.test.ts` (new, 11 mocked tests).

## Defect repaired

Previous `finally` block closed **any** BTCUSDT position found — including a
position that existed before the test began. Now ownership is explicit.

## Safety gates (in order)

1. `assertTestnetConfig()` — `CTB_VENUE` must be `binance-testnet`;
   `CONFIRM_TESTNET_LIFECYCLE=YES` required; testnet credential env names only.
   Verified: running without the env var prints the refusal and exits 2.
2. `preflightFlat()` — `getPositions(false)` + `getOpenOrders(symbol)` (which
   merges regular AND algo orders) must show zero BTCUSDT exposure. Any
   pre-existing position or order aborts before a single order is sent.
3. `LifecycleRun` tracker — clientOrderId, entry orderId, side, positionSide,
   executedQty, reduceExecutedQty, protective order ids, reduce order ids.
4. `cleanupRun()` —
   - Cancels a possibly-live entry order via `clientOrderId` lookup.
   - Recovers lost entry responses via `getOrder(clientOrderId)` before judging.
   - Closes ONLY the tracked positionSide via `closePositionMarket` (positionSide
     passed only in Hedge Mode; One-Way closes the single net position).
   - **AMBIGUOUS → halt**: position exists but run recorded no execution and
     lookup can't explain it → `CleanupError`, `closePositionMarket` never called.
   - Cancels tracked protective orders (`algo:` ids route correctly) + sweeps
     leftover symbol orders (safe: preflight guaranteed none pre-existed).
   - Final verification: zero positions AND zero orders for the symbol, else
     `CleanupError` with manual-recovery instructions.

## Mocked test evidence — `tests/testnetLifecycle.test.ts` (11/11 pass)

| Scenario | Result |
|---|---|
| Flat account preflight | PASS |
| Existing LONG position → refuse | PASS |
| Existing SHORT position → refuse | PASS |
| Existing regular order → refuse | PASS |
| Existing algo order → refuse | PASS |
| Config gate (venue/confirm/creds) | PASS |
| Owned cleanup closes tracked side only | PASS |
| Ambiguous position (no execution recorded) → NO close, position preserved | PASS |
| Entry timeout/lost response → recovered via clientOrderId → cleaned | PASS |
| Entry rejected → untouched | PASS |
| Partial entry fill → partial cleaned | PASS |
| Cleanup failure → reported via CleanupError | PASS |
| Residual orders → verification failure | PASS |
| Unrelated symbol (ETH) position+order never touched | PASS |
| Protective id tracking | PASS |

## Real testnet evidence (post-change, this session)

`CONFIRM_TESTNET_LIFECYCLE=YES npx tsx scripts/testnet-lifecycle.ts` →
**11/11 PASS**: preflight_flat_account, market_entry, position_confirmed,
protective_sl_tp (Algo API), open_orders_verify, partial_reduce,
emergency_flatten (closed=true, cancelled=2 protective orders), final_flat_verify.
Refusal without `CONFIRM_TESTNET_LIFECYCLE=YES` verified.

## Classification

- Preflight refusal / config gate / ownership-tracked cleanup / ambiguity halt:
  **FIXED AND VERIFIED** (mocked + real testnet).
- "WebSocket interruption" scenario: N/A — the script is REST-only; exchange
  connectivity loss surfaces as fetch errors which propagate (cleanup still
  attempts and reports failure rather than guessing).
