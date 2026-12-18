# Phase 3 — Gemini & Apple Intelligence Consensus Report

**Status**: COMPLETE (all 9 consensus/fallback scenarios + reliability tracking verified)

## Implemented (`server/consensus.ts`)

### 3.1 Independent Parallel Forecasting
- `runIndependentConsensusForecast(snapshot, providers, timeoutMs)` runs enabled providers in parallel (`Promise.allSettled`) against **isolated deep-cloned snapshots** with per-provider timeouts.
- Neither provider ever sees the other's forecast before producing its own initial prediction.
- On Linux runtimes where Apple Intelligence is unavailable, it is honestly recorded as `status: "unavailable"` without fabricating a prediction.

### 3.2 Consensus Engine
- `evaluateConsensus(rawForecasts, reliability, policy)` validates every provider response independently via `validateSevenQuestionForecast` and `evaluateForecastCoherence` before blending.
- Computes:
  - `mode`: `dual_consensus | single_provider_fallback | no_valid_forecast`
  - `directionAgreement` & `consensusDirection`
  - `probabilityDisagreement` & `evDisagreementR`
  - `coherenceComparison` across providers
  - Reliability-weighted (or equal-weighted when `insufficient_evidence`) blended forecast
  - Explicit `fallbackPolicyApplied`: `require_dual_consensus | paper_only_single_provider | allow_single_provider`
  - `authorized`, `allowPaperOnly`, `integrityImpact`, and auditable `reasons`.

### 3.3 Provider Reliability Tracking
- `computeProviderReliability(observations, minSampleSize)` computes sample size, coverage, direction accuracy, Brier score, calibration error (ECE), LONG/SHORT win rates and sample sizes, and bounded inverse-Brier weights.
- Explicitly returns `status: "insufficient_evidence"` and equal weight (`1.0`) until `sampleSize >= minSampleSize`.

## Runtime Note
- Existing single-provider `ModelClient` (`server/modelClient.ts`) and fallback attribution tests (`tests/aiHarness.test.ts`, `tests/appleModel.test.ts`) are preserved untouched.
- Note: live Gemini/Apple dual-provider execution was **not** invoked in this Linux environment because `GEMINI_API_KEY` is absent and `apple-intelligence-native` is macOS-only; consensus behavior was verified with deterministic injected provider functions in `tests/phase3Consensus.test.ts`.

## Verification Results
- `tests/phase3Consensus.test.ts`: **2 / 2 passed** (all 9 scenarios: agreement, disagreement, Gemini unavailable, Apple unavailable, timeout, malformed output, extreme probability disagreement, both fail, snapshot isolation).
