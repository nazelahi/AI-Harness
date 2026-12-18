# FINAL REGRESSION TEST REPORT

**Classification: AUTOMATED CHECKS VERIFIED in the final repair run. Live exchange and interactive runtime scenarios remain unverified. Authoritative summary: [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md).**

## Actual command results after clean install

Environment: macOS (`darwin`, arm64), Node `v24.23.0`, npm `11.21.3`.

| Command | Exit | Result |
|---|---:|---|
| `npm ci` | 0 | 478 packages installed from `package-lock.json`; 486 audited; 12 audit findings (11 moderate, 1 high); 3 install scripts not covered by `allowScripts`. |
| `npm run lint` | 0 | `tsc --noEmit`, 0 errors. |
| `npm run typecheck` | 0 | `tsc --noEmit`, 0 errors. |
| `npm test` | 0 | **149 tests, 149 pass, 0 fail, 0 cancelled, 0 skipped, 0 todo**. |
| `npm run build` | 0 | Vite production build passed; existing chunk-size warning only. |
| `npm run electron:build-main` | 0 | Electron main bundle built (`dist-electron/main.cjs`, 3.4 MB). |
| `cd native/apple-intelligence && npm run build:native` | 0 | Native Apple bridge rebuilt on macOS arm64; existing Swift/ld warnings only. |

No test was removed or weakened. No trading thresholds, strategy rules, risk limits, or AI prompts changed.

## Preserved feature regression coverage

- Binance Futures order construction, precision/notional checks, duplicate-order protection, regular and Algo order handling (mocked exchange tests).
- One-Way and Hedge Mode, LONG/SHORT entries, reductions, partial fills, side-aware closure (mocked).
- Stop-loss / take-profit placement, verification, cancellation, and protective-order lifecycle (mocked).
- Daily accounting completeness gate, open-order `UNKNOWN` state, kill switch, risk limits, leverage bracket fail-closed behavior.
- Gemini and Apple Intelligence provider selection, fallback, retry, response validation, and prompt/auth paths.
- SQLite migrations, persistence, backup, restart recovery, and encrypted credential survival.
- Credential vault encryption, backend reporting, migration, malformed/unreadable-key safety, and corruption handling.
- WebSocket market-data lifecycle, chart/data helper logic, settings restoration.
- Electron main build configuration and renderer secret isolation checks.

## New coverage added in this repair

- Missing legacy key is a safe fresh install.
- Valid legacy key migration preserves every credential and stays readable after restart.
- Malformed legacy key throws `SecretMigrationError`, preserves vault/key bytes, blocks writes, and retries successfully after repair.
- Unreadable legacy key throws `SecretMigrationError` before vault read/write and creates no replacement vault.
- Existing encrypted vault with missing legacy key fails with `VaultCorruptError` and stays unchanged.
- Multiple matching/mixed Testnet positions produce `CLEANUP_AMBIGUOUS` with no exchange changes.
- Testnet position retrieval failure and open-order retrieval failure produce `CLEANUP_FAILED`.
- Cleanup retry after ambiguity closes only after exact exposure is restored.
- Partial reduction stops on quantity mismatch and sends no reduction order; cleanup remains ambiguous with no flat close.

## Test inventory (13 files, 149 tests)

`accountingGate` 9, `aiHarness` 4, `appleModel` 12, `binancePrivate` 11, `credentialStorage` 18, `frontendLib` 7, `marketAndQuant` 12, `persistenceAndReconcile` 9, `persistencePhase5` 9, `riskAndAccounting` 7, `securityApi` 9, `testnetLifecycle` 27, `testnetOrchestration` 15.

## Remaining limitations

- No real Binance Testnet or production order was sent in this run.
- Real exchange aggregation, rate limits, partial fills, and timeout behavior were not observed.
- Account isolation cannot be proven by the script.
- Dashboard/chart, fullscreen UI, Electron interactive runtime, and Keychain prompts were not manually viewed in this run.
- `electron-builder --mac` packaging was not re-run.
- Mocked tests and successful builds do not prove production readiness.
