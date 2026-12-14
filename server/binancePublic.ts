import WebSocket from "ws";
import { MarketStore, TIMEFRAMES, type Bar } from "./store.ts";

export const MAINNET_REST = "https://fapi.binance.com";
export const TESTNET_REST = "https://testnet.binancefuture.com";
export const MAINNET_WS = "wss://fstream.binance.com/stream";
export const MAX_SYMBOLS = 30;
export const THIN_DEPTH_USD = 5000;

export type BarCloseCallback = (symbol: string, tf: string, bar?: Bar) => void | Promise<void>;

const TF_TO_INTERVAL: Record<string, string> = {
  "1": "1m",
  "5": "5m",
  "15": "15m",
  "60": "1h",
  "240": "4h",
};
const INTERVAL_TO_TF: Record<string, string> = Object.fromEntries(
  Object.entries(TF_TO_INTERVAL).map(([tf, iv]) => [iv, tf])
);

async function binanceGet(base: string, path: string, params: Record<string, string | number> = {}): Promise<any> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const url = `${base}${path}${qs.toString() ? `?${qs.toString()}` : ""}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  let data: any;
  try {
    data = await res.json();
  } catch {
    data = { msg: `Non-JSON HTTP ${res.status}` };
  }
  if (!res.ok) {
    throw new Error(`${path} HTTP ${res.status}: ${data?.msg || JSON.stringify(data)}`);
  }
  return data;
}

const listedCache = new Map<string, { ts: number; map: Record<string, string> }>();
const depthCache = new Map<string, { ts: number; data: any }>();

export async function listedPerps(base: string): Promise<Record<string, string>> {
  const hit = listedCache.get(base);
  if (hit && Date.now() - hit.ts < 3600_000 && Object.keys(hit.map).length > 0) return hit.map;
  const out: Record<string, string> = {};
  const data = await binanceGet(base, "/fapi/v1/exchangeInfo");
  for (const it of data.symbols || []) {
    if (it.status === "TRADING" && it.quoteAsset === "USDT" && String(it.contractType || "").includes("PERPETUAL")) {
      out[it.symbol] = it.underlyingType || "COIN";
    }
  }
  if (Object.keys(out).length > 0) {
    listedCache.set(base, { ts: Date.now(), map: out });
  }
  return out;
}

export async function venueDepth(symbol: string, thinUsd = THIN_DEPTH_USD, venueRest = TESTNET_REST) {
  const key = `${venueRest}|${symbol}`;
  const hit = depthCache.get(key);
  if (hit && Date.now() - hit.ts < 120_000) return hit.data;
  let out: any;
  try {
    const res = await binanceGet(venueRest, "/fapi/v1/depth", { symbol, limit: 100 });
    const bids: [number, number][] = (res.bids || []).map((r: any) => [Number(r[0]), Number(r[1])]);
    const asks: [number, number][] = (res.asks || []).map((r: any) => [Number(r[0]), Number(r[1])]);
    if (!bids.length || !asks.length) {
      out = { ok: false, reason: "empty book" };
    } else {
      const mid = (bids[0][0] + asks[0][0]) / 2;
      const lim = mid * 0.002;
      const b = bids.reduce((acc, [p, q]) => (mid - p <= lim ? acc + p * q : acc), 0);
      const a = asks.reduce((acc, [p, q]) => (p - mid <= lim ? acc + p * q : acc), 0);
      out = {
        ok: true,
        bid_usd_20bp: Math.round(b),
        ask_usd_20bp: Math.round(a),
        spread_bp: Math.round(((asks[0][0] - bids[0][0]) / mid) * 1e4 * 100) / 100,
        thin: Math.min(a, b) < thinUsd,
      };
    }
  } catch (err: any) {
    out = { ok: false, reason: String(err?.message || err).slice(0, 140) };
  }
  depthCache.set(key, { ts: Date.now(), data: out });
  return out;
}

export async function universeCandidates(universe: any[], selected: string[], thinUsd = THIN_DEPTH_USD, venueRest = TESTNET_REST) {
  const [main, test] = await Promise.all([
    listedPerps(MAINNET_REST).catch(() => ({} as Record<string, string>)),
    listedPerps(venueRest).catch(() => ({} as Record<string, string>)),
  ]);
  const bySym = new Map<string, any>(universe.map((u) => [u.symbol, u]));
  const syms = Array.from(new Set([...selected, ...bySym.keys()]));
  const depths = await Promise.all(
    syms.slice(0, 60).map((s) => (s in test || !Object.keys(test).length ? venueDepth(s, thinUsd, venueRest) : Promise.resolve(null)))
  );
  return syms.map((sym, i) => {
    const u = bySym.get(sym) || {};
    const book = depths[i] || { ok: false, reason: "not checked" };
    const uType = String(main[sym] || u.asset_type || "crypto").toLowerCase();
    return {
      symbol: sym,
      base: sym.replace(/USDT$/, ""),
      turnover24h: Number(u.turnover24h || 0),
      pct24h: Number(u.pct24h || 0),
      last: u.last ?? null,
      asset_type: uType === "coin" ? "crypto" : uType,
      mainnet: sym in main,
      testnet: sym in test,
      depth: book,
      testnet_book: book,
      selected: selected.includes(sym),
      active: selected.includes(sym),
    };
  });
}

export async function validateSymbols(symbols: string[], venueRest = TESTNET_REST): Promise<string[]> {
  const errs: string[] = [];
  if (!symbols.length) errs.push("pick at least one market");
  if (symbols.length > MAX_SYMBOLS) errs.push(`max ${MAX_SYMBOLS} markets`);
  const clean = symbols.map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (new Set(clean).size !== clean.length) errs.push("duplicate symbols in list");

  try {
    const [main, venue] = await Promise.all([listedPerps(MAINNET_REST), listedPerps(venueRest)]);
    if (Object.keys(main).length > 0) {
      const missMain = clean.filter((s) => !(s in main));
      if (missMain.length) errs.push(`not a trading USDT perpetual on Binance mainnet: ${missMain.join(", ")}`);
    }
    if (Object.keys(venue).length > 0) {
      const missVenue = clean.filter((s) => !(s in venue));
      if (missVenue.length) errs.push(`not listed on active Binance order venue: ${missVenue.join(", ")}`);
    }
  } catch (err: any) {
    errs.push(`exchangeInfo lookup failed: ${String(err?.message || err)}`);
  }
  return errs;
}

export function normalizeBinanceBars(rawRows: any[], tf: string, nowMs = Date.now()): Bar[] {
  const tfMs = Math.max(60_000, (Number(tf) || 1) * 60_000);
  const byT = new Map<number, Bar>();
  for (const r of rawRows || []) {
    const t = Number(r[0]);
    const o = Number(r[1]);
    const h = Number(r[2]);
    const l = Number(r[3]);
    const c = Number(r[4]);
    const v = Number(r[5]);
    const turnover = Number(r[7] ?? 0);
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c) || o <= 0 || c <= 0 || h < l) {
      continue;
    }
    const closeTimeMs = Number(r[6]);
    const closed = Number.isFinite(closeTimeMs) && closeTimeMs > 0 ? closeTimeMs < nowMs : t + tfMs <= nowMs;
    byT.set(t, { t, o, h, l, c, v: Number.isFinite(v) ? v : 0, turnover: Number.isFinite(turnover) ? turnover : 0, closed });
  }
  return Array.from(byT.values()).sort((a, b) => a.t - b.t);
}

export class BinancePublicFeed {
  store: MarketStore;
  venueRest: string;
  onBarClose: BarCloseCallback[] = [];
  onDiagnostic?: (source: string, msg: string, level?: "info" | "warn" | "error") => void;
  private stopped = false;
  private sockets = new Set<WebSocket>();
  private socketMeta = new Map<WebSocket, { batch: string[]; lastMsgSec: number }>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempts = 0;
  private wsFactory: (url: string) => WebSocket;
  private generation = 0;

  constructor(
    store: MarketStore,
    venueRest = TESTNET_REST,
    opts: {
      wsFactory?: (url: string) => WebSocket;
      onDiagnostic?: (source: string, msg: string, level?: "info" | "warn" | "error") => void;
    } = {}
  ) {
    this.store = store;
    this.venueRest = venueRest;
    this.wsFactory = opts.wsFactory || ((url: string) => new WebSocket(url));
    this.onDiagnostic = opts.onDiagnostic;
  }

  private reportError(source: string, err: unknown) {
    const msg = String((err as any)?.message || err);
    this.store.recordError(source, msg);
    this.onDiagnostic?.(source, msg, "error");
  }

  async warmup(): Promise<void> {
    try {
      const data = await binanceGet(MAINNET_REST, "/fapi/v1/exchangeInfo");
      for (const it of data.symbols || []) {
        if (this.store.symbols.includes(it.symbol)) {
          this.store.get(it.symbol).instrument = it;
        }
      }
    } catch (err) {
      this.reportError("binance_exchange_info", err);
    }

    await Promise.all([this.pollUniverse(), this.pollVenueTickers()]);

    const nowSec = Date.now() / 1000;
    for (const sym of this.store.symbols) {
      const st = this.store.get(sym);
      if (st.ticker_ts === 0 && Number(st.ticker?.lastPrice || 0) > 0) {
        st.ticker_ts = nowSec;
      }
    }

    const syms = [...this.store.symbols];
    for (let i = 0; i < syms.length; i += 3) {
      await Promise.all(syms.slice(i, i + 3).map((s) => this.warmSymbol(s)));
    }
  }

  async warmSymbol(symbol: string): Promise<void> {
    const st = this.store.get(symbol);
    await Promise.all(
      TIMEFRAMES.map(async (tf) => {
        try {
          const interval = TF_TO_INTERVAL[tf] || "1m";
          const res = await binanceGet(MAINNET_REST, "/fapi/v1/klines", {
            symbol,
            interval,
            limit: tf === "1" ? 1000 : 500,
          });
          const normalized = normalizeBinanceBars(res || [], tf, Date.now());
          if (normalized.length) {
            st.bars[tf] = normalized;
            // Check gaps in historical warmup
            const tfMs = (Number(tf) || 1) * 60_000;
            let gaps = 0;
            for (let i = 1; i < normalized.length; i++) {
              if (normalized[i].t - normalized[i - 1].t > tfMs * 1.5) gaps++;
            }
            if (gaps > 0) {
              st.missing_candle_gaps[tf] = gaps;
              this.onDiagnostic?.("market_data_gap", `${symbol} ${interval} history has ${gaps} candle gap(s)`, "warn");
            }
          }
        } catch (err) {
          this.reportError(`kline_warmup:${symbol}:${tf}`, err);
        }
      })
    );
    await this.pollDerivs(symbol, true);
  }

  async pollUniverse(): Promise<void> {
    try {
      const [tickers, info] = await Promise.all([
        binanceGet(MAINNET_REST, "/fapi/v1/ticker/24hr"),
        listedPerps(MAINNET_REST).catch(() => ({} as Record<string, string>)),
      ]);
      const rows = (Array.isArray(tickers) ? tickers : [])
        .filter((t: any) => String(t.symbol || "").endsWith("USDT") && (!Object.keys(info).length || t.symbol in info))
        .map((t: any) => ({
          symbol: t.symbol,
          base: String(t.symbol).replace(/USDT$/, ""),
          last: Number(t.lastPrice || 0),
          pct24h: Number(t.priceChangePercent || 0),
          turnover24h: Number(t.quoteVolume || 0),
          asset_type: String(info[t.symbol] || "crypto").toLowerCase() === "coin" ? "crypto" : String(info[t.symbol] || "crypto").toLowerCase(),
        }))
        .sort((a, b) => b.turnover24h - a.turnover24h);

      if (rows.length) {
        this.store.context.universe_all = rows;
        this.store.context.universe_map = rows.slice(0, 200);
        this.store.context.universe = rows.slice(0, 60);
        this.store.context.universe_ts = Date.now() / 1000;

        const nowSec = Date.now() / 1000;
        for (const r of rows) {
          if (this.store.symbols.includes(r.symbol)) {
            const st = this.store.get(r.symbol);
            st.ticker = {
              ...st.ticker,
              lastPrice: st.ticker.lastPrice ?? r.last,
              price24hPcnt: r.pct24h / 100,
              turnover24h: r.turnover24h,
            };
            if (r.last > 0 && st.ticker_ts === 0) {
              st.ticker_ts = nowSec;
              st.last_update = Math.max(st.last_update, nowSec);
            }
          }
        }
      }
    } catch (err) {
      this.reportError("binance_universe", err);
    }
  }

  async pollVenueTicker(symbol: string): Promise<void> {
    if (this.venueRest === MAINNET_REST) {
      const st = this.store.state[symbol];
      if (st?.ticker?.lastPrice) {
        st.testnet_ticker = { ...st.ticker };
        st.testnet_ticker_ts = st.ticker_ts || Date.now() / 1000;
      }
      return;
    }
    try {
      const b = await binanceGet(this.venueRest, "/fapi/v1/ticker/bookTicker", { symbol });
      if (b) {
        const st = this.store.get(symbol);
        const bid = Number(b.bidPrice || 0);
        const ask = Number(b.askPrice || 0);
        const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(st.ticker.lastPrice || 0);
        st.testnet_ticker = {
          lastPrice: mid || undefined,
          bid1Price: bid || undefined,
          ask1Price: ask || undefined,
        };
        st.testnet_ticker_ts = Date.now() / 1000;
      }
    } catch (err) {
      this.reportError(`binance_venue_ticker:${symbol}`, err);
    }
  }

  async pollVenueTickers(): Promise<void> {
    if (this.venueRest === MAINNET_REST) {
      for (const sym of this.store.symbols) {
        const st = this.store.get(sym);
        if (st.ticker.lastPrice) {
          st.testnet_ticker = { ...st.ticker };
          st.testnet_ticker_ts = st.ticker_ts || Date.now() / 1000;
        }
      }
      return;
    }
    try {
      const books = await binanceGet(this.venueRest, "/fapi/v1/ticker/bookTicker");
      const bookBySym = new Map<string, any>((Array.isArray(books) ? books : []).map((b: any) => [b.symbol, b]));
      for (const sym of this.store.symbols) {
        const b = bookBySym.get(sym);
        if (b) {
          const st = this.store.get(sym);
          const bid = Number(b.bidPrice || 0);
          const ask = Number(b.askPrice || 0);
          const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(st.ticker.lastPrice || 0);
          st.testnet_ticker = {
            lastPrice: mid || undefined,
            bid1Price: bid || undefined,
            ask1Price: ask || undefined,
          };
          st.testnet_ticker_ts = Date.now() / 1000;
        }
      }
    } catch (err) {
      this.reportError("binance_venue_tickers", err);
    }
  }

  async pollDerivs(symbol: string, fullHistory = false): Promise<void> {
    const st = this.store.get(symbol);
    let anySuccess = false;

    const tasks = [
      binanceGet(MAINNET_REST, "/fapi/v1/premiumIndex", { symbol })
        .then((res) => {
          if (res && res.markPrice) {
            st.ticker = {
              ...st.ticker,
              markPrice: Number(res.markPrice),
              indexPrice: Number(res.indexPrice),
              fundingRate: Number(res.lastFundingRate),
              nextFundingTime: Number(res.nextFundingTime),
            };
            anySuccess = true;
          }
        })
        .catch((err) => this.reportError(`premium_index:${symbol}`, err)),

      binanceGet(MAINNET_REST, "/fapi/v1/openInterest", { symbol })
        .then((oi) => {
          if (oi && oi.openInterest) {
            const mark = Number(st.ticker.markPrice || st.ticker.lastPrice || 0);
            st.ticker = {
              ...st.ticker,
              openInterest: Number(oi.openInterest),
              openInterestValue: mark > 0 ? Number(oi.openInterest) * mark : st.ticker.openInterestValue,
            };
            anySuccess = true;
          }
        })
        .catch((err) => this.reportError(`open_interest:${symbol}`, err)),

      binanceGet(MAINNET_REST, "/futures/data/openInterestHist", {
        symbol,
        period: "5m",
        limit: fullHistory || !st.oi_history.length ? 96 : 12,
      })
        .then((hist) => {
          if (Array.isArray(hist) && hist.length) {
            const merged = new Map<number, number>(st.oi_history);
            for (const row of hist) {
              const ts = Number(row.timestamp);
              const val = Number(row.sumOpenInterestValue || row.sumOpenInterest || 0);
              if (Number.isFinite(ts) && Number.isFinite(val) && val > 0) merged.set(ts, val);
            }
            st.oi_history = Array.from(merged.entries()).sort((a, b) => a[0] - b[0]).slice(-200);
            anySuccess = true;
          }
        })
        .catch((err) => this.reportError(`oi_hist:${symbol}`, err)),

      binanceGet(MAINNET_REST, "/futures/data/globalLongShortAccountRatio", {
        symbol,
        period: "5m",
        limit: fullHistory || !st.ls_ratio.length ? 48 : 8,
      })
        .then((ls) => {
          if (Array.isArray(ls) && ls.length) {
            const merged = new Map<number, [number, number, number]>(st.ls_ratio.map((x) => [x[0], x]));
            for (const row of ls) {
              const ts = Number(row.timestamp);
              const longAcc = Number(row.longAccount);
              const shortAcc = Number(row.shortAccount);
              if (Number.isFinite(ts) && Number.isFinite(longAcc) && Number.isFinite(shortAcc)) {
                merged.set(ts, [ts, longAcc, shortAcc]);
              }
            }
            st.ls_ratio = Array.from(merged.values()).sort((a, b) => a[0] - b[0]).slice(-120);
            anySuccess = true;
          }
        })
        .catch((err) => this.reportError(`ls_ratio:${symbol}`, err)),

      binanceGet(MAINNET_REST, "/fapi/v1/fundingRate", {
        symbol,
        limit: fullHistory || !st.funding_history.length ? 21 : 5,
      })
        .then((fr) => {
          if (Array.isArray(fr) && fr.length) {
            const merged = new Map<number, number>(st.funding_history);
            for (const row of fr) {
              const ts = Number(row.fundingTime);
              const rate = Number(row.fundingRate);
              if (Number.isFinite(ts) && Number.isFinite(rate)) merged.set(ts, rate);
            }
            st.funding_history = Array.from(merged.entries()).sort((a, b) => a[0] - b[0]).slice(-48);
            anySuccess = true;
          }
        })
        .catch((err) => this.reportError(`funding_rate:${symbol}`, err)),
    ];

    await Promise.allSettled(tasks);
    if (anySuccess) {
      st.derivs_ts = Date.now() / 1000;
    }
  }

  private batchTimers = new Set<ReturnType<typeof setTimeout>>();

  start() {
    this.stopped = false;
    this.generation++;
    this.reconnectAttempts = 0;
    this.connectWs();

    let pollCount = 0;
    const tick = async () => {
      if (this.stopped) return;
      pollCount++;
      try {
        const syms = [...this.store.symbols];
        const concurrency = 4;
        for (let i = 0; i < syms.length; i += concurrency) {
          if (this.stopped) return;
          await Promise.all(syms.slice(i, i + concurrency).map((sym) => this.pollDerivs(sym)));
        }
        await this.pollVenueTickers();
        if (pollCount % 4 === 0) await this.pollUniverse();
      } catch (err) {
        this.reportError("derivs_poll_loop", err);
      }
      if (!this.stopped) {
        this.pollTimer = setTimeout(tick, 30_000);
      }
    };
    this.pollTimer = setTimeout(tick, 15_000);
  }

  handleWsMessage(rawStr: string) {
    let msg: any;
    try {
      msg = JSON.parse(rawStr);
    } catch {
      return;
    }
    const data = msg?.data ?? msg;
    if (!data || typeof data !== "object") return;

    this.store.ws_messages++;
    this.store.ws_last_msg = Date.now() / 1000;

    if (data.e === "24hrTicker") {
      const sym = String(data.s || "");
      if (!sym) return;
      const st = this.store.get(sym);
      const last = Number(data.c);
      if (!Number.isFinite(last) || last <= 0) return;
      const eventTime = Number(data.E || Date.now());
      if (eventTime > Date.now() + 120_000) return; // reject absurd future timestamp
      st.ticker = {
        ...st.ticker,
        lastPrice: last,
        price24hPcnt: Number(data.P || 0) / 100,
        highPrice24h: Number(data.h || st.ticker.highPrice24h || 0),
        lowPrice24h: Number(data.l || st.ticker.lowPrice24h || 0),
        volume: Number(data.v || 0),
        turnover24h: Number(data.q || 0),
      };
      st.ticker_ts = Date.now() / 1000;
      st.last_update = st.ticker_ts;
    } else if (data.e === "depthUpdate") {
      const sym = String(data.s || "");
      if (!sym) return;
      const st = this.store.get(sym);
      const bids: [number, number][] = (data.b || [])
        .map((lvl: any) => [Number(lvl[0]), Number(lvl[1])] as [number, number])
        .filter(([p, q]: [number, number]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0)
        .sort((a: [number, number], b: [number, number]) => b[0] - a[0])
        .slice(0, 20);
      const asks: [number, number][] = (data.a || [])
        .map((lvl: any) => [Number(lvl[0]), Number(lvl[1])] as [number, number])
        .filter(([p, q]: [number, number]) => Number.isFinite(p) && Number.isFinite(q) && p > 0 && q > 0)
        .sort((a: [number, number], b: [number, number]) => a[0] - b[0])
        .slice(0, 20);
      if (bids.length && asks.length && bids[0][0] < asks[0][0]) {
        st.bids = bids;
        st.asks = asks;
        st.book_ts = Date.now() / 1000;
        st.ticker = {
          ...st.ticker,
          bid1Price: bids[0][0],
          ask1Price: asks[0][0],
        };
        st.last_update = st.book_ts;
      }
    } else if (data.e === "aggTrade") {
      const sym = String(data.s || "");
      if (!sym) return;
      const st = this.store.get(sym);
      const ts = Number(data.T || data.E || Date.now());
      const px = Number(data.p);
      const qty = Number(data.q);
      const side: "Buy" | "Sell" = data.m ? "Sell" : "Buy"; // m=true => buyer was maker => taker SELL
      st.addTrade(ts, side, qty, px, 25_000);
      if (Number.isFinite(px) && px > 0 && ts <= Date.now() + 120_000) {
        st.ticker = { ...st.ticker, lastPrice: px };
        st.ticker_ts = Date.now() / 1000;
      }
    } else if (data.e === "forceOrder" && data.o) {
      const o = data.o;
      const sym = String(o.s || "");
      if (!this.store.symbols.includes(sym)) return;
      const st = this.store.get(sym);
      const ts = Number(o.T || data.E || Date.now());
      const px = Number(o.ap || o.p || 0);
      const qty = Number(o.q || 0);
      const notional = px * qty;
      // SELL forceOrder = liquidated LONG; BUY forceOrder = liquidated SHORT
      const liqPosSide = o.S === "SELL" ? "Buy" : "Sell";
      if (Number.isFinite(notional) && notional > 0) {
        st.liquidations.push([ts, liqPosSide, notional]);
        if (st.liquidations.length > 300) st.liquidations.splice(0, st.liquidations.length - 300);
      }
    } else if (data.e === "kline" && data.k) {
      const k = data.k;
      const sym = String(data.s || k.s || "");
      const tf = INTERVAL_TO_TF[String(k.i || "")];
      if (!sym || !tf) return;
      const st = this.store.get(sym);
      const bar: Bar = {
        t: Number(k.t),
        o: Number(k.o),
        h: Number(k.h),
        l: Number(k.l),
        c: Number(k.c),
        v: Number(k.v),
        turnover: Number(k.q || 0),
        closed: Boolean(k.x),
      };
      const res = st.upsertBar(tf, bar);
      if (Number.isFinite(bar.c) && bar.c > 0 && st.ticker_ts === 0) {
        st.ticker = { ...st.ticker, lastPrice: bar.c };
        st.ticker_ts = Date.now() / 1000;
      }
      if (res.gapDetected) {
        this.onDiagnostic?.("market_data_gap", `${sym} ${k.i} candle gap detected`, "warn");
      }
      if (res.closedNewly) {
        for (const cb of this.onBarClose) {
          Promise.resolve(cb(sym, tf, bar)).catch((err) => {
            this.reportError(`bar_close_cb:${sym}:${tf}`, err);
          });
        }
      }
    }
  }

  private scheduleReconnect(gen: number) {
    if (this.stopped || gen !== this.generation || this.reconnectTimer) return;
    const exp = Math.min(30_000, 1000 * 2 ** this.reconnectAttempts);
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && gen === this.generation) {
        this.connectWs();
      }
    }, exp + jitter);
  }

  private openSocketBatch(batch: string[], gen: number) {
    if (this.stopped || gen !== this.generation) return;
    const wsUrl = `${MAINNET_WS}?streams=${batch.join("/")}`;
    const ws = this.wsFactory(wsUrl);
    const meta = { batch, lastMsgSec: 0 };
    this.sockets.add(ws);
    this.socketMeta.set(ws, meta);

    ws.on("open", () => {
      if (this.stopped || gen !== this.generation) {
        try { ws.close(); } catch {}
        return;
      }
      const nowSec = Date.now() / 1000;
      meta.lastMsgSec = nowSec;
      this.store.ws_connected = true;
      this.store.ws_last_msg = nowSec;
      this.reconnectAttempts = 0;
    });

    ws.on("message", (buf: WebSocket.RawData) => {
      if (this.stopped || gen !== this.generation) return;
      meta.lastMsgSec = Date.now() / 1000;
      this.handleWsMessage(buf.toString());
    });

    ws.on("error", (err: Error) => {
      if (this.stopped || gen !== this.generation) return;
      this.reportError("binance_public_ws", err);
    });

    ws.on("close", () => {
      this.sockets.delete(ws);
      this.socketMeta.delete(ws);
      if (this.sockets.size === 0) {
        this.store.ws_connected = false;
      }
      if (!this.stopped && gen === this.generation && this.sockets.size === 0) {
        this.scheduleReconnect(gen);
      } else if (!this.stopped && gen === this.generation) {
        const exp = Math.min(30_000, 1500 * 2 ** Math.min(4, this.reconnectAttempts++));
        const jitter = Math.floor(Math.random() * 500);
        const timer = setTimeout(() => {
          this.batchTimers.delete(timer);
          if (!this.stopped && gen === this.generation) {
            this.openSocketBatch(batch, gen);
          }
        }, exp + jitter);
        this.batchTimers.add(timer);
      }
    });
  }

  private connectWs() {
    if (this.stopped) return;
    const gen = this.generation;
    for (const old of this.sockets) {
      try {
        old.removeAllListeners();
        old.terminate?.();
        old.close();
      } catch {}
    }
    this.sockets.clear();
    this.socketMeta.clear();

    const streamNames: string[] = [];
    for (const sym of this.store.symbols) {
      const lower = sym.toLowerCase();
      streamNames.push(`${lower}@ticker`, `${lower}@aggTrade`, `${lower}@depth20@500ms`);
      for (const tf of TIMEFRAMES) {
        streamNames.push(`${lower}@kline_${TF_TO_INTERVAL[tf]}`);
      }
    }
    streamNames.push("!forceOrder@arr");

    // Binance combined stream limit is 1024 streams; chunk into batches of 180 for URL safety
    const chunkSize = 180;
    const batches: string[][] = [];
    for (let i = 0; i < streamNames.length; i += chunkSize) {
      batches.push(streamNames.slice(i, i + chunkSize));
    }

    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }

    for (const batch of batches) {
      this.openSocketBatch(batch, gen);
    }

    this.pingTimer = setInterval(() => {
      if (this.stopped || gen !== this.generation) return;
      const nowSec = Date.now() / 1000;
      for (const [ws, meta] of Array.from(this.socketMeta.entries())) {
        if (meta.lastMsgSec > 0 && nowSec - meta.lastMsgSec > 45) {
          this.reportError("binance_public_ws", new Error("Public market WebSocket silent >45s; reconnecting socket"));
          this.sockets.delete(ws);
          this.socketMeta.delete(ws);
          try {
            ws.removeAllListeners();
            ws.terminate?.();
            ws.close();
          } catch {}
          if (this.sockets.size === 0) this.store.ws_connected = false;
          this.openSocketBatch(meta.batch, gen);
          continue;
        }
        try {
          if (typeof ws.ping === "function" && ws.readyState === WebSocket.OPEN) ws.ping();
        } catch {}
      }
    }, 20_000);
  }

  stop() {
    this.stopped = true;
    this.generation++;
    this.store.ws_connected = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const t of this.batchTimers) clearTimeout(t);
    this.batchTimers.clear();
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    for (const ws of this.sockets) {
      try {
        ws.removeAllListeners();
        ws.close();
      } catch {}
    }
    this.sockets.clear();
    this.socketMeta.clear();
  }
}
