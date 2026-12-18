# Phase 2 — Forecast Integrity & Signal Authorization Report

**Status**: COMPLETE (9 / 9 tests pass across `phase2SignalIntegrity.test.ts` and `aiHarness.test.ts`)

## Repairs Implemented

### 2.1 Seven-Question Forecast Validation (`server/signalIntegrity.ts`)
- Added `validateSevenQuestionForecast(parsed, cfg)` checking all 7 canonical dimensions (`long_bracket`, `short_bracket`, `return_distribution`, `direction`, `big_move`, `mean_reversion`, `setup_quality`), using canonical `RETURN_BIN_IDS` (`huge_down`, `big_down`, `small_down`, `flat`, `small_up`, `big_up`, `huge_up`).
- Validates finiteness, `[0, 1]` probability bounds, `[0, 4]` setup quality bounds, and probability sum tolerance.

### 2.2 Pre-Decision Coherence Validation (`server/signalIntegrity.ts`)
- Added `evaluateForecastCoherence(input)` enforcing:
  - `mutual_target_first`
  - `dual_positive_raw_ev`
  - `big_move_below_stop_prob`
  - `direction_bracket_conflict`
  - `return_distribution_conflict`
  - `mirror_disagreement`
  - `excessive_provider_disagreement`
  - `contradictory_long_short` & `impossible_probability_combo`

### 2.3 Typed Integrity State Machine (`server/signalIntegrity.ts`, `server/config.ts`)
- Implemented `classifyIntegrityState` producing `VALID | CAUTION | RESTRICTED | INVALID`:
  - **VALID**: normal configured qualification.
  - **CAUTION**: applies `integrity_caution_ev_mult` (default `1.25x`) to `min_edge_r` and records warnings.
  - **RESTRICTED**: blocks live normal and live experimental entries; allows paper experiments only.
  - **INVALID**: hard rejection — blocks live and paper entries and cannot be overridden by exploration.

### 2.4 Corrected Decision Pipeline Ordering (`server/engine.ts`)
- Reordered `Engine.decide` strictly to:
  `Market Data → Quantitative Analysis → AI Forecast → Probability Validation → Forecast Coherence → Integrity State → Calibration → Net EV → Risk & Integrity Authorization → Position/Action Selection → Execution Authorization → Binance Execution`
- Persists `integrity_state`, `integrity_reasons`, `integrity_warnings`, `missing_dimensions`, `required_edge_r`, and `exploration_mode_class` in `decision_json`.

### 2.5 Exploration Safety (`server/signalIntegrity.ts`, `server/engine.ts`, `server/config.ts`)
- Implemented `authorizeExploration`:
  - Defaults to paper trading (`exploration_live_authorized: false`).
  - Blocks negative or zero net EV from authorizing live exploration.
  - Blocks `INVALID` (always) and `RESTRICTED` (on live venues).
  - Enforces separate `explore_risk_pct` budget capped at `normalRiskPct`.
  - Labels experimental trades explicitly (`paper_experimental` | `live_experimental`).

## Verification Results
- `tests/phase2SignalIntegrity.test.ts`: **3 / 3 passed**
- `tests/aiHarness.test.ts`: **6 / 6 passed**
- Note: initial test caught non-canonical return-distribution bin names in the new module; fixed immediately to use `RETURN_BIN_IDS` from `server/quant.ts`.
