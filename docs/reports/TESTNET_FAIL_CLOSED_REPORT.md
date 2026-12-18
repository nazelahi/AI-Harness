# TESTNET FAIL-CLOSED REPORT

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> This report predates the final ownership and partial-reduction repairs. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 mocked tests passed; no Binance Testnet order was executed in the final run.

**Classification: FIXED AND VERIFIED (automated mocked tests only; no live Testnet run was executed).**

## Files and functions

- `scripts/testnet-lifecycle-core.ts`
  - `runTestnetLifecycle()`
  - `assertFlatExposure()`
  - `preflightFlat()`
  - `cleanupRun()`
- `scripts/testnet-lifecycle.ts`
  - CLI wrapper, exit status check
- `server/binancePrivate.ts`
  - `BinancePrivateClient.getDualSidePosition()`
- `tests/testnetOrchestration.test.ts`
- `tests/testnetLifecycle.test.ts`

## Root cause

The old `step()` helper caught errors and returned `null`, so execution continued after failed preflight checks. A failed position-mode read was treated like One-Way Mode. The script did not have an explicit state guard before `placeOrder()`.

## Implementation

- Mandatory steps now use `must()` and throw `LifecycleAbort` on any failure.
- Fatal gates are separate and ordered:
  1. Testnet config (`assertTestnetConfig`)
  2. Client capability check
  3. Exclusive lifecycle lock
  4. Server time synchronization
  5. Account position retrieval
  6. Regular and Algo open-order retrieval (`getOpenOrders` merges both)
  7. Flat-account preflight (`assertFlatExposure`)
  8. Position-mode retrieval with a strict boolean result
  9. Wallet and available-balance verification (minimum 50 USDT)
- `preflightPassed`, `positionModeVerified`, and `walletVerified` must all be true before `placeOrder()` is called.
- A forced position-mode refresh now fails closed in `BinancePrivateClient`, even when a cached value exists.
- Cleanup runs only after `entryAttempted` is true. Failed prerequisites do not reach cleanup or trading stages.
- The CLI exits with a nonzero status when aborted, when cleanup fails, or when any stage fails.

## Tests added or updated

- `tests/testnetOrchestration.test.ts` exercises the real `runTestnetLifecycle()` orchestration with an injectable client.
- Mandatory-gate failures assert `placeOrder()` call count is exactly zero:
  - server time failure
  - position API failure
  - open-order API failure
  - position-mode failure
  - non-boolean position-mode response
  - wallet failure
  - insufficient balance
- Pre-existing LONG position, SHORT position, regular order, or Algo order aborts before entry.
- Client capability failure aborts before entry.
- Lock failure and concurrent run abort before entry.

## Actual results

- `npm run typecheck`: exit 0
- `npm test`: 134 tests, 134 pass, 0 fail
- Orchestration tests passed for every listed failure case.

## Remaining limitations

- No real Binance Futures Testnet order was sent in this patch.
- Network timeouts and exchange error formats were simulated.
- Binance-side availability of `/fapi/v1/openAlgoOrders` was not re-verified against the live Testnet in this run.

## Acceptance checks

- [x] Failed preflight aborts before order submission.
- [x] Position-mode failure aborts.
- [x] Wallet verification failure aborts.
- [x] No prerequisite failure converts to a safe default.
