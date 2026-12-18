# Phase 7 — Binance Testnet & End-to-End Failure-Injection Report

## Live Binance Testnet Execution Status
**STATUS: `NOT EXECUTED`**

**Reason**: Neither `BINANCE_TESTNET_API_KEY` nor `BINANCE_TESTNET_API_SECRET` is configured in the current environment. In compliance with repository verification rules, **no mocked test is reported as live Binance Testnet verification**.

To execute real Testnet verification when credentials are available:
1. Configure `BINANCE_TESTNET_API_KEY` and `BINANCE_TESTNET_API_SECRET` in `.env` (never commit secrets).
2. Confirm `CTB_VENUE=binance-testnet`.
3. Run the existing Testnet orchestration/lifecycle verifier scripts against `https://testnet.binancefuture.com`.

## Spot Execution Status
**STATUS: `NOT IMPLEMENTED IN BINANCE PRIVATE CLIENT`**

- `server/binancePrivate.ts` targets Binance USDⓈ-M Futures (`fapi.binance.com` / `testnet.binancefuture.com`).
- Cost modeling (`server/quant.ts`) and position intent semantics (`server/positionIntelligence.ts`) explicitly support Spot vs Futures differentiation, but live Spot order execution requires adding a dedicated Spot REST/WS adapter.

## Local Failure-Injection & Isolation Suite (`tests/phase7FailureInjection.test.ts`)
- **Venue Isolation**: Confirmed `VENUES.binance.private_rest` and `VENUES["binance-testnet"].private_rest` are strictly separated endpoints.
- **Strict Maker Mode (Stale & Missing BBO)**: Verified zero Market orders placed when `maker_allow_market_fallback` is `false`.
- **Explicit Maker-to-Market Fallback**: Verified `requested_execution_mode: "maker"`, `actual_execution_mode: "maker_fallback_taker"`, `fallback_occurred: true`, and `fallback_reason` persisted accurately when explicitly authorized.
- **Uncertain Timeout**: Verified no blind retry (`attempts === 1`), provisional trade kept in `uncertain` state, and trading halted.
- **Duplicate Execution Event**: Verified repeated identical `ORDER_TRADE_UPDATE` frame does not double-count `qty` or `fees`.
- **Result**: All tests in `tests/phase7FailureInjection.test.ts` pass (plus existing `tests/binancePrivate.test.ts`, `tests/testnetLifecycle.test.ts`, and `tests/testnetOrchestration.test.ts`).
