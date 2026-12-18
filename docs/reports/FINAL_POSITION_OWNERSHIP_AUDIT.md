# FINAL POSITION OWNERSHIP AUDIT

**Classification: FIXED AND VERIFIED by mocked automated tests in the final repair run. Live exchange behavior was not executed. Authoritative summary: [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).**

## Finding 1 — Cleanup could close a capped quantity of an aggregated position

- File: `scripts/testnet-lifecycle-core.ts`
- Function: `cleanupRun()`
- Root cause: earlier cleanup used `Math.min(observedPositionSize, expectedRemaining)`. Binance Futures aggregates positions by symbol and position side, so external activity can change the same position. Closing a capped quantity does not prove ownership and can leave unexplained exposure.
- Repair:
  - Cleanup no longer uses `Math.min(...)`.
  - Observed position side and quantity must match the run’s tracked `executedQty - reduceExecutedQty` within `QTY_EPS = 1e-6`.
  - Any quantity mismatch, foreign position, opposite side, missing expected position, unknown direction, multiple matching positions, or zero expected quantity with live exposure causes `CleanupAmbiguousError` (`CLEANUP_AMBIGUOUS`).
  - Ambiguous cleanup performs no market close and no order cancellation.
  - Error text includes manual recovery fields: `symbol`, `side`, `positionSide`, `clientOrderId`, `entryOrderId`, `protectiveOrderIds`, and `reduceOrderIds`.
- Tests: external increase, external reduction, opposite side, any quantity difference, multiple positions, uncertain entry lookup, and ambiguous retry. All pass.

## Finding 2 — Partial reduce still acted on a potentially foreign position

- File: `scripts/testnet-lifecycle-core.ts`
- Function: `runTestnetLifecycle()` → `partial_reduce`
- Root cause: the partial-reduce stage still used `Math.min(observed size, this run’s attributable remaining)`. After external activity changed the aggregated position, this could reduce exposure that was not solely attributable to the run.
- Repair:
  - The `Math.min` cap was removed from the lifecycle flow.
  - Before sending a reduce-only order, the stage now requires a readable position with the expected direction and exact observed quantity matching tracked remaining quantity within `1e-6`.
  - Any mismatch or direction change throws from the non-fatal stage, sends no reduction order, and leaves cleanup to report `CLEANUP_AMBIGUOUS` without closing.
- Tests: orchestration external-increase test asserts the `partial_reduce` step fails, no `_r` reduction order is sent, no `_flat` close is sent, and exposure is preserved.

## Finding 3 — Unexplained exposure could be reported as successful external residual

- File: `scripts/testnet-lifecycle-core.ts`
- Functions: `cleanupRun()`, `runTestnetLifecycle()`, `LifecycleOutcome`
- Root cause: an earlier design returned success with `externalResidualQty` and allowed residual exposure in final verification.
- Repair:
  - Successful cleanup requires zero remaining symbol positions.
  - `externalResidualQty` is always `0` on success.
  - Ambiguous or failed cleanup sets `aborted = true`, records `cleanupError`, and fails `final_flat_verify`.
  - `LifecycleOutcome.cleanupStatus` reports `NOT_RUN`, `CLEANED`, `CLEANUP_AMBIGUOUS`, or `CLEANUP_FAILED`.
- Tests: orchestration tests assert status, abort flag, error text, and failed final verification.

## Finding 4 — Testnet isolation and ownership wording

- Files: `scripts/testnet-lifecycle.ts`, `scripts/testnet-lifecycle-core.ts`, `scripts/testnet-lifecycle-core.ts` documentation
- Root cause: documentation implied that a flat preflight, lock, or matched quantity could by itself establish ownership.
- Repair:
  - Documentation states that **matching position quantity does not mathematically prove ownership**.
  - Required isolation is documented: dedicated Binance Futures Testnet account/credentials, no manual trading, no other automated trading processes, no unrelated exposure, and explicit `CONFIRM_TESTNET_LIFECYCLE=YES`.
  - The local lock blocks only concurrent executions of this script; it does not block external activity.
  - If isolation cannot be established, the lifecycle must not run. If external activity is detected, cleanup reports ambiguity and does not close.
- Verification: documentation review only; a script cannot prove remote account isolation.

## Finding 5 — Cancellation under uncertain ownership

- File: `scripts/testnet-lifecycle-core.ts`
- Function: `cleanupRun()`
- Root cause: cancellation was previously separate from ownership checks.
- Repair:
  - Protective orders are cancelled only after exact quantity/side agreement is proven.
  - The entry order can be cancelled only via the exact order resolved from this run’s `clientOrderId`.
  - Untracked orders are reported in `unrelatedOrdersLeft` and never cancelled.
  - Failed cancellation is recorded in `failedCancels`; if the tracked order remains visible, final verification fails.
- Tests: ambiguous external increase preserves protective orders; untracked orders remain; failed cancellation remains visible; related orchestration tests pass.

## Required scenario coverage

| Scenario | Test location | Result |
|---|---|---|
| Exact expected quantity | `tests/testnetLifecycle.test.ts` owned cleanup / partial fill | PASS |
| Smaller-than-expected position | external reduction + quantity-difference tests | PASS |
| Larger-than-expected position | external increase + quantity-difference tests | PASS |
| Unexpected opposite-side position | unit flip test and orchestration opposite-side test | PASS |
| Multiple positions | new multiple matching/mixed position test | PASS |
| Position retrieval failure | new `failPositions` test | PASS |
| Open-order retrieval failure | new `failOpenOrders` test and final-order failure test | PASS |
| External activity changing position after entry | orchestration external-increase and opposite-side tests | PASS |
| Cleanup retry after ambiguous result | new retry test | PASS |
| Untracked orders / uncertain ownership | untracked-order and entry-lookup tests | PASS |

Final automated result: **149 tests, 149 pass, 0 fail, 0 skipped** (`npm test`, exit 0). Lifecycle-specific files: `tests/testnetLifecycle.test.ts` (27) and `tests/testnetOrchestration.test.ts` (15).

## Remaining limitations

- No live Binance Futures Testnet position was opened or closed in this run.
- Real exchange aggregation, timing, partial-fill, and rejection formats were simulated.
- Exact-match ownership is intentionally conservative: an external change stops automatic cleanup and requires manual recovery.
- Account isolation is an operator responsibility and cannot be proven by the script.
