# TESTNET OWNERSHIP SAFETY REPORT

**Classification: FIXED AND VERIFIED by mocked automated tests in the final repair run. No live Testnet run was executed. Authoritative summary: [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).**

This file replaces an older version that described the outdated `min(observed, expected)` close rule. That rule is no longer present.

## Files and functions

- `scripts/testnet-lifecycle-core.ts`
  - `acquireLifecycleLock()`
  - `assertTestnetConfig()`
  - `preflightFlat()` / `assertFlatExposure()`
  - `newRun()`
  - `trackProtective()`
  - `cleanupRun()`
  - `runTestnetLifecycle()`
- `scripts/testnet-lifecycle.ts`
  - CLI wrapper, exit status, account-isolation warnings
- `tests/testnetLifecycle.test.ts`
- `tests/testnetOrchestration.test.ts`

## Root cause repaired

An earlier cleanup bounded closure by `Math.min(observed position size, expected remaining)`. Binance Futures aggregates positions by symbol and position side, so external activity can change the same position. A quantity cap cannot establish ownership. The lifecycle’s partial-reduce stage also used `Math.min(...)`, which could act on aggregated exposure after an external change.

## Current safety behavior

- Local lock records `pid` and `runId`.
  - A live owner lock is never removed.
  - A dead-owner lock is recovered once.
  - An unreadable/corrupt lock fails closed and stays for manual recovery.
  - Release removes the lock only when owner `pid` and `runId` still match.
- Config gate requires `CTB_VENUE=binance-testnet`, Testnet credentials, and explicit `CONFIRM_TESTNET_LIFECYCLE=YES`.
- Mandatory preflight requires zero positions and zero regular/Algo open orders for the symbol. Retrieval failures abort; they are never treated as flat.
- Entry uses a unique `clientOrderId`; `entryAttempted` is set immediately before submission.
- `cleanupRun()`:
  - Resolves an uncertain entry by exact `clientOrderId`; a lookup failure halts with `CLEANUP_AMBIGUOUS`.
  - Cancels an open entry order only by the exact order ID returned for that client order ID.
  - Requires a known entry side and consistent position side.
  - Requires exact observed position side and quantity matching tracked `executedQty - reduceExecutedQty` within `QTY_EPS = 1e-6`.
  - Rejects foreign exposure, multiple matching positions, multiple One-Way positions, missing expected position, zero expected quantity with live exposure, and any quantity mismatch with `CLEANUP_AMBIGUOUS`.
  - Makes no close and no cancellation when ownership is ambiguous.
  - Closes only the exact tracked quantity with a reduce-only market order.
  - Cancels only tracked protective order IDs after exact ownership is proven.
  - Reports untracked orders in `unrelatedOrdersLeft`; never cancels them.
  - Fails with `CLEANUP_FAILED` on position/order query failure, close submission failure, unreadable response, residual exposure, or remaining tracked orders.
- Partial reduction requires exact tracked quantity and direction before sending a reduce-only order. A mismatch or direction change skips the reduction; no `Math.min` cap is used.
- Recovery text includes `symbol`, `side`, `positionSide`, `clientOrderId`, `entryOrderId`, `protectiveOrderIds`, and `reduceOrderIds`; it contains no credentials.

## Account isolation requirement

The script documents that a dedicated Binance Futures Testnet account/credential set is required. No manual trading, other automated processes, or unrelated exposure may operate on that account during the test. `CONFIRM_TESTNET_LIFECYCLE=YES` is explicit confirmation only; it does **not** prove isolation. If isolation cannot be established, do not run the lifecycle. The local lock prevents only concurrent invocations of this script. Matching quantity does not mathematically prove ownership.

## Tests and actual results

Final run: `npm test` → **149 tests, 149 pass, 0 fail, 0 skipped** (exit 0).

Relevant coverage:

- Flat preflight passes; existing LONG/SHORT position or regular/Algo order aborts with zero entry orders.
- Position/time/mode/wallet failures abort before entry; simultaneous runs are blocked by the lock.
- Exact expected quantity closes; partial fill closes its exact partial quantity.
- Smaller or larger quantity, opposite side, foreign beside tracked, multiple matching/mixed positions produce `CLEANUP_AMBIGUOUS` with zero close/cancel calls and preserved state.
- Position retrieval failure and open-order retrieval failure produce `CLEANUP_FAILED`.
- External increase after entry skips partial reduction and cleanup; exposure remains.
- Cleanup retry after ambiguity closes only after exact exposure is restored, then cancels only tracked orders.
- Uncertain entry lookup halts with manual recovery identifiers and no close/cancel.
- Tracked protective orders are cancelled; untracked orders are reported and untouched.
- Residual exposure after a reported filled close fails verification.
- Failed close and failed protective cancellation remain visible and fail verification.
- Unrelated symbols remain untouched.

## Remaining limitations

- All exchange interactions were local mocks.
- No real Binance Futures Testnet order was sent in this run.
- Real exchange aggregation, timeouts, rejection formats, and partial fills were not observed.
- Account isolation cannot be proven programmatically.
