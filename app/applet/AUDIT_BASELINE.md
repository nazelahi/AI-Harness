# Audit Baseline — Neural AI Trading Engine

## Scope and Architecture Inspection
- **Backend Core**: Express server (`server/app.ts`), trading orchestration engine (`server/engine.ts`), quantitative analytics & expected value models (`server/quant.ts`), Gemini model client (`server/modelClient.ts`), Apple Intelligence integration (`server/appleIntelligence.ts`), Binance Public & Private APIs (`binancePublic.ts`, `binancePrivate.ts`).
- **Persistence & State**: SQLite/PostgreSQL layer (`db.ts`, `persistence.ts`, `store.ts`), secure credential management (`secrets.ts`, `auth.ts`).
- **Test Suite**: Comprehensive test suite under `tests/` covering market & quant, binance private execution, testnet lifecycle, risk & accounting gates, auto-trade fixes, and persistence.
- **Test Baseline Result**: 170 tests successfully passing (`170 tests, 0 fail`).

## Execution Flow & Safety Gates
- Preflight pre-checks, position ownership locking, risk budgeting, maker/taker execution modes, stop-loss / take-profit placement and reconciliation, cleanup verification, and fail-closed transaction handling.
