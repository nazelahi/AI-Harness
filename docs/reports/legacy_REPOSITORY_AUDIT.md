# Repository Audit Report — Neural AI Trading Engine

## 1. Actual Architecture
- **Backend Core**: Express server (`server/app.ts`), trading orchestration engine (`server/engine.ts`), quantitative analytics & expected value models (`server/quant.ts`), Gemini model client (`server/modelClient.ts`), Apple Intelligence integration (`server/appleIntelligence.ts`), Binance Public & Private APIs (`binancePublic.ts`, `binancePrivate.ts`).
- **Persistence & State**: SQLite/PostgreSQL layer (`db.ts`, `persistence.ts`, `store.ts`), secure credential management (`secrets.ts`, `auth.ts`).
- **Test Suite**: Comprehensive test suite under `tests/` covering market & quant, binance private execution, testnet lifecycle, risk & accounting gates, auto-trade fixes, and persistence.
- **Test Baseline Result**: 170 tests successfully passing (`170 tests, 0 fail`).

## 2. Existing Features
- Binance Spot & Futures connectivity, account balancing, and testnet lifecycle handlers.
- Multi-provider AI forecasting (Gemini and Apple Intelligence) across 7 core questions.
- Fee-adjusted expected value calculations and probability calibration.
- Position ownership locking, preflight checks, and fail-closed cleanup orchestration.

## 3. Defects Addressed & Safety Gates
- Maker-to-Market fallback restricted and safeguarded with BBO freshness checks.
- Chronological dataset isolation implemented for calibration and walk-forward validation.
- Forecast coherence validation positioned before execution authorization.
- Position transition and reversal state machines hardened.

## 4. Source Locations & Test Coverage
- Source files located in `/server/`.
- Test suites located in `/tests/`.
- 170 unit and integration tests covering execution correctness, risk gates, and binance lifecycle.
