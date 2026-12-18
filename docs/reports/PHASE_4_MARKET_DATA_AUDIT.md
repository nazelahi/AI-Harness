# PHASE 4 — MARKET DATA & QUANTITATIVE ENGINE AUDIT

Scope: Binance public market data (`server/binancePublic.ts`, `server/store.ts`), candle/timeframe
integrity, the quantitative layer (`server/quant.ts`), decision labeling & analytics
(`server/engine.ts`), and deterministic verification (`tests/marketAndQuant.test.ts`).

Legend: **[FIXED]** = defect found and repaired in this phase · **[OK]** = verified correct ·
**[NOTE]** = limitation documented, no code change.

---

## 1. Binance market data

### 1.1 Kline WebSockets — [OK]
- Combined-stream URL is chunked at 180 streams/batch (Binance limit 1024), covering
  `ticker`, `aggTrade`, `depth20@500ms` and all five kline intervals per symbol, plus
  `!forceOrder@arr` for liquidations (`connectWs`, `openSocketBatch`).
- `handleWsMessage` maps `k.i` → internal timeframe via `INTERVAL_TO_TF`; unknown intervals
  and malformed payloads are dropped.
- Bar open time `k.t`, OHLCV and `k.x` close flag are upserted through `SymbolState.upsertBar`,
  which is the single funnel for WS, REST-fallback and stale-fallback writes — ordering and
  dedup are enforced in one place.

### 1.2 Order-book feeds — [OK]
- `@depth20@500ms` partial-book messages are treated as top-20 replacements (correct for this
  stream type), sorted bid-desc/ask-asc, validated (`p>0, q>0`) and only accepted when not
  crossed (`bid[0] < ask[0]`). `book_ts` feeds `freshnessSummary().book_age_s`.
- [NOTE] Book depth is capped at 20 levels/side; `depth_10bp_usd` in `buildLiveState` can
  therefore understate true depth on very tight books. Cosmetic, not a correctness bug.

### 1.3 Funding rates, open interest, liquidations — [OK]
- `pollDerivs` fetches `premiumIndex` (mark/index/funding/nextFunding), `openInterest`,
  `openInterestHist`, `longShortAccountRatio` and `fundingRate`; histories are merged by
  exchange timestamp into bounded arrays (`oi_history` ≤200, `ls_ratio` ≤120,
  `funding_history` ≤48) — dedup by timestamp prevents double-counting on overlapping polls.
- `forceOrder` liquidation prints are stored `[ts, side, notional]` capped at 300.
- [FIXED] `liqWindow()` iterated the liquidation array backwards and `break`-ed on the first
  out-of-window timestamp, assuming arrival order == time order. Out-of-order prints could
  truncate the window. Now scans the whole (≤300) array — `store.ts`.

### 1.4 REST market data — [OK]
- `normalizeBinanceBars` validates every field (`t>0`, positive OHLC, `h>=l`), dedups by open
  time, sorts, and derives `closed` from the kline `closeTime` (`r[6]`) vs `now` — the
  still-forming bar is correctly marked unclosed. Falls back to `t + tfMs <= now` when
  `closeTime` is absent.
- Warmup pulls up to 1000×1m / 500×other TFs per symbol and counts historical gaps into
  `missing_candle_gaps` with a `market_data_gap` diagnostic.
- `pollStaleFallback` (ticker age >90s) and `priceFallbackTick` (no price-bearing WS message
  for >8s) both route through `upsertBar`, so REST recovery shares the same integrity rules
  and can still emit `closedNewly` → `onBarClose` → decision for a bar the WS missed.

### 1.5 Subscription management — [OK]
- Streams are derived deterministically from `store.symbols` on every `connectWs()`; a
  reconnect therefore always restores the full intended subscription set (verified by test).
- Socket batches are tracked in `socketMeta`; per-socket silence >45s reopens just that
  batch, and >90s without any price-bearing message (kline/aggTrade/24hrTicker — depth-only
  traffic cannot mask dead price streams) forces a full reconnect. `lastPriceMsgSec` is
  primed on connect for a grace window.

### 1.6 Reconnection — [OK]
- Exponential backoff `min(30s, 1s·2^n)` + ≤400ms jitter via `scheduleReconnect`; per-batch
  reconnect uses the same backoff family. A `generation` counter invalidates callbacks and
  timers from superseded connections; `stop()` bumps the generation and clears every timer
  (`pollTimer`, `reconnectTimer`, `batchTimers`, `pingTimer`, `priceFallbackTimer`).
- [FIXED-verified] Reconnect test confirms the second socket URL is byte-identical to the
  first (same streams, same order).

### 1.7 Duplicate events — [FIXED]
- WS `aggTrade` had **no dedup**: reconnects/overlaps with the REST fallback (which dedups
  via `lastAggId`) could double-count prints in `flowWindow`/CVD. `handleWsMessage` now
  drops `data.a <= lastAggId[symbol]` before recording — `binancePublic.ts`.
- Kline duplicates were already suppressed by `upsertBar` (`closedNewly` fires once).
- [FIXED] `upsertBar` previously allowed a *closed* bar to be overwritten by a later
  "closed" update with different OHLCV (e.g. a delayed/conflicting frame). Closed candles
  are now immutable — any update to a closed bar returns `staleIgnored`. This guarantees
  identical historical inputs → identical indicator/base-rate outputs — `store.ts`.

### 1.8 Event ordering — [OK]
- `upsertBar` sorts out-of-order inserts, rejects unclosed bars landing behind closed ones,
  and detects gaps (`incoming.t - last.t > 1.5·tfMs`) both on append and during warmup.
- `lastDecidedBarT` dedups decision triggers per `(symbol, bar.t)` across WS and REST paths.

### 1.9 Candle-close detection — [FIXED]
- Close is detected exclusively via `k.x === true` (WS) or `closeTime < now` (REST). Both
  funnel through `upsertBar`, and `closedNewly` is true exactly once per bar.
- [FIXED] A closed bar could previously be re-written by a conflicting closed update
  (see 1.7) — closed candles are now immutable.

### 1.10 Timestamp mismatches — [NOTE]
- `ticker_ts`/`last_update` use local receipt time (`Date.now()/1000`) rather than exchange
  event time `E`. This is conservative for freshness gating (receipt ≥ event time) but can
  overstate freshness by network latency (~ms). Trade prints use exchange `T`. Acceptable.
- `24hrTicker` rejects events timestamped >120s in the future.

### 1.11 Stale market data — [FIXED]
- Decision path already gated: `executeSignalUnlocked` rejects when `ticker_age_s` is missing
  or >45s, plus book-age, spread, venue-divergence and price-drift checks; the pre-execution
  wrapper also skips `executeSignal` when `ticker_age_s > 45`.
- [FIXED] **`manageOpenTrades` had no freshness check at all**: a dead feed could fire
  break-even stop ratchets and managed stop-loss exits on a phantom stale price every 2s.
  Price-triggered exits are now gated on `ticker_age_s <= 45s` (and `derivs_fresh` when
  `tpsl_trigger === "MarkPrice"`). Time-based horizon exits are unaffected — they don't
  depend on price — `engine.ts`.

### 1.12 Rate-limit errors — [OK]
- REST calls go through `binanceGet` with 15s `AbortSignal.timeout`; per-symbol derivs polls
  run at concurrency 4 on a 30s cycle; kline warmup at concurrency 3; `universeCandidates`
  depth-checks only the first 60 symbols. Errors are recorded via `recordError`/`reportError`
  (bounded 80-entry ring) instead of throwing.

### 1.13 Memory leaks — [OK]
- Bounded buffers everywhere: bars ≤1500(1m)/1000(other), trades ≤6000, flow buckets expire
  >70min, liquidations ≤300, large_trades ≤200, `data_errors` ≤80, `decisions` ≤2000,
  `readingsMap` lists ≤1000, `listedCache`/`depthCache` TTL'd, `diagnostics` ≤300,
  `emergencyFailures` ≤100. `flowBuckets`/`flowStartTs` are per-symbol state.

### 1.14 Frontend market broadcasts — [OK]
- Engine emits `decision`, `trade`, `event`, `diagnostic`, `settings`, `context`, `reading`,
  `probe`, `labels`, `news`, `account` events; `latest_state[symbol]` is refreshed via
  `updatePreview` on decision-TF bar close and includes `meta.freshness`, so the UI can see
  staleness. No unbounded emit buffers found.

---

## 2. Candle & timeframe integrity

- **Open/close timestamps**: `Bar.t` is bar *open* time (ms); `barAsDict` exposes `time` in
  seconds for the charting library. Close time is implicit (`t + tfMs`). [OK]
- **Closed vs unfinished**: `closedBars(tf)` filters `b.closed`; every quant consumer
  (`tfBlock`, `bracketGeometry`, `baseRates`, `buildLiveState`, backfill slices,
  `labelPendingDecisions` 1m tape) uses closed bars only. Verified by test: an extreme
  unclosed bar cannot leak into indicators. [OK]
- **Multi-timeframe sync**: each TF has an independent bar array; cross-TF reads
  (`trend_by_timeframe`, BTC 5m→1h/4h returns, `atr_tf` vs `decision_tf`) all use
  `closedBars`, so a forming higher-TF bar can't contaminate lower-TF signals. [OK]
- **Missing candle recovery**: gaps are detected (`gapDetected`, `missing_candle_gaps`),
  REST fallback re-fetches last 2–3 klines per TF and backfills via `upsertBar` sorted
  insert; warmup reports historical gaps. [OK]
- **Duplicate candle prevention**: dedup by `t` in `upsertBar` + `byT` map in
  `normalizeBinanceBars`; `closedNewly` fires exactly once. [FIXED immutability, see 1.7]
- **Historical/live alignment**: warmup history and live WS bars share `upsertBar`;
  `normalizeBinanceBars` uses the same `Bar` shape. [OK]

---

## 3. Quantitative engine (`server/quant.ts`)

- **Indicators**: `ema` (SMA seed + Wilder recursion, NaN-filtered), `rsi` (Wilder smoothing),
  `atr` (true range, Wilder), `adx`+`diDiff` (Wilder-smoothed +DI/−DI), `rangePosition`,
  Bollinger position, volume ratio — all pure functions of closed bars, all return `null`
  below minimum sample sizes. [OK]
- **GARCH horizon volatility**: `garchHorizonBp` — fixed α=0.08/β=0.88, ω from demeaned
  variance, recursion over last ≤120 returns, σ·√h·10⁴ bp. Deterministic. [OK]
- **Bracket geometry**: `bracketGeometry` derives SL/TP/horizon from ATR% or GARCH σ with
  cost-floor (`max_cost_r`) and volatility-extension (`auto_horizon`) clamps; `computeCosts`
  always charges fees (slippage optional via `cost_realism`). [OK]
- **Expected value**: `bracketEv` = pT·RR − pS − E[cost]/SL in R units, probabilities
  normalized via `normalizeProbs`. [NOTE] The "neither" leg contributes 0 gross R — its
  residual mark-to-market return is not modeled (return_distribution carries that
  information separately). Documented approximation, consistent between EV and labels only
  to first order; flagged, not changed to avoid altering live trading behaviour silently.
- **Base rates**: `baseRates` walks overlapping windows over the last ≤(horizon+288) closed
  bars; entry = window-start bar close, forward scan for SL/TP touch with **conservative
  same-bar ambiguity → stop_first** (matches `labelPendingDecisions` convention). Lookback
  hours derived from median bar delta — no hardcoded timeframe. [OK]
- **Probability calibration**: `fitCalibrator` blends model/base weights per question group
  using `independentWindows` (non-overlapping horizons per symbol) and requires n≥30;
  drift action can zero weights. Walk-forward OOS skill reported separately in validation.
  [OK]
- **Market regime**: `classifyRegime` uses 1h (or decision-TF) ADX≥25 + EMA20 distance →
  trend_up/trend_down/range. `sessionOf` UTC session bucketing. [OK]
- **Signal scoring**: `buildQuestions` anchors the model on `historical_base_rates`;
  `setup_quality` is direction-independent; coherence/mirror-agreement/symmetrization
  machinery verified in earlier phases. [OK]
- **Position sizing / SL-TP placement**: covered by Phase 2/3 (leverage brackets, exposure
  caps, precision floors). Bracket levels emitted via `trade_plan` use the same
  `bracketGeometry` output the EV math uses — single source of truth. [OK]

---

## 4. Analytics correctness

- **Trade PnL**: `pnl_usdt` comes from exchange `closed_pnl` (authoritative) with
  `unrealised_pnl`/estimate fallbacks; `r_multiple = (pnl − fees)/risk_usd`. [OK]
- **Fees**: entry fee estimated at fill (`entry_fee`/`ws_entry_fee`), exit fee from
  per-order `close_fee`. [FIXED] **Multi-order exits undercounted**: `managedClose` chase
  exits and reconciliation matched only the *first* `getClosedPnl` row, dropping sibling
  orders' PnL and commissions. Added `mergeClosedRows` (qty/quote-weighted exit price,
  summed PnL/fees/fills, max timestamp) and applied it to (a) `managedClose` exact
  order-id matches and (b) `findMatchingClosedRow` exact sl/tp order-id matches.
  Fuzzy time-window fallback intentionally still returns a single row (can't safely merge
  unrelated closes). [NOTE] Per-trade funding fees are not attributed (funding is tracked
  at daily-account level in `riskState.day_funding_fees`); trade-level net PnL therefore
  excludes funding — documented limitation.
- **Win rate / expectancy / profit factor**: computed on net-of-fee PnL; `avg_r`,
  `profit_factor`, `max_drawdown_usdt` over a chronological net equity curve. [FIXED]
  `per_symbol[].win_rate` used *gross* PnL while headline `win_rate` uses net — now
  consistent (net) — `engine.ts`.
- **Drawdown**: peak-to-trough on cumulative net closed PnL, sorted by `closed_ts`. [OK]
- **Calibration**: Brier (model vs climatology vs uniform), argmax accuracy vs majority
  baseline, AUC, reliability bins for `target_first`, RPS + PIT histogram for
  `return_distribution`, repeat/mirror probe deltas, EV→realised-R Spearman. [FIXED]
  `rps_uniform` was hardcoded `0.3333`; the exact uniform RPS for K=7 bins is 4/21 ≈
  `0.1905` — corrected so the skill-vs-uniform comparison isn't understated.
- **Sample sizes**: `n` reported per metric; calibrator requires ≥30 independent windows;
  walk-forward needs ≥40 folds-worth and reports `null` otherwise (no fabricated skill).
- **Look-ahead bias / future leakage**: [FIXED — significant] `labelPendingDecisions`
  included any 1m bar with `open <= endTs`, i.e. the bar *opening at* the horizon end —
  up to ~60s of post-horizon prices could flip bracket/direction/big_move/return-bin
  labels, and `endPx` could be a post-horizon close. Labels now use only bars that
  **close at or before** `endTs`, require the first eligible bar within ~61s of the
  decision, contiguous 1m coverage (gap >90s → defer, not fabricate), and tail coverage
  within 120s of the horizon end. Verified by test with an injected post-horizon spike
  candle.
- **Duplicated observations**: `independentWindows` enforces non-overlapping horizons per
  symbol for calibration/walk-forward; `decisions` dedup per bar via `lastDecidedBarT`;
  probes excluded from metrics. [OK]
- **Metrics not artificially improved**: base rates are computed on the same closed-bar
  window convention as labels; EV cost model charges fees always; uniform/baseline
  references are exact constants, not tuned. [OK]

---

## 5. Test coverage added (deterministic, fixed data)

`tests/marketAndQuant.test.ts` — 8 new Phase-4 tests (see PHASE_4_TEST_RESULTS.md):

1. WS kline lifecycle: open→update→close fires `onBarClose` exactly once; duplicate close
   and stale unclosed frames cannot mutate a closed candle.
2. `normalizeBinanceBars`: closed-flag boundary at `closeTime == now`, dedup, sort,
   malformed-row rejection.
3. `aggTrade` dedup by aggregate id (WS path now matches REST-fallback semantics).
4. WS drop → reconnect restores byte-identical subscription URL; `stop()` prevents
   resurrection.
5. `freshnessSummary` reports null/real ages (never fabricates freshness).
6. `manageOpenTrades`: stale ticker blocks price-based exits (0 exchange calls), fresh
   stop-breach reaches the exit path, expired horizon still exits on stale data.
7. Label integrity: post-horizon candle excluded; interior 1m gap defers labelling.
8. Determinism: identical bar inputs → `deepEqual` bracket geometry and base rates.

## 6. Files changed

- `server/store.ts` — closed-bar immutability; unordered-safe `flowWindow`/`liqWindow`.
- `server/binancePublic.ts` — `aggTrade` id dedup on WS path.
- `server/engine.ts` — label window look-ahead fix + coverage gate; stale-ticker guard on
  price-triggered exits; `mergeClosedRows` for multi-order exits; net-PnL per-symbol win
  rate; exact `rps_uniform`.
- `tests/marketAndQuant.test.ts` — Phase-4 deterministic suite.
