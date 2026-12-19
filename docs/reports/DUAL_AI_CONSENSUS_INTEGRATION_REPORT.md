# Phase 2 — Automatic Gemini + Apple Intelligence Dual-AI Consensus Integration Report

## 1. Executive Summary

Phase 2 integrates genuine independent dual-provider forecasting (Gemini + Apple Intelligence) and automatic consensus directly into the live decision pipeline of the trading engine. Both providers receive an identical immutable market snapshot (including the pre-selected strategy context) concurrently, never see each other's output, and never silently fall back to each other. Consensus evaluation runs fail-closed before quantitative EV, signal integrity, risk authorization, and order execution.

## 2. Live Pipeline Order

```
Strategy Registry
  → Strategy Selection (pure market features, independent of AI forecasts)
  → Independent Gemini + Apple Intelligence Forecasts (parallel, isolated snapshot clones, noFallback: true)
  → Consensus Engine (snapshot, freshness, schema, coherence, calibration, disagreement checks)
  → Quantitative Net EV (after fees, slippage, funding, base-rate blend)
  → Signal Integrity (coherence & validation state machine)
  → Risk Authorization (direction consistency across consensus, calibrated EV, and strategy)
  → Execution Pre-Entry Gate (consensus_authorized + strategy identity/version/config/freshness)
```

Protective exits (`closePosition`, `killAll`, SL/TP management) remain completely unaffected during provider outages.

## 3. Existing Modules Reused & Modified

- **`server/consensus.ts`** — Extended (all Phase 3 exports and contracts preserved):
  - Added `ConsensusOperatingMode`: `"DUAL_PROVIDER_REQUIRED" | "SINGLE_PROVIDER_FALLBACK" | "CONSENSUS_DISABLED"`.
  - Added `ConsensusStatus`: `"AGREEMENT" | "PARTIAL_AGREEMENT" | "DISAGREEMENT" | "INSUFFICIENT_DATA" | "PROVIDER_FAILURE"`.
  - Added `ConsensusDirection`: `"LONG" | "SHORT" | "NEUTRAL"`.
  - Added snapshot ID, symbol, timeframe, horizon, market regime, stale-forecast, and future-timestamp validation in `evaluateConsensus()`.
  - Extended `computeProviderReliability()` with chronological sorting, out-of-sample `logLoss`, per-regime breakdown (`regimeStats`), `calibrated`, and `calibrationVersion` (`"uncalibrated"` when sample size `< minSampleSize`).
  - Uncalibrated providers strictly use equal weights (`1.0`) and never report an averaged raw probability as a calibrated confidence score (`confidence: null`).
  - Upgraded `runIndependentConsensusForecast()` with `AbortController` timeout cancellation, `onProviderStart`/`onProviderFinish` hooks, forecast/snapshot ID stamping, and `dedupeKey`/`dedupeMap` duplicate-request protection.
- **`server/modelClient.ts`** — Added optional `signal?: AbortSignal` to `systemOne()` and `systemOneGemini()` so consensus timeouts cleanly abort pending retries and backoff waits. Production dual-consensus calls pass `{ noFallback: true, signal }` so Apple Intelligence never silently substitutes Gemini.
- **`server/config.ts`** — Added `consensus_mode` (`CTB_CONSENSUS_MODE`, default `"DUAL_PROVIDER_REQUIRED"`), `consensus_single_provider_fallback_enabled` (`CTB_CONSENSUS_SINGLE_PROVIDER_FALLBACK`, default `false`), `consensus_max_prob_disagreement` (default `0.2`), `consensus_max_ev_disagreement_r` (default `0.4`), `consensus_min_calibration_samples` (default `20`), and `consensus_timeout_s` (default `20`).
- **`server/db.ts`** — Added SQLite migration v5 (`consensus_records` table + indexes on `(symbol, ts DESC)`, `(decision_id)`, and `(ts DESC)`) plus `recordConsensusDb()` and `readConsensusDb()`.
- **`server/engine.ts`** —
  - Moved `StrategySelector.select()` before AI inference using pure market features so provider forecasts cannot bias strategy selection, embedding the selected strategy context inside the frozen `snapshot_id` payload.
  - Added `providerHealth` tracking, `getProviderReliabilityStats()`, `getConsensusSummary()`, and real-time `AI_GEMINI`, `AI_APPLE`, and `AI_CONSENSUS` Neural Core events.
  - Enforced consensus-vs-calibrated-EV and consensus-vs-strategy direction consistency so base-rate blending can never flip a unanimous dual-AI consensus direction into an opposite-side trade.
  - Added secret redaction (`redactSecrets()`) across all consensus `reasons`, `rejection_reasons`, and `unavailable_or_failed` strings before Neural Core emission, `decision_json` recording, and SQLite persistence.
  - Added fail-closed `consensus_authorized === false` rejection in `executeSignal()` for non-exploration entries.
  - Updated `decide()` startup guard so dual-AI mode runs and accurately reports `PROVIDER_FAILURE` / `SINGLE_PROVIDER_FALLBACK` when at least one provider is configured or overridden.
- **`server/app.ts`** — Added authenticated read-only endpoints `GET /api/consensus` and `GET /api/consensus/:symbol` (exposing mode, availability, health, reliability stats, and recent records; no API keys or private credentials).
- **`server/neuralCore.ts` & `src/lib/neuralCore.ts`** — Added optional `consensusMode` and `singleProviderFallbackEnabled` fields on `NeuralCoreProviderAvailability`.

## 4. Real Runtime Availability vs Mocked Verification

| Provider | Runtime Status in This Environment | Testing Scope |
|---|---|---|
| **Gemini** (`@google/genai`) | Wired to real `ModelClient.systemOne(..., "gemini", { noFallback: true, signal })` | **Mocked** in automated tests (`dualProviderOverrides` / mocked `kairos.systemOne`); **no live Gemini API calls executed during automated tests** |
| **Apple Intelligence** | **Unavailable** (`process.platform === "linux"`; native macOS addon requires Apple Silicon macOS) | **Mocked** in automated tests (`dualProviderOverrides`); **never claimed as real native Apple Intelligence execution** |
| **Binance Execution** | Live API keys, leverage, and trading mode untouched | **Zero live orders placed**; all execution tests used mock `privateClient` |

## 5. Operating Modes

- **`DUAL_PROVIDER_REQUIRED` (default)**: Both Gemini and Apple Intelligence must return valid, coherent, fresh forecasts on the identical `snapshot_id`, agree directionally (`LONG` or `SHORT`), and pass probability/EV disagreement thresholds. Single-provider outages fail closed (`PROVIDER_FAILURE`, `authorized: false`).
- **`SINGLE_PROVIDER_FALLBACK`**: Explicit opt-in mode. Paper-only by default on live venues unless `CTB_CONSENSUS_SINGLE_PROVIDER_FALLBACK=1` is also set; every fallback is visibly flagged (`fallbackOccurred: true`, `mode: "single_provider_fallback"`).
- **`CONSENSUS_DISABLED`**: Legacy single-provider mode (used explicitly by pre-existing single-provider test fixtures).

## 6. Security & Safeguards Verified

- API keys (e.g., `AIza...` patterns) are redacted by `redactSecrets()` before entering `error_msg`, Neural Core events, `decision_json`, or SQLite `consensus_records` (verified by automated failure-injection test).
- `StrategySelector` cannot be biased by provider agreement.
- Positive consensus sentiment cannot override negative net EV, strategy direction conflict, strategy version/config mismatch, signal integrity restriction, or risk-engine rejection.
- Base-rate blending cannot silently reverse a unanimous dual-AI consensus direction (caught during Phase 2 integration testing and fixed in `server/engine.ts`).

## 7. Verification Results

- **`npm run typecheck`** (`tsc --noEmit`): **0 errors**
- **`npm test`** (`tsx --test tests/*.test.ts`): **211/211 passing, 0 failed, 0 cancelled, 0 skipped**
  - Includes `tests/phase3Consensus.test.ts` (all 9 legacy consensus scenarios preserved unchanged)
  - Includes `tests/dualAiConsensus.test.ts` (agreement LONG/SHORT, direct disagreement, partial agreement, neutral consensus, snapshot mismatch, stale & future timestamps, confidence mismatch, negative net EV, strategy direction conflict, strategy version mismatch, single-provider fallback enabled vs disabled, timeout abort cancellation, duplicate-request deduplication, secret redaction, SQLite persistence, Neural Core events, chronological calibration log-loss & per-regime stats, protective `killAll()` during provider outage, and replay determinism)
  - Updated `tests/persistencePhase5.test.ts` expected SQLite `user_version` from `4` to `5` for the new `consensus_records` migration
  - Set explicit `s.consensus_mode = "CONSENSUS_DISABLED"` in legacy single-provider mock fixtures in `tests/aiHarness.test.ts` and `tests/persistenceAndReconcile.test.ts` without weakening any assertion
- **`npm run build`** (`vite build`): **Succeeded cleanly**
