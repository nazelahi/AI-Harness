# IMPLEMENTATION CHANGELOG — MASTER REPAIR

Chronological record of source, database, test, UI, and report changes implemented during the Master Repair pass across Phases 0–8.

## Baseline
- Pre-repair baseline test suite (`npm test`): **170 / 170 passed**
- Post-repair test suite (`npm test`): **190 / 190 passed** across 21 test files
- Build (`npm run build` / `compile_applet`): **Succeeded**
- Typecheck (`tsc --noEmit` / `lint_applet`): **Exit 0, no errors**

## Phase 0 — Repository Audit
- Added `REPOSITORY_AUDIT.md` documenting existing architecture, working modules, verified defects, dependency graph, baseline test results, and regression risks.

## Phase 1 — Execution Accuracy, Cost Modeling & Post-Fill Risk
- **`server/config.ts`**: Added auditable execution/cost defaults (`maker_allow_market_fallback: false`, `maker_max_book_age_s: 15`, `target_exit_mode: "market"`, `target_slip_bp`, `spread_crossing_bp`, `futures_funding_rate_bp`, `market_type`, `spot_maker_fee_bp`, `spot_taker_fee_bp`, `risk_budget_tolerance_pct: 5.0`) and exposed non-secret values via `publicView()`.
- **`server/quant.ts`**: Replaced `computeCosts(s, opts?)` with an auditable cost model reflecting actual `TakeProfitMarket` exit fee/slippage/half-spread semantics, optional `limit_maker` exit, Spot vs. Futures fees, signed Futures funding cost, and itemized breakdown with zero double counting; added `computeSpreadCrossingBp`.
- **`server/db.ts`**: Added additive SQLite migration **v2** creating `risk_incidents` and `execution_audit` tables plus parameterized helpers (`recordRiskIncidentDb`, `readRiskIncidentsDb`, `recordExecutionAuditDb`).
- **`server/app.ts`**: Updated `GET /api/strategy` to reuse `computeCosts()` instead of duplicating the stale maker-TP formula.
- **`server/engine.ts`**: Added `validateMakerBbo`, `getVenueBboWithAge`, `riskIncidents`, `recordRiskIncident`, and `authorizePostFillRisk`. Extended `TradeRecord` with `requested_execution_mode`, `actual_execution_mode`, `fallback_occurred`, `fallback_reason`, `bbo_age_s`, `bbo_spread_bp`, `authorized_risk_usd` (anchored to `finalEntryAnchor`), `authorized_notional`, and `risk_breach`. Enforced strict maker execution (rejecting stale/missing/crossed/wide BBO unless `maker_allow_market_fallback` is explicitly enabled), recorded `execution_audit` entries, and updated `attemptMakerFallbackTaker` to populate fallback audit fields while preserving `entry_mode: "taker_fallback"`.
- **`tests/marketAndQuant.test.ts`**: Updated `target_bp` expectation from stale `9` to repaired `14` (`TakeProfitMarket`) and verified explicit `limit_maker` returns `9`.
- **`tests/phase1Execution.test.ts`**: Added execution/cost/maker/post-fill risk tests.
- Added `PHASE_1_EXECUTION_REPAIR_REPORT.md`.

## Phase 2 — Forecast Integrity & Decision Pipeline Ordering
- **`server/signalIntegrity.ts`**: Added pure validation module implementing `validateSevenQuestionForecast` (using canonical `RETURN_BIN_IDS`), `evaluateForecastCoherence` (`mutual_target_first`, `dual_positive_raw_ev`, `big_move_below_stop_prob`, `direction_bracket_conflict`, `return_distribution_conflict`, `mirror_disagreement`, `excessive_provider_disagreement`, `contradictory_long_short`, `impossible_probability_combo`), `classifyIntegrityState` (`VALID | CAUTION | RESTRICTED | INVALID`), and `authorizeExploration` (paper default, blocks non-positive EV on live, blocks `INVALID` always and `RESTRICTED` on live, separate `explore_risk_pct` budget).
- **`server/config.ts`**: Added `exploration_live_authorized: false`, `require_all_seven_questions: false`, `integrity_caution_ev_mult: 1.25`, `integrity_caution_threshold: 0.85`, `integrity_restricted_threshold: 0.65`, and `integrity_invalid_threshold: 0.45`.
- **`server/engine.ts`**: Reordered `Engine.decide` to strictly execute Market Data → Quant Analysis → AI Forecast → Probability Validation → Forecast Coherence → Integrity State → Calibration → Net EV → Risk & Integrity Authorization → Position/Action Selection → Execution Authorization → Binance Execution. Persisted `integrity_state`, `integrity_reasons`, `integrity_warnings`, `missing_dimensions`, `required_edge_r`, and `exploration_mode_class` in `decision_json`.
- **`tests/phase2SignalIntegrity.test.ts`**: Added signal integrity and pipeline ordering tests (with typed `ParsedAnswer.type` discriminators).
- Added `PHASE_2_SIGNAL_INTEGRITY_REPORT.md`.

## Phase 3 — Independent Gemini & Apple Intelligence Consensus
- **`server/consensus.ts`**: Added consensus engine implementing `runIndependentConsensusForecast` (parallel `Promise.allSettled` on isolated JSON-cloned snapshots with per-provider timeout), `computeProviderReliability` (coverage, direction accuracy, Brier, ECE, LONG/SHORT win rates, bounded inverse-Brier weight, `insufficient_evidence` until `sampleSize >= minSampleSize`), and `evaluateConsensus` (direction agreement, probability/EV disagreement, coherence comparison, explicit fallback policy). Added `type: "choice" | "noul" | "score"` discriminators on blended `ParsedAnswer` records.
- **`tests/phase3Consensus.test.ts`**: Added multi-provider consensus and reliability tests (with typed `ParsedAnswer.type` discriminators).
- Added `PHASE_3_AI_CONSENSUS_REPORT.md`.

## Phase 4 — Statistical Validation & Out-of-Sample Controls
- **`server/validation.ts`**: Added statistical validation module implementing `buildChronologicalSplits` (`TRAINING | VALIDATION | UNTOUCHED_OOS` with label-horizon purge, embargo gap, SHA-256 `datasetHash`, and `overlapDetected`), `walkForwardCalibrate` (past-only window `endTs < evalStartTs`), `computePerformanceMetrics` (expectancy, profit factor, win rate, avg win/loss, max drawdown, Sharpe, Sortino, Brier, ECE, logLoss, block-bootstrap 90% CI, `INSUFFICIENT_EVIDENCE` gating), `applyMultipleTestingControls` (Bonferroni alpha, approximate Deflated Sharpe, selection-bias warning), `evaluateEdgeExpiration`, and `buildSegmentedValidationReport` (`PORTFOLIO_OOS`, `LONG_OOS`, `SHORT_OOS`).
- **`tests/phase4Validation.test.ts`**: Added chronological split, purging, walk-forward, bootstrap, and edge-expiration tests.
- Added `PHASE_4_STATISTICAL_VALIDATION_REPORT.md`.

## Phase 5 — Unified Position Intelligence
- **`server/positionIntelligence.ts`**: Added typed position lifecycle and action layer (`UnifiedAction`: `BUY | SELL | HOLD | REDUCE | EXIT | REVERSE | FLAT`; `MarketExecutionMode`: `spot | futures_one_way | futures_hedge`; `PositionLifecycleState`: `FLAT | OPENING | OPEN | PARTIALLY_CLOSED | REDUCING | CLOSING | RECONCILING | ERROR`), transition guards (`canTransitionPositionState`, `transitionPositionState`), `legacyActionToUnifiedAction`, `resolvePositionIntent`, and 6-step `executeSafeReverse`.
- **`tests/phase5PositionIntelligence.test.ts`**: Added lifecycle transition, intent resolution, and safe-reverse tests.
- Added `PHASE_5_POSITION_INTELLIGENCE_REPORT.md`.

## Phase 6 — Strategy Registry & Health Monitoring
- **`server/db.ts`**: Added additive SQLite migration **v3** creating `strategy_registry` and `strategy_health_events` tables (`PRAGMA user_version = 3`).
- **`server/strategyRegistry.ts`**: Added `StrategyLifecycleState` (`EXPERIMENTAL | PAPER_VALIDATED | TESTNET_VALIDATED | APPROVED | ACTIVE | DEGRADED | SUSPENDED | RETIRED`), `canPromoteStrategy`, `evaluateStrategyHealth`, and SQLite-backed `StrategyRegistry` persisting `SUSPENDED`/`DEGRADED` across restarts without auto-reactivation.
- **`server/app.ts`**: Added authenticated read-only endpoints `GET /api/risk-incidents`, `GET /api/strategies`, and `GET /api/system-intelligence`.
- **`server/engine.ts`**: Aligned diagnostic/halt category strings with valid union member `"halt"` in `recordDiagnostic` and `haltTrading`.
- **`tests/phase6StrategyHealth.test.ts`**: Added promotion gate, degradation, suspension, and restart persistence tests.
- **`tests/persistencePhase5.test.ts`**: Updated `PRAGMA user_version` assertions from `1` to `3` and asserted presence of `risk_incidents`, `execution_audit`, `strategy_registry`, and `strategy_health_events`.
- Added `PHASE_6_STRATEGY_HEALTH_REPORT.md`.

## Phase 7 — Failure Injection & Testnet Verification Scope
- **`tests/phase7FailureInjection.test.ts`**: Added mocked failure-injection tests covering Testnet/Live endpoint isolation, strict maker rejection on stale/missing BBO, explicit fallback audit metadata, uncertain timeout halt without blind retry (using `BinanceError(504, "timeout", { retryable: true, uncertain: true })`), and duplicate WS frame deduplication.
- Added `PHASE_7_TESTNET_VERIFICATION_REPORT.md` documenting that live Binance Testnet calls were **NOT EXECUTED** (no Testnet credentials present) and Spot private execution client is **NOT IMPLEMENTED**.

## Phase 8 — Dashboard Integration & Final Verification
- **`src/components/Validation.tsx`**: Added real-data 4-column `Signal, Execution, Statistical & Strategy Health Intelligence` panel backed by `GET /api/system-intelligence` (no fabricated metrics).
- Added this `IMPLEMENTATION_CHANGELOG.md` and updated `FINAL_VERIFICATION_REPORT.md`.
