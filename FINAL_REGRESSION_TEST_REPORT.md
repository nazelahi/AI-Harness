# FINAL REGRESSION TEST REPORT

**Classification: FIXED AND VERIFIED for automated checks. Exchange and runtime scenarios remain unverified.**

## Actual command results after clean install

| Command | Exit | Result |
|---|---:|---|
| `npm ci` | 0 | 478 packages installed from `package-lock.json`; 12 dev-tooling audit findings. |
| `npm run lint` | 0 | 0 TypeScript errors. |
| `npm run typecheck` | 0 | 0 TypeScript errors. |
| `npm test` | 0 | 142 tests, 142 pass, 0 fail, 0 skipped. |
| `npm run build` | 0 | Vite production build passed. |
| `npm run electron:build-main` | 0 | Electron main bundle built. |
| Native Apple build | 0 | Native bridge rebuilt; warnings only. |

## Preserved feature regression coverage

Existing tests passed without weakening:

- Credential migration, corrupt vault handling, and safeStorage backend.
- Electron security and renderer secret isolation.
- Daily accounting completeness and automatic-entry risk gates.
- Binance open-order `UNKNOWN` state and kill switch.
- Hedge Mode, side-aware closure, partial fills, protective order lifecycle, and Algo Order API behavior.
- Gemini provider attribution and Apple Intelligence fallback/retry behavior.
- SQLite persistence, migration, backup, and restart recovery.
- Dashboard/chart helper tests and existing UI helper tests.
- New strict Testnet ownership and truthful cleanup tests.

## New Testnet coverage

- Ambiguous ownership blocks automatic close and protective cancel.
- External position increase, reduction, opposite side, and any quantity mismatch produce `CLEANUP_AMBIGUOUS`.
- Position and order query failures produce `CLEANUP_FAILED`.
- Failed close, failed cancellation, and residual exposure after close remain visible.
- Failed cleanup makes the lifecycle outcome non-success and fails final verification.
- Lock release is checked on success, abort, and cleanup failure.
- Local lock documentation explicitly states it does not prevent external trading.

## Remaining limitations

- No live Binance Testnet or production order was sent.
- Real exchange aggregation, rate limits, and timeout behavior were not exercised.
- Dashboard/chart and fullscreen UI were not manually viewed in this run; only automated helper/build checks were run.
- Running mocked tests does not prove production readiness.
