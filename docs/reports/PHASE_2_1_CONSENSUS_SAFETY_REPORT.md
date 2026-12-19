# Phase 2.1 — Dual-AI Consensus Authorization & Calibration Safety Report

## 1. Scope & Summary

Phase 2.1 repaired authorization, disagreement-threshold, calibration, and provider-identity safety gaps in the existing Gemini + Apple Intelligence dual-AI consensus pipeline without rewriting the consensus architecture or replacing existing provider integrations.

No Binance credentials, leverage settings, account permissions, or live trading flags were modified, and no real orders were placed.

## 2. Defects Identified & Fixed

1. **EV disagreement was non-blocking (`server/consensus.ts`)**
   - *Before:* When `evDisagreementR > maxEvDisagreementR`, status changed to `PARTIAL_AGREEMENT` and `integrityImpact` became `"caution"`, but `authorized` remained `true`.
   - *After:* Exceeding `maxEvDisagreementR` on either long or short EV is now a hard authorization gate: `authorized = false`, `allowPaperOnly = true`, `integrityImpact = "restricted"`, `status = "PARTIAL_AGREEMENT"`, and the rejection reason records actual `L=...R, S=...R` disagreement plus the configured threshold.
2. **Missing EV/probability treated as zero disagreement (`server/consensus.ts`)**
   - *Before:* `spread()` returned `0` when fewer than two values existed.
   - *After:* Missing or non-finite long/short EV or probability disagreement sets `authorized = false`, `status = "INSUFFICIENT_DATA"`, `integrityImpact = "restricted"`, and never substitutes `0`.
3. **No live calibration authorization policy (`server/config.ts`, `server/consensus.ts`, `server/engine.ts`)**
   - *Before:* Uncalibrated dual-AI forecasts could authorize live venue entries (`venue === "binance"`), and provider inputs could carry `rf.calibrated = true`.
   - *After:* Added `CTB_CONSENSUS_REQUIRE_CALIBRATION_FOR_LIVE` (default `true`, surfaced as `consensus_require_calibration_for_live`). When live trading and calibration is required, any usable provider lacking sufficient chronological out-of-sample history (`sampleSize >= consensus_min_calibration_samples`) blocks live entry authorization (`allowPaperOnly = true`, `integrityImpact = "restricted"`, preserving `allowPaperOnly = false` when `fallbackPolicy === "require_dual_consensus"`). Self-declared `rf.calibrated` is ignored; calibration derives strictly from empirical `reliability`.
   - Added optional `cutoffTs` filtering to `computeProviderReliability()` and `Engine.getProviderReliabilityStats(cutoffTs)` so future observations are excluded.
4. **Provider identity & metadata completeness gaps (`server/consensus.ts`)**
   - *Before:* Any two usable forecasts could satisfy `"dual_consensus"` even if duplicated (e.g., 2× Gemini), unknown, or missing required context fields.
   - *After:* Added exact required-provider validation (`REQUIRED_DUAL_PROVIDERS = ["gemini", "apple"]`), rejecting blank, unknown, duplicate, or (in `DUAL_PROVIDER_REQUIRED`) missing required provider identities (`providerIdentityValid = false`). Added required metadata validation (`snapshotId`, `symbol`, `timeframe`, `horizonMin`, `marketRegime`) and cross-provider consistency checks across all five fields.
5. **Downstream integrity & execution enforcement (`server/engine.ts`)**
   - Escalated `integrity.state` strictly upward (never downgrading) when `consensusResult.integrityImpact` is `"caution"`, `"restricted"`, or `"invalid"`, appending redacted consensus reasons.
   - Pushed all redacted consensus rejection reasons into `safetyReasons` (instead of only the first).
   - Strengthened `executeSignal()`: when `consensus_mode` is set and not `"CONSENSUS_DISABLED"`, entries require `consensus_authorized === true`; in `"DUAL_PROVIDER_REQUIRED"`, entries also require `consensus_status === "AGREEMENT"`. Protective exits (`killAll()`) remain unaffected during provider outages.
   - Persisted and emitted `max_prob_disagreement`, `max_ev_disagreement_r`, `ev_disagreement_long_r`, `ev_disagreement_short_r`, `provider_identity_valid`, `provider_identity_errors`, and `calibration_required_for_live` in Neural Core `AI_CONSENSUS` metadata, `decision_json`, SQLite `consensus_records` payloads (both success and failure rows), `getConsensusSummary()`, and `decisionView()`.

## 3. Backward Compatibility

- `tests/phase3Consensus.test.ts` remained **unmodified** and passes cleanly.
- Legacy single-provider callers omitting `operatingMode`, `expectedSnapshotId`, and `requireCalibrationForLive` retain backward-compatible defaults (`requireCalibrationForLive` defaults to `operatingMode === "DUAL_PROVIDER_REQUIRED"`, and `requireProviderMetadata` defaults to `Boolean(expectedSnapshotId)`).
- All `Engine.decide()` consensus evaluations explicitly pass `requireCalibrationForLive: this.s.consensus_require_calibration_for_live`, `requireProviderMetadata: true`, and `requiredProviders: ["gemini", "apple"]`.

## 4. Files Changed

- `server/config.ts` — Added `consensus_require_calibration_for_live` (`CTB_CONSENSUS_REQUIRE_CALIBRATION_FOR_LIVE`, default `true`) in env map, `Settings`, `publicView()`, and `strategyView()`.
- `server/consensus.ts` — Enforced hard EV/probability disagreement gates, missing-value rejection, live calibration policy, chronological `cutoffTs`, exact provider identity validation (including missing required providers in `DUAL_PROVIDER_REQUIRED`), metadata completeness checks, and `require_dual_consensus` `allowPaperOnly = false` preservation.
- `server/engine.ts` — Passed `cutoffTs`, calibration policy, required metadata/providers into `evaluateConsensus()`; escalated integrity state; pushed all redacted consensus rejection reasons; persisted/exposed threshold, identity, and calibration fields in Neural Core, SQLite, `decision_json`, `getConsensusSummary()`, and `decisionView()`; tightened `executeSignal()` consensus gate.
- `tests/dualAiConsensus.test.ts` — Updated uncalibrated-agreement unit assertions to explicitly test paper venue vs blocked live venue, and added 4 comprehensive Phase 2.1 test suites (EV/probability boundaries, calibration policy & `cutoffTs`, provider identity/metadata matrix, and full engine integration).
- `docs/reports/PHASE_2_1_CONSENSUS_SAFETY_REPORT.md` — This report.

## 5. Verification Results

Executed after final edits:

- `npm run typecheck` — **Passed** (exit 0, 0 TypeScript errors).
- `npm test` — **Passed** (exit 0, **215/215 passing**, 0 failed, 0 cancelled, 0 skipped, ~17.2s).
- `npm run build` — **Passed** (exit 0, clean Vite production build in 3.02s; pre-existing chunk size warning unchanged).

## 6. Test Execution Note & Limitations

- All new and existing automated tests in `tests/dualAiConsensus.test.ts` and `tests/phase3Consensus.test.ts` use **mocked provider forecasts and mocked exchange private clients**; they do **not** make live Gemini API calls, do **not** run native macOS Apple Intelligence (unavailable in this Linux container), and do **not** place real Binance orders.
- Live Binance Testnet/mainnet verification with real Gemini credentials and native macOS Apple Intelligence execution remains required before enabling live dual-AI trading.
