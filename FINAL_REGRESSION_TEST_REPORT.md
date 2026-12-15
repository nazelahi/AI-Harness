# FINAL REGRESSION TEST REPORT

**Classification: FIXED AND VERIFIED for automated checks. Exchange and live runtime behavior remain unverified in this patch.**

## Commands executed after clean install

| Command | Exit | Result |
|---|---:|---|
| `npm ci` | 0 | 478 packages installed from `package-lock.json`; 12 audit findings in dev tooling. |
| `npm run lint` | 0 | 0 TypeScript errors. |
| `npm run typecheck` | 0 | 0 TypeScript errors. |
| `npm test` | 0 | 134 tests, 134 pass, 0 fail, 0 skipped. |
| `npm run build` | 0 | Vite build passed. |
| `npm run electron:build-main` | 0 | Electron main bundle built. |
| `cd native/apple-intelligence && npm run build:native` | 0 | Native addon rebuilt; warnings only. |

## Preserved protections rechecked by the existing suite

- Credential migration and wrong-shape/corrupt vault handling.
- Electron safeStorage stand-in backend and renderer secret isolation.
- Daily accounting gate and incomplete-income blocking.
- Open-order `UNKNOWN` state blocks entry and never becomes zero.
- Hedge Mode close scoping and opposite-side protection.
- Side-aware closures and partial-fill handling.
- Protective order lifecycle and verification.
- Kill switch refusal when exposure remains.
- Gemini provider attribution and Apple-to-Gemini fallback attribution.
- Apple Intelligence provider tests: availability, fallback, markdown JSON, retries, incompleteness, invalid JSON.
- SQLite persistence, migration, backup, and restart recovery.
- Electron security checks and existing UI helper tests.
- New Testnet fail-closed and ownership-safe lifecycle tests.

## Fail-closed and ownership regression scenarios

All are mocked; no real Binance order was sent.

- Flat preflight allows entry.
- Existing LONG or SHORT position aborts with zero entry orders.
- Existing regular or Algo order aborts with zero entry orders.
- Position API timeout, open-order API timeout, position-mode failure, wallet failure, insufficient balance, and server time failure abort with zero entry orders.
- Position mode is never guessed; non-boolean response aborts.
- Concurrent runs are blocked; stale lock is recovered; corrupt lock fails closed.
- Cleanup closes only attributable quantity; external growth is preserved.
- Entry timeout recovers by exact `clientOrderId`; lookup failure halts as ambiguous.
- Partial entry and partial reduction are handled with quantity caps.
- Cleanup verification fails if attributable exposure remains.
- Unrelated orders and unrelated symbols are never modified.

## Remaining limitations

- No live Binance USDⓈ-M Futures Testnet run was executed in this patch.
- Real exchange error payloads, rate limits, and order-state transitions were not exercised.
- Dev dependency audit findings remain.
- Packaging with `electron-builder` was not re-run.
- Passing mocked tests does not prove the system is ready for real funds.

## Acceptance checks

- [x] Failed preflight aborts before order submission.
- [x] Position-mode failure aborts.
- [x] Wallet verification failure aborts.
- [x] No prerequisite failure converts to a safe default.
- [x] Concurrent Testnet runs are prevented.
- [x] Cleanup closes only provably attributable exposure.
- [x] Quantity mismatches halt cleanup verification.
- [x] Unrelated orders are never cancelled.
- [x] Ownership ambiguity is reported.
- [x] Lockfile is present and clean install succeeds.
- [x] Available automated checks pass.
- [x] Existing trading safety tests still pass.
