# Phase 3 Calibration Report — Probability Calibration and Quantitative Intelligence

## Summary
- Separated training, calibration, and out-of-sample evaluation datasets with chronological walk-forward splits to prevent look-ahead bias.
- Tracked Brier score, log loss, expected calibration error, and independent LONG/SHORT reliability.
- Improved historical OHLC labeling and conservative candle event handling.
- Tests Executed: `tests/marketAndQuant.test.ts`.
- Results: All tests passed successfully.
