# FINAL POSITION OWNERSHIP AUDIT

**Classification: FIXED AND VERIFIED by mocked automated tests. Live exchange behavior is not verified in this run.**

## Finding 1 — Cleanup assumed partial ownership from quantity cap

- File: `scripts/testnet-lifecycle-core.ts`
- Function: `cleanupRun()`
- Root cause: cleanup closed `Math.min(observedPositionSize, expectedRemaining)`. Under Binance symbol-side aggregation, external activity can change the same position. Closing the smaller quantity does not prove ownership and can silently leave unexplained exposure.
- Repair:
  - Cleanup no longer closes `Math.min(...)`.
  - Observed position side and quantity must match the run's `executedQty - reduceExecutedQty` within `QTY_EPS` (1e-6).
  - Any foreign position on the same symbol causes `CleanupAmbiguousError`.
  - Any quantity difference, missing expected position, unknown side, multiple matching positions, or zero expected quantity with live exposure causes `CleanupAmbiguousError`.
  - Ambiguous cleanup performs no market close and no order cancellation.
  - Error text starts with `CLEANUP_AMBIGUOUS` and includes manual recovery fields: symbol, side, positionSide, clientOrderId, entryOrderId, protectiveOrderIds, reduceOrderIds.
- Tests:
  - `tests/testnetLifecycle.test.ts`: external increase, external reduction, opposite-side position, any quantity difference, uncertain entry lookup.
  - `tests/testnetOrchestration.test.ts`: external increase mid-run, external opposite-side position after preflight.
- Actual result: all pass. Ambiguous cases have zero automatic cleanup close calls.

## Finding 2 — Unexplained exposure was reported as successful external residual

- File: `scripts/testnet-lifecycle-core.ts`
- Functions: `cleanupRun()`, `runTestnetLifecycle()`, `LifecycleOutcome`
- Root cause: cleanup returned a success result with `externalResidualQty` and allowed residual quantities in final verification.
- Repair:
  - Successful cleanup now requires zero remaining symbol positions.
  - `externalResidualQty` is always 0 on success.
  - Final verification cannot pass after ambiguous or failed cleanup.
  - `LifecycleOutcome.cleanupStatus` explicitly reports `NOT_RUN`, `CLEANED`, `CLEANUP_AMBIGUOUS`, or `CLEANUP_FAILED`.
- Tests: orchestration tests assert `cleanupStatus`, `aborted`, `cleanupError`, and failed `final_flat_verify`.
- Actual result: pass.

## Finding 3 — Testnet isolation was not documented explicitly

- File: `scripts/testnet-lifecycle.ts` header documentation
- Root cause: documentation implied the local lock was sufficient protection against ownership changes.
- Repair: documented required dedicated Testnet account/isolation, no manual trading, no other automated processes, no unrelated exposure, explicit `CONFIRM_TESTNET_LIFECYCLE=YES`, and that the local lock prevents only concurrent script runs.
- Tests: documentation check only; no runtime test.
- Actual result: documented. No live isolation check is possible from mocked tests.

## Finding 4 — Protective orders under ambiguous ownership

- File: `scripts/testnet-lifecycle-core.ts`
- Function: `cleanupRun()`
- Root cause: cancellation path was separate from ownership proof.
- Repair: tracked protective order cancellation runs only after exact quantity/side ownership is proven. Ambiguous cleanup throws before cancellation.
- Tests:
  - External increase with a tracked protective order: zero cancel calls.
  - Untracked orders are reported and never cancelled.
  - Failed cancellation remains visible and fails verification if the tracked order remains open.
- Actual result: pass.

## Required test coverage

| Scenario | Test location | Result |
|---|---|---|
| No external activity | `tests/testnetOrchestration.test.ts` happy path | PASS |
| External position opened after preflight | orchestration opposite-side test | PASS |
| External position increased after preflight | unit + orchestration external increase tests | PASS |
| External position reduced after preflight | unit external reduction test | PASS |
| Position changed to opposite side | unit flip test | PASS |
| Quantity differs from expected | unit quantity-difference test | PASS |
| Position retrieval unavailable | unit query failure test | PASS |
| Order submission response uncertain | unit entry lookup failure test | PASS |
| Protective order ownership uncertain | unit untracked order + external increase preserve-order tests | PASS |
| Cleanup verification unavailable | unit final position/order query failure tests | PASS |

## Remaining limitations

- No live Binance Futures Testnet position was opened or closed.
- Real exchange aggregation and order-state timing were simulated.
- Exact-match ownership is intentionally strict; an external change to the position causes manual recovery instead of automatic repair.
