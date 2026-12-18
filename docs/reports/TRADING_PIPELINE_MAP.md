# Trading Pipeline Map — Neural AI Trading Engine

## End-to-End Execution Flow
1. **Market Data Ingestion**: Fetch BBO (Best Bid/Offer), order book depth, and historical candles via `binancePublic.ts`.
2. **AI Forecasting**: Send market context to Gemini / Apple Intelligence models via `modelClient.ts` and `appleIntelligence.ts`.
3. **Signal Generation & Calibration**: Process the 7 forecasting questions in `quant.ts`, calibrate probabilities, and compute net expected value (EV) factoring in exchange fees and slippage.
4. **Risk Authorization**: Validate account balance, risk budget, position limits, and market regime in `engine.ts` / risk gates.
5. **Execution**: Submit entry orders (Maker or Market with strict fallback rules) via `binancePrivate.ts`.
6. **Protective Orders & Post-Fill Validation**: Place Stop-Loss and Take-Profit orders; recalculate actual fill risk and verify exposure.
7. **Reconciliation & Cleanup**: Monitor position state, handle partial fills, reconcile exchange vs database records, and execute graceful cleanup on exit or error.
