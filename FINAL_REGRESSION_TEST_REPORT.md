# FINAL REGRESSION TEST REPORT

Full re-check after the three patch fixes. Nothing previously verified was weakened.

## Automated checks (actual output)

| Check | Result |
|---|---|
| `npm ci` | PASS (478 pkgs) |
| `npm run lint` / `typecheck` | PASS — 0 TS errors |
| `npm test` | **114/114 PASS, 0 fail, 0 skipped** |
| `npm run build` | PASS |
| `npm run electron:build-main` | PASS |
| `native/apple-intelligence` `npm run build:native` | PASS (`gyp info ok`) |
| `scripts/testnet-verify.ts` (read-only) | 6/6 PASS (prior run; client unchanged in read paths) |
| `scripts/testnet-lifecycle.ts` | **11/11 PASS** re-run AFTER all changes, with new safety gates |

## Area-by-area regression status

| Area | Status | Evidence |
|---|---|---|
| Credential encryption (safeStorage/machine-derived/env; no plaintext) | FIXED AND VERIFIED | `electron/secretsBackend.ts`, `server/secrets.ts`; 14 credential tests |
| Credential migration fail-safe + retry + corruption | FIXED AND VERIFIED | this patch; `CREDENTIAL_MIGRATION_VERIFICATION.md` |
| Daily accounting states + entry gate | FIXED AND VERIFIED | `reconcileDailyAccounting()` states; `executeSignalUnlocked()` rejects non-COMPLETE; `tests/accountingGate.test.ts` (9) |
| Automatic-entry gate coverage (all pathways) | FIXED AND VERIFIED | `executeSignal` is sole entry to `executeSignalUnlocked`; all entry `placeOrder` calls inside it |
| Open-order UNKNOWN state | FIXED AND VERIFIED | typed `openOrdersSync`; `open_orders=null` on failure; gate + TopBar surface |
| Hedge Mode LONG/SHORT isolation | FIXED AND VERIFIED | `binancePrivate.test.ts` hedge suite; client re-fetches `getDualSidePosition` authoritatively |
| Side-aware position closure | FIXED AND VERIFIED | `closePositionMarket` positionSide scoping tests |
| Partial fills | FIXED AND VERIFIED | mocked partial-fill tests + real testnet `partial_reduce` |
| SL/TP lifecycle | FIXED AND VERIFIED | `setTradingStop` verify-before-cancel; Algo API on real testnet |
| Algo Order API | FIXED AND VERIFIED | real testnet `protective_sl_tp` PASS; merged `openAlgoOrders`; `algo:` cancel routing |
| Emergency closure | FIXED AND VERIFIED | `closePositionMarket` + kill-switch tests; testnet `emergency_flatten` |
| Kill switch | FIXED AND VERIFIED | unverifiable-orders count as failure; prior phase tests pass |
| AI provider attribution (Gemini/Apple/fallback) | FIXED AND VERIFIED | untouched this patch; suites pass |
| Gemini integration | FIXED AND VERIFIED | unchanged; tests pass |
| Apple Intelligence integration | FIXED AND VERIFIED | native bridge rebuilt; generate verified Phase 7; unchanged |
| SQLite persistence/migrations/backup | FIXED AND VERIFIED | Phase 5 suite passes unchanged |
| Electron security (sandbox, no credential IPC) | FIXED AND VERIFIED | `tests/credentialStorage.test.ts` asserts no ipcMain/contextBridge credential surface |
| Dashboard functionality | FIXED AND VERIFIED | additive TopBar alerts only; `accountState.sync` fields match |

## New tests added this patch

- `tests/testnetLifecycle.test.ts` — 11 tests (mocked; no orders sent).
- `tests/credentialStorage.test.ts` — +5 tests (corrupt vault, wrong shape,
  all-vs-partial decrypt failure, idempotent restarts); 1 updated for the
  new throw-on-failure contract.

## Not verified / limitations

- Live trading: NOT ENABLED, never tested with real funds — by design.
- Write-fault injection during migration: prevented by verify-before-write
  ordering; not fault-injected (FIXED BUT NOT VERIFIED for that narrow path).
- Electron GUI runtime: not automated (static + build verified).
- 12 dev-dependency vulnerabilities remain (not shipped).
