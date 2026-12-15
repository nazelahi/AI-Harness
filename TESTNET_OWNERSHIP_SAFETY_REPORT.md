# TESTNET OWNERSHIP SAFETY REPORT

**Classification: FIXED AND VERIFIED (automated mocked tests only; no live Testnet run was executed).**

## Files and functions

- `scripts/testnet-lifecycle-core.ts`
  - `acquireLifecycleLock()`
  - `newRun()`
  - `cleanupRun()`
  - `trackProtective()`
  - `runTestnetLifecycle()`
- `tests/testnetLifecycle.test.ts`
- `tests/testnetOrchestration.test.ts`

## Root cause

Cleanup assumed that a flat preflight proved ownership for the whole run. It could sweep untracked symbol orders and could treat unclosed attributable exposure as allowed residual. `expectedRemaining` was calculated but not fully enforced. An uncertain entry lookup failure could be ignored.

## Implementation

- Exclusive lock records `pid`, `runId`, and acquisition time.
  - A live owner lock is never removed.
  - A dead-owner lock is recovered once.
  - A corrupt or unreadable lock fails closed and is left for manual recovery.
  - Release removes the lock only when `pid` and `runId` still match.
- Each run has a unique `runId` and tight entry `clientOrderId`.
- Entry is marked `entryAttempted` immediately before `placeOrder()`.
- `cleanupRun()`:
  - Queries the exact entry `clientOrderId` when execution is uncertain.
  - Stops with manual-recovery instructions if that lookup fails.
  - Cancels an open or partially filled entry order only by its exact order id.
  - Tracks actual executed quantity, reduction quantity, reduction order ids, and protective order ids.
  - Requires a known entry side and consistent hedge side before closing.
  - Rejects multiple matching positions or multiple One-Way positions as ambiguous.
  - Computes `expectedRemaining = executedQty - reduceExecutedQty`.
  - Closes only `min(observed size, expectedRemaining)` with a reduce-only order.
  - Preserves excess exchange exposure and reports the quantity mismatch.
  - Treats any unclosed attributable quantity as a verification failure.
  - Cancels only tracked protective orders.
  - Reports untracked orders and never sweeps them.
  - Fails verification if a tracked order remains open or if our residual exceeds proven external residual.
- Partial reduction is capped by this run's attributable remaining quantity, not total exchange exposure.

## Tests added or updated

- Flat preflight passes.
- Existing LONG or SHORT position aborts.
- Existing regular order or Algo order aborts.
- Position timeout, open-order timeout, position-mode failure, wallet failure, insufficient balance, and server time failure abort with zero entry calls.
- Two simultaneous lifecycle invocations: only one can enter.
- Lock acquisition failure, stale lock recovery, corrupt lock fail-closed.
- External position opened after preflight is preserved.
- External position increases exposure during cleanup; only attributable quantity closes.
- Partial entry fill closes only the partial fill.
- Partial reduction leaves the correct `expectedRemaining` for cleanup.
- Entry timeout recovers by exact `clientOrderId`.
- Entry lookup failure halts cleanup with `AMBIGUOUS` and no close.
- Position query failure propagates.
- Ambiguous ownership with no execution halts.
- Protective order ownership: tracked protective orders cancel; untracked orders remain.
- Cleanup verification failure when a close reports filled but residual exposure remains.
- Unrelated orders placed after preflight are reported and never cancelled.
- Unrelated symbols remain untouched.

## Actual results

- `npm test`: 134 tests, 134 pass, 0 fail
- `npm run typecheck`: exit 0

## Remaining limitations

- Live exchange partial fills, reduce-only rejection formats, and real Algo order ids were not exercised against Binance Testnet.
- If a reduction order response is lost, cleanup still bounds closure by the tracked entry quantity and observed position; it does not query the reduction order id separately.
- Lock ownership is local to the machine and lock directory.

## Acceptance checks

- [x] Concurrent Testnet runs are prevented.
- [x] Cleanup closes only provably attributable exposure.
- [x] Quantity mismatches halt verification instead of silently passing.
- [x] Unrelated orders are never cancelled.
- [x] Ownership ambiguity halts with manual recovery instructions.
