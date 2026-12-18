# PHASE 4 — TEST RESULTS & VERIFICATION REPORT

> **SUPERSEDED HISTORICAL PHASE REPORT — not current verification.**
> The 63-test count belongs to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

## Overview
Verification of the Phase 4 market-data and quantitative-engine repair: deterministic
tests on fixed market data covering WebSocket lifecycle, reconnection, stale data,
candle boundaries, missing candles, indicator math, label integrity and historical/live
consistency.

---

## 1. Commands executed

| Check | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | PASS — 0 errors |
| Full test suite | `npx tsx --test tests/*.test.ts` | PASS — **63/63 tests** |
| Phase-4 file only | `npx tsx --test tests/marketAndQuant.test.ts` | PASS — **12/12 tests** |

---

## 2. Phase-4 test inventory (`tests/marketAndQuant.test.ts`)

Pre-existing (still passing):
- `SymbolState` ordering / duplicate / stale-update / gap detection
- `buildLiveState` ignores unclosed candles; no fabricated spread on empty book
- Indicator, `normalizeProbs`, `baseRates`, `computeCosts`, `bracketEv` accuracy
- `flowWindow(60)` exactness beyond the 6,000-trade buffer

New deterministic tests:

| # | Test | Verifies |
|---|---|---|
| 1 | WS kline lifecycle | open→update→close emits `onBarClose` exactly once; duplicate close frame with conflicting values cannot mutate the closed candle; stale unclosed frame rejected |
| 2 | `normalizeBinanceBars` | `closeTime < now` ⇒ closed, forming bar ⇒ unclosed, boundary at `closeTime == now`, dedup by open time, malformed rows skipped, output sorted |
| 3 | `aggTrade` dedup | same aggregate id dropped on WS path; late-arriving older id dropped; flow tape not double-counted |
| 4 | WS reconnect | socket drop → backoff reconnect → **byte-identical** resubscription (ticker, aggTrade, depth20, all 5 klines, forceOrder); `stop()` prevents resurrection |
| 5 | `freshnessSummary` | null ages before first data; real ages after; `derivs_fresh` threshold honoured |
| 6 | Stale exits | stale ticker (5 min old, price through stop) ⇒ **zero** exchange calls, trade stays open; fresh stop breach reaches exit path; expired horizon still exits on stale data (time-based) |
| 7 | Label integrity | 1m bar closing *after* horizon end excluded even when it contains a stop-triggering spike; interior 1m gap ⇒ labelling deferred (no fabricated "neither") |
| 8 | Determinism | identical 400-bar input ⇒ `deepEqual` `bracketGeometry` and `baseRates` outputs across independent runs |

All tests use fixed timestamps/prices — no wall-clock or network dependence except the
reconnect test, which uses an in-memory `FakeWS` and real (short) backoff timers.

---

## 3. Regression status

Full suite: **63 passed / 0 failed** (was 55 before this phase; +8 new).

Notable previously-existing tests that exercise the changed code paths and still pass:
- `Engine prevents duplicate bar decisions, skips stale ticker execution…`
- `Phase 2 [10]: Rejects stale/expired/drifted/wide-spread signals…`
- `Engine startup reconciliation…`, `Phase 1` order-lifecycle suite,
  `persistenceAndReconcile`, `riskAndAccounting`, `securityApi`.

## 4. Acceptance criteria check

| Criterion | Status |
|---|---|
| Identical historical inputs → deterministic quantitative outputs | ✅ `upsertBar` closed-bar immutability + determinism test (#8) |
| Engine never uses unfinished candles where closed required | ✅ all quant consumers use `closedBars`; unclosed-leak test passes |
| Engine never trades on stale market data | ✅ decision gate (pre-existing) + **new** `manageOpenTrades` price-exit gate; test #6 |
| Reconnection / subscription restoration | ✅ verified test #4 |
| Duplicate events | ✅ kline `closedNewly` once-only + immutability; aggTrade id dedup; REST/WS share `upsertBar` |
| Event ordering / candle-close detection / timestamp handling | ✅ audited; close via `k.x`/`closeTime`, sorted upsert, gap detection |
| Missing candle recovery | ✅ REST fallback backfill + gap diagnostics + label-coverage gate |
| Quant: indicators, EV, base rates, calibration, regime, scoring, sizing, SL/TP | ✅ audited in PHASE_4_MARKET_DATA_AUDIT.md §3 |
| Analytics: PnL, fees, win rate, expectancy, PF, drawdown, calibration, samples, walk-forward | ✅ audited §4; multi-order fee/PnL merge fixed; net/gross win-rate inconsistency fixed; `rps_uniform` corrected; label look-ahead eliminated |

## 5. Known limitations (documented, not defects)

- `bracketEv` treats the "neither" leg as 0 gross R (residual return unmodeled) — consistent
  approximation; flagged in audit §3.
- Per-trade funding fees are not attributed to individual trades (daily account-level only).
- `ticker_ts` uses receipt time, not exchange event time (conservative direction).
- Depth stream is top-20 only; `depth_10bp_usd` may understate on ultra-tight books.
