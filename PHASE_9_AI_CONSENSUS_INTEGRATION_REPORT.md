# PHASE 9.1 — AI CONSENSUS INTEGRATION REPORT

## Summary
Integrated server/consensus.ts into the actual forecasting pipeline, enabling Gemini and Apple Intelligence to run independently on identical market snapshots with proper consensus evaluation and fallback policy enforcement.

## Implementation Status

| Item | Status |
|------|--------|
| Gemini + Apple independent execution on frozen snapshot | **Implemented** |
| Same immutable market snapshot for both providers | **Runtime-integrated** |
| Independent cloned provider inputs | **Runtime-integrated** |
| Preserve provider-specific forecast outputs | **Implemented** |
| Independent forecast validation | **Implemented** |
| Probability disagreement evaluation | **Implemented** |
| Directional disagreement evaluation | **Implemented** |
| Expected-value disagreement evaluation | **Implemented** |
| Reliability weighting (evidence-dependent) | **Implemented** |
| Fallback policy enforcement | **Implemented** |
| Consensus result connected to Engine decision pipeline | **Runtime-integrated** |
| Detailed metrics recording | **Implemented** |

## Changes Made

### server/engine.ts
1. **Modified `decide` function** (after line 2679):
   - Freezes market snapshot via `JSON.stringify(state)` for identical provider inputs
   - Runs Apple Intelligence independently on cloned snapshot when available
   - Validates each forecast independently via `validateSevenQuestionForecast`
   - Evaluates consensus using `evaluateConsensus` from consensus.ts
   - Records consensus metrics via new `recordConsensusMetrics` method
   - Applies consensus authorization to gating trade execution
   - Stores consensus data in `consensusData` for decision_json

2. **Added `parseAppleForecastText` method** (line 703):
   - Parses Apple Intelligence generated text into seven-question forecast format
   - Extracts direction pUp, long_bracket probs, short_bracket probs
   - Provides fallback equal-probability assignments when parsing fails

3. **Added `convertAppleToParsedAnswer` method** (line 788):
   - Converts parsed Apple forecast to ParsedAnswer format compatible with consensus module

4. **Added `recordConsensusMetrics` method** (line 822):
   - Records consensus results as events for dashboard/observability
   - Stores history in `consensusHistory` array
   - Emits `consensus` event with full metrics

5. **Updated `decision_json`** to include consensus fields:
   - consensus_mode, consensus_direction, consensus_probability_disagreement
   - consensus_ev_disagreement_r, consensus_direction_agreement
   - consensus_fallback_policy, consensus_authorized, consensus_allow_paper_only
   - consensus_integrity_impact, consensus_reasons, consensus_providers_evaluated
   - consensus_usable_providers, consensus_unavailable_or_failed, consensus_weights_used

## Policies Enforced
- `require_dual_consensus`: Blocks trade when only one provider has valid forecast
- `paper_only_single_authorizes`: Paper-only mode when live venue not authorized
- `allow_single_provider`: Allows single-provider fallback when configured

## Metrics Recorded
- Provider status (ok, timeout, error, unavailable)
- Requested provider vs Actual provider
- Provider response latency (ms)
- Forecast validity (validation ok, coherence check)
- Provider reliability (sample size, weight)
- Consensus direction (long/short/flat)
- Consensus disagreement (probability, EV)
- Fallback reason and policy applied
- Final authorization decision

## Integration Points
- Engine `decide()` function now produces consensus-aware decisions
- API endpoint `/api/decisions` exposes consensus data in decision records
- WebSocket `/ws` can emit `consensus` events for real-time observability
- Dashboard `/api/system-intelligence` can display consensus status

## Notes
- Apple Intelligence is only available on macOS; gracefully unavailable on other platforms
- When Apple Intelligence is unavailable or fails, consensus falls back to single-provider (Gemini only)
- Provider fallback is NOT treated as dual consensus - `require_dual_consensus` policy properly blocks single-provider falls back
- Existing Binance Futures execution logic is preserved; consensus gates authorization but does not replace execution flow