# PHASE 9.3 — STRATEGY HEALTH INTEGRATION REPORT

## Summary
Strategy registry module (server/strategyRegistry.ts) exists with full lifecycle management, health thresholds, and promotion gates, but is not yet connected to the real trading engine for continuous health evaluation during runtime.

## Implementation Status

| Item | Status |
|------|--------|
| Strategy lifecycle states (EXPERIMENTAL → ACTIVE → SUSPENDED) | **Implemented** (standalone) |
| Health thresholds (net expectancy, drawdown, Brier, ECE, slippage, fees, data quality, coverage, reconciliation) | **Implemented** (standalone) |
| Promotion gates with evidence requirements | **Implemented** (standalone) |
| Sticky suspension (no auto-reactivation) | **Implemented** (standalone) |
| Health event persistence | **Implemented** (standalone) |
| Active strategy identification per decision | **NOT INTEGRATED** |
| Decision/trade association with strategy ID+version | **NOT INTEGRATED** |
| Continuous health evaluation during runtime | **NOT INTEGRATED** |
| Block new entries when DEGRADED/SUSPENDED | **NOT INTEGRATED** |
| Preserve protective exits during suspension | **NOT INTEGRATED** |
| Operator notification on suspension | **NOT INTEGRATED** |

## Changes Made
- None yet - strategy registry requires engine runtime integration

## Integration Required

### 1. Strategy Identification
- Each trading decision must identify the active strategy (by ID and version)
- Associate every decision and trade with the strategy ID and version
- Store in DecisionRecord and TradeRecord

### 2. Health Evaluation Loop
- Evaluate strategy health at a safe interval (e.g., every N minutes or after each trade cycle)
- Compute health snapshot from:
  - Net expectancy R (from realized trades)
  - Drawdown percentage
  - Brier score (from forecast calibration)
  - ECE (expected calibration error)
  - Slippage deviation (bp)
  - Fee deviation (bp)
  - Data quality score (0-1)
  - Coverage percentage
  - Reconciliation failure count
- Persist health evaluation results

### 3. Entry Blocking
- When health status is DEGRADED or SUSPENDED:
  - Block new entries (do not open new positions)
  - Preserve protective exits (allow SL/TP management)
  - Record the suspension reason
  - Emit event for operator notification
  - Persist lifecycle state

### 4. Restart Safety
- Process restart must NOT reactivate a suspended strategy
- On restart, load strategy state from persistence
- If state is SUSPENDED or DEGRADED, maintain that state
- Require explicit operator approval and valid promotion evidence before reactivation

### 5. Promotion Gates
- EXPERIMENTAL → PAPER_VALIDATED: requires paper validation evidence
- PAPER_VALIDATED → TESTNET_VALIDATED: requires real Binance Testnet verification
- TESTNET_VALIDATED → APPROVED: requires explicit operator approval
- APPROVED → ACTIVE: allowed after approval
- ACTIVE → DEGRADED: on health degradation
- DEGRADED → SUSPENDED: on continued degradation
- SUSPENDED → APPROVED: must pass through APPROVED review before ACTIVE
- No automatic EXPERIMENTAL → ACTIVE promotion path

## Notes
- Strategy registry logic is complete and correct in isolation
- Integration requires connecting to engine's decision loop and trade lifecycle
- Health thresholds are already defined in DEFAULT_HEALTH_THRESHOLDS
- Suspension must be sticky across restarts (never auto-reactivate)
- Protective exits must always remain active even when suspended