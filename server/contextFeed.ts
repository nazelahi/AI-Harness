import crypto from "node:crypto";
import { MarketStore } from "./store.ts";

const RSS_FEEDS: Record<string, string> = {
  CoinDesk: "https://www.coindesk.com/arc/outboundfeeds/rss/",
  Cointelegraph: "https://cointelegraph.com/rss",
  Decrypt: "https://decrypt.co/feed",
};

const MACRO_TICKERS: Record<string, string> = {
  SPX_fut: "ES=F",
  NDX_fut: "NQ=F",
  DXY: "DX-Y.NYB",
  Gold: "GC=F",
  US10Y: "^TNX",
  VIX: "^VIX",
};

const SYMBOL_KEYWORDS: Record<string, string[]> = {
  BTCUSDT: ["bitcoin", "btc"],
  ETHUSDT: ["ethereum", "ether", "eth"],
  SOLUSDT: ["solana", "sol"],
  XRPUSDT: ["xrp", "ripple"],
  DOGEUSDT: ["dogecoin", "doge"],
  BNBUSDT: ["bnb", "binance"],
  ADAUSDT: ["cardano", "ada"],
  HYPEUSDT: ["hyperliquid", "hype"],
  XAUUSDT: ["gold", "xau"],
};

const MARKET_WIDE = ["crypto", "sec", "fed", "etf", "stablecoin", "tariff", "inflation", "cpi", "rate cut", "liquidat"];
const UA = { "User-Agent": "Mozilla/5.0 (compatible; ai-harness/0.1)" };

function stripHtml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : " ";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&rsquo;|&lsquo;|&#39;|&apos;/gi, "'")
    .replace(/&rdquo;|&ldquo;|&quot;/gi, '"')
    .replace(/&mdash;|&ndash;/gi, "-")
    .replace(/&hellip;/gi, "...")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = block.match(re);
  return m ? m[1] : "";
}

function matchSymbols(title: string, summary: string, symbols: string[]): { hits: string[]; marketWide: boolean } {
  const text = ` ${title} ${summary} `.toLowerCase();
  const hits: string[] = [];
  for (const s of symbols) {
    const kws = SYMBOL_KEYWORDS[s] || [s.replace(/USDT$/i, "").toLowerCase()];
    for (const kw of kws) {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) {
        hits.push(s);
        break;
      }
    }
  }
  const marketWide = MARKET_WIDE.some((kw) => text.includes(kw));
  return { hits, marketWide };
}

export const CONTEXT_INTERVALS = {
  newsMs: 30_000,
  macroMs: 60_000,
};

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_RSS_BYTES = 4 * 1024 * 1024;

async function readTextCapped(r: Response, maxBytes: number): Promise<string> {
  const lenHeader = Number(r.headers.get("content-length") || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw new Error(`Response exceeded ${maxBytes} bytes`);
  }
  if (!r.body) {
    const txt = await r.text();
    if (Buffer.byteLength(txt, "utf8") > maxBytes) throw new Error(`Response exceeded ${maxBytes} bytes`);
    return txt;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Response exceeded ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

export class ContextFeed {
  store: MarketStore;
  private seen = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private macroTimer: ReturnType<typeof setInterval> | null = null;
  private macroBusy = false;
  private newsBusy = false;
  private stopped = false;
  onNews: ((item: any) => void | Promise<void>)[] = [];
  onUpdate: ((kind: "news" | "context") => void) | null = null;

  constructor(store: MarketStore) {
    this.store = store;
  }

  async fearGreed(): Promise<void> {
    try {
      const r = await fetch("https://api.alternative.me/fng/?limit=8", { headers: UA, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data: any = JSON.parse(await readTextCapped(r, MAX_JSON_BYTES));
      if (this.stopped) return;
      const rows = data?.data || [];
      if (rows.length) {
        const next = {
          value: Number(rows[0].value),
          label: rows[0].value_classification,
          week_ago: Number(rows[rows.length - 1].value),
        };
        const prev = this.store.context.fear_greed;
        this.store.context.fear_greed = next;
        this.store.context.fear_greed_ts = Date.now() / 1000;
        if (JSON.stringify(prev) !== JSON.stringify(next)) this.onUpdate?.("context");
      }
    } catch (err: any) {
      this.store.recordError("fear_greed", String(err?.message || err));
    }
  }

  async macro(): Promise<void> {
    const out: Record<string, any> = {};
    await Promise.all(
      Object.entries(MACRO_TICKERS).map(async ([name, ticker]) => {
        try {
          const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=5d&interval=1h`;
          const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15_000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const data: any = JSON.parse(await readTextCapped(r, MAX_JSON_BYTES));
          const closes: number[] = (data?.chart?.result?.[0]?.indicators?.quote?.[0]?.close || []).filter(
            (c: any) => typeof c === "number" && Number.isFinite(c)
          );
          if (closes.length >= 2) {
            const last = closes[closes.length - 1];
            const d1 = closes.length >= 8 ? closes[closes.length - 8] : closes[0];
            if (d1 > 0 && Number.isFinite(last)) {
              out[name] = { last: Math.round(last * 1000) / 1000, chg_8h_pct: Math.round(100 * (last / d1 - 1) * 1000) / 1000 };
            }
          }
        } catch (err: any) {
          this.store.recordError(`macro:${name}`, String(err?.message || err));
        }
      })
    );
    if (this.stopped) return;
    if (Object.keys(out).length) {
      const prev = this.store.context.macro || {};
      const merged = { ...prev, ...out };
      this.store.context.macro = merged;
      this.store.context.macro_ts = Date.now() / 1000;
      if (JSON.stringify(prev) !== JSON.stringify(merged)) this.onUpdate?.("context");
    }
  }

  async news(fireCallbacks = false): Promise<void> {
    const fresh: any[] = [];
    const activeThisPass = new Set<string>();
    let okSources = 0;
    await Promise.all(
      Object.entries(RSS_FEEDS).map(async ([source, url]) => {
        try {
          const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15_000) });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const xml = await readTextCapped(r, MAX_RSS_BYTES);
          if (this.stopped) return;
          okSources++;
          const items = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
          for (const rawItem of items.slice(0, 35)) {
            const title = stripHtml(extractTag(rawItem, "title"));
            const link = stripHtml(extractTag(rawItem, "link"));
            const summary = stripHtml(extractTag(rawItem, "description")).slice(0, 600);
            const pub = stripHtml(extractTag(rawItem, "pubDate"));
            const parsedMs = pub ? Date.parse(pub) : NaN;
            const nowSec = Date.now() / 1000;
            const publishedTs = Number.isFinite(parsedMs) ? Math.min(nowSec + 300, parsedMs / 1000) : null;
            const nid = crypto.createHash("sha1").update(`${source}|${link || title}`).digest("hex").slice(0, 16);
            if (!title) continue;
            activeThisPass.add(nid);
            if (this.seen.has(nid)) continue;
            this.seen.add(nid);
            const { hits, marketWide } = matchSymbols(title, summary, this.store.symbols);
            fresh.push({
              id: nid,
              source,
              title,
              summary,
              link,
              published_at: publishedTs ? new Date(publishedTs * 1000).toISOString() : null,
              published_ts: publishedTs,
              first_seen_ts: Date.now() / 1000,
              symbols: hits,
              market_wide: marketWide,
            });
          }
        } catch (err: any) {
          this.store.recordError(`news:${source}`, String(err?.message || err));
        }
      })
    );
    if (this.stopped) return;
    if (this.seen.size > 2500) {
      const keep = new Set<string>(activeThisPass);
      for (const n of this.store.context.news) {
        if (n?.id) keep.add(String(n.id));
      }
      const dropCount = this.seen.size - 1500;
      let removed = 0;
      for (const oldId of this.seen) {
        if (keep.has(oldId)) continue;
        this.seen.delete(oldId);
        if (++removed >= dropCount) break;
      }
    }
    if (okSources > 0) this.store.context.news_ts = Date.now() / 1000;
    if (fresh.length) {
      const combined = [...fresh, ...this.store.context.news];
      combined.sort((a, b) => (b.published_ts || b.first_seen_ts) - (a.published_ts || a.first_seen_ts));
      this.store.context.news = combined.slice(0, 150);
      this.onUpdate?.("news");
      if (fireCallbacks) {
        for (const item of fresh) {
          for (const cb of this.onNews) Promise.resolve(cb(item)).catch(() => {});
        }
      }
    }
  }

  async start(): Promise<void> {
    this.stopped = false;
    await Promise.all([this.fearGreed(), this.macro(), this.news(false)]);
    if (this.stopped) return;
    this.timer = setInterval(() => {
      if (this.newsBusy) return;
      this.newsBusy = true;
      void this.news(true).finally(() => {
        this.newsBusy = false;
      });
    }, CONTEXT_INTERVALS.newsMs);
    this.macroTimer = setInterval(() => {
      if (this.macroBusy) return;
      this.macroBusy = true;
      void Promise.all([this.fearGreed(), this.macro()]).finally(() => {
        this.macroBusy = false;
      });
    }, CONTEXT_INTERVALS.macroMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.macroTimer) clearInterval(this.macroTimer);
    this.timer = null;
    this.macroTimer = null;
  }
}
