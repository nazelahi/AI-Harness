# PHASE 3 — TEST RESULTS & VERIFICATION REPORT

> **SUPERSEDED HISTORICAL PHASE REPORT — not current verification.**
> The 55-test count belongs to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

## Overview
This report documents the verification and test suite execution results for Phase 3 (Gemini and Apple Intelligence Repair).

---

## 1. Test Suite Coverage Summary
All unit tests in `tests/aiHarness.test.ts` and associated test files have been executed and passed successfully (`55/55 passed`).

### Key Test Scenarios Verified:
1. **Gemini Success & Attribution**:
   - Verified that successful Gemini calls correctly populate `requestedProvider: 'gemini'`, `actualProvider: 'gemini'`, model IDs, latency, and `usageMetadata` token counts.
2. **Apple Intelligence Fallback & Telemetry**:
   - Verified that when Gemini encounters simulated failure or timeout, the model client cleanly falls back to Apple Intelligence and records `fallbackOccurred: true`, `fallbackReason`, and fallback attribution.
3. **Request Budget & Quota Exhaustion**:
   - Tested atomic quota reservation (`RateBudget`) and handling of `RESOURCE_EXHAUSTED` (429) triggers, ensuring backoff and fallback routing without unbudgeted retries.
4. **Strict Response Validation**:
   - Verified that malformed responses (e.g., probability sums not equal to 1.0, out-of-range probabilities, non-finite score numbers, missing required fields) are strictly rejected with schema validation errors.
5. **Decision Consistency & Risk Interlock**:
   - Verified that HOLD signals cannot trigger new trades, EXIT signals correctly target open positions, and risk overrides block execution when daily limits or margin constraints are breached.

---

## 2. Compilation and Lint Status
- **TypeScript Typecheck (`tsc --noEmit`)**: Passed with zero errors.
- **Vite Build (`vite build`)**: Successfully bundles client assets.
- **Electron Main Build**: Successfully builds `dist-electron/main.cjs`.
