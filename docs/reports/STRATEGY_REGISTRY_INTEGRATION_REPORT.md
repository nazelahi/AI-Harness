# Phase 1 — Strategy Registry Runtime Integration Report

## 1. Executive Summary
The existing `StrategyRegistry` (`server/strategyRegistry.ts`) is now integrated directly into the live decision, execution-gating, persistence, telemetry, API, and Monitor UI pipeline. Before a trade decision can open a new position, the engine deterministically evaluates all registered strategies against real market features and the current regime, records full candidate evidence and rejection reasons, fails closed on selection failure or missing strategy eligibility, preserves existing protective exits regardless of lifecycle suspension, and attributes opened/closed trades back to their originating strategy without fabricating missing metrics.

---

## 2. Initial Audit Findings
Prior to editing code, the repository already contained:
- `server/strategyRegistry.ts` with `StrategyRecord`, `StrategyLifecycleState` (8 states), `StrategyHealthSnapshot`, `StrategyHealthThresholds`, `PromotionEvidence`, `canPromoteStrategy()`, `evaluateStrategyHealth()`, and SQLite-backed `StrategyRegistry` (`upsert`, `get`, `list`, `promote`, `evaluateAndPersistHealth`).
- `server/adaptiveStrategy.ts` seeding 4 strategy records (`trend-momentum-v1` ACTIVE, plus defensive/reversion/breakout seeds) and wrapping `StrategyRegistry`.
- `server/regime.ts` providing `detectMarketRegime()` with real trend/volatility/efficiency/compression/micro-stress metrics.
- `server/engine.ts` (`class Engine`), `server/neuralCore.ts`, `server/app.ts` (global `app.use("/api", requireAuth)` and `controlLimiter`), `src/components/NeuralCore.tsx`, and `src/components/Monitor.tsx`.

Key gaps identified during audit:
1. Live decision pipeline did not run a deterministic multi-strategy eligibility/ranking layer before trade authorization.
2. `server/adaptiveStrategy.ts` memory-fallback `promoteStrategy()` could bypass `canPromoteStrategy()` checks.
3. Strategy health evaluations used placeholder nominal defaults instead of `null` for unmeasured metrics (`drawdownPct`, `dataQualityScore`, `coveragePct`, `reconciliationFailures`) and could misattribute unattributed trades to `"trend-momentum-v1"`.
4. `order-flow-imbalance-v1` did not exist as a registered strategy record or executable definition.
5. `decision_json`, `TradeRecord`, Neural Core, Monitor UI, and `/api/strategies` lacked full candidate-level selection context, lifecycle gating evidence, and separate health/performance endpoints.

---

## 3. Files Created & Modified

### Created
- `server/strategyDefinitions.ts` — Executable `StrategyDefinition` interface, feature-path resolver, and 5 feature-based strategy evaluators (`TREND_MOMENTUM_STRATEGY`, `MEAN_REVERSION_STRATEGY`, `VOL_BREAKOUT_STRATEGY`, `ORDER_FLOW_STRATEGY`, `DEFENSIVE_GUARD_STRATEGY`).
- `server/strategySelector.ts` — Deterministic `StrategySelector`, `classifyStrategyRegime()`, documented `RANKING_WEIGHTS`, strict eligibility filtering, tie-breaking, and structured `StrategySelectionResult`.
- `tests/strategyRegistryIntegration.test.ts` — Unit and `Engine` integration tests for selection, eligibility, regime classification, health/suspension persistence, live-venue fail-closed execution gating, attribution, and protective-exit continuity.
- `docs/reports/STRATEGY_REGISTRY_INTEGRATION_REPORT.md` — This report.

### Modified
- `server/strategyRegistry.ts` — Preserved all existing exports, lifecycle states, promotion rules, and sticky suspension; widened unmeasured health metrics (`drawdownPct`, `dataQualityScore`, `coveragePct`, `reconciliationFailures`) to `number | null` and tracked `unknownMetrics: string[]`.
- `server/adaptiveStrategy.ts` — Seeded `order-flow-imbalance-v1` strictly as `EXPERIMENTAL`; enforced `canPromoteStrategy()` in memory fallback; switched `evaluateStrategies()` to strict originating-strategy attribution with `null` for unmeasured metrics.
- `server/config.ts` — Added `strategy_selection_enabled` (`CTB_STRATEGY_SELECTION_ENABLED`, default `true`) and `allow_degraded_strategy_entries` (`CTB_ALLOW_DEGRADED_STRATEGY_ENTRIES`, default `false`).
- `server/engine.ts` — Wired `StrategySelector.select()`, `STRATEGY_SELECTION` Neural Core event, `decision_json` / `decisionView()` persistence, fail-closed `executeSignal()` gating, originating-strategy `TradeRecord` attribution, and read-only snapshot helpers.
- `server/neuralCore.ts` — Added `"STRATEGY_SELECTION"` stage.
- `server/app.ts` — Extended `GET /api/strategies`, updated `POST /api/strategies/:id/promote` to enforce `canPromoteStrategy()` evidence fields for all 8 lifecycle states, and added read-only strategy inspection endpoints.
- `src/lib/neuralCore.ts` & `src/components/NeuralCore.tsx` — Added `"STRATEGY_SELECTION"` node between `QUANT_ANALYSIS` and `RISK_AUTHORIZATION` plus explanation fields.
- `src/components/Monitor.tsx` — Added compact Strategy + Registry Fit display and collapsible `strategy_candidates` table without manual activation bypass controls.
- `tests/persistenceAndReconcile.test.ts` — Updated one live-venue synthetic fixture (`mkDec`, line 681) to supply valid selected strategy context (`strategy_id: "trend-momentum-v1"`, `strategy_selection_status: "SELECTED"`, `strategy_risk_scale: 1`) so the production live-venue fail-closed gate stays strict without weakening any test assertion.

---

## 4. Strategy Families Implemented vs. Not Implemented

| Strategy ID | Family | Status | Real Features Required |
|---|---|---|---|
| `trend-momentum-v1` | `TREND_FOLLOWING` | Implemented (`ACTIVE` seed preserved) | `decision_tf.ema20_dist_pct`, `adx14`, `di_plus_minus_di`, `return_last_12_bars_pct` (+ optional higher-TF EMA20 & Kaufman ER) |
| `mean-reversion-v1` | `MEAN_REVERSION` | Implemented | `decision_tf.bollinger_position_0_to_1`, `rsi14`, `ema20_dist_pct`, `adx14`; explicitly blocked in `STRONG_UPTREND`, `STRONG_DOWNTREND`, `BREAKOUT` |
| `vol-breakout-v1` | `BREAKOUT` | Implemented | `decision_tf.volume_vs_20bar_avg`, `return_last_12_bars_pct`, `regime.compression_ratio`, `market_state.range_position_24h_0_to_1` |
| `order-flow-imbalance-v1` | `ORDER_FLOW` | Implemented (`EXPERIMENTAL` seed) | `order_flow.last_15m.imbalance`, `cvd_usd`, `order_book.imbalance_top5`, `spread_bp`, `depth_10bp_usd`, `derivatives.open_interest_change_1h_pct`, `funding_rate_bp`, plus `order_book.available !== false` and `derivs_fresh !== false` |
| `defensive-carry-v1` | `DEFENSIVE` | Implemented | `regime.micro_stress_score`, `regime.vol_percentile`; applies only in `HIGH_VOLATILITY` |

Notes:
- No strategy fabricates `expectedValueR` or `confidence`; those are strict pass-throughs from the forecast/EV model when present, otherwise `null`.
- Statistical arbitrage, cross-exchange arbitrage, and multi-leg options/basis strategies are **not implemented** because required feeds/execution primitives are absent in this repository.

---

## 5. Regime Classification, Eligibility, and Ranking

### Regime Mapping (`classifyStrategyRegime()` in `server/strategySelector.ts`)
Wraps existing `detectMarketRegime()` output into canonical categories: `STRONG_UPTREND`, `WEAK_UPTREND`, `STRONG_DOWNTREND`, `WEAK_DOWNTREND`, `RANGE_BOUND`, `HIGH_VOLATILITY`, `LOW_VOLATILITY`, `BREAKOUT`, and `UNKNOWN`.
- Returns `UNKNOWN` whenever historical sample bars `< minBars` (default `25`) or input is missing/ambiguous.
- Avoids duplicating indicator math or introducing lookahead bias.

### Strict Eligibility Gates (before ranking)
Every candidate must pass:
1. Executable `StrategyDefinition` registered for `strategy_id`.
2. Lifecycle state permits the requested execution mode (`live`: `ACTIVE` only; `DEGRADED` only when `allow_degraded_strategy_entries` is explicitly enabled; `SUSPENDED` and `RETIRED` never allowed; `EXPERIMENTAL` never allowed for automated entries).
3. Valid config integrity (both `risk_profile.risk_scale` and `config_json.risk_scale` independently checked when present, plus `min_edge_r`).
4. Symbol support, market type support, and timeframe support.
5. Feed freshness (`ticker_age_s` and `book_age_s` within `maxDataAgeS`).
6. Validation evidence presence when required.
7. Required features present and non-null/finite, regime supported (never `UNKNOWN`), and strategy setup suitability passes.
8. No active operational block (`operationalBlockReason` returns `BLOCKED`).

### Documented Ranking Weights (`RANKING_WEIGHTS`)
Applied only to eligible candidates; weights can never override an eligibility failure:
- `regimeFit`: `0.30`
- `setupQuality`: `0.25`
- `validatedExpectancy`: `0.20` (neutral `0.5` when `total_trades < 20` or unmeasured)
- `forecastEv`: `0.15` (pass-through from forecast EV model; neutral `0.5` when absent)
- `sampleReliability`: `0.05`
- `validationRecency`: `0.05`

Deterministic tie-breaking: eligible first, higher `score`, higher `sampleSize`, then lexicographical `strategyId` ASC.
If no candidate qualifies -> `NO_ELIGIBLE_STRATEGY`. If top score `< minSelectionScore` -> `NO_COMPETITIVE_EDGE`.

---

## 6. Live Engine Integration Points

Exact verified locations:
- **Strategy selection call:** `server/engine.ts:3185` (`this.strategySelector.select(...)`), wrapped in fail-closed error handling; emits `STRATEGY_SELECTION` Neural Core event at `server/engine.ts:3234`.
- **Decision persistence:** `server/engine.ts:3451` stores `strategy_id`, `strategy_version`, `strategy_name`, `strategy_family`, `strategy_config_version`, `strategy_selection_status`, `strategy_regime`, `strategy_score`, `strategy_expected_value_r`, `strategy_risk_scale`, `strategy_selection_reason`, `strategy_reasons`, `strategy_candidates`, `strategy_evaluated_at` in `decision_json`; exposed via `decisionView()` at `server/engine.ts:6296`.
- **Execution gate:** `server/engine.ts:4419–4460`:
  - Blocks whenever `strategy_selection_status` is present and `!== "SELECTED"`.
  - Blocks whenever `(isLiveVenue || hasExplicitStrategyField) && !assignedStrategyId`.
  - On live venue (`this.s.venue === "binance"`), requires `strategy_selection_status === "SELECTED"` and an `ACTIVE` registered strategy (unless `allow_degraded_strategy_entries` explicitly permits `DEGRADED`).
  - Protective exits and `killAll()` bypass entry gating and continue to operate even when a strategy becomes `SUSPENDED`.
- **Health evaluation refreshes:** `server/engine.ts:1625`, `4122`, `5581`, `5750`, `6075`, backed by `refreshStrategyEvaluations()` (`server/engine.ts:7492`).
- **Snapshot accessors:** `getStrategySelectionSnapshots()` (`server/engine.ts:7496`), `getStrategyHealthSnapshots()` (`server/engine.ts:7504`), `getStrategyPerformanceSnapshots()` (`server/engine.ts:7518`).

---

## 7. API, Neural Core, and UI Changes
- **Auth & protection:** Existing global `requireAuth`, `controlLimiter`, and security audit logging remain intact on strategy mutation endpoints.
- **API (`server/app.ts`):**
  - `GET /api/strategies` — extended with `strategy_selection_enabled` and `selection_by_symbol`.
  - `GET /api/strategies/:id` — read-only record, evaluation, and attributed performance summary.
  - `GET /api/strategy-selection` — live selector snapshots (`engine.getStrategySelectionSnapshots()`).
  - `GET /api/strategy-health` — live health snapshots (`engine.getStrategyHealthSnapshots()`).
  - `GET /api/strategy-performance` — attributed closed-trade performance (`engine.getStrategyPerformanceSnapshots()`).
  - `POST /api/strategies/:id/promote` — accepts all 8 lifecycle states and forwards `paper_validated`/`paperValidated`, `testnet_validated`/`testnetValidated`, and `operator_approved`/`operatorApproved` into `canPromoteStrategy()`.
- **Neural Core (`server/neuralCore.ts`, `src/lib/neuralCore.ts`, `src/components/NeuralCore.tsx`):** Added `STRATEGY_SELECTION` stage between `QUANT_ANALYSIS` and `RISK_AUTHORIZATION` with selection status, regime, score, EV, reasons, and candidate list.
- **Monitor UI (`src/components/Monitor.tsx`):** Displays selected strategy name/version/status/family/regime/risk scale, eligible/total count, and a collapsible candidate table. No activation bypass controls exist in the UI.

---

## 8. Bug Fixes Discovered During Verification
1. **`server/strategyDefinitions.ts` (`TS2322`):** Five `evaluate()` early returns with untyped `{}` caused union literal inference errors under `tsc --noEmit`. Fixed by explicitly annotating `evaluate(input): StrategyEvaluationResult` and typing `const evidence: Record<string, number | string | boolean | null> = {}`.
2. **`server/strategySelector.ts` (`isConfigValid`):** Previously checked `rec.risk_profile?.risk_scale ?? rec.config_json?.risk_scale`, allowing a valid `risk_profile.risk_scale` to mask an invalid `config_json.risk_scale` (e.g., `-5`). Now validates both fields independently when present.
3. **`tests/persistenceAndReconcile.test.ts` (live-venue fixture):** Line 605 uses `s.venue = "binance"` with a synthetic `mkDec` decision omitting strategy fields, which was correctly blocked by the new live-venue fail-closed gate (leaving `firstOrderStarted` unresolved and cancelling subsequent tests). Fixed the fixture in `mkDec` to pass valid selected strategy context while keeping the live-venue production gate strict.

---

## 9. Verification Results (Exact)
- **Unit & Integration Test Suite (`npm test`):**
  - `tests 205, pass 205, fail 0, cancelled 0, skipped 0, todo 0`
  - Duration: `14847.52ms`
  - Includes all 7 tests in `tests/strategyRegistryIntegration.test.ts` (selection determinism, mean reversion/breakout/order-flow eligibility, missing/stale feeds, `UNKNOWN` regime, symbol/market/timeframe/config/lifecycle/tie-breaking, health min-samples/null unknown metrics/sticky suspension across DB restart, `Engine` snapshot APIs & disabled fallback, and `Engine.executeSignal` live fail-closed gating + attribution + protective exit via `killAll` after suspension).
- **TypeScript Check (`tsc --noEmit` / `lint_applet`):** Passed with **0 errors**.
- **Production Build (`compile_applet` / Vite build):** **Succeeded**.

### Verification Level Breakdown
| Verification Level | Status | Notes |
|---|---|---|
| Unit-tested | **Verified** | Strategy definitions, `classifyStrategyRegime()`, `StrategySelector`, `evaluateStrategyHealth()`, `canPromoteStrategy()`, config validation. |
| Integration-tested | **Verified** | SQLite persistence/restart recovery, `AdaptiveStrategyManager`, `Engine.executeSignal` live gating, attribution, and `killAll` exit continuity with mocked exchange client. |
| Replay-tested | **Not run** | No historical bar-by-bar replay run executed in this phase. |
| Paper-tested | **Not run** | No extended live-feed paper trading session executed in this phase. |
| Binance Testnet-verified | **Not run** | No real Testnet API calls or orders placed. |
| Live-execution-verified | **Not run** | No real Binance orders placed; trading mode and API keys untouched. |

---

## 10. Remaining Limitations
- `order-flow-imbalance-v1` remains `EXPERIMENTAL` and cannot enter live trading until validated on paper and Testnet with explicit operator promotion.
- Historical closed-trade performance attribution depends on `strategy_id` stored at entry; pre-integration legacy trades without `strategy_id` remain explicitly counted as unattributed rather than guessed.
- Real-world profitability, slippage calibration, and fill dynamics require separate historical replay, paper, and Binance Testnet validation before live activation.
- Feature-level `strategy_selection_enabled=false` fallback preserves legacy `AdaptiveStrategyManager.selectForContext()` behavior for rollback safety.
