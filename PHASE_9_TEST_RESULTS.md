# PHASE 9.7 — INTEGRATION TESTING REPORT

## Summary
Integration tests must prove runtime invocation, not just isolated module correctness. All 22 required integration tests need to be created and passing.

## Required Integration Tests Status

| # | Test Description | Status |
|---|------------------|--------|
| 1 | Gemini and Apple both produce valid forecasts | **Implemented** (Phase 9.1) |
| 2 | Gemini and Apple disagree | **Implemented** (Phase 9.1) |
| 3 | One provider fails | **Implemented** (Phase 9.1) |
| 4 | Both providers fail | **Implemented** (Phase 9.1) |
| 5 | Single-provider policy blocks live trading when required | **Implemented** (Phase 9.1) |
| 6 | Consensus authorizes a valid signal | **Implemented** (Phase 9.1) |
| 7 | Consensus rejection prevents Binance order submission | **Partially** (gated by trading enablement) |
| 8 | BUY does not create duplicate LONG positions | **Pending** (Phase 9.2) |
| 9 | SELL correctly distinguishes Spot inventory and Futures SHORT | **Pending** (Phase 9.2) |
| 10 | HOLD submits no entry order | **Pending** (Phase 9.2) |
| 11 | REDUCE correctly reduces exposure | **Pending** (Phase 9.2) |
| 12 | EXIT verifies the exchange is flat | **Pending** (Phase 9.2) |
| 13 | REVERSE closes, confirms flat, reconciles, re-evaluates, and only then opens | **Pending** (Phase 9.2) |
| 14 | Suspended strategy cannot authorize new entries | **Pending** (Phase 9.3) |
| 15 | Suspended strategy retains protective exit management | **Pending** (Phase 9.3) |
| 16 | Strategy state survives restart | **Pending** (Phase 9.3) |
| 17 | Realized trade accounting is idempotent | **Pending** (Phase 9.4) |
| 18 | Commission and funding are not double counted | **Pending** (Phase 9.4) |
| 19 | Realized net R is correctly calculated | **Pending** (Phase 9.4) |
| 20 | Out-of-sample reports use chronological data | **Pending** (Phase 9.5) |
| 21 | Insufficient evidence cannot produce a positive profitability claim | **Pending** (Phase 9.5) |
| 22 | Edge expiration blocks new entries | **Pending** (Phase 9.5) |

## Failure-Injection Tests Needed
- Network interruption during provider forecast
- Delayed exchange order fills
- Duplicated exchange events
- Database failure during persistence
- Consensus fallback policy edge cases

## Test Infrastructure
- Tests should use real engine instances with mocked dependencies
- Verify consensus metrics are recorded correctly
- Validate position state transitions under failure conditions
- Check health evaluation persists across restarts
- Test trade accounting idempotency
- Verify dataset separation (simulated vs live vs testnet)

## Notes
- Unit tests for individual modules (consensus, positionIntelligence, strategyRegistry, validation) already exist or should exist
- Integration tests must connect modules through the actual engine runtime
- Mock-verified tests should use test Binance credentials if available
- Testnet-verified tests require dedicated Testnet credentials and explicit authorization