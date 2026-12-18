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

  // bracketEv deducts expected fee/slippage cost accurately (actual TakeProfitMarket uses taker + slippage)
  const s = new Settings();
  s.entry_mode = "taker";
  s.market_type = "futures";
  s.target_exit_mode = "market";
  s.taker_fee_bp = 5;
  s.maker_fee_bp = 2;
  s.slippage_bp = 2;
  s.target_slip_bp = 2;
  s.stop_slip_bp = 5;
  s.time_exit_slip_bp = 2;
  s.spread_crossing_bp = 0;
  s.futures_funding_rate_bp = 0;
  const costs = computeCosts(s);
  assert.equal(costs.entry_bp, 7);
  assert.equal(costs.target_bp, 14); // TakeProfitMarket: 7 entry + 5 taker + 2 target slip
  assert.equal(costs.stop_bp, 17);
  assert.equal(costs.neither_bp, 14);

  // When target exit is explicitly configured as limit_maker, maker fee applies with 0 slippage
  const limitCosts = computeCosts(s, { targetExitMode: "limit_maker" });
  assert.equal(limitCosts.target_bp, 9);

  // With pT=0.6, pS=0.3, pN=0.1, sl=50, tp=100 (rr=2): gross = 0.6*2 - 0.3 = 0.9R; cost = (0.6*14 + 0.3*17 + 0.1*14)/50 = 14.9/50 = 0.298R
  const ev = bracketEv({ target_first: 0.6, stop_first: 0.3, neither: 0.1 }, 50, 100, costs);
  assert.ok(Math.abs(ev - (0.9 - 14.9 / 50)) < 1e-4);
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

// ---------------------------------------------------------------------------
// Phase 4 — market data & quantitative engine determinism tests
// ---------------------------------------------------------------------------
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BinancePublicFeed, normalizeBinanceBars } from "../server/binancePublic.ts";
import { Engine } from "../server/engine.ts";
import { closeDb } from "../server/db.ts";
import { bracketGeometry } from "../server/quant.ts";

const P4_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p4-db-"));
process.env.CALIBRAIN_DATA_DIR = P4_DATA_DIR;

test.after(() => {
  closeDb();
  fs.rmSync(P4_DATA_DIR, { recursive: true, force: true });
});

function klineMsg(symbol: string, interval: string, tMs: number, o: number, h: number, l: number, c: number, closed: boolean, aggId?: number) {
  return JSON.stringify({
    stream: `${symbol.toLowerCase()}@kline_${interval}`,
    data: {
      e: "kline",
      E: Date.now(),
      s: symbol,
      k: { t: tMs, T: tMs + 300_000 - 1, i: interval, o: String(o), h: String(h), l: String(l), c: String(c), v: "12.5", q: "625000", x: closed },
    },
  });
}

test("Phase 4 [WS lifecycle]: kline open->update->close fires bar-close exactly once; closed candles are immutable", () => {
  const store = new MarketStore(["BTCUSDT"]);
  const feed = new BinancePublicFeed(store);
  const closes: { sym: string; tf: string; t: number }[] = [];
  feed.onBarClose.push((sym, tf, bar) => {
    closes.push({ sym, tf, t: bar?.t ?? 0 });
  });

  const T = 1_700_000_000_000;
  // Forming bar updates
  feed.handleWsMessage(klineMsg("BTCUSDT", "5m", T, 100, 106, 99, 101, false));
  feed.handleWsMessage(klineMsg("BTCUSDT", "5m", T, 100, 108, 99, 103, false));
  let bars = store.get("BTCUSDT").bars["5"];
  assert.equal(bars.length, 1);
  assert.equal(bars[0].closed, false);
  assert.equal(bars[0].c, 103);
  assert.equal(closes.length, 0);

  // Close frame -> exactly one bar-close event
  feed.handleWsMessage(klineMsg("BTCUSDT", "5m", T, 100, 108, 99, 104, true));
  bars = store.get("BTCUSDT").bars["5"];
  assert.equal(bars[0].closed, true);
  assert.equal(bars[0].c, 104);
  assert.equal(closes.length, 1);
  assert.equal(closes[0].tf, "5");
  assert.equal(closes[0].t, T);

  // Duplicate close frame with conflicting values must NOT mutate the closed candle nor refire
  feed.handleWsMessage(klineMsg("BTCUSDT", "5m", T, 100, 999, 1, 999, true));
  assert.equal(closes.length, 1);
  assert.equal(store.get("BTCUSDT").bars["5"][0].c, 104);
  assert.equal(store.get("BTCUSDT").bars["5"][0].h, 108);

  // Stale unclosed tick for the closed bar is rejected
  feed.handleWsMessage(klineMsg("BTCUSDT", "5m", T, 100, 200, 50, 150, false));
  assert.equal(store.get("BTCUSDT").bars["5"][0].c, 104);
  assert.equal(closes.length, 1);
});

test("Phase 4 [candle integrity]: normalizeBinanceBars marks only fully-elapsed klines closed and dedups by open time", () => {
  const now = 1_700_000_600_000;
  const tfMs = 300_000;
  const t0 = now - tfMs * 3; // aligned-ish; only closeTime matters
  const rows = [
    [t0, "100", "110", "90", "105", "10", t0 + tfMs - 1, "5000"], // closed long ago
    [t0 + tfMs, "105", "108", "100", "102", "9", t0 + 2 * tfMs - 1, "4000"], // closed
    [t0 + 2 * tfMs, "102", "130", "101", "128", "8", t0 + 3 * tfMs - 1, "3000"], // closeTime == now boundary
    [t0 + 3 * tfMs, "128", "140", "120", "135", "7", t0 + 4 * tfMs - 1, "2000"], // still forming (closeTime > now? t0+4tf-1 = now+tf-1 > now)
    [t0 + tfMs, "105", "999", "1", "999", "9", t0 + 2 * tfMs - 1, "4000"], // duplicate open time -> last write wins in Map? (byT.set order)
    ["bad", "x", "y", "z", "w", "v", "u", "t"], // malformed -> skipped
  ];
  const bars = normalizeBinanceBars(rows, "5", now);
  assert.equal(bars.length, 4);
  assert.deepEqual(
    bars.map((b) => b.closed),
    [true, true, true, false]
  );
  // sorted by open time
  for (let i = 1; i < bars.length; i++) assert.ok(bars[i].t > bars[i - 1].t);
});

test("Phase 4 [dedup]: aggTrade events are deduplicated by aggregate trade id across WS and REST fallback paths", () => {
  const store = new MarketStore(["BTCUSDT"]);
  const feed = new BinancePublicFeed(store);
  const st = store.get("BTCUSDT");
  const mk = (a: number, T: number) =>
    JSON.stringify({ data: { e: "aggTrade", s: "BTCUSDT", a, p: "50000", q: "0.1", m: false, T, E: T } });

  feed.handleWsMessage(mk(1001, 1_700_000_000_000));
  feed.handleWsMessage(mk(1001, 1_700_000_000_000)); // exact duplicate -> ignored
  feed.handleWsMessage(mk(1000, 1_700_000_000_500)); // older id arriving late -> ignored
  feed.handleWsMessage(mk(1002, 1_700_000_001_000));
  assert.equal(st.trades.length, 2);
  assert.equal(st.trades[0].price, 50000);
});

test("Phase 4 [WS reconnect]: dropped socket triggers reconnect that restores the identical subscription set", async () => {
  class FakeWS extends EventEmitter {
    readyState = 1;
    constructor(public url: string) {
      super();
    }
    ping() {}
    terminate() {
      this.readyState = 3;
    }
    close() {
      this.readyState = 3;
    }
  }
  const store = new MarketStore(["BTCUSDT"]);
  const made: FakeWS[] = [];
  const feed = new BinancePublicFeed(store, undefined, {
    wsFactory: (url: string) => {
      const w = new FakeWS(url);
      made.push(w);
      return w as any;
    },
  });
  try {
    feed.start();
    assert.equal(made.length, 1);
    const url = made[0].url;
    for (const needle of ["btcusdt@ticker", "btcusdt@aggTrade", "btcusdt@depth20@500ms", "kline_1m", "kline_5m", "kline_15m", "kline_1h", "kline_4h", "!forceOrder@arr"]) {
      assert.ok(url.includes(needle), `subscription missing: ${needle}`);
    }
    made[0].emit("open");
    assert.equal(store.ws_connected, true);

    // Drop the socket -> exponential-backoff reconnect must resubscribe identically
    made[0].emit("close");
    await new Promise((r) => setTimeout(r, 2600));
    assert.ok(made.length >= 2, "expected a reconnect attempt");
    assert.equal(made[made.length - 1].url, url, "reconnect must restore identical stream set");
    made[made.length - 1].emit("open");
    assert.equal(store.ws_connected, true);

    // After stop(), a further close must not resurrect sockets
    feed.stop();
    made[made.length - 1].emit("close");
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(made.length, 2);
  } finally {
    feed.stop();
  }
});

test("Phase 4 [stale data]: freshnessSummary reports age and never fabricates freshness", () => {
  const st = new SymbolState("BTCUSDT");
  const now = Date.now() / 1000;
  assert.equal(st.freshnessSummary(now).ticker_age_s, null);
  st.ticker_ts = now - 120;
  st.book_ts = now - 10;
  st.derivs_ts = now - 200;
  const f = st.freshnessSummary(now);
  assert.ok(f.ticker_age_s! > 100);
  assert.ok(f.book_age_s! < 15);
  assert.equal(f.derivs_fresh, false);
});

test("Phase 4 [stale exits]: manageOpenTrades never triggers price-based exits on stale ticker, but still honours time exits", async () => {
  closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p4-eng-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    const s = new Settings();
    s.venue = "binance-testnet";
    s.trading_enabled = true;
    s.exit_mode = "managed";
    s.be_trigger_r = 0;
    const eng = new Engine(s, { persistenceDir: dir });
    (eng.feed as any).pollVenueTicker = async () => {};

    let positionCalls = 0;
    (eng as any).privateClient = {
      getPositions: async () => {
        positionCalls++;
        return [];
      },
      getOpenOrders: async () => [],
      getWalletBalance: async () => ({ equity: 1000, available: 1000, unrealized_pnl: 0 }),
      getDualSidePosition: async () => false,
    };

    const now = Date.now() / 1000;
    const st = eng.store.get("BTCUSDT");
    st.ticker = { lastPrice: 47000, markPrice: 47000, bid1Price: 46990, ask1Price: 47010 };
    st.ticker_ts = now - 300; // stale: 5 minutes old, price below SL
    st.testnet_ticker = { lastPrice: 47000, bid1Price: 46990, ask1Price: 47010 };
    st.testnet_ticker_ts = now;

    eng.trades.push({
      id: 1, run_id: 1, decision_id: null, symbol: "BTCUSDT", side: "long", mode: "strict",
      status: "open", entry_mode: "taker", opened_ts: now - 600, closed_ts: null,
      ref_price: 50000, decision_price: 50000, entry_price: 50000, exit_price: null,
      qty: 0.1, notional: 5000, risk_usd: 100, ev_r: 0.2,
      sl_price: 49000, tp_price: 52000, exchange_sl_price: null, horizon_ts: null, horizon_min: 60,
      fees: 5, pnl_usdt: null, realized_pnl: null, r_multiple: null, r_mult: null,
      close_reason: null, entry_slip_bp: 0, exit_slip_bp: null, exit_fills: null,
      entry_wait_ms: 0, entry_latency_ms: 10, order_id: "e1", be_moved: false,
    } as any);

    // Stale ticker far below the stop -> must NOT attempt an exit
    await (eng as any).manageOpenTrades().catch(() => {});
    assert.equal(positionCalls, 0, "stale market data triggered a price-based exit");
    assert.equal(eng.trades[0].status, "open");

    // Fresh ticker below the stop -> managed stop exit IS attempted
    st.ticker_ts = Date.now() / 1000;
    await (eng as any).manageOpenTrades().catch(() => {});
    assert.ok(positionCalls > 0, "fresh stop breach did not reach exit path");

    // Stale ticker but horizon expired -> time exit still proceeds (time-based, not price-based)
    positionCalls = 0;
    const tr2 = { ...(eng.trades[0] as any), id: 2, status: "open", horizon_ts: now - 1, sl_price: 1 };
    eng.trades.push(tr2);
    st.ticker_ts = now - 300;
    await (eng as any).manageOpenTrades().catch(() => {});
    assert.ok(positionCalls > 0, "time-based exit was blocked by stale ticker");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4 [label integrity]: decision labels never read candles that close after the horizon, and gaps defer labelling", () => {
  closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p4-lbl-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    const s = new Settings();
    s.venue = "binance-testnet";
    const eng = new Engine(s, { persistenceDir: dir });
    const st = eng.store.get("BTCUSDT");

    // Decision at ts=1700000070.5s, horizon 10m -> endTs=1700001270.5
    // Eligible 1m bars: open >= ts and open+60s <= endTs -> opens 1700000100..1700001200 step 60? compute below
    const dTs = 1_700_000_070.5;
    const horizonMin = 10;
    const endTs = dTs + horizonMin * 60; // 1700001270.5
    // minute-aligned opens (seconds) strictly inside window
    const opensSec: number[] = [];
    for (let sec = Math.ceil(dTs / 60) * 60; sec * 1000 + 60_000 <= endTs * 1000; sec += 60) opensSec.push(sec);
    assert.ok(opensSec.length >= 8, `expected >=8 eligible 1m bars, got ${opensSec.length}`);

    // Flat-ish bars: entry 50000, all within +/-0.2% -> neither; last close slightly higher -> direction up
    opensSec.forEach((sec, i) => {
      const px = 50000 + i * 2;
      st.upsertBar("1", {
        t: sec * 1000, o: px - 5, h: px + 8, l: px - 9, c: px, v: 1, turnover: px, closed: true,
      });
    });
    // A bar that OPENS before endTs but CLOSES after it must be excluded even though its
    // prices would have triggered a stop if leaked in.
    const leakSec = Math.floor(endTs / 60) * 60; // opens <= endTs but closes after
    if (leakSec * 1000 + 60_000 > endTs * 1000) {
      st.upsertBar("1", {
        t: leakSec * 1000, o: 50000, h: 99999, l: 1, c: 99999, v: 1, turnover: 1, closed: true,
      });
    }

    const dec: any = {
      id: 5001, run_id: 1, ts: dTs, symbol: "BTCUSDT", decision_tf: "1", model_provider: "test",
      action: "flat", price: 50000, sl_bp: 50, tp_bp: 100, horizon_min: horizonMin,
      latency_ms: 1, error_kind: null, error_msg: null, issues_json: [], parsed_json: null,
      decision_json: { meta: { costs: { target_bp: 9, stop_bp: 17, neither_bp: 14 } } },
      state_json: { trend_by_timeframe: {} }, label_json: null, probe: null, probe_of: null,
      qset_version: "perp-v2",
    };
    eng.decisions.unshift(dec);
    (eng as any).labelPendingDecisions();

    assert.ok(dec.label_json, "expected decision to be labelled");
    assert.equal(dec.label_json.long_bracket, "neither");
    assert.equal(dec.label_json.short_bracket, "neither");
    assert.equal(dec.label_json.big_move, false, "post-horizon candle leaked into label");
    assert.equal(dec.label_json.direction, true);

    // Now remove one interior 1m bar -> coverage gap -> labelling must defer, not fabricate
    const dec2: any = { ...dec, id: 5002, ts: dTs + 86_400, label_json: null };
    const st2 = eng.store.get("ETHUSDT");
    const opens2 = opensSec.map((sec) => sec + 86_400);
    opens2.forEach((sec, i) => {
      if (i === 3) return; // punch a hole
      const px = 3000 + i;
      st2.upsertBar("1", { t: sec * 1000, o: px, h: px + 5, l: px - 5, c: px, v: 1, turnover: px, closed: true });
    });
    dec2.symbol = "ETHUSDT";
    dec2.ts = opens2[0] - 30; // decision 30s before first eligible bar
    dec2.decision_tf = "1";
    eng.decisions.unshift(dec2);
    (eng as any).labelPendingDecisions();
    assert.equal(dec2.label_json, null, "gapped 1m coverage produced a fabricated label");
    eng.stop();
  } finally {
    closeDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 4 [determinism]: identical historical bar inputs produce identical quantitative outputs", () => {
  const s = new Settings();
  s.bracket_mode = "vol";
  s.decision_tf = "5";
  const bars = makeSeries(400, 5, 50_000, 12);
  const run = () => {
    const store = new MarketStore(["BTCUSDT"]);
    const st = store.get("BTCUSDT");
    for (const b of bars) st.upsertBar("5", { ...b });
    return bracketGeometry(st, s);
  };
  const a = run();
  const b = run();
  assert.deepEqual(a, b);
  // baseRates identical on identical inputs
  const c1 = baseRates(bars, 24, 50, 100);
  const c2 = baseRates(bars.map((x) => ({ ...x })), 24, 50, 100);
  assert.deepEqual(c1, c2);
});
