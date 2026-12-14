import WebSocket from "ws";
import { MarketStore, TIMEFRAMES, SymbolState, type Bar } from "./store.ts";

export const MAINNET_REST = "https://api.bybit.com";
export const TESTNET_REST = "https://api-testnet.bybit.com";
export const MAINNET_WS = "wss://stream.bybit.com/v5/public/linear";
export const MAX_SYMBOLS = 30;
export const THIN_DEPTH_USD = 5000;
const UNIVERSE_SIZE = 100;
const WS_SHARD = 8;

const LARGE_TRADE_USD: Record<string, number> = {
  BTCUSDT: 250_000,
  ETHUSDT: 150_000,
};
const DEFAULT_LARGE_TRADE_USD = 50_000;

export type BarCloseCallback = (symbol: string, tf: string) => void | Promise<void>;

async function bybitGet(base: string, path: string, params: Record<string, string | number> = {}): Promise<any> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  }
  const url = `${base}${path}${qs.toString() ? `?${qs.toString()}` : ""}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const data: any = await res.json();
  if (Number(data?.retCode ?? -1) !== 0) {
    throw new Error(`${path} ${data?.retCode} ${data?.retMsg}`);
  }
  return data.result;
}

const listedCache = new Map<string, { ts: number; map: Record<string, string> }>();
const depthCache = new Map<string, { ts: number; data: any }>();

export async function listedPerps(base: string): Promise<Record<string, string>> {
  const hit = listedCache.get(base);
  if (hit && Date.now() - hit.ts < 3600_000) return hit.map;
  const out: Record<string, string> = {};
  let cursor = "";
  for (let i = 0; i < 10; i++) {
    const res = await bybitGet(base, "/v5/market/instruments-info", {
      category: "linear",
      limit: 1000,
      ...(cursor ? { cursor } : {}),
    });
    for (const it of res.list || []) {
      if (it.status === "Trading" && it.quoteCoin === "USDT" && it.contractType === "LinearPerpetual") {
        out[it.symbol] = it.symbolType || "";
      }
    }
    cursor = res.nextPageCursor || "";
    if (!cursor) break;
  }
  listedCache.set(base, { ts: Date.now(), map: out });
  return out;
}

export async function venueDepth(symbol: string, thinUsd = THIN_DEPTH_USD, venueRest = TESTNET_REST) {
  const key = `${venueRest}|${symbol}`;
  const hit = depthCache.get(key);
  if (hit && Date.now() - hit.ts < 300_000) return hit.data;
  let out: any;
  try {
    const res = await bybitGet(venueRest, "/v5/market/orderbook", { category: "linear", symbol, limit: 200 });
    const bids: [number, number][] = (res.b || []).map((r: any) => [Number(r[0]), Number(r[1])]);
    const asks: [number, number][] = (res.a || []).map((r: any) => [Number(r[0]), Number(r[1])]);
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
    out = { ok: false, reason: String(err?.message || err).slice(0, 120) };
  }
  depthCache.set(key, { ts: Date.now(), data: out });
  return out;
}

export async function universeCandidates(universe: any[], selected: string[], thinUsd = THIN_DEPTH_USD, venueRest = TESTNET_REST) {
  const [main, test] = await Promise.all([listedPerps(MAINNET_REST), listedPerps(venueRest)]);
  const bySym = new Map<string, any>(universe.map((u) => [u.symbol, u]));
  const syms = Array.from(new Set([...selected, ...bySym.keys()]));
  const depths = await Promise.all(
    syms.slice(0, 60).map((s) => (s in test ? venueDepth(s, thinUsd, venueRest) : Promise.resolve(null)))
  );
  return syms.map((sym, i) => {
    const u = bySym.get(sym) || {};
    return {
      symbol: sym,
      selected: selected.includes(sym),
      turnover24h: u.turnover24h ?? null,
      pct24h: u.pct24h ?? null,
      last: u.last ?? null,
      mainnet: sym in main,
      testnet: sym in test,
      testnet_book: i < depths.length ? depths[i] : null,
      asset_type: main[sym] || "crypto",
    };
  });
}

export async function validateSymbols(symbols: string[], venueRest = TESTNET_REST, venueName = "testnet"): Promise<string[]> {
  const errs: string[] = [];
  if (!symbols.length) errs.push("choose at least one symbol");
  if (symbols.length > MAX_SYMBOLS) errs.push(`at most ${MAX_SYMBOLS} symbols`);
  if (new Set(symbols).size !== symbols.length) errs.push("duplicate symbols");
  const bad = symbols.filter((s) => !/^[A-Z0-9]+USDT$/.test(s));
  if (bad.length) errs.push(`not USDT perp symbols: ${bad.join(", ")}`);
  if (errs.length) return errs;
  const [main, test] = await Promise.all([listedPerps(MAINNET_REST), listedPerps(venueRest)]);
  const missMain = symbols.filter((s) => !(s in main));
  if (missMain.length) errs.push(`not a trading perp on Bybit mainnet (no signals): ${missMain.join(", ")}`);
  const missTest = symbols.filter((s) => !(s in test));
  if (missTest.length) errs.push(`not listed on Bybit ${venueName} (cannot trade): ${missTest.join(", ")}`);
  return errs;
}

export class BybitPublicFeed {
  store: MarketStore;
  venueRest: string;
  onBarClose: BarCloseCallback[] = [];
  private stopped = false;
  private gen = 0;
  private sockets = new Set<WebSocket>();
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(store: MarketStore, venueRest = TESTNET_REST) {
    this.store = store;
    this.venueRest = venueRest;
  }

  async warmup(): Promise<void> {
    try {
      let cursor = "";
      for (let page = 0; page < 10; page++) {
        const inst = await bybitGet(MAINNET_REST, "/v5/market/instruments-info", {
          category: "linear",
          limit: 1000,
          ...(cursor ? { cursor } : {}),
        });
        for (const it of inst.list || []) {
          if (this.store.symbols.includes(it.symbol)) {
            this.store.get(it.symbol).instrument = it;
          }
        }
        cursor = inst.nextPageCursor || "";
        if (!cursor) break;
      }
    } catch (err: any) {
      this.store.recordError("instruments", String(err?.message || err));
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
          const res = await bybitGet(MAINNET_REST, "/v5/market/kline", {
            category: "linear",
            symbol,
            interval: tf,
            limit: 1000,
          });
          const rows = [...(res.list || [])].sort((a, b) => Number(a[0]) - Number(b[0]));
          const nowMs = Date.now();
          const tfMs = Number(tf) * 60_000;
          st.bars[tf] = rows.map((r: any) => ({
            t: Number(r[0]),
            o: Number(r[1]),
            h: Number(r[2]),
            l: Number(r[3]),
            c: Number(r[4]),
            v: Number(r[5]),
            turnover: Number(r[6]),
            closed: Number(r[0]) + tfMs <= nowMs,
          }));
        } catch (err: any) {
          this.store.recordError(`kline:${symbol}:${tf}`, String(err?.message || err));
        }
      })
    );
    await this.pollDerivs(symbol);
  }

  async pollDerivs(symbol: string): Promise<void> {
    const st = this.store.get(symbol);
    try {
      const res = await bybitGet(MAINNET_REST, "/v5/market/open-interest", {
        category: "linear",
        symbol,
        intervalTime: "5min",
        limit: 100,
      });
      st.oi_history = (res.list || [])
        .map((r: any) => [Number(r.timestamp), Number(r.openInterest)] as [number, number])
        .sort((a: [number, number], b: [number, number]) => a[0] - b[0]);
    } catch (err: any) {
      this.store.recordError(`oi:${symbol}`, String(err?.message || err));
    }
    try {
      const res = await bybitGet(MAINNET_REST, "/v5/market/account-ratio", {
        category: "linear",
        symbol,
        period: "5min",
        limit: 50,
      });
      st.ls_ratio = (res.list || [])
        .map((r: any) => [Number(r.timestamp), Number(r.buyRatio), Number(r.sellRatio)] as [number, number, number])
        .sort((a: [number, number, number], b: [number, number, number]) => a[0] - b[0]);
    } catch (err: any) {
      this.store.recordError(`ls_ratio:${symbol}`, String(err?.message || err));
    }
    try {
      const res = await bybitGet(MAINNET_REST, "/v5/market/funding/history", {
        category: "linear",
        symbol,
        limit: 30,
      });
      st.funding_history = (res.list || [])
        .map((r: any) => [Number(r.fundingRateTimestamp), Number(r.fundingRate)] as [number, number])
        .sort((a: [number, number], b: [number, number]) => a[0] - b[0]);
    } catch (err: any) {
      this.store.recordError(`funding:${symbol}`, String(err?.message || err));
    }
  }

  start(): void {
    this.stop();
    this.stopped = false;
    const g = ++this.gen;
    this.startPollLoop(g);
    this.startWsShards(g);
  }

  private async startPollLoop(g: number): Promise<void> {
    let tick = 0;
    const step = async () => {
      if (this.stopped || g !== this.gen) return;
      try {
        const res = await bybitGet(this.venueRest, "/v5/market/tickers", { category: "linear" });
        const bySym = new Map<string, any>((res.list || []).map((r: any) => [r.symbol, r]));
        for (const s of this.store.symbols) {
          const r = bySym.get(s);
          if (r) {
            this.store.get(s).testnet_ticker = {
              lastPrice: r.lastPrice,
              markPrice: r.markPrice,
              bid1Price: r.bid1Price,
              ask1Price: r.ask1Price,
            };
          }
        }
      } catch (err: any) {
        this.store.recordError("venue_tickers", String(err?.message || err));
      }

      try {
        const res = await bybitGet(MAINNET_REST, "/v5/market/tickers", { category: "linear" });
        const uni: any[] = [];
        for (const r of res.list || []) {
          if (!String(r.symbol).endsWith("USDT")) continue;
          const pct = Number(r.price24hPcnt);
          const turn = Number(r.turnover24h);
          if (!Number.isFinite(pct) || !Number.isFinite(turn)) continue;
          uni.push({
            symbol: r.symbol,
            last: r.lastPrice,
            pct24h: 100 * pct,
            turnover24h: turn,
            oi_value: Number(r.openInterestValue || 0),
            funding: Number(r.fundingRate || 0),
          });
          if (this.store.symbols.includes(r.symbol)) {
            const st = this.store.get(r.symbol);
            if (!st.ticker.lastPrice) Object.assign(st.ticker, r);
          }
        }
        uni.sort((a, b) => b.turnover24h - a.turnover24h);
        this.store.context.universe = uni.slice(0, 40);
        this.store.context.universe_map = uni;
        this.store.context.universe_all = uni.slice(0, UNIVERSE_SIZE);
        this.store.context.universe_ts = Date.now() / 1000;
      } catch (err: any) {
        this.store.recordError("universe", String(err?.message || err));
      }

      if (tick % 6 === 0 && tick > 0) {
        for (const s of this.store.symbols) {
          if (this.stopped || g !== this.gen) break;
          await this.pollDerivs(s);
        }
      }
      tick++;
      if (!this.stopped && g === this.gen) {
        this.pollTimer = setTimeout(step, 10_000);
      }
    };
    step();
  }

  private startWsShards(g: number): void {
    const syms = [...this.store.symbols];
    for (let i = 0; i < syms.length; i += WS_SHARD) {
      this.connectShard(syms.slice(i, i + WS_SHARD), g);
    }
  }

  private connectShard(syms: string[], g: number): void {
    if (this.stopped || g !== this.gen || !syms.length) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(MAINNET_WS);
    } catch (err: any) {
      this.store.recordError("bybit_ws", String(err?.message || err));
      setTimeout(() => this.connectShard(syms, g), 3000);
      return;
    }
    this.sockets.add(ws);
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    ws.on("open", () => {
      if (this.stopped || g !== this.gen) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      this.store.ws_connected = true;
      const args: string[] = [];
      for (const s of syms) {
        args.push(`tickers.${s}`, `publicTrade.${s}`, `orderbook.50.${s}`, `allLiquidation.${s}`);
        for (const tf of TIMEFRAMES) args.push(`kline.${tf}.${s}`);
      }
      for (let i = 0; i < args.length; i += 10) {
        ws.send(JSON.stringify({ op: "subscribe", args: args.slice(i, i + 10) }));
      }
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: "ping" }));
      }, 20_000);
    });

    ws.on("message", (raw) => {
      this.store.ws_messages++;
      this.store.ws_last_msg = Date.now() / 1000;
      let msg: any;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg.topic || !msg.data) return;
      this.handleMessage(msg);
    });

    ws.on("close", () => {
      if (pingTimer) clearInterval(pingTimer);
      this.sockets.delete(ws);
      if (this.sockets.size === 0) this.store.ws_connected = false;
      if (!this.stopped && g === this.gen) setTimeout(() => this.connectShard(syms, g), 2500);
    });

    ws.on("error", (err) => {
      this.store.recordError("bybit_ws", String(err.message || err));
    });
  }

  private handleMessage(msg: any): void {
    const topic: string = msg.topic;
    const data = msg.data;
    const dot = topic.indexOf(".");
    if (dot < 0) return;
    const kind = topic.slice(0, dot);
    const rest = topic.slice(dot + 1);

    if (kind === "tickers") {
      const st = this.store.state[rest];
      if (st) {
        Object.assign(st.ticker, data);
        st.last_update = Date.now() / 1000;
      }
    } else if (kind === "kline") {
      const [tf, sym] = rest.split(".");
      const st = this.store.state[sym];
      if (!st || !Array.isArray(data)) return;
      const list = st.bars[tf] || (st.bars[tf] = []);
      for (const k of data) {
        const t = Number(k.start);
        const bar: Bar = {
          t,
          o: Number(k.open),
          h: Number(k.high),
          l: Number(k.low),
          c: Number(k.close),
          v: Number(k.volume),
          turnover: Number(k.turnover || 0),
          closed: Boolean(k.confirm),
        };
        const last = list[list.length - 1];
        if (last && last.t === t) {
          const wasClosed = last.closed;
          list[list.length - 1] = bar;
          if (bar.closed && !wasClosed) {
            for (const cb of this.onBarClose) Promise.resolve(cb(sym, tf)).catch(() => {});
          }
        } else if (!last || t > last.t) {
          list.push(bar);
          if (list.length > 1500) list.shift();
          if (bar.closed) {
            for (const cb of this.onBarClose) Promise.resolve(cb(sym, tf)).catch(() => {});
          }
        }
      }
      st.last_update = Date.now() / 1000;
    } else if (kind === "publicTrade") {
      const st = this.store.state[rest];
      if (st && Array.isArray(data)) {
        const thr = LARGE_TRADE_USD[rest] ?? DEFAULT_LARGE_TRADE_USD;
        for (const t of data) {
          st.addTrade(Number(t.T), t.S, Number(t.v), Number(t.p), thr);
        }
      }
    } else if (kind === "orderbook") {
      const parts = rest.split(".");
      const sym = parts[parts.length - 1];
      const st = this.store.state[sym];
      if (st) this.applyBook(st, msg.type, data);
    } else if (kind === "allLiquidation") {
      const st = this.store.state[rest];
      if (st && Array.isArray(data)) {
        for (const liq of data) {
          st.liquidations.push([Number(liq.T), liq.S, Number(liq.v) * Number(liq.p)]);
          if (st.liquidations.length > 300) st.liquidations.shift();
        }
      }
    }
  }

  private applyBook(st: SymbolState, typ: string, data: any): void {
    if (typ === "snapshot") {
      st.bidMap = new Map((data.b || []).map(([p, q]: [string, string]) => [Number(p), Number(q)]));
      st.askMap = new Map((data.a || []).map(([p, q]: [string, string]) => [Number(p), Number(q)]));
    } else {
      for (const [pStr, qStr] of data.b || []) {
        const p = Number(pStr);
        const q = Number(qStr);
        if (q === 0) st.bidMap.delete(p);
        else st.bidMap.set(p, q);
      }
      for (const [pStr, qStr] of data.a || []) {
        const p = Number(pStr);
        const q = Number(qStr);
        if (q === 0) st.askMap.delete(p);
        else st.askMap.set(p, q);
      }
    }
    st.bids = Array.from(st.bidMap.entries()).sort((a, b) => b[0] - a[0]).slice(0, 50);
    st.asks = Array.from(st.askMap.entries()).sort((a, b) => a[0] - b[0]).slice(0, 50);
    st.book_ts = Date.now() / 1000;
  }

  stop(): void {
    this.stopped = true;
    this.gen++;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    for (const ws of this.sockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    this.store.ws_connected = false;
  }
}
