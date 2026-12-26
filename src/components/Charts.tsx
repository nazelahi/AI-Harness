"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CandlestickSeries, createChart, createSeriesMarkers, HistogramSeries, LineSeries,
  type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type SeriesType, type Time, type UTCTimestamp,
} from "lightweight-charts";
import { ChartSpline } from "lucide-react";
import { selectSymbol } from "@/lib/data";
import { setBarSink, useStore, type Bar } from "@/lib/store";
import { cssVar, decimalsOf, fx, hhmm, isNum, SERIES_C, sg, short, ud, usd } from "@/lib/format";
import {
  bollinger, ema, INDICATORS, macd, rsi, setIndicator, sma, useIndicators, vwap, type Candle, type IndicatorId, type Pt,
} from "@/lib/indicators";
import { Ph, Seg, Switch } from "./ui";
import { caliCells, caliAshi, useReadings, type Reading } from "@/lib/readings";
import { CaliCellsView, type NCData } from "./CaliCells";
import { CaliTerrain, ReadingPanel, ReadingLegend } from "./CaliTerrain";
import { getActiveTheme, THEME_EVENT, useTheme } from "@/lib/theme";

const UP = "#2ee0a5", DN = "#f46b65";
const C: Record<string, string> = {
  ema20: "#2dd4bf", ema50: "#268bd2", ema200: "#d9a426", sma50: "#d33682", bb: "#7c959b", vwap: "#38bdf8",
  rsi: "#d33682", macd: "#268bd2", macdSig: "#2dd4bf",
};

const rsiLevelColor = () => {
  const t = getActiveTheme();
  return t === "light" ? "rgba(13,84,88,.22)" : t === "crimson" ? "rgba(34,211,238,.28)" : "rgba(45,212,191,.22)";
};

const baseOpts = () => {
  const t = getActiveTheme();
  const light = t === "light";
  const crimson = t === "crimson";
  return {
    autoSize: true,
    layout: {
      background: { color: "transparent" },
      textColor: cssVar("--muted") || (light ? "#526e75" : crimson ? "#8ac8d8" : "#9bb6bc"),
      fontFamily: cssVar("--mono"),
      fontSize: 11,
      panes: {
        separatorColor: light ? "rgba(13,84,88,.14)" : crimson ? "rgba(34,211,238,.22)" : "rgba(42,161,152,.18)",
        separatorHoverColor: light ? "rgba(13,122,114,.3)" : crimson ? "rgba(103,232,249,.45)" : "rgba(45,212,191,.35)",
        enableResize: true,
      },
    },
    grid: {
      vertLines: { color: light ? "rgba(13,84,88,.08)" : crimson ? "rgba(34,211,238,.09)" : "rgba(147,161,161,.06)" },
      horzLines: { color: light ? "rgba(13,84,88,.08)" : crimson ? "rgba(34,211,238,.09)" : "rgba(147,161,161,.06)" },
    },
    timeScale: {
      timeVisible: true,
      secondsVisible: false,
      borderColor: light ? "rgba(13,84,88,.18)" : crimson ? "rgba(34,211,238,.24)" : "rgba(42,161,152,.22)",
      rightOffset: 4,
    },
    rightPriceScale: { borderColor: light ? "rgba(13,84,88,.18)" : crimson ? "rgba(34,211,238,.24)" : "rgba(42,161,152,.22)" },
    crosshair: {
      mode: 0,
      vertLine: {
        color: light ? "rgba(13,122,114,.42)" : crimson ? "rgba(34,211,238,.5)" : "rgba(45,212,191,.38)",
        style: 2,
        labelBackgroundColor: light ? "#0d7a72" : crimson ? "#0e7490" : "#073642",
      },
      horzLine: {
        color: light ? "rgba(13,122,114,.42)" : crimson ? "rgba(34,211,238,.5)" : "rgba(45,212,191,.38)",
        style: 2,
        labelBackgroundColor: light ? "#0d7a72" : crimson ? "#0e7490" : "#073642",
      },
    },
    localization: { timeFormatter: (t: number) => new Date(t * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) },
  };
};

type Line = { key: string; series: ISeriesApi<SeriesType>; values: (b: Candle[]) => Pt[]; color?: (v: number, i: number) => string };
const line = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };

/** Price chart: green / red candles, the indicators chosen in the Indicators menu, and the model's decisions at their price. */
export function PriceChart() {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const candles = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const marks = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const lines = useRef<Line[]>([]);
  const bars = useRef<Candle[]>([]);
  const byTime = useRef(new Map<number, Candle>());
  const key = useRef("");
  const [ohlc, setOhlc] = useState<Candle | null>(null);
  const [pd, setPd] = useState(2);
  const mkt = useStore((s) => s.mkt);
  const decisions = useStore((s) => s.decisions);
  const ind = useIndicators();
  const chartType = useReadings((x) => x.chartType);
  const rdata = useReadings((x) => x.data);
  const [theme] = useTheme();
  const cali = useRef<ISeriesApi<"Custom", Time, NCData> | null>(null);
  const nmarks = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const rsiLines = useRef<ReturnType<ISeriesApi<"Line">["createPriceLine"]>[]>([]);
  const drawCali = useRef<() => void>(() => {});
  const indCache = useRef<{
    sig: string;
    closes: number[];
    bb: ReturnType<typeof bollinger> | null;
    macd: ReturnType<typeof macd> | null;
  }>({ sig: "", closes: [], bb: null, macd: null });

  useEffect(() => {
    const ch = createChart(host.current!, baseOpts() as any);
    const cs = ch.addSeries(CandlestickSeries, { upColor: UP, downColor: DN, borderVisible: false, wickUpColor: UP, wickDownColor: DN,
      priceLineColor: cssVar("--accent"), priceLineStyle: 2 });
    marks.current = createSeriesMarkers(cs, []);
    const ns = ch.addCustomSeries(new CaliCellsView(), { visible: false, priceLineVisible: true, lastValueVisible: true } as any) as any;
    cali.current = ns;
    nmarks.current = createSeriesMarkers(ns, []);
    ch.subscribeCrosshairMove((p) => {
      const b = p?.time ? byTime.current.get(p.time as number) : null;
      setOhlc(b || bars.current[bars.current.length - 1] || null);
    });
    chart.current = ch;
    candles.current = cs;
    const onTheme = () => {
      ch.applyOptions(baseOpts() as any);
      cs.applyOptions({ priceLineColor: cssVar("--accent") });
      const col = rsiLevelColor();
      rsiLines.current.forEach((pl) => pl.applyOptions({ color: col }));
    };
    window.addEventListener(THEME_EVENT, onTheme);
    return () => {
      window.removeEventListener(THEME_EVENT, onTheme);
      setBarSink(null);
      ch.remove();
      chart.current = candles.current = marks.current = null;
      cali.current = null; nmarks.current = null;
      rsiLines.current = [];
      lines.current = [];
    };
  }, []);

  const point = (b: Candle, v: Pt, l: Line, i: number) =>
    v === null || !Number.isFinite(v) ? { time: b.time as UTCTimestamp } : { time: b.time as UTCTimestamp, value: v, ...(l.color ? { color: l.color(v, i) } : {}) };
  const drawAll = () => {
    const b = bars.current;
    for (const l of lines.current) {
      const vals = l.values(b);
      l.series.setData(b.map((x, i) => point(x, vals[i], l, i)) as any);
    }
  };
  const drawLast = () => {
    const b = bars.current, i = b.length - 1;
    if (i < 0) return;
    for (const l of lines.current) l.series.update(point(b[i], l.values(b)[i], l, i) as any);
  };

  // Incrementally sync indicator series/panes so unchanged series and pane sizes are preserved
  useEffect(() => {
    const ch = chart.current, cs = candles.current;
    if (!ch || !cs) return;

    const want = new Set<string>();
    if (ind.includes("vol")) want.add("vol");
    for (const p of [20, 50, 200] as const) if (ind.includes(`ema${p}` as IndicatorId)) want.add(`ema${p}`);
    if (ind.includes("sma50")) want.add("sma50");
    if (ind.includes("bb")) { want.add("bbU"); want.add("bbM"); want.add("bbL"); }
    if (ind.includes("vwap")) want.add("vwap");
    if (ind.includes("rsi")) want.add("rsi");
    if (ind.includes("macd")) { want.add("macdH"); want.add("macd"); want.add("macdS"); }

    lines.current = lines.current.filter((l) => {
      if (want.has(l.key)) return true;
      ch.removeSeries(l.series);
      return false;
    });

    const curPanes = ch.panes();
    for (let i = curPanes.length - 1; i > 0; i--) {
      if (curPanes[i].getSeries().length === 0) ch.removePane(i);
    }

    const existingKeys = new Set(lines.current.map((l) => l.key));
    const addIfMissing = (k: string, def: any, opts: any, values: Line["values"], pane = 0, color?: Line["color"]) => {
      if (existingKeys.has(k)) return null;
      const s = ch.addSeries(def, opts, pane) as ISeriesApi<SeriesType>;
      const lineDef: Line = { key: k, series: s, values, color };
      lines.current.push(lineDef);
      existingKeys.add(k);
      const b = bars.current;
      if (b.length) {
        const vals = values(b);
        s.setData(b.map((x, i) => point(x, vals[i], lineDef, i)) as any);
      }
      return s;
    };

    const closes = (b: Candle[]) => {
      const last = b[b.length - 1];
      const sig = `${b.length}:${last?.time ?? 0}:${last?.close ?? 0}`;
      if (sig !== indCache.current.sig) {
        indCache.current = {
          sig,
          closes: b.map((x) => x.close),
          bb: null,
          macd: null,
        };
      }
      return indCache.current.closes;
    };
    const getBb = (b: Candle[]) => {
      const c = closes(b);
      if (!indCache.current.bb) indCache.current.bb = bollinger(c);
      return indCache.current.bb;
    };
    const getMacd = (b: Candle[]) => {
      const c = closes(b);
      if (!indCache.current.macd) indCache.current.macd = macd(c);
      return indCache.current.macd;
    };
    if (want.has("vol")) {
      addIfMissing("vol", HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false },
        (b) => b.map((x) => x.volume), 0, (_v, i) => (bars.current[i] && bars.current[i].close >= bars.current[i].open ? "rgba(46,224,165,.28)" : "rgba(244,107,101,.28)"));
      ch.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
    cs.priceScale().applyOptions({ scaleMargins: { top: 0.08, bottom: want.has("vol") ? 0.2 : 0.06 } });
    for (const p of [20, 50, 200] as const) if (want.has(`ema${p}`)) addIfMissing(`ema${p}`, LineSeries, { color: C[`ema${p}`], ...line }, (b) => ema(closes(b), p));
    if (want.has("sma50")) addIfMissing("sma50", LineSeries, { color: C.sma50, ...line }, (b) => sma(closes(b), 50));
    if (want.has("bbU")) {
      addIfMissing("bbU", LineSeries, { color: C.bb, ...line, lineStyle: 2 }, (b) => getBb(b).up);
      addIfMissing("bbM", LineSeries, { color: C.bb, ...line }, (b) => getBb(b).mid);
      addIfMissing("bbL", LineSeries, { color: C.bb, ...line, lineStyle: 2 }, (b) => getBb(b).lo);
    }
    if (want.has("vwap")) addIfMissing("vwap", LineSeries, { color: C.vwap, ...line, lineWidth: 2 }, (b) => vwap(b));
    if (want.has("rsi") && !existingKeys.has("rsi")) {
      const rsiPane = ch.panes().length;
      const s = addIfMissing("rsi", LineSeries, { color: C.rsi, lineWidth: 1, priceLineVisible: false, lastValueVisible: true }, (b) => rsi(closes(b)), rsiPane);
      if (s) {
        const lvlCol = rsiLevelColor();
        rsiLines.current = [70, 30].map((lvl) =>
          (s as ISeriesApi<"Line">).createPriceLine({ price: lvl, color: lvlCol, lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" })
        );
        const panes = ch.panes();
        if (panes[0]) panes[0].setStretchFactor(3);
        if (panes[rsiPane]) panes[rsiPane].setStretchFactor(1);
      }
    } else if (!want.has("rsi")) {
      rsiLines.current = [];
    }
    if (want.has("macd") && !existingKeys.has("macd")) {
      const macdPane = ch.panes().length;
      addIfMissing("macdH", HistogramSeries, { priceLineVisible: false, lastValueVisible: false }, (b) => getMacd(b).hist, macdPane,
        (v) => (v >= 0 ? "rgba(46,224,165,.45)" : "rgba(244,107,101,.45)"));
      addIfMissing("macd", LineSeries, { color: C.macd, ...line, lastValueVisible: true }, (b) => getMacd(b).line, macdPane);
      addIfMissing("macdS", LineSeries, { color: C.macdSig, ...line }, (b) => getMacd(b).signal, macdPane);
      const panes = ch.panes();
      if (panes[0]) panes[0].setStretchFactor(3);
      if (panes[macdPane]) panes[macdPane].setStretchFactor(1);
    }
  }, [ind]);

  // full reload when the symbol/timeframe (or its REST snapshot) changes
  useEffect(() => {
    const ch = chart.current, cs = candles.current;
    if (!ch || !cs) return;
    if (!mkt?.bars?.length) {
      setBarSink(null);
      bars.current = [];
      byTime.current = new Map();
      key.current = "";
      cs.setData([]);
      drawAll();
      cali.current?.setData([]);
      marks.current?.setMarkers([]);
      nmarks.current?.setMarkers([]);
      setOhlc(null);
      return;
    }
    const k = `${mkt.symbol}:${mkt.tf}`;
    const reset = k !== key.current;
    key.current = k;
    const d = Math.max(decimalsOf(mkt.ticker.lastPrice || mkt.bars[mkt.bars.length - 1]?.close), 0);
    setPd((prev) => (prev === d ? prev : d));
    cs.applyOptions({ priceFormat: { type: "price", precision: d, minMove: Math.pow(10, -d) } });
    const prevBars = reset ? [] : bars.current;
    const live = !reset ? prevBars[prevBars.length - 1] : undefined; // keep a newer bar the socket already delivered
    const deduped = new Map<number, Candle>();
    for (const x of mkt.bars as Candle[]) {
      if (Number.isFinite(x.time) && Number.isFinite(x.open) && Number.isFinite(x.close)) deduped.set(x.time, x);
    }
    if (live && (!mkt.bars.length || live.time >= mkt.bars[mkt.bars.length - 1].time)) {
      deduped.set(live.time, live);
    }
    const b = Array.from(deduped.values()).sort((x, y) => x.time - y.time);
    const sameSeriesWindow =
      !reset &&
      prevBars.length > 0 &&
      b.length === prevBars.length &&
      b[0]?.time === prevBars[0]?.time &&
      (b.length < 2 || b[b.length - 2]?.time === prevBars[prevBars.length - 2]?.time) &&
      b[b.length - 1]?.time === prevBars[prevBars.length - 1]?.time;

    const earlierChanged =
      sameSeriesWindow &&
      b.length > 1 &&
      b.slice(0, -1).some((x, idx) => {
        const p = prevBars[idx];
        return !p || x.open !== p.open || x.high !== p.high || x.low !== p.low || x.close !== p.close || x.volume !== p.volume;
      });

    bars.current = b;
    byTime.current = new Map(b.map((x) => [x.time, x]));

    if (sameSeriesWindow && !earlierChanged) {
      const nextLast = b[b.length - 1];
      const prevLast = prevBars[prevBars.length - 1];
      const lastChanged =
        nextLast &&
        prevLast &&
        (nextLast.open !== prevLast.open ||
          nextLast.high !== prevLast.high ||
          nextLast.low !== prevLast.low ||
          nextLast.close !== prevLast.close ||
          nextLast.volume !== prevLast.volume);
      if (lastChanged) {
        cs.update({ time: nextLast.time as UTCTimestamp, open: nextLast.open, high: nextLast.high, low: nextLast.low, close: nextLast.close });
        drawLast();
        drawCali.current();
        setOhlc((o) => (!o || o.time === nextLast.time ? nextLast : o));
      }
    } else {
      cs.setData(b.map((x) => ({ time: x.time as UTCTimestamp, open: x.open, high: x.high, low: x.low, close: x.close })));
      drawAll();
      drawCali.current();
      if (reset) ch.timeScale().setVisibleLogicalRange({ from: Math.max(0, b.length - 140), to: b.length + 4 });
      setOhlc(b[b.length - 1] ?? null);
    }

    setBarSink((bar: Bar) => {
      if (bar.symbol !== mkt.symbol || bar.tf !== mkt.tf || !candles.current) return;
      const arr = bars.current, last = arr[arr.length - 1];
      if (last && bar.time < last.time) return;
      const c: Candle = { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume };
      const isNew = !last || bar.time > last.time;
      if (isNew) arr.push(c);
      else arr[arr.length - 1] = c;
      byTime.current.set(c.time, c);
      candles.current.update({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close });
      drawLast();
      drawCali.current();
      setOhlc((o) => (!o || o.time === c.time || o.time === last?.time ? c : o));
    });
  }, [mkt]);

  // CaliCells / CaliAshi: swap the candle series for the model's cell candles, keyed by the bar each reading describes
  useEffect(() => {
    const cs = candles.current, ns = cali.current, nm = nmarks.current;
    if (!cs || !ns || !nm) return;
    const on = chartType === "calicells" || chartType === "caliashi";
    cs.applyOptions({ visible: !on });
    ns.applyOptions({ visible: on, priceFormat: { type: "price", precision: pd, minMove: Math.pow(10, -pd) } } as any);
    const sameSeries = !!rdata && !!mkt && rdata.symbol === mkt.symbol && Number(rdata.tf) === Number(mkt.tf);
    drawCali.current = () => {
      if (!on || !cali.current) return;
      const byT = new Map<number, Reading>();
      if (sameSeries) for (const r of rdata!.readings) byT.set(Math.floor(r.t / 1000), r);
      const n = caliCells(bars.current, byT, Number(mkt?.tf) || 5);
      const rows = chartType === "caliashi" ? caliAshi(n) : n;
      cali.current.setData(rows.map((x) => ({ time: x.time as UTCTimestamp, open: x.open, high: x.high, low: x.low, close: x.close,
        pRev: x.pRev, kind: x.kind, backfill: x.backfill })) as any);
    };
    drawCali.current();
    const mk: SeriesMarker<Time>[] = [];
    const markerCol = theme === "light" ? "#0f262c" : theme === "crimson" ? "#ebfbff" : "#eee8d5";
    if (on && sameSeries) {
      for (const m of rdata!.markers) {
        const t = Math.floor(m.t / 1000);
        if (!byTime.current.has(t)) continue;
        const tag = m.ok === null ? "?" : m.ok ? "✓" : "✗";
        mk.push(m.kind === "top"
          ? { time: t as UTCTimestamp, position: "aboveBar", shape: "circle", color: markerCol, size: 0.6, text: `top${tag}` }
          : { time: t as UTCTimestamp, position: "belowBar", shape: "circle", color: markerCol, size: 0.6, text: `bottom${tag}` });
      }
    }
    nm.setMarkers(mk.sort((a, b) => (a.time as number) - (b.time as number)));
  }, [chartType, rdata, mkt, pd, theme]);

  // model decisions, pinned to the price they were made at (a decision just after a bar close describes that bar)
  useEffect(() => {
    const m = marks.current;
    if (!m) return;
    if (!mkt?.bars?.length || !ind.includes("signals")) { m.setMarkers([]); return; }
    const tfs = Number(mkt.tf) * 60, first = mkt.bars[0].time, withFlat = ind.includes("flat");
    const out = new Map<number, SeriesMarker<Time>>();
    for (const d of decisions) {
      if (d.symbol !== mkt.symbol || d.error_kind || d.probe || d.ts < first) continue;
      if (d.action === "flat" && !withFlat) continue;
      const t = Math.floor((d.ts - 10) / tfs) * tfs;
      const bar = byTime.current.get(t);
      if (!bar) continue;
      const price = Number(d.price) > 0 ? Number(d.price) : bar.close;
      if (out.has(t) && d.action === "flat") continue; // a trade signal on the same bar wins
      out.set(t, d.action === "long"
        ? { time: t as UTCTimestamp, position: "atPriceBottom", price, shape: "arrowUp", color: UP, size: 1.2 }
        : d.action === "short"
          ? { time: t as UTCTimestamp, position: "atPriceTop", price, shape: "arrowDown", color: DN, size: 1.2 }
          : { time: t as UTCTimestamp, position: "atPriceMiddle", price, shape: "circle", color: "rgba(124,149,155,.75)", size: 0.45 });
    }
    m.setMarkers([...out.values()].sort((a, b) => (a.time as number) - (b.time as number)));
  }, [decisions, mkt, ind]);

  const symbol = useStore((s) => s.symbol);
  const chg = ohlc ? ohlc.close - ohlc.open : 0;
  const legend = INDICATORS.filter((i) => ind.includes(i.id) && i.group !== "Model" && i.id !== "vol");
  const hasBars = Boolean(mkt?.bars?.length);
  return (
    <div className="pb chart-wrap">
      <div ref={host} className="chart-host" style={chartType === "caliterrain" ? { visibility: "hidden" } : undefined} />
      {chartType === "caliterrain" && <CaliTerrain />}
      {chartType !== "caliterrain" && !hasBars && (
        <div className="chart-empty">
          {!mkt ? `Loading ${short(symbol || "")} candles…` : `No completed or live candles yet for ${short(mkt.symbol || symbol || "")}.`}
        </div>
      )}
      {chartType !== "candles" && <ReadingPanel />}
      {chartType !== "candles" && <ReadingLegend kind={chartType} />}
      {ohlc && chartType !== "caliterrain" && (
        <div className="ohlc">
          <div>
            <b>O</b> {fx(ohlc.open, pd)} <b>H</b> {fx(ohlc.high, pd)} <b>L</b> {fx(ohlc.low, pd)} <b>C</b> <span className={ud(chg)}>{fx(ohlc.close, pd)}</span> <b>V</b> {usd(ohlc.volume)}{" "}
            <span className="muted">{new Date(ohlc.time * 1000).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
          </div>
          {legend.length > 0 && (
            <div className="ind-legend">
              {legend.map((i) => <span key={i.id}><i style={{ background: C[i.id] || "#7c959b" }} />{i.label}</span>)}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** "Indicators" button in the chart header: a menu of switches. The choice is remembered in this browser. */
export function IndicatorsMenu() {
  const ind = useIndicators();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const ref = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const toggle = () => {
    const r = ref.current!.getBoundingClientRect();
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 300)) });
    setOpen(!open);
  };
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("calibrain:close-popovers", close);
    return () => window.removeEventListener("calibrain:close-popovers", close);
  }, []);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node) && !pop.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc, true); };
  }, [open]);
  const count = ind.filter((x) => x !== "flat").length;
  const groups = [...new Set(INDICATORS.map((i) => i.group))];
  return (
    <div className="ind-menu" ref={ref}>
      <button type="button" className={`btn sm${open ? " on" : ""}`} aria-expanded={open} onClick={toggle} data-tip="Chart indicators">
        <ChartSpline size={14} strokeWidth={1.7} aria-hidden="true" />{count > 0 && <span className="ind-count">{count}</span>}
      </button>
      {open && createPortal(
        <div className="ind-pop" ref={pop} role="dialog" aria-label="Chart indicators" style={{ top: pos.top, left: pos.left }}>
          {groups.map((g) => (
            <div key={g} className="ind-group">
              <div className="ind-gh">{g}</div>
              {INDICATORS.filter((i) => i.group === g).map((i) => {
                const disabled = i.id === "flat" && !ind.includes("signals");
                return (
                  <label key={i.id} className={`ind-row${disabled ? " dis" : ""}`} data-tip={i.help}>
                    {C[i.id] && i.group !== "Model" ? <i className="sw" style={{ background: C[i.id] }} /> : <i className="sw none" />}
                    <span>{i.label}</span>
                    <Switch size="sm" tone="neutral" checked={ind.includes(i.id) && !disabled} disabled={disabled} label={i.label}
                      onChange={(v) => { setIndicator(i.id, v); if (i.id === "signals" && !v) setIndicator("flat", false); }} />
                  </label>
                );
              })}
            </div>
          ))}
          <button type="button" className="btn sm ghost ind-clear" onClick={() => INDICATORS.forEach((i) => setIndicator(i.id, false))}>Remove all</button>
        </div>, document.body,
      )}
    </div>
  );
}

type PerfWin = "1h" | "4h" | "12h" | "24h";
type PerfMode = "abs" | "rel";
const PERF_WINS: { v: PerfWin; label: string; hours: number; tip: string }[] = [
  { v: "1h", label: "1H", hours: 1, tip: "Cumulative return over the last 1 hour" },
  { v: "4h", label: "4H", hours: 4, tip: "Cumulative return over the last 4 hours" },
  { v: "12h", label: "12H", hours: 12, tip: "Cumulative return over the last 12 hours" },
  { v: "24h", label: "24H", hours: 24, tip: "Cumulative return over the full 24h window" },
];

export function PerfPanel() {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<Record<string, ISeriesApi<"Line">>>({});
  const zeroOwner = useRef<{ sym: string; line: ReturnType<ISeriesApi<"Line">["createPriceLine"]> } | null>(null);
  const perf = useStore((s) => s.perf);
  const sel = useStore((s) => s.symbol);
  const order = usePerfOrder();

  const [win, setWin] = useState<PerfWin>("24h");
  const [mode, setMode] = useState<PerfMode>("abs");
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  const [hover, setHover] = useState<{ ts: number; vals: Record<string, number> } | null>(null);

  const benchSym = sel && order.includes(sel) ? sel : order[0] || "BTCUSDT";

  const { rebased, byTime, latestVals, spanLabel, leader, laggard, spread } = useMemo(() => {
    const winHours = PERF_WINS.find((w) => w.v === win)?.hours ?? 24;
    let maxTs = 0;
    for (const sym of order) {
      const arr = perf[sym];
      if (arr?.length) maxTs = Math.max(maxTs, arr[arr.length - 1][0]);
    }
    const cutoff = win === "24h" || !maxTs ? 0 : maxTs - winHours * 3600;

    // 1) Filter to window & rebase each symbol so window start = 0%
    const winMap: Record<string, [number, number][]> = {};
    for (const sym of order) {
      const raw = perf[sym];
      if (!raw?.length) continue;
      const pts = Array.from(
        raw.reduce((acc, [t, v]) => {
          if (Number.isFinite(t) && Number.isFinite(v) && t >= cutoff) acc.set(t, v);
          return acc;
        }, new Map<number, number>()).entries(),
      ).sort((a, b) => a[0] - b[0]);
      if (!pts.length) continue;
      const baseFactor = 1 + pts[0][1] / 100;
      if (!Number.isFinite(baseFactor) || baseFactor <= 0) continue;
      winMap[sym] = pts.map(([t, v]) => {
        const rebasedVal = win === "24h" && cutoff === 0 ? v : ((1 + v / 100) / baseFactor - 1) * 100;
        return [t, Math.round(rebasedVal * 10000) / 10000];
      });
    }

    // 2) Apply absolute vs relative spread vs benchmark
    const benchLookup = new Map<number, number>(winMap[benchSym] || []);
    const out: Record<string, [number, number][]> = {};
    const timeMaps: Record<string, Map<number, number>> = {};
    const latest: Record<string, number> = {};
    let minTs = Infinity;
    let endTs = 0;

    for (const sym of order) {
      const pts = winMap[sym];
      if (!pts?.length) continue;
      const mapped: [number, number][] = [];
      const tm = new Map<number, number>();
      for (const [t, v] of pts) {
        if (mode === "rel" && benchLookup.size > 0) {
          const bv = benchLookup.get(t);
          if (bv === undefined) continue;
          const diff = Math.round((v - bv) * 10000) / 10000;
          mapped.push([t, diff]);
          tm.set(t, diff);
        } else {
          mapped.push([t, v]);
          tm.set(t, v);
        }
      }
      if (!mapped.length) continue;
      out[sym] = mapped;
      timeMaps[sym] = tm;
      latest[sym] = mapped[mapped.length - 1][1];
      minTs = Math.min(minTs, mapped[0][0]);
      endTs = Math.max(endTs, mapped[mapped.length - 1][0]);
    }

    const spanHrs = endTs > minTs ? (endTs - minTs) / 3600 : 0;
    const spanTxt = spanHrs >= 1 ? `${fx(spanHrs, spanHrs >= 10 ? 0 : 1)}h` : spanHrs > 0 ? `${Math.round(spanHrs * 60)}m` : win.toUpperCase();

    const ranked = order
      .filter((sym) => isNum(latest[sym]))
      .map((sym) => ({ sym, val: latest[sym] }))
      .sort((a, b) => b.val - a.val);
    const top = ranked[0] || null;
    const bot = ranked.length > 1 ? ranked[ranked.length - 1] : null;
    const spr = top && bot ? top.val - bot.val : null;

    return {
      rebased: out,
      byTime: timeMaps,
      latestVals: latest,
      spanLabel: spanTxt,
      leader: top,
      laggard: bot,
      spread: spr,
    };
  }, [perf, order, win, mode, benchSym]);

  const byTimeRef = useRef(byTime);
  const orderRef = useRef(order);
  const lastHoverTs = useRef<number | null>(null);
  byTimeRef.current = byTime;
  orderRef.current = order;

  useEffect(() => {
    const el = host.current!;
    const ch = createChart(el, { ...(baseOpts() as any), handleScroll: false, handleScale: false });
    chart.current = ch;

    ch.subscribeCrosshairMove((param) => {
      if (!param?.time || !param.point || param.point.x < 0 || param.point.y < 0) {
        if (lastHoverTs.current !== null) {
          lastHoverTs.current = null;
          setHover(null);
        }
        return;
      }
      const ts = Number(param.time);
      if (!Number.isFinite(ts) || lastHoverTs.current === ts) return;
      lastHoverTs.current = ts;
      const vals: Record<string, number> = {};
      for (const sym of orderRef.current) {
        const v = byTimeRef.current[sym]?.get(ts);
        if (v !== undefined) vals[sym] = v;
      }
      setHover({ ts, vals });
    });

    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        chart.current?.timeScale().fitContent();
      });
    });
    ro.observe(el);
    const onTheme = () => {
      ch.applyOptions(baseOpts() as any);
      orderRef.current.forEach((sym, i) => {
        series.current[sym]?.applyOptions({ color: cssVar(SERIES_C[i % 5]) });
      });
    };
    window.addEventListener(THEME_EVENT, onTheme);
    return () => {
      window.removeEventListener(THEME_EVENT, onTheme);
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      zeroOwner.current = null;
      ch.remove();
      chart.current = null;
      series.current = {};
    };
  }, []);

  useEffect(() => {
    const ch = chart.current;
    if (!ch) return;
    for (const [sym, ser] of Object.entries(series.current)) {
      if (!order.includes(sym)) {
        if (zeroOwner.current?.sym === sym) zeroOwner.current = null;
        ch.removeSeries(ser);
        delete series.current[sym];
      }
    }
    order.forEach((sym, i) => {
      const pts = rebased[sym];
      if (!pts) return;
      const isSel = sym === sel;
      const isBench = mode === "rel" && sym === benchSym;
      if (!series.current[sym]) {
        series.current[sym] = ch.addSeries(LineSeries, {
          color: cssVar(SERIES_C[i % 5]),
          lineWidth: isSel ? 3 : 2,
          title: short(sym),
          priceLineVisible: false,
          crosshairMarkerRadius: 3,
          priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => sg(v, 2, "%") },
        });
      }
      series.current[sym].applyOptions({
        color: cssVar(SERIES_C[i % 5]),
        lineWidth: isBench ? 1 : isSel ? 3 : 2,
        lineStyle: isBench ? 2 : 0,
        lastValueVisible: isSel && !hidden[sym],
        visible: !hidden[sym],
      });
      series.current[sym].setData(pts.map(([t, v]) => ({ time: t as UTCTimestamp, value: v })));
    });

    const firstVis = order.find((sym) => !hidden[sym] && series.current[sym] && rebased[sym]?.length);
    if (zeroOwner.current && zeroOwner.current.sym !== firstVis) {
      try {
        series.current[zeroOwner.current.sym]?.removePriceLine(zeroOwner.current.line);
      } catch {
        // ignore if already removed
      }
      zeroOwner.current = null;
    }
    if (firstVis && !zeroOwner.current) {
      zeroOwner.current = {
        sym: firstVis,
        line: series.current[firstVis].createPriceLine({
          price: 0,
          color: "rgba(155, 182, 188, 0.35)",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: false,
          title: "",
        }),
      };
    }

    ch.timeScale().fitContent();
  }, [rebased, order, sel, mode, benchSym, hidden]);

  const hasSeries = order.some((sym) => (rebased[sym]?.length || 0) > 1);
  const toggleSym = (sym: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setHidden((prev) => ({ ...prev, [sym]: !prev[sym] }));
  };

  return (
    <>
      <Ph
        code="COMP"
        right={
          <span className="perf-hdr-meta" data-tip="Window covered by collected 5m closed bars (or hovered crosshair bar)">
            {hover ? `@ ${hhmm(hover.ts)}` : `${spanLabel} · 5m`}
          </span>
        }
      >
        <span className="drag-handle" title="Drag header to swap panel">⠿</span> Relative performance
      </Ph>

      <div className="perf-sub">
        <Seg
          label="Lookback window"
          value={win}
          onChange={(v) => setWin(v)}
          options={PERF_WINS.map((o) => ({ v: o.v, label: o.label, tip: o.tip }))}
        />
        <Seg
          label="Reference baseline"
          value={mode}
          onChange={(v) => setMode(v)}
          options={[
            { v: "abs", label: "Abs %", tip: "Each market's cumulative % return from window start" },
            { v: "rel", label: `vs ${short(benchSym)}`, tip: `Outperformance / spread relative to ${short(benchSym)}` },
          ]}
        />
      </div>

      <div className="perf-chips" role="group" aria-label="Tracked series">
        {order.map((sym, i) => {
          const val = hover ? hover.vals[sym] : latestVals[sym];
          const isHidden = !!hidden[sym];
          const isSel = sym === sel;
          const color = `var(${SERIES_C[i % 5]})`;
          return (
            <div
              key={sym}
              className={`perf-chip${isSel ? " act" : ""}${isHidden ? " off" : ""}`}
              data-tip={`${sym}: click symbol to open chart · click dot to ${isHidden ? "show" : "hide"} line`}
            >
              <button
                type="button"
                className="perf-dot"
                onClick={(e) => toggleSym(sym, e)}
                aria-label={`${isHidden ? "Show" : "Hide"} ${short(sym)} line`}
                aria-pressed={!isHidden}
              >
                <span style={{ background: isHidden ? "transparent" : color, borderColor: color }} />
              </button>
              <button
                type="button"
                className="perf-sym"
                onClick={() => selectSymbol(sym)}
              >
                <b>{short(sym)}</b>
                <span className={mode === "rel" && sym === benchSym ? "muted" : ud(val)}>
                  {sg(val, 2, "%")}
                </span>
              </button>
            </div>
          );
        })}
      </div>

      <div className="pb chart-wrap">
        <div ref={host} className="chart-host" />
        {!hasSeries && <div className="chart-empty">Collecting 5m closed candles for relative performance…</div>}
      </div>

      <div className="perf-footer">
        {leader ? (
          <button
            type="button"
            className="perf-stat-btn"
            onClick={() => selectSymbol(leader.sym)}
            data-tip={`Strongest performer over ${win.toUpperCase()} — click to inspect ${short(leader.sym)}`}
          >
            <span className="muted">Leader</span>
            <b>{short(leader.sym)}</b>
            <span className={ud(leader.val)}>{sg(leader.val, 2, "%")}</span>
          </button>
        ) : (
          <span className="muted">Waiting for bars…</span>
        )}
        {laggard && (
          <button
            type="button"
            className="perf-stat-btn"
            onClick={() => selectSymbol(laggard.sym)}
            data-tip={`Weakest performer over ${win.toUpperCase()} — click to inspect ${short(laggard.sym)}`}
          >
            <span className="muted">Laggard</span>
            <b>{short(laggard.sym)}</b>
            <span className={ud(laggard.val)}>{sg(laggard.val, 2, "%")}</span>
          </button>
        )}
        {spread !== null && (
          <span className="perf-spread" data-tip="Dispersion between strongest and weakest tracked market">
            <span className="muted">Spread</span>
            <b>{fx(spread, 2)}%</b>
          </span>
        )}
      </div>
    </>
  );
}

export function PerfChart() {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<Record<string, ISeriesApi<"Line">>>({});
  const perf = useStore((s) => s.perf);
  const order = usePerfOrder();

  const orderRef = useRef<string[]>(order);
  orderRef.current = order;
  useEffect(() => {
    const el = host.current!;
    const ch = createChart(el, { ...(baseOpts() as any), handleScroll: false, handleScale: false });
    chart.current = ch;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = 0;
        chart.current?.timeScale().fitContent();
      });
    });
    ro.observe(el);
    const onTheme = () => {
      ch.applyOptions(baseOpts() as any);
      orderRef.current.forEach((sym, i) => {
        series.current[sym]?.applyOptions({ color: cssVar(SERIES_C[i % 5]) });
      });
    };
    window.addEventListener(THEME_EVENT, onTheme);
    return () => {
      window.removeEventListener(THEME_EVENT, onTheme);
      if (raf) cancelAnimationFrame(raf);
      ro.disconnect();
      ch.remove();
      chart.current = null;
      series.current = {};
    };
  }, []);
  useEffect(() => {
    if (!chart.current) return;
    for (const [sym, ser] of Object.entries(series.current)) {
      if (!order.includes(sym)) { chart.current.removeSeries(ser); delete series.current[sym]; }
    }
    order.forEach((sym, i) => {
      if (!perf[sym]) return;
      if (!series.current[sym])
        series.current[sym] = chart.current!.addSeries(LineSeries, {
          color: cssVar(SERIES_C[i % 5]), lineWidth: 2, title: short(sym), priceLineVisible: false, crosshairMarkerRadius: 3,
          priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => sg(v, 2, "%") },
        });
      series.current[sym].applyOptions({ color: cssVar(SERIES_C[i % 5]) });
      const pts = Array.from(
        perf[sym].reduce((acc, [t, v]) => {
          if (Number.isFinite(t) && Number.isFinite(v)) acc.set(t, v);
          return acc;
        }, new Map<number, number>()).entries(),
      ).sort((a, b) => a[0] - b[0]);
      series.current[sym].setData(pts.map(([t, v]) => ({ time: t as UTCTimestamp, value: v })));
    });
    chart.current.timeScale().fitContent();
  }, [perf, order]);
  const hasSeries = order.some((sym) => (perf[sym]?.length || 0) > 1);
  return (
    <div className="pb chart-wrap">
      <div ref={host} className="chart-host" />
      {!hasSeries && <div className="chart-empty">Collecting 5m closed candles for relative performance…</div>}
    </div>
  );
}

/** At most 5 series (the palette has 5 hues; colours are never cycled): the loaded symbol plus the first others in the universe. */
function usePerfOrder(): string[] {
  const all: string[] = useStore((s) => s.ov?.settings.symbols) || [];
  const sel = useStore((s) => s.symbol);
  const key = `${sel}|${all.join(",")}`;
  const ref = useRef<{ key: string; v: string[] }>({ key: "", v: [] });
  if (ref.current.key !== key) {
    const rest = all.filter((x) => x !== sel);
    ref.current = { key, v: (sel && all.includes(sel) ? [sel, ...rest] : rest).slice(0, 5).sort((a, b) => all.indexOf(a) - all.indexOf(b)) };
  }
  return ref.current.v;
}

export function PerfLegend() {
  const perf = useStore((s) => s.perf);
  const order = usePerfOrder();
  return (
    <span className="legend">
      {order.map((s, i) => {
        const v = perf[s]?.[perf[s].length - 1]?.[1];
        return (
          <span key={s}>
            <span style={{ color: `var(${SERIES_C[i % 5]})` }}>●</span> <span className="w">{short(s)}</span> <span className={ud(v)}>{sg(v, 2, "%")}</span>&nbsp;&nbsp;
          </span>
        );
      })}
    </span>
  );
}
