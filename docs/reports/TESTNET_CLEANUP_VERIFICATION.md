# TESTNET CLEANUP VERIFICATION

**Classification: FIXED AND VERIFIED by mocked automated tests in the final repair run. Live Testnet cleanup was not executed. Authoritative summary: [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).**

## Scope

- `scripts/testnet-lifecycle-core.ts`: `cleanupRun()`, `runTestnetLifecycle()`, `CleanupAmbiguousError`, `CleanupResult`, `LifecycleOutcome`
- `scripts/testnet-lifecycle.ts`: CLI exit status and isolation documentation
- `tests/testnetLifecycle.test.ts` (27 tests)
- `tests/testnetOrchestration.test.ts` (15 tests)

## Truthful result rules preserved and verified

1. Failed cleanup sets `aborted = true` and returns `cleanupStatus = CLEANUP_AMBIGUOUS` or `CLEANUP_FAILED`.
2. `cleanupError` is preserved in the outcome.
3. `final_flat_verify` fails when cleanup is ambiguous or failed.
4. Position retrieval failure returns `CLEANUP_FAILED`; it is never treated as flat.
5. Open-order retrieval failure returns `CLEANUP_FAILED`; it is never treated as zero orders.
6. Failed cancellation is recorded in `failedCancels`. If the tracked order remains open, verification fails with its ID.
7. Failed close submission returns `CLEANUP_FAILED` and leaves exposure and protective orders untouched.
8. Ambiguous remaining position blocks successful cleanup and requires manual recovery.
9. The CLI exits nonzero when aborted, when cleanup fails, or when cleanup is ambiguous.
10. The lock is released on success, prerequisite abort, cleanup failure, and ambiguity.
11. Recovery text contains `symbol`, `side`, `positionSide`, `clientOrderId`, `entryOrderId`, `protectiveOrderIds`, and `reduceOrderIds`; it contains no credentials.
12. Cleanup performs no close and no cancellation for ambiguous ownership.
13. Only exact tracked order IDs are cancelled; untracked orders are reported and left open.
14. Partial reduction requires exact tracked quantity and direction; it no longer uses `Math.min(...)` to cap against an aggregated position.

## Tests and actual results

Final run: `npm test` → **149 tests, 149 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo** (exit 0).

Coverage includes:

- `CLEANUP_AMBIGUOUS` for exact-size mismatch: smaller, larger, opposite side, multiple positions, and foreign exposure beside a tracked position.
- No automatic close and no cancellation during ambiguity; exposure and orders remain visible.
- Cleanup retry after ambiguity: first attempt makes no changes; after exact exposure is restored, retry closes the exact quantity and cancels only tracked orders.
- Entry response uncertainty halts with `CLEANUP_AMBIGUOUS` and manual recovery identifiers.
- Position retrieval failure and open-order retrieval failure return `CLEANUP_FAILED`.
- Close submission failure returns `CLEANUP_FAILED` and keeps exposure/orders visible.
- Failed protective cancellation is recorded in `failedCancels` and fails verification while the order remains open.
- Residual exposure after a reported filled close fails verification.
- External increase after entry skips partial reduction; no `_r` or `_flat` order is sent by those stages; cleanup returns ambiguity.
- Orchestration cleanup verification failure returns `aborted=true`, `cleanupStatus=CLEANUP_FAILED`, failed `final_flat_verify`, and releases the lock.
- Happy path returns `cleanupStatus=CLEANED`, `cleanupError=null`, and flat state.
- Untracked symbol orders are never swept; unrelated symbols are untouched.

## Remaining limitations

- All exchange interactions are mocked.
- No real Binance Futures Testnet order was sent in this run.
- Live cancel/close rejection formats and network timeouts were not observed.
- Recovery instructions are generated text; no automated manual-recovery workflow is tested.
- Account isolation is an operator requirement and cannot be proven by the script.
