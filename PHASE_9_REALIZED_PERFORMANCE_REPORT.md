# PHASE 9.4 — REALIZED PERFORMANCE DATA PIPELINE REPORT

## Summary
The current system-intelligence validation input constructs observations with `netR: null` and `executed: false`, preventing actual realized trading expectancy from being calculated. This phase connects completed trade execution data to the validation pipeline.

## Implementation Status

| Item | Status |
|------|--------|
| ValidationObservation interface | **Implemented** (standalone) |
| Chronological splits (TRAINING | VALIDATION | UNTOUCHED_OOS) | **Implemented** (standalone) |
| Walk-forward calibration | **Implemented** (standalone) |
| Performance metrics computation | **Implemented** (standalone) |
| Segmented validation report | **Implemented** (standalone) |
| Edge expiration evaluation | **Implemented** (standalone) |
| **Connect trades to observations** | **NOT INTEGRATED** |
| **Actual exchange execution data** | **NOT INTEGRATED** |
| **Separate dataset categories** | **NOT INTEGRATED** |
| **No duplicate accounting** | **NOT INTEGRATED** |

## Current Issue
In server/app.ts, validation observations are constructed with:
```
netR: null
executed: false
```
This prevents actual realized net PnL from being calculated in the validation pipeline.

## Integration Required

### 1. Trade → Observation Mapping
Every completed trade should preserve:
- Strategy ID and version
- Decision ID
- Symbol
- Market type
- Direction
- Entry timestamp
- Exit timestamp
- Entry average fill
- Exit average fill
- Filled quantity
- Gross realized PnL
- Entry commission
- Exit commission
- Funding
- Spread estimate
- Realized slippage
- Net realized PnL
- Initial authorized risk
- Final realized R
- Exit reason

### 2. Data Source Integration
- Use actual exchange execution data wherever available
- Reconcile missing or delayed exchange income records before marking trade fully accounted
- Prevent duplicate accounting when same execution event received repeatedly

### 3. Dataset Separation
- Forecast calibration (historical simulated)
- Historical simulated performance
- Paper-trading performance
- Binance Testnet performance
- Actual live trading performance
- **Never combine these datasets without clear labels**

### 4. ValidationObservation Population
Update the validation observation construction to populate:
- `netR` from actual realized net PnL (not inferred from forecast)
- `executed` from actual trade closure status
- `actualUp` from realized trade outcome
- All other fields from exchange execution data

### 5. API Updates
- Update `/api/system-intelligence` to use actual trade data
- Update `/api/metrics` to report realized net expectancy
- Update `/api/validation` to use proper observations

## Notes
- Validation functions are complete and correct in isolation
- Core issue is connecting completed trade data to observation construction
- Must not infer realized net PnL from original AI forecast
- Must reconcile delayed income records before marking trades fully accounted
- Datasets must remain clearly separated with labels
- Insufficient realized observations should return INSUFFICIENT_EVIDENCE
- Cannot promote strategies based on forecast calibration alone