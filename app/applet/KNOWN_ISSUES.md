# Known Issues & Audit Findings — Neural AI Trading Engine

1. **Maker-to-Market Fallback Safety**: Potential edge cases where stale BBO could cause unintended marketable limit orders or silent fallback if not strictly constrained.
2. **Probability Calibration Integrity**: Ensuring calibration datasets remain strictly chronological without look-ahead bias across overlapping windows.
3. **Multi-Provider Disagreement Handling**: Ensuring robust fallback and zero trade authorization when primary AI models disagree or experience latency timeouts.
4. **Intrabar TP/SL Ambiguity**: Handling simultaneous touch of take-profit and stop-loss within the same candlestick candle.
