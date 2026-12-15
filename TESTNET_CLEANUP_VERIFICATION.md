# TESTNET CLEANUP VERIFICATION

**Classification: FIXED AND VERIFIED by mocked automated tests. Live Testnet cleanup is not verified in this run.**

## Scope

- `scripts/testnet-lifecycle-core.ts`: `cleanupRun()`, `runTestnetLifecycle()`, `CleanupAmbiguousError`, `CleanupResult`, `LifecycleOutcome`
- `scripts/testnet-lifecycle.ts`: CLI exit status and isolation documentation
- `tests/testnetLifecycle.test.ts`
- `tests/testnetOrchestration.test.ts`

## Truthful result rules implemented

1. Failed cleanup sets `aborted = true` and returns `cleanupStatus = CLEANUP_AMBIGUOUS` or `CLEANUP_FAILED`.
2. `cleanupError` is preserved in the outcome.
3. `final_flat_verify` fails when cleanup is ambiguous or failed.
4. Position query failure returns `CLEANUP_FAILED`; it is never treated as flat.
5. Open-order final query failure returns `CLEANUP_FAILED`; it is never treated as zero orders.
6. Failed cancellation is recorded in `CleanupResult.failedCancels` and notes. If the tracked order remains open, verification fails with the order id.
7. Failed close submission returns `CLEANUP_FAILED` and leaves protective orders untouched.
8. Ambiguous remaining position blocks successful cleanup and requires manual recovery.
9. The CLI exits nonzero when aborted, when cleanup fails, or when cleanup is ambiguous.
10. The lock is released through the final outcome path on success, prerequisite abort, cleanup failure, and ambiguity.
11. Recovery text contains symbol, side, positionSide, clientOrderId, entryOrderId, protective order ids, and reduce order ids. It contains no credentials.

## Tests and actual results

`npm test` final actual result: **142 tests, 142 pass, 0 fail, 0 skipped.**

Added or updated coverage:

- `CLEANUP_AMBIGUOUS` for external increase, external reduction, opposite-side position, and quantity mismatch.
- No automatic close and no protective cancel during ambiguity.
- Entry response uncertainty halted with `CLEANUP_AMBIGUOUS` and manual recovery identifiers.
- Final position query failure returns `CLEANUP_FAILED`.
- Final order query failure returns `CLEANUP_FAILED`.
- Close order submission failure returns `CLEANUP_FAILED` and keeps exposure and protective orders visible.
- Failed protective cancellation is recorded in `failedCancels` and fails verification while the order remains open.
- Cleanup verification failure in orchestration returns `aborted=true`, `cleanupStatus=CLEANUP_FAILED`, failed `final_flat_verify`, and releases the lock.
- Happy path returns `cleanupStatus=CLEANED`, `cleanupError=null`, and flat state.

## Remaining limitations

- All exchange interactions are mocked.
- No real Binance Futures Testnet order was sent.
- Live cancel/close rejection formats and network timeouts were not observed.
- Recovery instructions are generated text; no automated manual-recovery workflow is tested.
