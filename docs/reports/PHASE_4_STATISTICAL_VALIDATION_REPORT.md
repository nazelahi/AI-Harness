# Phase 4 — Statistical Validation & Out-of-Sample Performance Report

**Status**: COMPLETE (all Phase 4 statistical validation, purge/embargo, walk-forward, and edge-expiration tests pass)

## Implemented (`server/validation.ts`)

### 4.1 Chronological Dataset Isolation
- `buildChronologicalSplits(observations, opts)` enforces strict chronological `TRAINING | VALIDATION | UNTOUCHED_OOS` splits.
- Purges any observation whose label horizon `endTs` crosses into the next split boundary and enforces an explicit `embargoSec` gap.
- Produces a deterministic SHA-256 `datasetHash`, split timestamps, purge counts, and `overlapDetected` verification flag.

### 4.2 Strictly Historical Walk-Forward Calibration
- `walkForwardCalibrate(observations, folds, minTrainRows)` fits blending weights per fold using **only** past observations with `endTs < evalStartTs`, eliminating future-label leakage.

### 4.3 Metrics, LONG/SHORT Segmentation & Multiple-Testing Controls
- `computePerformanceMetrics` computes expectancy, profit factor, win rate, avg win/loss, max drawdown, Sharpe ratio, Sortino ratio (with explicit annualization & zero risk-free rate documented), Brier score, ECE, log loss, and block-bootstrap 90% confidence intervals for dependent observations.
- Explicitly returns `status: "INSUFFICIENT_EVIDENCE"` when sample size is below `minSamples` (no fabricated profitability claims).
- `applyMultipleTestingControls` calculates Bonferroni-adjusted alpha and approximate Deflated Sharpe Ratio with selection-bias warnings.
- `buildSegmentedValidationReport` outputs `PORTFOLIO_OOS`, `LONG_OOS`, and `SHORT_OOS` separately.

### 4.4 Edge-Expiration Controller
- `evaluateEdgeExpiration(oosRows, opts)` detects degraded/expired OOS expectancy, drawdown, Brier, or ECE and returns `suspendNewEntries: true` while always maintaining `preserveProtectiveExits: true`.

## Profitability Statement
No live or historical profitability is claimed. Current runtime has no live Binance history or Gemini forecast archive attached; live evaluation reports `INSUFFICIENT_EVIDENCE` until genuine independent observations accumulate.

## Verification Results
- `tests/phase4Validation.test.ts`: **4 / 4 passed**
