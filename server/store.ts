export const TIMEFRAMES = ["1", "5", "15", "60", "240"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export interface Bar {
  t: number; // ms (bar open time)
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  turnover: number;
  closed: boolean;
}

export function barAsDict(b: Bar) {
  return {
    time: Math.floor(b.t / 1000),
    open: b.o,
    high: b.h,
    low: b.l,
    close: b.c,
    volume: b.v,
    closed: b.closed,
  };
}

export interface TradePrint {
  ts: number;
  side: "Buy" | "Sell";
  qty: number;
  price: number;
  notional: number;
}

export class SymbolState {
  symbol: string;
  bars: Record<string, Bar[]>;
  ticker: Record<string, any> = {};
  testnet_ticker: Record<string, any> = {};
  bidMap = new Map<number, number>();
  askMap = new Map<number, number>();
  bids: [number, number][] = [];
  asks: [number, number][] = [];
  book_ts = 0;
  ticker_ts = 0;
  testnet_ticker_ts = 0;
  derivs_ts = 0;
  missing_candle_gaps: Record<string, number> = {};
  trades: TradePrint[] = [];
  private flowBuckets = new Map<number, { buy: number; sell: number; count: number }>();
  private flowStartTs: number | null = null;
  liquidations: [number, string, number][] = []; // [ts_ms, side, notional]
  large_trades: [number, string, number, number, number][] = []; // [ts_ms, side, qty, price, notional]
  oi_history: [number, number][] = [];
  ls_ratio: [number, number, number][] = [];
  funding_history: [number, number][] = [];
  instrument: Record<string, any> = {};
  last_update = 0;

  constructor(symbol: string) {
    this.symbol = symbol;
    this.bars = Object.fromEntries(TIMEFRAMES.map((tf) => [tf, []]));
  }

  closedBars(tf: string): Bar[] {
    return (this.bars[tf] || []).filter((b) => b.closed);
  }

  closes(tf: string): number[] {
    return this.closedBars(tf).map((b) => b.c);
  }

  upsertBar(tf: string, incoming: Bar): { accepted: boolean; closedNewly: boolean; gapDetected: boolean; staleIgnored: boolean } {
    if (
      !Number.isFinite(incoming.t) ||
      incoming.t <= 0 ||
      !Number.isFinite(incoming.o) ||
      !Number.isFinite(incoming.h) ||
      !Number.isFinite(incoming.l) ||
      !Number.isFinite(incoming.c) ||
      !Number.isFinite(incoming.v) ||
      incoming.o <= 0 ||
      incoming.c <= 0 ||
      incoming.h < incoming.l
    ) {
      return { accepted: false, closedNewly: false, gapDetected: false, staleIgnored: false };
    }

    const bars = this.bars[tf] || (this.bars[tf] = []);
    const tfMs = Math.max(60_000, (Number(tf) || 1) * 60_000);
    const idx = bars.findIndex((b) => b.t === incoming.t);

    if (idx >= 0) {
      const existing = bars[idx];
      // Closed candles are final: never overwrite them with unclosed ticks or
      // conflicting re-writes, so historical inputs stay deterministic.
      if (existing.closed) {
        return { accepted: false, closedNewly: false, gapDetected: false, staleIgnored: true };
      }
      const closedNewly = incoming.closed;
      bars[idx] = { ...incoming, closed: incoming.closed };
      this.last_update = Date.now() / 1000;
      return { accepted: true, closedNewly, gapDetected: false, staleIgnored: false };
    }

    // Check if incoming bar is older than existing closed bars
    const last = bars[bars.length - 1];
    if (last && incoming.t < last.t) {
      // Ignore out-of-order stale frame behind already-closed bar unless inserting missing historical gap
      if (bars.some((b) => b.t > incoming.t && b.closed) && !incoming.closed) {
        return { accepted: false, closedNewly: false, gapDetected: false, staleIgnored: true };
      }
      bars.push(incoming);
      bars.sort((a, b) => a.t - b.t);
      const maxBars = tf === "1" ? 1500 : 1000;
      if (bars.length > maxBars) bars.splice(0, bars.length - maxBars);
      let gaps = 0;
      for (let i = 1; i < bars.length; i++) {
        if (bars[i].t - bars[i - 1].t > tfMs * 1.5) gaps++;
      }
      this.missing_candle_gaps[tf] = gaps;
      this.last_update = Date.now() / 1000;
      return { accepted: true, closedNewly: false, gapDetected: false, staleIgnored: false };
    }

    let gapDetected = false;
    if (last && incoming.t - last.t > tfMs * 1.5) {
      gapDetected = true;
      this.missing_candle_gaps[tf] = (this.missing_candle_gaps[tf] || 0) + 1;
    }

    bars.push(incoming);
    const maxBars = tf === "1" ? 1500 : 1000;
    if (bars.length > maxBars) bars.splice(0, bars.length - maxBars);
    this.last_update = Date.now() / 1000;
    return { accepted: true, closedNewly: incoming.closed, gapDetected, staleIgnored: false };
  }

  freshnessSummary(nowSec = Date.now() / 1000) {
    return {
      ticker_age_s: this.ticker_ts > 0 ? Math.round((nowSec - this.ticker_ts) * 10) / 10 : null,
      book_age_s: this.book_ts > 0 ? Math.round((nowSec - this.book_ts) * 10) / 10 : null,
      derivs_age_s: this.derivs_ts > 0 ? Math.round((nowSec - this.derivs_ts) * 10) / 10 : null,
      testnet_age_s: this.testnet_ticker_ts > 0 ? Math.round((nowSec - this.testnet_ticker_ts) * 10) / 10 : null,
      derivs_fresh: this.derivs_ts > 0 && nowSec - this.derivs_ts <= 120,
    };
  }

  addTrade(ts: number, side: "Buy" | "Sell", qty: number, price: number, largeThr: number): void {
    if (!Number.isFinite(ts) || !Number.isFinite(qty) || !Number.isFinite(price) || qty <= 0 || price <= 0) return;
    const notional = qty * price;
    this.trades.push({ ts, side, qty, price, notional });
    if (this.trades.length > 6000) this.trades.splice(0, this.trades.length - 6000);

    if (this.flowStartTs === null || ts < this.flowStartTs) this.flowStartTs = ts;
    const sec = Math.floor(ts / 1000);
    let bucket = this.flowBuckets.get(sec);
    if (!bucket) {
      bucket = { buy: 0, sell: 0, count: 0 };
      this.flowBuckets.set(sec, bucket);
    }
    if (side === "Buy") bucket.buy += notional;
    else bucket.sell += notional;
    bucket.count++;

    if (this.flowBuckets.size > 4500) {
      const expireSec = Math.floor((Date.now() - 70 * 60_000) / 1000);
      for (const k of this.flowBuckets.keys()) {
        if (k < expireSec) this.flowBuckets.delete(k);
      }
      if (this.flowBuckets.size > 4500) {
        const sortedKeys = Array.from(this.flowBuckets.keys()).sort((a, b) => a - b);
        const dropCount = this.flowBuckets.size - 4200;
        for (let i = 0; i < dropCount; i++) {
          this.flowBuckets.delete(sortedKeys[i]);
        }
      }
      let minBucketSec: number | null = null;
      for (const k of this.flowBuckets.keys()) {
        if (minBucketSec === null || k < minBucketSec) minBucketSec = k;
      }
      this.flowStartTs = minBucketSec !== null ? minBucketSec * 1000 : (this.trades.length ? this.trades[0].ts : null);
    }

    if (notional >= largeThr) {
      this.large_trades.push([ts, side, qty, price, notional]);
      if (this.large_trades.length > 200) this.large_trades.splice(0, this.large_trades.length - 200);
    }
    this.last_update = Date.now() / 1000;
  }

  flowCoverageStartTs(): number | null {
    return this.flowStartTs ?? (this.trades.length ? this.trades[0].ts : null);
  }

  flowWindow(minutes: number) {
    const cutoff = Date.now() - minutes * 60_000;
    let buy = 0;
    let sell = 0;
    let count = 0;
    if (this.flowBuckets.size > 0) {
      const cutoffSec = Math.floor(cutoff / 1000);
      for (const [sec, b] of this.flowBuckets) {
        if (sec >= cutoffSec) {
          buy += b.buy;
          sell += b.sell;
          count += b.count;
        }
      }
    } else {
      // trades are appended in arrival order, which is not guaranteed to be
      // time-sorted (REST fallback can append older prints after newer ones),
      // so scan the whole buffer instead of breaking on the first old print.
      for (const tr of this.trades) {
        if (tr.ts < cutoff) continue;
        count++;
        if (tr.side === "Buy") buy += tr.notional;
        else sell += tr.notional;
      }
    }
    const total = buy + sell;
    return {
      buy_usd: Math.round(buy),
      sell_usd: Math.round(sell),
      cvd_usd: Math.round(buy - sell),
      imbalance: total > 0 ? Math.round(((buy - sell) / total) * 10000) / 10000 : 0,
      trades: count,
    };
  }

  liqWindow(minutes: number) {
    const cutoff = Date.now() - minutes * 60_000;
    let longLiq = 0;
    let shortLiq = 0;
    let count = 0;
    for (const [ts, side, notional] of this.liquidations) {
      if (ts < cutoff) continue;
      count++;
      if (side === "Buy") longLiq += notional;
      else shortLiq += notional;
    }
    return {
      long_liq_usd: Math.round(longLiq),
      short_liq_usd: Math.round(shortLiq),
      total_usd: Math.round(longLiq + shortLiq),
      count,
    };
  }
}

export class MarketStore {
  symbols: string[];
  state: Record<string, SymbolState> = {};
  ws_connected = false;
  ws_messages = 0;
  ws_last_msg = 0;
  data_errors: { ts: number; source: string; msg: string }[] = [];
  context: {
    news: any[];
    macro: Record<string, any>;
    fear_greed: any;
    universe: any[];
    universe_map: any[];
    universe_all: any[];
    universe_ts: number | null;
    macro_ts: number | null;
    fear_greed_ts: number | null;
    news_ts: number | null;
  } = {
    news: [],
    macro: {},
    fear_greed: null,
    universe: [],
    universe_map: [],
    universe_all: [],
    universe_ts: null,
    macro_ts: null,
    fear_greed_ts: null,
    news_ts: null,
  };

  constructor(symbols: string[]) {
    this.symbols = [...symbols];
    for (const s of symbols) {
      this.state[s] = new SymbolState(s);
    }
  }

  get(symbol: string): SymbolState {
    if (!this.state[symbol]) this.state[symbol] = new SymbolState(symbol);
    return this.state[symbol];
  }

  recordError(source: string, msg: string): void {
    this.data_errors.push({ ts: Date.now() / 1000, source, msg: msg.slice(0, 240) });
    if (this.data_errors.length > 80) this.data_errors.splice(0, this.data_errors.length - 80);
  }
}
