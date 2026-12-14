import assert from "node:assert/strict";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { atr, baseRates, bracketEv, buildLiveState, computeCosts, ema, normalizeProbs, rsi } from "../server/quant.ts";
import { MarketStore, SymbolState, type Bar } from "../server/store.ts";

function makeSeries(count: number, tfMin = 5, startPrice = 50_000, driftPerBar = 15): Bar[] {
  const out: Bar[] = [];
  const stepMs = tfMin * 60_000;
  const t0 = 1_700_000_000_000;
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const o = px;
    const wave = Math.sin(i * 0.4) * 35;
    const c = Math.max(100, o + driftPerBar + wave);
    const h = Math.max(o, c) + 40;
    const l = Math.min(o, c) - 35;
    out.push({
      t: t0 + i * stepMs,
      o,
      h,
      l,
      c,
      v: 100 + (i % 7) * 20,
      turnover: c * 100,
      closed: true,
    });
    px = c;
  }
  return out;
}

test("SymbolState orders bars, prevents duplicates, refuses stale updates over closed candles, and detects gaps", () => {
  const st = new SymbolState("BTCUSDT");
  const t0 = 1_700_000_000_000;
  const step = 300_000; // 5m

  // Insert closed bar 0 and bar 2 (missing bar 1 -> gap detected)
  const r0 = st.upsertBar("5", { t: t0, o: 100, h: 105, l: 95, c: 102, v: 10, turnover: 1020, closed: true });
  assert.equal(r0.accepted, true);
  assert.equal(r0.closedNewly, true);

  const r2 = st.upsertBar("5", { t: t0 + step * 2, o: 103, h: 108, l: 100, c: 106, v: 12, turnover: 1272, closed: true });
  assert.equal(r2.accepted, true);
  assert.equal(r2.gapDetected, true);
  assert.equal(st.missing_candle_gaps["5"], 1);

  // Backfill historical closed bar 1 out of order -> sorted cleanly in middle
  const r1 = st.upsertBar("5", { t: t0 + step, o: 102, h: 104, l: 101, c: 103, v: 11, turnover: 1133, closed: true });
  assert.equal(r1.accepted, true);
  assert.deepEqual(
    st.bars["5"].map((b) => b.t),
    [t0, t0 + step, t0 + step * 2]
  );

  // Closed bar CANNOT be overwritten by an unclosed/stale update
  const stale = st.upsertBar("5", { t: t0 + step, o: 999, h: 999, l: 999, c: 999, v: 1, turnover: 1, closed: false });
  assert.equal(stale.accepted, false);
  assert.equal(stale.staleIgnored, true);
  assert.equal(st.bars["5"][1].c, 103);

  // Duplicate closed update does NOT re-fire closedNewly
  const dup = st.upsertBar("5", { t: t0 + step, o: 102, h: 104, l: 101, c: 103, v: 11, turnover: 1133, closed: true });
  assert.equal(dup.closedNewly, false);
});

test("buildLiveState ignores unclosed candles and never fabricates zero spread on empty book", () => {
  const settings = new Settings();
  settings.decision_tf = "5";
  const store = new MarketStore(["BTCUSDT"]);
  const st = store.get("BTCUSDT");

  const closed = makeSeries(80, 5, 50_000, 10);
  for (const b of closed) st.upsertBar("5", b);
  // Add an extreme unclosed live bar at the end
  const lastClosed = closed[closed.length - 1];
  st.upsertBar("5", {
    t: lastClosed.t + 300_000,
    o: lastClosed.c,
    h: 999_999,
    l: 1,
    c: 999_999,
    v: 1,
    turnover: 1,
    closed: false,
  });

  // Intentionally leave st.bids/st.asks empty and ticker with no BBO
  st.ticker = { lastPrice: lastClosed.c };
  st.ticker_ts = Date.now() / 1000;

  const built = buildLiveState(st, store, settings, []);
  assert.equal(built.state.order_book.available, false);
  assert.equal(built.state.order_book.spread_bp, null);
  assert.equal(built.state.trend_by_timeframe["5m"].close, lastClosed.c, "unclosed bar close must NOT leak into indicators");
});

test("Quantitative indicator, probability normalization, timeframe base-rates, and EV math are accurate", () => {
  // Wilder RSI bounds & monotonicity
  const up = Array.from({ length: 30 }, (_, i) => 100 + i * 2);
  const dn = Array.from({ length: 30 }, (_, i) => 200 - i * 2);
  assert.equal(rsi(up, 14), 100);
  const rDown = rsi(dn, 14)!;
  assert.ok(rDown < 1e-6);
  assert.equal(rsi([100, 101], 14), null);

  // EMA handles NaN gracefully
  const e = ema([10, 11, Number.NaN, 12, 13, 14], 4);
  assert.ok(e != null && Number.isFinite(e) && e > 11);

  // ATR & NaN rejection
  const bars = makeSeries(40, 15, 3000, 5);
  const a = atr(
    bars.map((b) => b.h),
    bars.map((b) => b.l),
    bars.map((b) => b.c),
    14
  );
  assert.ok(a != null && a > 0);

  // normalizeProbs edge cases
  const pNorm = normalizeProbs({ target_first: 2, stop_first: 1, neither: -5 }, ["target_first", "stop_first", "neither"] as const);
  assert.ok(Math.abs(pNorm.target_first + pNorm.stop_first + pNorm.neither - 1) < 1e-3);
  assert.equal(pNorm.neither, 0);

  const pZero = normalizeProbs({ target_first: 0, stop_first: 0, neither: Number.NaN }, ["target_first", "stop_first", "neither"] as const);
  assert.ok(Math.abs(pZero.target_first - 0.3333) < 1e-3);

  // baseRates uses actual candle delta (60m bars -> 1h per bar, NOT hardcoded 5m)
  const h1Bars = makeSeries(100, 60, 40_000, 10);
  const br = baseRates(h1Bars, 12, 50, 75)!;
  assert.equal(br.windows, 88);
  assert.equal(br.lookback_hours, 100);

  // bracketEv deducts expected fee/slippage cost accurately
  const s = new Settings();
  s.entry_mode = "taker";
  s.taker_fee_bp = 5;
  s.maker_fee_bp = 2;
  s.slippage_bp = 2;
  s.stop_slip_bp = 5;
  s.time_exit_slip_bp = 2;
  const costs = computeCosts(s);
  assert.equal(costs.entry_bp, 7);
  assert.equal(costs.target_bp, 9);
  assert.equal(costs.stop_bp, 17);
  assert.equal(costs.neither_bp, 14);

  // With pT=0.6, pS=0.3, pN=0.1, sl=50, tp=100 (rr=2): gross = 0.6*2 - 0.3 = 0.9R; cost = (0.6*9 + 0.3*17 + 0.1*14)/50 = 11.9/50 = 0.238R
  const ev = bracketEv({ target_first: 0.6, stop_first: 0.3, neither: 0.1 }, 50, 100, costs);
  assert.ok(Math.abs(ev - (0.9 - 11.9 / 50)) < 1e-4);
});

test("SymbolState.flowWindow(60) stays exact past 6,000 trade buffer limit and preserves flowCoverageStartTs", () => {
  const st = new SymbolState("BTCUSDT");
  const now = Date.now();
  const startTs = now - 45 * 60_000;

  let expectedBuy = 0;
  let expectedSell = 0;
  for (let i = 0; i < 6500; i++) {
    const ts = startTs + Math.floor((i / 6500) * 44 * 60_000);
    const side: "Buy" | "Sell" = i % 3 === 0 ? "Sell" : "Buy";
    const qty = 0.01;
    const price = 50_000;
    st.addTrade(ts, side, qty, price, 100_000);
    if (side === "Buy") expectedBuy += qty * price;
    else expectedSell += qty * price;
  }

  assert.equal(st.trades.length, 6000);
  assert.equal(st.flowCoverageStartTs(), startTs);
  const flow60 = st.flowWindow(60);
  assert.equal(flow60.trades, 6500);
  assert.equal(flow60.buy_usd, Math.round(expectedBuy));
  assert.equal(flow60.sell_usd, Math.round(expectedSell));
  assert.equal(flow60.cvd_usd, Math.round(expectedBuy - expectedSell));
});
