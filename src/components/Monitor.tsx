"use client";
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { loadMonitor, loadNews, loadOverview, selectSymbol, selectTf } from "@/lib/data";
import { getState, setState, openConfirm, safeHref, showNotice, useModelLabel, useStore, useVenue, venueOf } from "@/lib/store";
import { age, cssVar, decimalsOf, dt, fx, hhmm, hhmmss, isNum, px, sg, short, TFL, ud, usd } from "@/lib/format";
import { IndicatorsMenu, PerfPanel, PriceChart } from "./Charts";
import { ChartTypeSwitch } from "./CaliTerrain";
import { NeuralCorePanel } from "./NeuralCore";
import { ask, setPosCap, useNow } from "./TopBar";
import { baseOf, CoinLogo, ExpandBtn, ModelLogo, Ph, PhIcon, Seg, Sym } from "./ui";
import { COIN_LOGOS } from "@/lib/coins";
import { useTheme, type ThemeMode } from "@/lib/theme";
import { ChevronDown, ChevronUp, CircleCheck, CircleSlash, Loader2, Minus, Radar, RotateCw, Sparkles, TrendingDown, TrendingUp } from "lucide-react";


const DEFAULT_PANEL_AREAS: Record<string, string> = {
  mon: "mon",
  chart: "chart",
  kai: "kai",
  acct: "acct",
  perf: "perf",
  map: "map",
  book: "book",
  news: "news",
  tape: "tape",
  stats: "stats",
};

const VALID_PANEL_KEYS = Object.keys(DEFAULT_PANEL_AREAS);
const VALID_PANEL_VALUES = new Set(Object.values(DEFAULT_PANEL_AREAS));

function sanitizePanelAreas(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_PANEL_AREAS;
  const src = raw as Record<string, unknown>;
  const next: Record<string, string> = {};
  const usedValues = new Set<string>();
  for (const key of VALID_PANEL_KEYS) {
    const val = src[key];
    if (typeof val !== "string" || !VALID_PANEL_VALUES.has(val) || usedValues.has(val)) {
      return DEFAULT_PANEL_AREAS;
    }
    next[key] = val;
    usedValues.add(val);
  }
  return usedValues.size === VALID_PANEL_KEYS.length ? next : DEFAULT_PANEL_AREAS;
}

function isPanelAreasCustomized(areas: Record<string, string>): boolean {
  return VALID_PANEL_KEYS.some((key) => areas[key] !== DEFAULT_PANEL_AREAS[key]);
}

export function MonitorView({ hidden }: { hidden: boolean }) {
  const decisions = useStore((s) => s.decisions);
  const ov = useStore((s) => s.ov);
  const latestDec = decisions[0];
  const openPositions = Array.isArray(ov?.account?.positions) ? ov.account.positions : [];
  const totalUpnl = ov?.account?.wallet?.unrealized_pnl;
  const maxPos = ov?.settings?.max_positions;
  const [logCollapsed, setLogCollapsed] = useState(true);
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(max-width: 760px)").matches : false
  );
  const [mobileShowAll, setMobileShowAll] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 760px)");
    const onChange = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    setIsMobile(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const showLogBody = !logCollapsed || isMobile;
  const [panelAreas, setPanelAreas] = useState<Record<string, string>>(() => {
    if (typeof window === "undefined") return DEFAULT_PANEL_AREAS;
    try {
      const stored = localStorage.getItem("calibrain_panel_areas");
      if (stored) {
        return sanitizePanelAreas(JSON.parse(stored));
      }
    } catch {
      // ignore
    }
    return DEFAULT_PANEL_AREAS;
  });
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const savePanelAreas = (next: Record<string, string>) => {
    const clean = sanitizePanelAreas(next);
    setPanelAreas(clean);
    const customized = isPanelAreasCustomized(clean);
    setState({ panelCustomized: customized });
    try {
      localStorage.setItem("calibrain_panel_areas", JSON.stringify(clean));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const customized = isPanelAreasCustomized(panelAreas);
    setState({ panelCustomized: customized });
  }, [panelAreas]);

  useEffect(() => {
    const onReset = () => {
      setPanelAreas(DEFAULT_PANEL_AREAS);
      setState({ panelCustomized: false });
    };
    window.addEventListener("calibrain:reset-layout", onReset);
    return () => window.removeEventListener("calibrain:reset-layout", onReset);
  }, []);

  const handlePanelMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0 || e.currentTarget.classList.contains("expanded")) {
      e.currentTarget.draggable = false;
      return;
    }
    const target = e.target as HTMLElement;
    const header = target.closest(".ph");
    const isInteractive = !!target.closest("button, a, input, select, .seg, .ind-menu, [role='button'], [data-no-drag]");
    const canDrag =
      !!header &&
      !header.classList.contains("sub") &&
      header.closest(".pnl") === e.currentTarget &&
      !isInteractive;
    const panel = e.currentTarget;
    panel.draggable = canDrag;
    if (canDrag) {
      const clearDrag = () => {
        panel.draggable = false;
        window.removeEventListener("mouseup", clearDrag);
        window.removeEventListener("blur", clearDrag);
      };
      window.addEventListener("mouseup", clearDrag, { once: true });
      window.addEventListener("blur", clearDrag, { once: true });
    }
  };

  const handlePanelMouseUp = (e: React.MouseEvent<HTMLElement>) => {
    e.currentTarget.draggable = false;
  };

  const handleDragStart = (e: React.DragEvent<HTMLElement>, key: string) => {
    if (!e.currentTarget.draggable) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.setData("text/plain", key);
    e.dataTransfer.effectAllowed = "move";
    setDraggingKey(key);
  };

  const handleDragOver = (e: React.DragEvent<HTMLElement>, key: string) => {
    if (!draggingKey && !e.dataTransfer.types.includes("text/plain")) return;
    e.preventDefault();
    if (dragOverKey !== key) setDragOverKey(key);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLElement>, key: string) => {
    if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null) && dragOverKey === key) {
      setDragOverKey(null);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLElement>, targetKey: string) => {
    e.preventDefault();
    e.currentTarget.draggable = false;
    const sourceKey = e.dataTransfer.getData("text/plain") || draggingKey;
    setDraggingKey(null);
    setDragOverKey(null);
    if (!sourceKey || sourceKey === targetKey || !(sourceKey in panelAreas)) return;

    // Swap grid area assignments
    const next = { ...panelAreas };
    const temp = next[sourceKey];
    next[sourceKey] = next[targetKey];
    next[targetKey] = temp;
    savePanelAreas(next);
  };

  const handleDragEnd = (e: React.DragEvent<HTMLElement>) => {
    e.currentTarget.draggable = false;
    setDraggingKey(null);
    setDragOverKey(null);
  };

  const dragPanelProps = (key: string, baseClass: string) => ({
    className: `pnl ${baseClass} draggable-panel${draggingKey === key ? " dragging" : ""}${dragOverKey === key ? " drag-over" : ""}`,
    draggable: false,
    onMouseDownCapture: handlePanelMouseDown,
    onMouseUp: handlePanelMouseUp,
    onDragStart: (e: React.DragEvent<HTMLElement>) => handleDragStart(e, key),
    onDragOver: (e: React.DragEvent<HTMLElement>) => handleDragOver(e, key),
    onDragLeave: (e: React.DragEvent<HTMLElement>) => handleDragLeave(e, key),
    onDrop: (e: React.DragEvent<HTMLElement>) => handleDrop(e, key),
    onDragEnd: handleDragEnd,
    style: { gridArea: panelAreas[key] },
  });

  return (
    <main className={`view on${mobileShowAll ? " mob-show-all" : ""}`} style={hidden ? { display: "none" } : undefined}>
      {isMobile && (
        <div className="mob-view-bar" role="region" aria-label="Monitor layout">
          <span className="mob-view-lbl">Monitor panels</span>
          <span className="seg" role="group" aria-label="Show core or all panels">
            <button type="button" className={!mobileShowAll ? "on" : ""} aria-pressed={!mobileShowAll} onClick={() => setMobileShowAll(false)}>
              Core
            </button>
            <button type="button" className={mobileShowAll ? "on" : ""} aria-pressed={mobileShowAll} onClick={() => setMobileShowAll(true)}>
              All panels
            </button>
          </span>
        </div>
      )}
      <NeuralCorePanel hidden={hidden} />
      <div className={`grid-mon${logCollapsed ? " log-dock-collapsed" : " log-dock-open"}${mobileShowAll ? " mob-show-all" : ""}`}>
        <section {...dragPanelProps("mon", "a-mon")}>
          <Ph code="MON" right={<><span className="live"><span className="pulse" />live</span><button className="mini" onClick={() => setState({ modal: { kind: "universe" } })} data-tip="Choose which perps the bot watches and trades (UNIV)">Edit list</button></>}>
            <span className="drag-handle" title="Drag header to swap panel">⠿</span> Markets
          </Ph>
          <div className="pb tight scroll watch-scroll"><Watchlist /></div>
          <Ph code="WEI" sub right={<MacroRight />}>Cross-asset</Ph>
          <div className="pb tight scroll macro"><Macro /></div>
        </section>

        <section {...dragPanelProps("chart", "a-chart")}>
          <ChartHeader />
          <PriceChart />
        </section>

        <section {...dragPanelProps("kai", "a-kai")}>
          <Ph code="KRS" right={<SignalHeaderRight />}>
            <span className="drag-handle" title="Drag header to swap panel">⠿</span> <ModelBadge /> signal
          </Ph>
          <div className="pb scroll"><KairosPanel /></div>
          <NextBarTimer />
        </section>

        <section {...dragPanelProps("acct", "a-acct")}>
          <Account />
        </section>

        <section {...dragPanelProps("perf", "a-perf")}>
          <PerfPanel />
        </section>

        <section {...dragPanelProps("map", "a-map")}>
          <MarketMap visible={!hidden} />
        </section>

        <section {...dragPanelProps("book", "a-book")}>
          <BookPanel />
        </section>

        <section {...dragPanelProps("news", "a-news")}>
          <NewsPanel />
        </section>

        <section {...dragPanelProps("tape", "a-tape")}>
          <Tape />
        </section>

        <section {...dragPanelProps("stats", "a-stats")}>
          <Stats />
        </section>

        <section className={`pnl a-log floating-log${logCollapsed && !isMobile ? " collapsed" : ""}`}>
          <div
            className="ph floating-log-head"
            onClick={(e) => {
              if (isMobile) return;
              if ((e.target as HTMLElement).closest("button") && !(e.target as HTMLElement).closest(".float-collapse-btn")) return;
              setLogCollapsed((c) => !c);
            }}
          >
            <PhIcon code="BLTR" />
            <span className="ph-title floating-log-title">
              <b>Decisions &amp; Positions</b>
              <span className="muted floating-log-sub"><ModelName /></span>
              <span className="floating-log-sep" aria-hidden="true">·</span>
              <span className="floating-log-stat">{decisions.length} decisions</span>
              <span className="floating-log-sep" aria-hidden="true">·</span>
              <span className={`floating-log-stat${openPositions.length ? " active" : ""}`}>
                {openPositions.length}{maxPos ? `/${maxPos}` : ""} open
                {openPositions.length > 0 && isNum(totalUpnl) ? (
                  <> (<span className={ud(totalUpnl)}>{sg(totalUpnl)}</span>)</>
                ) : null}
              </span>
              {latestDec && (
                <span className="floating-log-preview">
                  <span className="floating-log-sep" aria-hidden="true">·</span>
                  <span className="mono">{short(latestDec.symbol)}</span>
                  <span className={`tag ${latestDec.action}`}>{latestDec.action}</span>
                  <span className="mono">{sg(latestDec.ev_long_r, 2)}R / {sg(latestDec.ev_short_r, 2)}R</span>
                  <span className="muted">{age(Date.now() / 1000 - latestDec.ts)} ago</span>
                </span>
              )}
            </span>
            <span className="ph-r floating-log-right">
              <span className="muted floating-log-hint">click row for details</span>
              <button
                type="button"
                className="float-collapse-btn iconbtn"
                onClick={(e) => {
                  e.stopPropagation();
                  setLogCollapsed((c) => !c);
                }}
                aria-label={logCollapsed ? "Expand decisions and positions drawer" : "Collapse decisions and positions drawer"}
                data-tip={logCollapsed ? "Expand decisions and positions drawer" : "Collapse decisions and positions drawer"}
              >
                {logCollapsed ? <ChevronUp size={15} strokeWidth={1.8} /> : <ChevronDown size={15} strokeWidth={1.8} />}
              </button>
              <span className="inline-flex" onClickCapture={() => { if (logCollapsed) setLogCollapsed(false); }}>
                <ExpandBtn />
              </span>
            </span>
          </div>
          {showLogBody && (
            <div className="floating-split">
              <div className="floating-pane floating-pane-dec">
                <div className="floating-subh">
                  <b>Decisions, <ModelName /></b>
                  <span className="muted">{decisions.length} recent</span>
                </div>
                <div className="pb tight scroll"><Blotter /></div>
              </div>
              <div className="floating-pane floating-pane-pos">
                <div className="floating-subh">
                  <PhIcon code="PST" />
                  <b>Positions</b>
                  <span className="muted">
                    {openPositions.length}{maxPos ? `/${maxPos}` : ""} open
                    {openPositions.length > 0 && isNum(totalUpnl) ? (
                      <> · <span className={`mono ${ud(totalUpnl)}`}>{sg(totalUpnl)} USDT</span></>
                    ) : null}
                  </span>
                  <button
                    type="button"
                    className="mini ml-auto"
                    onClick={() => setPosCap()}
                    data-tip="Change the max number of open positions. Applies to new entries only."
                  >
                    Cap
                  </button>
                </div>
                <div className="pb tight scroll"><PositionsPane /></div>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

/* ---------------------------------------------------------------- watchlist */
function spark(vals: number[] | undefined, w = 54, h = 16) {
  if (!vals || vals.length < 2) return null;
  const mn = Math.min(...vals), mx = Math.max(...vals), r = mx - mn || 1;
  const d = vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)},${(h - 1 - ((v - mn) / r) * (h - 2)).toFixed(1)}`).join(" ");
  return <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}><polyline points={d} fill="none" stroke={vals[vals.length - 1] >= vals[0] ? "var(--up)" : "var(--down)"} strokeWidth={1.25} /></svg>;
}

const LastCell = memo(function LastCell({ value }: { value?: string }) {
  const prev = useRef(value);
  const ref = useRef<HTMLTableCellElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    let raf = 0;
    if (el && prev.current && value && prev.current !== value) {
      const cls = Number(value) > Number(prev.current) ? "flash-up" : "flash-dn";
      el.classList.remove("flash-up", "flash-dn");
      raf = requestAnimationFrame(() => el.classList.add(cls));
    }
    prev.current = value;
    return () => { if (raf) cancelAnimationFrame(raf); };
  }, [value]);
  return <td ref={ref} className="r">{px(value)}</td>;
});

function Watchlist() {
  const mon = useStore((s) => s.mon);
  const ticks = useStore((s) => s.ticks);
  const symbol = useStore((s) => s.symbol);
  const latest = useStore((s) => s.latest);
  const rows = Array.isArray(mon?.rows) ? mon.rows : null;
  if (!rows) return <div className="empty">Loading…</div>;
  return (
    <table className="t">
      <thead><tr><th>Market</th><th className="r">Last</th><th className="r">24h</th><th className="wl-trend">Trend</th><th className="r wl-fund">Funding</th><th className="r">Signal</th></tr></thead>
      <tbody>
        {rows.map((r: any) => {
          const t = ticks?.[r.symbol];
          const last = t?.last ?? r.last, pct = t?.pct24h ?? r.pct24h;
          const d = latest?.[r.symbol];
          const regimeTxt = r.regime ? `${r.regime}${isNum(r.regime_confidence) ? ` (${Math.round(r.regime_confidence * 100)}%)` : ""}` : "unknown";
          const tip = `${r.symbol}\nregime ${regimeTxt}${r.strategy_name ? ` · ${r.strategy_name}` : ""}\nfunding ${sg(isNum(r.funding) ? r.funding * 100 : null, 4, "%")}\nmark ${px(t?.mark ?? r.mark)} · index ${px(r.index)}\n24h H ${px(r.high24h)} L ${px(r.low24h)}\nturnover $${usd(r.turnover24h)} · OI $${usd(r.oi_value)}\ntestnet ${px(t?.testnet_last ?? r.testnet_last)} (${sg(r.divergence_bp, 1)} bp)`;
          return (
            <tr key={r.symbol} className={`click ${r.symbol === symbol ? "sel" : ""}`} onClick={() => selectSymbol(r.symbol)} data-tip={tip}>
              <td className="sym"><Sym symbol={r.symbol} /></td>
              <LastCell value={last} />
              <td className={`r ${ud(pct)}`}>{sg(pct, 2, "%")}</td>
              <td className="wl-trend">{spark(r.spark)}</td>
              <td className={`r wl-fund ${ud(r.funding)}`}>{sg(isNum(r.funding) ? r.funding * 100 : null, 4)}</td>
              <td className="r">
                {!d ? <span className="tag flat">—</span> : d.error_kind ? <span className="tag err" data-tip={d.error_kind}>error</span> : (
                  <span className={`tag ${d.action}`} data-tip={`${d.action}${d.exploration ? " (explore)" : ""}, ${age(Date.now() / 1000 - d.ts)} ago\nEV long ${sg(d.ev_long_r, 3)}R, short ${sg(d.ev_short_r, 3)}R`}>{d.action || "—"}</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function MacroRight() {
  const macroTs = useStore((s) => s.mon?.macro_ts);
  const now = useNow(15_000);
  return (
    <span data-tip={macroTs ? `Cross-asset quotes synced ${dt(macroTs)}` : "Yahoo Finance & alternative.me"}>
      Yahoo, alt.me{macroTs ? ` · ${age(Math.max(0, now / 1000 - macroTs))}` : ""}
    </span>
  );
}

function Macro() {
  const mon = useStore((s) => s.mon);
  const names: Record<string, string> = { SPX_fut: "S&P 500 futures", NDX_fut: "Nasdaq 100 futures", DXY: "Dollar index", Gold: "Gold futures", US10Y: "US 10Y yield", VIX: "VIX" };
  const fg = mon?.fear_greed;
  return (
    <table className="t">
      <thead><tr><th>Instrument</th><th className="r">Last</th><th className="r">8h</th></tr></thead>
      <tbody>
        {Object.entries<any>(mon?.macro || {}).map(([k, v]) => (
          <tr key={k}><td className="amb">{names[k] || k}</td><td className="r">{fx(v.last, k === "US10Y" ? 3 : 2)}</td><td className={`r ${ud(v.chg_8h_pct)}`}>{sg(v.chg_8h_pct, 2, "%")}</td></tr>
        ))}
        {fg && <tr data-tip={`Crypto fear & greed: ${fg.value} (${fg.label}); a week ago ${fg.week_ago}`}><td className="amb">Fear &amp; greed</td><td className="r">{fg.value}</td><td className="r muted">{String(fg.label).toLowerCase()}</td></tr>}
      </tbody>
    </table>
  );
}

/* ---------------------------------------------------------------- chart header */
function ChartHeader() {
  const mkt = useStore((s) => s.mkt);
  const symbol = useStore((s) => s.symbol);
  const tf = useStore((s) => s.tf);
  const ov = useStore((s) => s.ov);
  const tick = useStore((s) => (symbol ? s.ticks[symbol] : undefined));
  const last = tick?.last ?? mkt?.ticker?.lastPrice;
  const pct = tick?.pct24h ?? (isNum(mkt?.ticker?.price24hPcnt) ? 100 * mkt.ticker.price24hPcnt : null);
  const tickerAge = mkt?.freshness?.ticker_age_s;
  const staleFeed = tickerAge != null && tickerAge > 45;
  const regSnap = symbol ? ov?.regimes?.[symbol] : null;
  const regLabel = regSnap?.regime ? String(regSnap.regime).replace("/", " · ").replace(/_/g, " ") : null;
  const regTone = regSnap?.trend === "trend_up" ? "up" : regSnap?.trend === "trend_down" ? "dn" : regSnap?.trend === "chop_turbulent" ? "err" : "amb";
  return (
    <div className="ph chart-head">
      <div className="chart-head-id">
        <span className="drag-handle" title="Drag header to swap panel">⠿</span>
        {symbol && <CoinLogo symbol={symbol} size={26} />}
        <span className="ph-title chart-head-title">
          <span className="px">{px(last)}</span>
          <span className={ud(pct)}>{sg(pct, 2, "%")}</span>
          {regLabel && (
            <span
              className={`tag ${regTone} chart-reg-tag`}
              data-tip={`Market regime: ${regSnap.regime}\nEfficiency: ${fx(regSnap.efficiency_ratio, 2)} · Vol %ile: ${Math.round((regSnap.vol_percentile || 0) * 100)}% · GARCH: ${fx(regSnap.garch_ratio, 2)}× · Confidence: ${Math.round((regSnap.confidence || 0) * 100)}%`}
            >
              {regLabel}
            </span>
          )}
          {staleFeed && <span className="tag err" data-tip={`Latest market ticker is ${Math.round(tickerAge)}s old`}>stale</span>}
        </span>
        <span className="chart-head-exp chart-head-exp-sm">
          <ExpandBtn />
        </span>
      </div>
      <div className="chart-head-ctrls">
        <span className="seg chart-tf-seg" role="group" aria-label="Chart timeframe">
          {Object.entries(TFL).map(([k, l]) => <button key={k} type="button" className={k === tf ? "on" : ""} aria-pressed={k === tf} onClick={() => selectTf(k)}>{l}</button>)}
        </span>
        <ChartTypeSwitch />
        <IndicatorsMenu />
        <span className="ph-r chart-head-exp chart-head-exp-lg">
          <ExpandBtn />
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- model signal */
function ModelName() {
  return <>{useModelLabel()}</>;
}
function ModelBadge() {
  const p = useStore((s) => s.ov?.settings.model_provider) || "gemini";
  return <><ModelLogo provider={p} size={18} /><ModelName /></>;
}

function PBars({ probs, labels }: { probs: Record<string, number>; labels?: Record<string, string> }) {
  const e = Object.entries(probs), mx = Math.max(...e.map((x) => x[1]));
  return <>{e.map(([k, v]) => (
    <div className="pr" key={k}><span className="lb" title={labels?.[k] || k}>{labels?.[k] || k}</span><div className="tr"><div className={`fl ${v === mx ? "top" : ""}`} style={{ width: `${(100 * v).toFixed(1)}%` }} /></div><span className="vv">{(100 * v).toFixed(0)}%</span></div>
  ))}</>;
}

function NextBarTimer() {
  const tfMin = useStore((s) => s.ov?.settings?.decision_tf_minutes) || 15;
  const now = useNow(1000);
  const periodMs = tfMin * 60_000;
  const remS = Math.max(0, Math.ceil((Math.ceil(now / periodMs) * periodMs - now) / 1000));
  const m = Math.floor(remS / 60);
  const s = remS % 60;
  return (
    <div className="sig-footer" data-tip={`Next automatic ${tfMin}m bar evaluation`}>
      <span className="muted">Next {tfMin}m bar check</span>
      <span className="sig-nextbar mono">
        {String(m).padStart(2, "0")}:{String(s).padStart(2, "0")}
      </span>
    </div>
  );
}

function SignalHeaderRight() {
  const asking = useStore((s) => s.asking);
  const symbol = useStore((s) => s.symbol);
  const busy = !!asking;
  const busyThis = asking === symbol;
  return (
    <>
      <button
        type="button"
        className="mini"
        disabled={busy}
        onClick={() => ask(false)}
        data-tip={busy ? `Waiting for ${short(asking || "")} forecast…` : "Ask the model now (1 request)"}
      >
        {busyThis ? <><Loader2 size={12} className="spin" aria-hidden="true" /> Asking…</> : "Ask now"}
      </button>
      <button
        type="button"
        className="mini"
        disabled={busy}
        onClick={() => ask(true)}
        aria-label="Ask with consistency probes"
        data-tip="Ask + repeat and mirror consistency probes (3 extra requests)"
      >
        <Radar size={13} strokeWidth={1.7} />
      </button>
    </>
  );
}

function KairosPanel() {
  const symbol = useStore((s) => s.symbol);
  const d = useStore((s) => (s.symbol ? s.latest[s.symbol] : undefined));
  const mkt = useStore((s) => s.mkt);
  const ov = useStore((s) => s.ov);
  const asking = useStore((s) => s.asking);
  const tick = useStore((s) => (s.symbol ? s.ticks[s.symbol] : undefined));
  const [showTech, setShowTech] = useState(false);
  const now = useNow(5000);
  const pv = mkt?.symbol === symbol ? mkt?.state_preview : null;
  const isAskingThis = !!symbol && asking === symbol;
  const loadingBanner = isAskingThis ? (
    <div className="sig-loading" role="status">
      <Loader2 size={14} className="spin" aria-hidden="true" />
      <span>Requesting fresh forecast for <b>{short(symbol)}</b>…</span>
    </div>
  ) : null;

  if (!d)
    return (
      <>
        {loadingBanner}
        <div className="sig-hero flat">
          <span className="sig-act flat"><Minus size={20} strokeWidth={1.8} aria-hidden="true" />Waiting</span>
          <div className="sig-meta">
            <b>No signal yet</b>
            <span className="muted">
              {ov?.kairos.configured
                ? `${ov.kairos.label} is asked on every closed ${ov.settings.decision_tf_minutes}m bar. Ask now asks straight away.`
                : "Configure your Google Gemini API key in Keys & Providers to start receiving signals."}
            </span>
          </div>
        </div>
        {pv?.meta && <dl className="facts">
          <div><dt>Next stop</dt><dd>{fx(pv.meta.sl_bp / 100, 2)}%</dd></div><div><dt>Next target</dt><dd>{fx(pv.meta.tp_bp / 100, 2)}%</dd></div><div><dt>Horizon</dt><dd>{pv.meta.horizon_min} min</dd></div>
        </dl>}
      </>
    );

  if (d.error_kind) {
    return (
      <>
        {loadingBanner}
        <div className="sig-hero dn">
          <span className="sig-act dn"><CircleSlash size={20} strokeWidth={1.8} aria-hidden="true" />Error</span>
          <div className="sig-meta">
            <b>{d.error_kind}</b>
            <span className="muted">{dt(d.ts)}, recorded as a request failure, never as a &quot;no trade&quot; judgment.</span>
          </div>
        </div>
        {d.error_msg && <p className="muted" style={{ margin: "0 0 10px" }}>{d.error_msg}</p>}
        <div className="sig-err-actions">
          <button type="button" className="btn sm primary" disabled={!!asking} onClick={() => ask(false)}>
            <RotateCw size={12} className={isAskingThis ? "spin" : ""} aria-hidden="true" />
            {isAskingThis ? "Retrying…" : "Retry now"}
          </button>
          <button type="button" className="btn sm" onClick={() => setState({ modal: { kind: "keys" } })}>
            Open Keys
          </button>
        </div>
      </>
    );
  }

  const p = d.parsed || {}, sl = d.sl_bp / 100, tp = d.tp_bp / 100;
  const ageS = Math.max(0, now / 1000 - d.ts);
  const maxAgeS = ov?.settings?.signal_max_age_s ?? 60;
  const isExpired = d.action !== "flat" && ageS > maxAgeS;

  const livePxRaw = tick?.last ?? (mkt?.symbol === symbol ? mkt?.ticker?.lastPrice : null) ?? d.price;
  const livePx = isNum(livePxRaw) ? Number(livePxRaw) : null;
  const dec = decimalsOf(livePxRaw);
  const isTrade = d.action === "long" || d.action === "short";
  const stopPx = livePx !== null && isTrade ? livePx * (1 + (d.action === "long" ? -sl : sl) / 100) : null;
  const targetPx = livePx !== null && isTrade ? livePx * (1 + (d.action === "long" ? tp : -tp) / 100) : null;

  const equity = isNum(ov?.account?.wallet?.equity) ? Number(ov.account.wallet.equity) : null;
  const st = ov?.settings;
  const riskPct = st ? (d.exploration && st.exploration_mode ? Math.min(st.explore_risk_pct, st.risk_per_trade_pct) : st.risk_per_trade_pct) : null;
  let estNotional: number | null = null;
  let estRiskUsd: number | null = null;
  if (equity !== null && riskPct !== null && sl > 0 && st) {
    estRiskUsd = (equity * riskPct) / 100;
    const rawNotional = estRiskUsd / (sl / 100);
    estNotional = Math.min(rawNotional, st.max_notional_usdt ?? rawNotional, equity * (st.max_leverage ?? 3));
  }

  const e = [-2, -1, -1 / 3, 1 / 3, 1, 2].map((x) => x * sl);
  const binL: Record<string, string> = {};
  ["< " + fx(e[0], 2), `${fx(e[0], 2)}…${fx(e[1], 2)}`, `${fx(e[1], 2)}…${fx(e[2], 2)}`, `${fx(e[2], 2)}…${fx(e[3], 2)}`, `${fx(e[3], 2)}…${fx(e[4], 2)}`, `${fx(e[4], 2)}…${fx(e[5], 2)}`, "> " + fx(e[5], 2)]
    .forEach((l, i) => (binL["bin_" + i] = l + "%"));
  const top = (q: string) => (p[q] ? Object.entries<number>(p[q].probs).sort((a, b) => b[1] - a[1])[0] : null);
  const reg = top("regime"), crowd = top("crowding");
  const v2 = d.p_up !== undefined && d.p_up !== null;
  const reasons = String(d.reason || "").split(/;\s*/).map((r) => r.trim()).filter(Boolean);
  const act = d.action === "long" ? "up" : d.action === "short" ? "dn" : "flat";
  const ActIcon = d.action === "long" ? TrendingUp : d.action === "short" ? TrendingDown : Minus;
  const ev = (k: "long" | "short") => (
    <div className="ev-tile" data-tip={v2 ? `Calibrated EV (the model blended with this bracket's base rates).\nRaw model ${sg(d[`ev_${k}_raw_r`], 3)}R, base rates alone ${sg(d[`ev_${k}_base_r`], 3)}R` : undefined}>
      <span className="l">EV {k}{v2 ? <span className="muted"> calibrated</span> : null}</span>
      <span className={`n ${ud(d[`ev_${k}_r`])}`}>{sg(d[`ev_${k}_r`], 2)}R</span>
      {v2 && isNum(d[`ev_${k}_raw_r`]) && <span className="s">raw {sg(d[`ev_${k}_raw_r`], 2)}R</span>}
    </div>
  );
  const pct = (x: any) => (isNum(x) ? `${(100 * Number(x)).toFixed(0)}%` : "—");
  const facts: [string, React.ReactNode, string?][] = v2 ? [
    ["P(up), calibrated", <>{pct(d.p_up)} <span className="muted">raw {pct(d.p_up_raw)}</span></>, "Calibrated P(price higher at horizon); raw = model alone"],
    ["Big move", <>{pct(d.p_big_move)} <span className="muted">base {pct(d.p_big_move_base)}</span></>, "Calibrated P(move ≥ 1 stop either way) against its base rate"],
    ...(p.mean_reversion ? [["Mean reversion", pct(p.mean_reversion.p)] as [string, React.ReactNode, string?]] : []),
    ["Model weight", fx(typeof d.weights?.long_bracket === "object" ? d.weights.long_bracket.model : d.weights?.long_bracket, 2), "w in w × model + (1 − w) × base rates"],
    ...(d.events !== undefined ? [
      ["Events", d.events?.length ? d.events.join(", ").replace(/_/g, " ") : "none", "Market events on the decision bar. With trade trigger = events, trades happen only on these bars."],
      ["Regime", d.regime ? `${String(d.regime).replace(/\//g, " · ").replace(/_/g, " ")}${d.regime_detail?.confidence != null ? ` (${Math.round(d.regime_detail.confidence * 100)}%)` : ""}` : "—", "Multi-factor market regime (Kaufman ER × GARCH volatility × EMA/ADX × microstructure stress)"],
      ...(d.strategy_name || d.strategy_id || d.strategy_selection_status ? [
        [
          "Strategy",
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>{d.strategy_name || d.strategy_id || "None"}</span>
            {d.strategy_version && <span className="muted">v{d.strategy_version}</span>}
            {d.strategy_selection_status && (
              <span className={`tag ${d.strategy_selection_status === "SELECTED" ? "up" : d.strategy_selection_status === "BLOCKED" ? "dn" : "amb"}`}>
                {d.strategy_selection_status}
              </span>
            )}
            {d.strategy_risk_scale != null && d.strategy_risk_scale !== 1 && (
              <span className="muted">({fx(d.strategy_risk_scale, 2)}×)</span>
            )}
          </span>,
          d.strategy_selection_reason || "Strategy Registry runtime selection outcome",
        ] as [string, React.ReactNode, string?],
        ...(d.strategy_family || d.strategy_regime || (Array.isArray(d.strategy_candidates) && d.strategy_candidates.length > 0) ? [[
          "Registry fit",
          <span className="muted">
            {[
              d.strategy_family ? String(d.strategy_family).replace(/_/g, " ") : null,
              d.strategy_regime ? String(d.strategy_regime).replace(/_/g, " ") : null,
              Array.isArray(d.strategy_candidates)
                ? `${d.strategy_candidates.filter((c: any) => c.eligible).length}/${d.strategy_candidates.length} eligible`
                : null,
              d.strategy_evaluated_at ? hhmmss(Number(d.strategy_evaluated_at) / 1000) : null,
            ].filter(Boolean).join(" · ")}
          </span>,
          Array.isArray(d.strategy_reasons) && d.strategy_reasons.length ? d.strategy_reasons.join("\n") : undefined,
        ] as [string, React.ReactNode, string?]] : []),
      ] : []),
      ["Order flow", <>{sg(d.flow_score, 2)} <span className="muted">side from {d.side_source || "model"}{d.symmetrized ? ", mirrored" : ""}</span></>, "Order-flow direction score in [−1, 1]"],
    ] as [string, React.ReactNode, string?][] : []),
    ...(d.costs ? [
      ["Costs t / s / time", `${fx(d.costs.target_bp, 1)} / ${fx(d.costs.stop_bp, 1)} / ${fx(d.costs.time_bp, 1)} bp`, "Cost charged to each outcome: target (maker exit), stop (taker + slippage), time exit"],
      ["Bracket", d.bracket?.mode === "vol" ? `${fx(d.bracket.sigma_horizon_bp, 0)} bp σ, ${d.bracket.cost_floor_bound ? "cost floor" : "vol"}` : "ATR", "How the stop was sized"],
    ] as [string, React.ReactNode, string?][] : []),
  ] : [
    ["Regime", reg ? `${reg[0].replace("_", " ")} ${(100 * reg[1]).toFixed(0)}%` : "—"],
    ["Crowding", crowd ? `${crowd[0].replace("_", " ")} ${(100 * crowd[1]).toFixed(0)}%` : "—"],
    ["Mean reversion", p.mean_reversion ? pct(p.mean_reversion.p) : "—"],
    ["Data sufficient", p.data_sufficient ? pct(p.data_sufficient.p) : "—"],
  ];
  facts.push(["Asked", `${hhmmss(d.ts)}, ${age(ageS)} ago`], ["Latency", `${fx(d.latency_ms, 0)} ms`],
    ["Coherence", <>{fx(d.coherence, 2)} <span className={d.issues?.length ? "dn" : "muted"}>{d.issues?.length || 0} issues</span></>]);

  return (
    <>
      {loadingBanner}
      <div className={`sig-hero ${act}${isExpired ? " expired" : ""}`}>
        <span className={`sig-act ${act}`}><ActIcon size={20} strokeWidth={1.8} aria-hidden="true" />{d.action ? d.action[0].toUpperCase() + d.action.slice(1) : "—"}</span>
        <div className="sig-meta">
          <b>
            {d.action === "flat" ? "No trade on this bar" : `${d.action === "long" ? "Long" : "Short"} signal`}
            {d.exploration && <span className="tag xp" data-tip="Exploration trade: strict gates would have stayed flat">explore</span>}
            {isExpired && <span className="tag amb" data-tip={`Entry window (${maxAgeS}s) expired; auto-trade ignores expired signals`}>expired</span>}
          </b>
          <span className="muted">setup {fx(d.setup_quality, 2)}/4 · {age(ageS)} ago</span>
        </div>
        {d.id != null && (
          <button
            type="button"
            className="mini ml-auto"
            onClick={() => openDecision(d.id)}
            data-tip="Open full forecast breakdown, raw rationale & gate checks"
          >
            Details
          </button>
        )}
      </div>

      {reasons.length > 0 && (
        <ul className="sig-why" aria-label="Why">
          {reasons.map((r, i) => (
            <li key={i}>{d.action === "flat" ? <CircleSlash size={13} strokeWidth={1.8} aria-hidden="true" /> : <CircleCheck size={13} strokeWidth={1.8} aria-hidden="true" />}<span>{r}</span></li>
          ))}
        </ul>
      )}

      <div className="ev-row">{ev("long")}{ev("short")}</div>

      {isTrade && livePx !== null && (
        <div className="sig-plan" aria-label="Calculated bracket levels">
          <div>
            <span>Entry</span>
            <b>{fx(livePx, dec)}</b>
          </div>
          <div>
            <span>Stop ({d.action === "long" ? "−" : "+"}{fx(sl, 2)}%)</span>
            <b className="dn">{fx(stopPx, dec)}</b>
          </div>
          <div>
            <span>Target ({d.action === "long" ? "+" : "−"}{fx(tp, 2)}%)</span>
            <b className="up">{fx(targetPx, dec)}</b>
          </div>
          <div>
            <span>{estNotional !== null ? `Est. size (${fx(riskPct, 2)}% risk)` : "Risk / trade"}</span>
            <b>{estNotional !== null ? `$${Math.round(estNotional).toLocaleString()} ($${fx(estRiskUsd, 0)})` : riskPct !== null ? `${fx(riskPct, 2)}%` : "—"}</b>
          </div>
        </div>
      )}

      {(["long_bracket", "short_bracket"] as const).map((q) => p[q] && (
        <div className="qb" key={q}>
          <div className="qt"><span>{q === "long_bracket" ? "Long" : "Short"} bracket</span><span>first touch ≤ {d.horizon_min ?? ov?.settings.horizon_minutes}m</span></div>
          <PBars probs={p[q].probs} labels={{ target_first: `target ${q === "long_bracket" ? "+" : "−"}${fx(tp, 2)}%`, stop_first: `stop ${q === "long_bracket" ? "−" : "+"}${fx(sl, 2)}%`, neither: "neither (time)" }} />
        </div>
      ))}

      <button
        type="button"
        className="sig-tech-btn"
        onClick={() => setShowTech((s) => !s)}
        aria-expanded={showTech}
      >
        <span>{showTech ? "Hide technical details" : `Technical details (${facts.length})`}</span>
        {showTech ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      {showTech && (
        <>
          {p.return_distribution && (
            <div className="qb" style={{ marginTop: 8 }}>
              <div className="qt"><span>Return distribution</span><span>E = {sg(d.expected_move_in_d, 2)} × stop</span></div>
              <PBars probs={p.return_distribution.probs} labels={binL} />
            </div>
          )}
          <dl className="facts">
            {facts.map(([k, v, tip]) => <div key={k} data-tip={tip}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          {Array.isArray(d.strategy_candidates) && d.strategy_candidates.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary className="muted" style={{ cursor: "pointer", fontSize: 11 }}>
                Strategy candidates ({d.strategy_candidates.filter((c: any) => c.eligible).length}/{d.strategy_candidates.length} eligible)
              </summary>
              <div className="table-scroll" style={{ marginTop: 6 }}>
                <table className="t" style={{ fontSize: 11 }}>
                  <thead>
                    <tr>
                      <th>Strategy</th>
                      <th>State</th>
                      <th>Health</th>
                      <th className="r">Score</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.strategy_candidates.map((c: any) => (
                      <tr key={c.strategyId}>
                        <td>
                          <b>{c.strategyName || c.strategyId}</b>
                          <div className="muted" style={{ fontSize: 10 }}>{c.family}</div>
                        </td>
                        <td>
                          <span className={`tag ${c.eligible ? "up" : "flat"}`}>
                            {c.eligible ? "ELIGIBLE" : "REJECTED"}
                          </span>
                          <div className="muted" style={{ fontSize: 10 }}>{c.lifecycleState}</div>
                        </td>
                        <td className="muted">{c.healthStatus || "—"}</td>
                        <td className="r">{isNum(c.score) ? fx(c.score, 3) : "—"}</td>
                        <td className="muted" style={{ maxWidth: 220 }}>{Array.isArray(c.reasons) ? c.reasons.join("; ") : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}
    </>
  );
}

/* ---------------------------------------------------------------- account & positions */
function PositionsPane() {
  const ov = useStore((s) => s.ov);
  const a = ov?.account;
  const vn = venueOf(ov?.settings);
  const closePos = (sym: string, side?: string, positionSide?: string) => {
    const ps = positionSide && positionSide !== "BOTH" ? positionSide : undefined;
    const label = ps ? `${sym} (${ps})` : side ? `${sym} (${side})` : sym;
    openConfirm({
      title: `Close ${label}`,
      message: `Market-close ${label} on ${vn.label} (reduce-only)?`,
      confirmLabel: `Close ${short(sym)}${ps ? ` ${ps}` : ""}`,
      danger: true,
      onConfirm: async () => {
        const res = await post("/api/close", {
          symbol: sym,
          ...(side ? { side } : {}),
          ...(ps ? { position_side: ps } : {}),
          ...(vn.isLive ? { confirm_live: true } : {}),
        });
        await loadOverview();
        if (res?.closed === false) {
          throw new Error(res?.error || `${label} still has remaining exposure on exchange; check Positions.`);
        }
      },
    });
  };
  if (!a) {
    return (
      <div className="empty">
        {ov?.executor_error || `No Binance ${vn.name} keys yet.`}{" "}
        <button type="button" className="mini" onClick={() => setState({ modal: { kind: "keys" } })}>Add keys</button>
      </div>
    );
  }
  const positions = Array.isArray(a.positions) ? a.positions : [];
  if (!positions.length) return <div className="empty">No open positions</div>;
  return (
    <ul className="pos-list pos-list-dock">
      {positions.map((x: any) => (
        <li key={`${x.symbol}:${x.positionSide || x.side}`} className="pos">
          <div className="pos-l1">
            <Sym symbol={x.symbol} size={18} />
            <span className={`tag ${x.side}`}>{x.positionSide && x.positionSide !== "BOTH" ? x.positionSide : x.side}</span>
            <span className="pos-sz muted">{x.size}</span>
            <b className={`pos-pnl ${ud(x.upnl)}`}>{sg(x.upnl)}</b>
            <button
              type="button"
              className="mini"
              onClick={() => closePos(x.symbol, x.side, x.positionSide)}
              aria-label={`Close ${short(x.symbol)}${x.positionSide && x.positionSide !== "BOTH" ? ` ${x.positionSide}` : ""}`}
            >
              Close
            </button>
          </div>
          <div className="pos-l2">
            <span><i>entry</i> {x.entry}</span><span><i>mark</i> {x.mark}</span>
            <span><i>stop</i> {x.sl || <b className="dn">none</b>}</span><span><i>target</i> {x.tp || "—"}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function Account() {
  const ov = useStore((s) => s.ov);
  const now = useNow();
  const [syncing, setSyncing] = useState(false);
  const a = ov?.account, w = a?.wallet || {};
  const vn = venueOf(ov?.settings);

  const syncAccount = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await loadOverview();
    } catch (e: any) {
      showNotice("Account sync failed", String(e?.message || e), "bad");
    } finally {
      setSyncing(false);
    }
  };

  const clearHalt = () => {
    openConfirm({
      title: "Clear trading halt",
      message: `Halt reason: ${a?.halted_reason}\n\nClear the halt and re-enable ${vn.label} automation?`,
      confirmLabel: vn.isLive ? "Clear halt & resume LIVE" : "Clear halt & resume",
      danger: vn.isLive,
      requirePhrase: vn.isLive ? "ENABLE LIVE FUTURES" : undefined,
      onConfirm: async () => {
        await post("/api/trading", {
          enabled: true,
          clear_halt: true,
          ...(vn.isLive ? { confirm_live: true, confirmation_phrase: "ENABLE LIVE FUTURES" } : {}),
        });
        await loadOverview();
      },
    });
  };

  const title = (
    <span data-tip={vn.realism ? "Equity is shown as Binance reports it; trade P&L is re-booked at real-market cost" : undefined}>
      <span className="drag-handle" title="Drag header to swap panel">⠿</span>
      {vn.isLive ? "Live Futures" : "Testnet"} account
      {a?.halted_reason && <span className="tag err ml-2">HALTED</span>}
    </span>
  );

  const syncBtn = (
    <button
      type="button"
      className="mini"
      disabled={syncing}
      onClick={syncAccount}
      data-tip="Refresh account balance, margin, and positions now"
    >
      <RotateCw size={11} className={syncing ? "spin" : ""} aria-hidden="true" />
      {syncing ? "Syncing" : "Sync"}
    </button>
  );

  if (!a) {
    return (
      <>
        <Ph code="PRTU" right={syncBtn}>{title}</Ph>
        <div className="pb scroll">
          <div className="empty">
            {ov?.executor_error || `No Binance ${vn.name} keys yet.`}
            <div className="acct-empty-actions">
              {ov?.executor_error && (
                <button type="button" className="btn sm primary" disabled={syncing} onClick={syncAccount}>
                  <RotateCw size={12} className={syncing ? "spin" : ""} aria-hidden="true" />
                  {syncing ? "Retrying…" : "Retry sync"}
                </button>
              )}
              <button type="button" className="btn sm" onClick={() => setState({ modal: { kind: "keys" } })}>
                {ov?.executor_error ? "Open Keys" : "Add keys"}
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  const st = ov.settings;
  const positions = Array.isArray(a.positions) ? a.positions : [];
  const emergencyFailures = Array.isArray(a.emergency_failures) ? a.emergency_failures : [];
  const uncertainOrders = Array.isArray(a.uncertain_orders) ? a.uncertain_orders : [];
  const bd = a.daily_pnl_breakdown;
  const rk = a.risk;

  const equity = isNum(w.equity) ? Number(w.equity) : 0;
  const available = isNum(w.available) ? Number(w.available) : 0;
  const usedMargin = w.initial_margin != null && isNum(w.initial_margin)
    ? Number(w.initial_margin)
    : Math.max(0, equity - available);
  const freePct = equity > 0 ? Math.max(0, Math.min(100, (available / equity) * 100)) : null;

  let totalNotional = 0;
  let openRiskUsd = 0;
  for (const pos of positions) {
    const sz = Math.abs(Number(pos.size) || 0);
    const refPx = Number(pos.mark || pos.entry || 0);
    if (sz > 0 && refPx > 0) totalNotional += sz * refPx;
    const slPx = Number(pos.sl || 0);
    const entryPx = Number(pos.entry || refPx || 0);
    if (sz > 0 && slPx > 0 && entryPx > 0) {
      const side = String(pos.side || "").toLowerCase();
      const riskPerUnit =
        side === "long"
          ? Math.max(0, entryPx - slPx)
          : side === "short"
            ? Math.max(0, slPx - entryPx)
            : Math.abs(entryPx - slPx);
      openRiskUsd += riskPerUnit * sz;
    }
  }
  const openRiskPct = equity > 0 ? (openRiskUsd / equity) * 100 : 0;
  const dailyLossPct = equity > 0 && Number(a.daily_pnl || 0) < 0 ? (Math.abs(Number(a.daily_pnl)) / equity) * 100 : 0;
  const ddPct = Math.max(0, Number(rk?.drawdown_pct || 0));
  const lossStreak = Math.max(0, Number(rk?.consecutive_losses || 0));

  const riskPct = st.exploration_mode ? Math.min(st.explore_risk_pct, st.risk_per_trade_pct) : st.risk_per_trade_pct;

  const pnlSub = bd
    ? `real ${sg(bd.realized_pnl)} · fee ${sg(bd.commissions)} · fund ${sg(bd.funding_fees)}${bd.income_complete ? "" : " · INCOMPLETE"}`
    : a.cost_realism
      ? `booked, realism −${fx(a.realism_adj_today ?? 0)}, halts at −${st.daily_loss_limit_pct}%`
      : `halts at −${st.daily_loss_limit_pct}%`;

  const cells: [string, React.ReactNode, string][] = [
    ["Equity", fx(w.equity), rk ? `DD ${fx(rk.drawdown_pct, 1)}% (peak ${fx(rk.peak_equity)})` : "USDT, unified account"],
    ["Available", fx(w.available), freePct !== null ? `${fx(freePct, 0)}% free · $${fx(usedMargin, 0)} margin` : "USDT"],
    ["Unrealised", <span key="u" className={ud(w.unrealized_pnl)}>{sg(w.unrealized_pnl)}</span>, positions.length ? `exposure $${usd(totalNotional)}` : "no open exposure"],
    ["Today P&L", <span key="d" className={ud(a.daily_pnl)}>{sg(a.daily_pnl)}{bd && !bd.income_complete ? " ⚠" : ""}</span>, pnlSub],
    ["Positions", <span key="p">{positions.length}/{st.max_positions} <button type="button" className="mini" onClick={() => setPosCap()} data-tip="Change the max number of open positions. Applies to new entries only.">Cap</button></span>, `${a.open_orders} open orders`],
    ["Risk per trade", <span key="r">{riskPct}% <button type="button" className="mini" onClick={() => setState({ modal: { kind: "config" } })} data-tip="Open Risk & Venue settings">Edit</button></span>, `entry cap ${st.max_entry_slip_bp} bp · ${st.max_leverage}× max`],
  ];

  const pr = ov?.portfolio_risk;
  const divRiskPct = isNum(pr?.diversified_risk_pct) ? Number(pr.diversified_risk_pct) : openRiskPct;
  const corrRiskCap = Number(st.max_portfolio_corr_risk_pct ?? 0);

  const guards: { label: string; valTxt: string; pct: number; tip: string }[] = [
    {
      label: "Daily loss",
      valTxt: `${fx(dailyLossPct, 1)}% / ${fx(st.daily_loss_limit_pct, 1)}%`,
      pct: st.daily_loss_limit_pct > 0 ? Math.min(100, (dailyLossPct / st.daily_loss_limit_pct) * 100) : 0,
      tip: `UTC daily loss halt limit (${st.daily_loss_limit_pct}%)`,
    },
    {
      label: "Drawdown",
      valTxt: st.max_drawdown_pct > 0 ? `${fx(ddPct, 1)}% / ${fx(st.max_drawdown_pct, 0)}%` : `${fx(ddPct, 1)}% (off)`,
      pct: st.max_drawdown_pct > 0 ? Math.min(100, (ddPct / st.max_drawdown_pct) * 100) : 0,
      tip: st.max_drawdown_pct > 0 ? `Peak-to-trough halt limit (${st.max_drawdown_pct}%)` : "Max drawdown halt disabled",
    },
    {
      label: "Open risk",
      valTxt: `${fx(openRiskPct, 2)}% / ${fx(st.max_open_risk_pct, 1)}%`,
      pct: st.max_open_risk_pct > 0 ? Math.min(100, (openRiskPct / st.max_open_risk_pct) * 100) : 0,
      tip: `Combined stop-loss risk across open positions (max ${st.max_open_risk_pct}%)`,
    },
    {
      label: "Corr risk",
      valTxt: corrRiskCap > 0 ? `${fx(divRiskPct, 2)}% / ${fx(corrRiskCap, 1)}%` : `${fx(divRiskPct, 2)}%`,
      pct: corrRiskCap > 0 ? Math.min(100, (divRiskPct / corrRiskCap) * 100) : 0,
      tip: pr
        ? `Diversified portfolio stop risk √(rᵀCr): $${fx(pr.diversified_risk_usd, 2)} vs undiversified $${fx(pr.undiversified_risk_usd, 2)} · 95% VaR $${fx(pr.var_95_usd, 2)} · Net BTC β $${fx(pr.net_btc_beta_usd, 0)}`
        : "Correlation-adjusted portfolio stop-loss risk",
    },
    {
      label: "Loss streak",
      valTxt: st.max_consec_losses > 0 ? `${lossStreak} / ${st.max_consec_losses}` : `${lossStreak} (off)`,
      pct: st.max_consec_losses > 0 ? Math.min(100, (lossStreak / st.max_consec_losses) * 100) : 0,
      tip: st.max_consec_losses > 0 ? `Consecutive losing trades pause (${st.max_consec_losses})` : "Consecutive loss pause disabled",
    },
  ];

  return (
    <>
      <Ph
        code="PRTU"
        right={
          <>
            <span>{a.last_sync ? `${a.private_stream ? "stream" : "poll"} · ${age(now / 1000 - a.last_sync)}` : ""}</span>
            {syncBtn}
          </>
        }
      >
        {title}
      </Ph>
      <div className="pb tight scroll acct-body">
        <div className="acct-grid">{cells.map(([l, n, s]) => <div className="cell" key={l} data-tip={`${l}: ${s}`}><div className="l">{l}</div><div className="n">{n}</div><div className="s">{s}</div></div>)}</div>

        <div className="acct-guards" aria-label="Safety guardrails">
          {guards.map((g) => {
            const tone = g.pct >= 90 ? "bad" : g.pct >= 65 ? "warn" : "";
            return (
              <div className="acct-g" key={g.label} data-tip={g.tip}>
                <div className="acct-gh">
                  <span>{g.label}</span>
                  <b className={tone === "bad" ? "dn" : tone === "warn" ? "amb" : ""}>{g.valTxt}</b>
                </div>
                <div className="acct-gbar">
                  <span className={tone} style={{ width: `${Math.max(g.pct > 0 ? 4 : 0, g.pct).toFixed(1)}%` }} />
                </div>
              </div>
            );
          })}
        </div>

        {pr && pr.positions_count > 0 && (
          <div
            className="muted mono"
            style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 8, padding: "4px 12px 6px", fontSize: 11 }}
            data-tip="Portfolio correlated risk metrics computed from empirical log-return covariance"
          >
            <span>VaR 95%: <b>${fx(pr.var_95_usd, 2)}</b></span>
            <span>ES 95%: <b>${fx(pr.expected_shortfall_95_usd, 2)}</b></span>
            <span>Net BTC β: <b className={ud(pr.net_btc_beta_usd)}>${sg(pr.net_btc_beta_usd, 0)}</b></span>
            <span>Pair ρ: <b>{pr.max_pairwise_corr_active != null ? fx(pr.max_pairwise_corr_active, 2) : "—"}</b></span>
          </div>
        )}

        {a.halted_reason && (
          <div className="acct-halt" role="alert">
            <div className="acct-halt-txt">
              <b>Trading halted:</b> {a.halted_reason}
            </div>
            <div className="acct-halt-acts">
              <button type="button" className="btn sm primary" onClick={clearHalt}>
                Clear halt &amp; resume
              </button>
              <button type="button" className="btn sm" onClick={() => setState({ view: "log" })}>
                Diagnostics
              </button>
            </div>
          </div>
        )}

        {(emergencyFailures.length > 0 || uncertainOrders.length > 0 || (bd && bd.warning && !bd.income_complete)) && (
          <div className="keymsg bad" style={{ margin: "6px 12px 10px" }}>
            {bd && bd.warning && !bd.income_complete && (
              <div>
                <b>Daily PnL history incomplete:</b> {bd.warning}
              </div>
            )}
            {emergencyFailures.length > 0 && (
              <div>
                <b>Emergency closure issue ({emergencyFailures.length}):</b>{" "}
                {emergencyFailures.map((f: any) => `${f.symbol} (${f.position_side || f.side || "?"}): ${f.error}`).join("; ")}
              </div>
            )}
            {uncertainOrders.length > 0 && (
              <div>
                <b>Uncertain order recovery ({uncertainOrders.length}):</b>{" "}
                {uncertainOrders.map((u: any) => `${u.symbol} (${u.side})`).join(", ")}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- market map */
type Node = { symbol: string; value: number; area: number; x: number; y: number; w: number; h: number; [k: string]: any };
function squarify(items: any[], x: number, y: number, w: number, h: number): Node[] {
  const total = items.reduce((a, b) => a + b.value, 0);
  if (!total) return [];
  const nodes = items.map((i) => ({ ...i, area: (i.value * w * h) / total }));
  const out: Node[] = [];
  let row: any[] = [], rect = { x, y, w, h };
  const worst = (r: any[], len: number) => {
    const s = r.reduce((a, b) => a + b.area, 0), mx = Math.max(...r.map((q) => q.area)), mn = Math.min(...r.map((q) => q.area));
    return Math.max((len * len * mx) / (s * s), (s * s) / (len * len * mn));
  };
  const lay = (r: any[], rc: typeof rect) => {
    const s = r.reduce((a, b) => a + b.area, 0);
    if (rc.w >= rc.h) {
      const cw = s / rc.h;
      let cy = rc.y;
      for (const q of r) { const qh = q.area / cw; out.push({ ...q, x: rc.x, y: cy, w: cw, h: qh }); cy += qh; }
      return { x: rc.x + cw, y: rc.y, w: rc.w - cw, h: rc.h };
    }
    const rh = s / rc.w;
    let cx = rc.x;
    for (const q of r) { const qw = q.area / rh; out.push({ ...q, x: cx, y: rc.y, w: qw, h: rh }); cx += qw; }
    return { x: rc.x, y: rc.y + rh, w: rc.w, h: rc.h - rh };
  };
  for (const n of nodes) {
    const len = Math.min(rect.w, rect.h);
    if (!row.length || worst([...row, n], len) <= worst(row, len)) row.push(n);
    else { rect = lay(row, rect); row = [n]; }
  }
  if (row.length) lay(row, rect);
  return out;
}
function heat(p: number, scale = 6, theme: ThemeMode = "dark") {
  // diverging: coral/crimson-red <- neutral theme base -> emerald/mint, saturates at ±scale
  const t = Math.min(Math.abs(p) / scale, 1);
  const n = theme === "crimson" ? [14, 72, 88] : [10, 56, 68];
  const g = theme === "crimson" ? [24, 186, 146] : [28, 172, 136];
  const r = theme === "crimson" ? [218, 66, 94] : [204, 74, 72];
  const c = p >= 0 ? g : r;
  return `rgb(${n.map((v, i) => Math.round(v + (c[i] - v) * Math.pow(t, 0.72))).join(",")})`;
}
type MapSize = "40" | "100" | "200" | "0";
type MapMetric = "pct" | "funding";
const MAP_SIZES: { v: MapSize; label: string }[] = [{ v: "40", label: "40" }, { v: "100", label: "100" }, { v: "200", label: "200" }, { v: "0", label: "All" }];

/** Treemap of mainnet USDT perps: area ∝ √(24h turnover), colour = 24h change or funding rate, coin logo + AI signal overlay. */
function MarketMap({ visible }: { visible: boolean }) {
  const [theme] = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [pick, setPick] = useState<MapSize | null>(null);
  const [metric, setMetric] = useState<MapMetric>("pct");
  const [onlyBot, setOnlyBot] = useState(false);
  const [expanded, setExpandedState] = useState(false);
  const [big, setBig] = useState<{ n: MapSize; rows: any[]; total: number } | null>(null);
  const [noEndpoint, setNoEndpoint] = useState(false);
  const smallRaw = useStore((s) => s.mon?.universe);
  const trackedRaw = useStore((s) => s.ov?.settings?.symbols);
  const activeSymbol = useStore((s) => s.symbol);
  const latest = useStore((s) => s.latest);
  const small: any[] = Array.isArray(smallRaw) ? smallRaw : [];
  const tracked: string[] = Array.isArray(trackedRaw) ? trackedRaw : [];
  const n: MapSize = pick ?? (expanded ? "200" : "40");

  useEffect(() => {
    const el = host.current!;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width);
      const h = Math.round(e.contentRect.height);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    });
    ro.observe(el);
    const pnl = el.closest(".pnl");
    const mo = new MutationObserver(() => setExpandedState(!!pnl?.classList.contains("expanded")));
    if (pnl) mo.observe(pnl, { attributes: true, attributeFilter: ["class"] });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);

  useEffect(() => {
    if (n === "40" || !visible) return;
    let stop = false;
    const load = () => api(`/api/market-map?n=${encodeURIComponent(String(n))}`)
      .then((r: any) => {
        if (!stop && r && Array.isArray(r.universe)) {
          setBig({ n, rows: r.universe, total: r.total });
          setNoEndpoint(false);
        }
      })
      .catch(() => { if (!stop) setNoEndpoint(true); });
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, 10_000);
    return () => { stop = true; clearInterval(id); };
  }, [n, visible]);

  const universeRaw = n !== "40" && big?.n === n ? big.rows : small;
  const baseList = Array.isArray(universeRaw) ? universeRaw : [];
  const universe = useMemo(
    () => (onlyBot ? baseList.filter((x) => tracked.includes(x.symbol)) : baseList),
    [baseList, onlyBot, tracked],
  );

  const stats = useMemo(() => {
    let up = 0, down = 0, turn = 0;
    for (const x of universe) {
      const v = metric === "funding" ? Number(x.funding || 0) : Number(x.pct24h || 0);
      if (v > 0) up++;
      else if (v < 0) down++;
      turn += Number(x.turnover24h || 0);
    }
    return { up, down, turn };
  }, [universe, metric]);

  const rects = useMemo(
    () => (size.w && size.h ? squarify(universe.map((x) => ({ ...x, value: Math.sqrt(Math.max(x.turnover24h || 0, 1)) })), 0, 0, size.w, size.h) : []),
    [universe, size],
  );

  const title = expanded
    ? `Market map · top ${universe.length}${big?.total && n !== "40" && big.n === n ? ` of ${big.total}` : ""}`
    : "Market map";

  return (
    <>
      <Ph
        code="IMAP"
        right={
          <Seg
            label="How many markets"
            value={n}
            onChange={(v) => setPick(v)}
            options={MAP_SIZES.map((o) => ({ ...o, tip: o.v === "0" ? "Every USDT perpetual on Binance Futures" : `Top ${o.label} by 24h turnover` }))}
          />
        }
      >
        <span className="drag-handle" title="Drag header to swap panel">⠿</span>
        <span data-tip="Tile size ∝ √24h turnover · Color = 24h % or Funding · Accent border = bot markets">{title}</span>
      </Ph>

      <div className="map-sub">
        <div className="map-breadth">
          <span className="up">{stats.up} up</span>
          <span className="muted">·</span>
          <span className="dn">{stats.down} dn</span>
          <span className="muted">·</span>
          <span className="muted">${usd(stats.turn)}</span>
        </div>
        <div className="map-ctrls">
          <Seg
            label="Color metric"
            value={metric}
            onChange={(v) => setMetric(v)}
            options={[
              { v: "pct", label: "24h %", tip: "Color tiles by 24h price change" },
              { v: "funding", label: "Fund", tip: "Color tiles by 8h perpetual funding rate" },
            ]}
          />
          <button
            type="button"
            className={`mini${onlyBot ? " on" : ""}`}
            onClick={() => setOnlyBot((b) => !b)}
            aria-pressed={onlyBot}
            data-tip="Show only markets currently traded by the bot"
          >
            {onlyBot ? `Bot (${tracked.length})` : "All"}
          </button>
        </div>
      </div>

      <div className="pb map-wrap" ref={host}>
        {noEndpoint && n !== "40" && <div className="map-note">This engine only sends the top 40. Restart it to see larger maps.</div>}
        {!universe.length ? (
          <div className="empty">{onlyBot ? "None of your tracked markets appear in this slice." : "Loading markets…"}</div>
        ) : visible && (
          <svg viewBox={`0 0 ${size.w} ${size.h}`}>
            <defs>
              <linearGradient id="mapSheen" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.11" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0.22" />
              </linearGradient>
            </defs>
            {rects.map((r) => {
              const tx = r.x + 1.5;
              const tyBox = r.y + 1.5;
              const tw = Math.max(0, r.w - 3);
              const th = Math.max(0, r.h - 3);
              if (tw < 2 || th < 2) return null;
              const rx = tw > 22 && th > 22 ? 6 : 3;
              const clipId = `mc-${r.symbol}`;
              const base = baseOf(r.symbol);
              const room = Math.min(tw, th);
              const ls = room >= 44 && tw >= 52 ? Math.round(Math.min(30, Math.max(14, room * 0.2))) : 0;
              const ty = tyBox + 7 + (ls ? ls + 13 : 9);
              const mine = tracked.includes(r.symbol);
              const isAct = r.symbol === activeSymbol;
              const sig = mine ? latest?.[r.symbol] : null;
              const hasSig = sig && (sig.action === "long" || sig.action === "short");
              const fundPct = isNum(r.funding) ? Number(r.funding) * 100 : null;
              const fillColor = metric === "funding" ? heat(fundPct ?? 0, 0.05, theme) : heat(r.pct24h, 6, theme);
              const valLabel = metric === "funding" ? sg(fundPct, 3, "%") : sg(r.pct24h, 2, "%");
              return (
                <g
                  key={r.symbol}
                  className={`map-tile${mine ? " mine" : ""}${isAct ? " active" : ""}`}
                  data-tip={`${r.symbol} · ${px(r.last)}\n24h ${sg(r.pct24h, 2, "%")} · funding ${sg(fundPct, 4, "%")}\nturnover $${usd(r.turnover24h)} · OI $${usd(r.oi_value)}${hasSig ? `\nAI signal: ${sig.action.toUpperCase()}` : ""}${mine ? "\nClick to open on chart" : "\nClick to edit Markets list"}`}
                  onClick={() => (mine ? selectSymbol(r.symbol) : setState({ modal: { kind: "universe" } }))}
                  style={{ cursor: "pointer" }}
                >
                  <clipPath id={clipId}>
                    <rect x={tx} y={tyBox} width={tw} height={th} rx={rx} />
                  </clipPath>
                  <rect
                    className={`map-bg${isAct ? " act" : mine ? " trk" : ""}`}
                    x={tx}
                    y={tyBox}
                    width={tw}
                    height={th}
                    rx={rx}
                    fill={fillColor}
                  />
                  <rect
                    x={tx}
                    y={tyBox}
                    width={tw}
                    height={th}
                    rx={rx}
                    fill="url(#mapSheen)"
                    pointerEvents="none"
                  />
                  <g clipPath={`url(#${clipId})`}>
                    {ls > 0 && (COIN_LOGOS[base]
                      ? <image href={`/${COIN_LOGOS[base]}`} x={tx + 7} y={tyBox + 7} width={ls} height={ls} />
                      : <g>
                          <circle cx={tx + 7 + ls / 2} cy={tyBox + 7 + ls / 2} r={ls / 2} fill="rgba(0,0,0,.28)" />
                          <text className="mono" x={tx + 7 + ls / 2} y={tyBox + 7 + ls / 2 + ls * 0.16} textAnchor="middle" style={{ fontSize: ls * 0.42 }}>{base.slice(0, 2)}</text>
                        </g>)}
                    {hasSig && tw >= 56 && th >= 36 && (
                      <g>
                        <rect
                          x={tx + tw - 21}
                          y={tyBox + 6}
                          width={15}
                          height={14}
                          rx={4}
                          fill={sig.action === "long" ? "rgba(4, 120, 87, 0.9)" : "rgba(153, 27, 27, 0.9)"}
                          stroke={sig.action === "long" ? "#6ee7b7" : "#fca5a5"}
                          strokeWidth={0.9}
                        />
                        <text
                          x={tx + tw - 13.5}
                          y={tyBox + 16}
                          textAnchor="middle"
                          style={{ fontSize: 9, fontWeight: 700, fill: "#fff" }}
                        >
                          {sig.action === "long" ? "L" : "S"}
                        </text>
                      </g>
                    )}
                    {tw > 32 && th > (ls ? ls + 20 : 14) && (
                      <text className="map-sym" x={tx + 7} y={ty}>{short(r.symbol)}</text>
                    )}
                    {tw > 44 && th > (ls ? ls + 34 : 28) && (
                      <text className="p" x={tx + 7} y={ty + 14}>{valLabel}</text>
                    )}
                    {tw > 84 && th > (ls ? ls + 48 : 44) && (
                      <text className="p muted" x={tx + 7} y={ty + 27}>${usd(r.turnover24h)}</text>
                    )}
                  </g>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <div className="map-footer">
        <div className="map-scale" aria-hidden="true">
          <span>{metric === "funding" ? "−0.05%" : "−6%"}</span>
          <i className="map-grad" />
          <span>{metric === "funding" ? "+0.05%" : "+6%"}</span>
        </div>
        <span className="muted">Accent outline = bot · Click tile to inspect</span>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- order book (pushed) */
const BOOK_LEVELS = 6;

/** Cumulative depth: bids step down-left from the mid, asks step up-right. Area = resting notional. */
function DepthChart({ bids, asks, d }: { bids: [number, number][]; asks: [number, number][]; d: number }) {
  const W = 360, H = 64, PAD = 2;
  let cb = 0, ca = 0;
  const bPts = bids.map(([p, q]) => ({ p, c: (cb += p * q) }));
  const aPts = asks.map(([p, q]) => ({ p, c: (ca += p * q) }));
  const lo = bids[bids.length - 1][0], hi = asks[asks.length - 1][0];
  const mid = (bids[0][0] + asks[0][0]) / 2;
  const span = Math.max(mid - lo, hi - mid) || 1; // symmetric around the mid so sides compare fairly
  const x = (p: number) => PAD + ((p - (mid - span)) / (2 * span)) * (W - 2 * PAD);
  const mx = Math.max(cb, ca) || 1;
  const y = (c: number) => H - 12 - (c / mx) * (H - 18);
  const step = (pts: { p: number; c: number }[], start: number) => {
    let path = `M${x(start).toFixed(1)},${y(0).toFixed(1)}`;
    let prev = 0;
    for (const pt of pts) path += ` L${x(pt.p).toFixed(1)},${y(prev).toFixed(1)} L${x(pt.p).toFixed(1)},${y(pt.c).toFixed(1)}`, (prev = pt.c);
    return path;
  };
  const bidLine = step(bPts, bids[0][0]), askLine = step(aPts, asks[0][0]);
  const close = (line: string, end: number) => `${line} L${x(end).toFixed(1)},${y(0).toFixed(1)} Z`;
  return (
    <svg className="depth" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
      aria-label={`Depth: bids $${usd(cb)} vs asks $${usd(ca)} across ${bids.length} levels`}>
      <path d={close(bidLine, bPts[bPts.length - 1].p)} fill="var(--up)" fillOpacity={0.14} />
      <path d={bidLine} fill="none" stroke="var(--up)" strokeWidth={1.5} />
      <path d={close(askLine, aPts[aPts.length - 1].p)} fill="var(--down)" fillOpacity={0.14} />
      <path d={askLine} fill="none" stroke="var(--down)" strokeWidth={1.5} />
      <line x1={x(mid)} x2={x(mid)} y1={2} y2={H - 12} stroke="var(--muted)" strokeDasharray="2 3" />
      {bPts.map((pt) => <rect key={"b" + pt.p} x={x(pt.p) - 3} y={0} width={6} height={H - 12} fill="transparent" data-tip={`≥ ${fx(pt.p, d)}: $${usd(pt.c)} bid`} />)}
      {aPts.map((pt) => <rect key={"a" + pt.p} x={x(pt.p) - 3} y={0} width={6} height={H - 12} fill="transparent" data-tip={`≤ ${fx(pt.p, d)}: $${usd(pt.c)} ask`} />)}
      <text x={PAD} y={H - 2} className="dl">{fx(mid - span, d)}</text>
      <text x={W / 2} y={H - 2} textAnchor="middle" className="dl">mid {fx(mid, d + 1)}</text>
      <text x={W - PAD} y={H - 2} textAnchor="end" className="dl">{fx(mid + span, d)}</text>
    </svg>
  );
}

function BookPanel() {
  const book = useStore((s) => s.book);
  const mkt = useStore((s) => s.mkt);
  const symbol = useStore((s) => s.symbol);
  const [levelsN, setLevelsN] = useState<6 | 12>(6);
  const now = useNow(500);
  const b = book && book.symbol === symbol ? book : mkt?.symbol === symbol ? mkt?.book : null;
  const d = Math.max(String(mkt?.ticker?.lastPrice ?? "").split(".")[1]?.length || 0, 0);
  const bookAgeS = book?.ts ? Math.max(0, (now - book.ts) / 1000) : null;
  const head = (
    <Ph
      code="DOM"
      right={
        <>
          {bookAgeS !== null && (
            <span className={bookAgeS > 10 ? "tag err" : ""} data-tip="Last order-book push from Binance">
              {bookAgeS > 10 ? `stale ${age(bookAgeS)}` : age(bookAgeS)}
            </span>
          )}
          <Seg
            label="Order book depth levels"
            value={String(levelsN) as "6" | "12"}
            onChange={(v) => setLevelsN(Number(v) as 6 | 12)}
            options={[
              { v: "6", label: "6L", tip: "Show top 6 bid & ask levels" },
              { v: "12", label: "12L", tip: "Show top 12 bid & ask levels" },
            ]}
          />
        </>
      }
    >
      <span className="drag-handle" title="Drag header to swap panel">⠿</span> Order book
    </Ph>
  );
  if (!b?.bids?.length || !b?.asks?.length) return <>{head}<div className="empty">Book loading…</div></>;
  const bids = b.bids as [number, number][], asks = b.asks as [number, number][];
  const bb = bids[0][0], ba = asks[0][0], mid = (bb + ba) / 2, spr = (10000 * (ba - bb)) / mid;
  const levels = [...asks.slice(0, levelsN).map((l) => ["ask", ...l] as const), ...bids.slice(0, levelsN).map((l) => ["bid", ...l] as const)];
  const maxLvl = Math.max(0, ...levels.map(([, p, q]) => p * q));
  let ca = 0, cb2 = 0;
  const askRows = asks.slice(0, levelsN).map(([p, q]) => ({ p, q, n: p * q, c: (ca += p * q) }));
  const bidRows = bids.slice(0, levelsN).map(([p, q]) => ({ p, q, n: p * q, c: (cb2 += p * q) }));
  const allBid = bids.reduce((a, [p, q]) => a + p * q, 0), allAsk = asks.reduce((a, [p, q]) => a + p * q, 0);
  const totalDepth = allBid + allAsk;
  const imb = totalDepth > 0 ? (allBid - allAsk) / totalDepth : 0;
  const Row = ({ side, r }: { side: "ask" | "bid"; r: { p: number; q: number; n: number; c: number } }) => {
    const wall = maxLvl > 0 && r.n >= maxLvl * 0.999 && levels.length > 2;
    return (
      <tr className={side} data-tip={`${side === "ask" ? "Ask" : "Bid"} ${fx(r.p, d)} · ${r.q.toLocaleString("en-US", { maximumFractionDigits: 4 })} · $${usd(r.n)}\n${mid > 0 ? (((r.p - mid) / mid) * 1e4).toFixed(1) : "0.0"} bp from mid · cumulative $${usd(r.c)}`}>
        <td className={side === "ask" ? "dn" : "up"}>{fx(r.p, d)}</td>
        <td className="r">{r.q.toLocaleString("en-US", { maximumFractionDigits: 4 })}</td>
        <td className="r lvl">{wall && <span className="wall">wall</span>}{usd(r.n)}<span className="bar" style={{ width: `${maxLvl > 0 ? ((100 * r.n) / maxLvl).toFixed(1) : "0.0"}%` }} /></td>
        <td className="r muted">{usd(r.c)}</td>
      </tr>
    );
  };
  return (
    <>
      {head}
      <div className="pb tight scroll ladder">
        <DepthChart bids={bids} asks={asks} d={d} />
        <div className="imb" data-tip={`All ${bids.length + asks.length} pushed levels: bids $${usd(allBid)} vs asks $${usd(allAsk)}`}>
          <span className="up">bid ${usd(allBid)}</span>
          <span className="imb-bar"><span style={{ width: `${(50 + 50 * imb).toFixed(1)}%` }} /></span>
          <span className="dn">${usd(allAsk)} ask</span>
          <span className="muted">{sg(imb * 100, 0, "%")}</span>
        </div>
        <table className="t">
          <thead><tr><th>Price</th><th className="r">Size</th><th className="r">Level $</th><th className="r">Cum $</th></tr></thead>
          <tbody>
            {[...askRows].reverse().map((r) => <Row key={"a" + r.p} side="ask" r={r} />)}
            <tr className="mid"><td colSpan={4}>spread {fx(ba - bb, d)} ({fx(spr, 2)} bp), mid {fx(mid, d + 1)}</td></tr>
            {bidRows.map((r) => <Row key={"b" + r.p} side="bid" r={r} />)}
          </tbody>
        </table>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- news, tape */
type NewsFilter = "all" | "sym" | "rated";

function NewsPanel() {
  const rawMonNews = useStore((s) => s.mon?.news);
  const newsTs = useStore((s) => s.mon?.news_ts);
  const newsState = useStore((s) => s.news);
  const symbol = useStore((s) => s.symbol);
  const trackedRaw = useStore((s) => s.ov?.settings?.symbols);
  const configured = useStore((s) => s.ov?.kairos?.configured);
  const modelLabel = useModelLabel();
  const now = useNow(15_000);

  const [filter, setFilter] = useState<NewsFilter>("all");
  const [analyzing, setAnalyzing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const tracked: string[] = Array.isArray(trackedRaw) ? trackedRaw : [];
  const forecasts: any[] = Array.isArray(newsState?.forecasts) ? newsState.forecasts : [];
  const rawItems: any[] = Array.isArray(rawMonNews) && rawMonNews.length
    ? rawMonNews
    : Array.isArray(newsState?.headlines)
      ? newsState.headlines
      : [];

  const byId = useMemo(() => new Map<string, any>(forecasts.map((f) => [f.id, f])), [forecasts]);
  const srcShort: Record<string, string> = { CoinDesk: "CD", Cointelegraph: "CT", Decrypt: "DC" };
  const sentTag = (s: string) => (s === "bullish" ? "long" : s === "bearish" ? "short" : s === "mixed" ? "amb" : "flat");

  const symMatches = (h: any) => {
    if (!symbol) return false;
    const syms: string[] = Array.isArray(h?.symbols) ? h.symbols : [];
    if (syms.includes(symbol)) return true;
    const fc = byId.get(h.id);
    return Array.isArray(fc?.affected_symbols) && fc.affected_symbols.some((a: any) => a.symbol === symbol);
  };

  const symCount = useMemo(() => rawItems.filter(symMatches).length, [rawItems, symbol, byId]);
  const ratedCount = useMemo(() => rawItems.filter((h) => byId.has(h.id)).length, [rawItems, byId]);

  const items = useMemo(() => {
    if (filter === "sym" && symbol) return rawItems.filter(symMatches);
    if (filter === "rated") return rawItems.filter((h) => byId.has(h.id));
    return rawItems;
  }, [rawItems, filter, symbol, byId]);

  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([loadMonitor(), loadNews()]);
    } catch (e: any) {
      showNotice("News refresh failed", String(e?.message || e), "bad");
    } finally {
      setRefreshing(false);
    }
  };

  const analyzeNow = async () => {
    if (analyzing || !configured) return;
    setAnalyzing(true);
    try {
      const r: any = await post("/api/news/analyze", {});
      const latestNews = getState().news;
      setState({ news: { headlines: r.headlines || latestNews.headlines, forecasts: r.forecasts || latestNews.forecasts } });
      if (r.forecasts?.length) setFilter("rated");
    } catch (e: any) {
      showNotice("Headline analysis failed", String(e?.message || e), "bad");
    } finally {
      setAnalyzing(false);
    }
  };

  const bullCount = forecasts.filter((f) => f.sentiment === "bullish").length;
  const bearCount = forecasts.filter((f) => f.sentiment === "bearish").length;

  return (
    <>
      <Ph
        code="TOP"
        right={
          <>
            <button
              type="button"
              className="mini"
              disabled={analyzing || !configured}
              onClick={analyzeNow}
              data-tip={configured ? `Analyze latest headlines with ${modelLabel} for catalyst signals` : "Configure an AI model in Keys to analyze headlines"}
            >
              <Sparkles size={11} className={analyzing ? "spin" : ""} aria-hidden="true" />
              {analyzing ? "Analyzing…" : "Analyze"}
            </button>
            <button
              type="button"
              className="mini"
              disabled={refreshing}
              onClick={refresh}
              aria-label="Refresh headlines"
              data-tip="Refresh RSS feeds & catalyst signals"
            >
              <RotateCw size={11} className={refreshing ? "spin" : ""} aria-hidden="true" />
            </button>
          </>
        }
      >
        <span className="drag-handle" title="Drag header to swap panel">⠿</span> News
      </Ph>

      <div className="news-sub">
        <Seg
          label="Headline filter"
          value={filter}
          onChange={(v) => setFilter(v)}
          options={[
            { v: "all", label: `All (${rawItems.length})`, tip: "All incoming crypto & macro headlines" },
            { v: "sym", label: symbol ? `${short(symbol)} (${symCount})` : "Active", disabled: !symbol, tip: symbol ? `Headlines impacting ${short(symbol)}` : "Select a market first" },
            { v: "rated", label: `Catalysts (${ratedCount})`, tip: `${modelLabel}-rated market catalysts` },
          ]}
        />
        <span className="news-sent-sum" data-tip="Analyzed catalyst sentiment balance">
          {forecasts.length > 0 ? (
            <>
              <span className="up">{bullCount} bull</span>
              <span className="muted">·</span>
              <span className="dn">{bearCount} bear</span>
            </>
          ) : (
            <span className="muted">CD · CT · DC</span>
          )}
        </span>
      </div>

      <div className="pb tight scroll">
        {!items.length ? (
          <div className="empty">
            {!rawItems.length
              ? "Loading headlines…"
              : filter === "sym" && symbol
                ? `No headlines tagged for ${short(symbol)}.`
                : "No AI-rated catalysts yet — click Analyze to score headlines."}
          </div>
        ) : (
          <ul className="news-list">
            {items.map((h) => {
              const href = safeHref(h.link);
              const syms: string[] = Array.isArray(h?.symbols) ? h.symbols : [];
              const fc = byId.get(h.id);
              const relevant = !!symbol && symMatches(h);
              const ageStr = h.published_ts ? age(Math.max(0, now / 1000 - h.published_ts)) : "--";
              return (
                <li key={h.id} className={`news-row${relevant ? " rel" : ""}`}>
                  <div className="news-meta">
                    <span className="news-age muted" data-tip={h.published_ts ? dt(h.published_ts) : undefined}>{ageStr}</span>
                    <span className="news-src amb" title={h.source}>{srcShort[h.source] || h.source || "NW"}</span>
                    {fc && (
                      <span
                        className={`tag ${sentTag(fc.sentiment)} news-fc-tag`}
                        data-tip={fc.summary || `${fc.impact} impact · ${fc.sentiment}`}
                      >
                        {fc.impact === "high" ? "HIGH · " : ""}{fc.sentiment}
                      </span>
                    )}
                    {h.market_wide && <span className="tag flat news-fc-tag">macro</span>}
                    {syms.map((s) => {
                      const canOpen = tracked.includes(s);
                      return canOpen ? (
                        <button
                          key={s}
                          type="button"
                          className={`news-sym${s === symbol ? " act" : ""}`}
                          onClick={() => selectSymbol(s)}
                          data-tip={`Open ${s} on chart`}
                        >
                          {short(s)}
                        </button>
                      ) : (
                        <span key={s} className="news-sym muted">{short(s)}</span>
                      );
                    })}
                  </div>
                  <div className="news-title">
                    {href ? (
                      <a className="news-link" href={href} target="_blank" rel="noopener noreferrer">{h.title}</a>
                    ) : h.title}
                  </div>
                  {fc?.summary && <div className="news-sum">{fc.summary}</div>}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="news-footer">
        <span className="muted" data-tip={newsTs ? dt(newsTs) : undefined}>
          {newsTs ? `Feed synced ${age(Math.max(0, now / 1000 - newsTs))} ago` : `${rawItems.length} headlines`}
        </span>
        <button type="button" className="news-more" onClick={() => setState({ view: "news" })}>
          All catalysts →
        </button>
      </div>
    </>
  );
}

type TapeFilter = "all" | "sym" | "LIQ" | "BLOCK";

function Tape() {
  const rawTape = useStore((s) => s.mon?.tape);
  const symbol = useStore((s) => s.symbol);
  const trackedRaw = useStore((s) => s.ov?.settings?.symbols);
  const [filter, setFilter] = useState<TapeFilter>("all");
  const [bigOnly, setBigOnly] = useState(false);

  const tracked: string[] = Array.isArray(trackedRaw) ? trackedRaw : [];
  const raw: any[] = Array.isArray(rawTape) ? rawTape : [];

  const filtered = useMemo(() => {
    return raw.filter((e) => {
      if (bigOnly && Number(e.notional || 0) < 50_000) return false;
      if (filter === "sym" && symbol && e.symbol !== symbol) return false;
      if (filter === "LIQ" && e.kind !== "LIQ") return false;
      if (filter === "BLOCK" && e.kind !== "BLOCK") return false;
      return true;
    });
  }, [raw, filter, bigOnly, symbol]);

  const stats = useMemo(() => {
    let longLiq = 0, shortLiq = 0, netBlock = 0, maxNotional = 1;
    for (const e of filtered) {
      const n = Number(e.notional || 0);
      if (n > maxNotional) maxNotional = n;
      if (e.kind === "LIQ") {
        if (e.side === "LONG") longLiq += n;
        else shortLiq += n;
      } else {
        netBlock += e.side === "BUY" ? n : -n;
      }
    }
    return { longLiq, shortLiq, netBlock, maxNotional };
  }, [filtered]);

  return (
    <>
      <Ph
        code="ALRT"
        right={
          <>
            <span className="muted">{filtered.length}/{raw.length}</span>
            <button
              type="button"
              className={`mini${bigOnly ? " on" : ""}`}
              onClick={() => setBigOnly((b) => !b)}
              aria-pressed={bigOnly}
              data-tip="Show only events ≥ $50K notional"
            >
              ≥$50K
            </button>
          </>
        }
      >
        <span className="drag-handle" title="Drag header to swap panel">⠿</span> Liquidations &amp; blocks
      </Ph>

      <div className="tape-sub">
        <Seg
          label="Tape event filter"
          value={filter}
          onChange={(v) => setFilter(v)}
          options={[
            { v: "all", label: "All", tip: "All liquidations and large block trades" },
            { v: "sym", label: symbol ? short(symbol) : "Active", disabled: !symbol, tip: symbol ? `Only ${symbol} events` : "Select a market first" },
            { v: "LIQ", label: "Liqs", tip: "Forced liquidation prints only" },
            { v: "BLOCK", label: "Blocks", tip: "Large block prints only" },
          ]}
        />
      </div>

      <div className="pb tight scroll">
        {filtered.length ? (
          <table className="t">
            <thead><tr><th>Time</th><th>Market</th><th>Type</th><th>Side</th><th className="r">Notional $</th><th className="r">Price</th></tr></thead>
            <tbody>
              {filtered.map((e, i) => {
                const bull = e.side === "BUY" || e.side === "SHORT"; // a short liquidation is forced buying
                const pct = Math.min(100, (Number(e.notional || 0) / stats.maxNotional) * 100);
                const canSelect = tracked.includes(e.symbol);
                return (
                  <tr
                    key={`${e.ts}-${e.symbol}-${e.kind}-${i}`}
                    className={`${canSelect ? "click " : ""}${e.symbol === symbol ? "sel" : ""}`}
                    onClick={canSelect ? () => selectSymbol(e.symbol) : undefined}
                    data-tip={canSelect ? `Click to open ${e.symbol} on chart` : undefined}
                  >
                    <td className="muted">{hhmmss(e.ts)}</td>
                    <td className="sym"><Sym symbol={e.symbol} size={14} /></td>
                    <td>{e.kind === "LIQ" ? <span className="tag amb">LIQ</span> : <span className="tag flat">BLOCK</span>}</td>
                    <td className={bull ? "up" : "dn"}>{e.kind === "LIQ" ? `${e.side} LIQ` : e.side}</td>
                    <td className="r tape-notional">
                      <span className={`tape-bar ${bull ? "up" : "dn"}`} style={{ width: `${pct.toFixed(1)}%` }} />
                      <span>{usd(e.notional)}</span>
                    </td>
                    <td className="r muted">{e.price ? px(e.price) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            {raw.length ? "No events match the active filter." : "No liquidations or block prints since the stream started"}
          </div>
        )}
      </div>

      <div className="tape-footer">
        <span data-tip="Forced long liquidations (sell pressure)">
          <span className="muted">L liq</span> <b className="dn">${usd(stats.longLiq)}</b>
        </span>
        <span data-tip="Forced short liquidations (buy pressure)">
          <span className="muted">S liq</span> <b className="up">${usd(stats.shortLiq)}</b>
        </span>
        <span className="tape-net" data-tip="Net block print flow (buy blocks minus sell blocks)">
          <span className="muted">Blocks net</span>{" "}
          <b className={ud(stats.netBlock)}>{stats.netBlock < 0 ? `−$${usd(Math.abs(stats.netBlock))}` : `+$${usd(stats.netBlock)}`}</b>
        </span>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- stats */
// Pairs are direct grid children (a wrapper with display: contents would drop their padding and borders).
const KV = ({ rows }: { rows: [string, React.ReactNode, string?][] }) => (
  <div className="kv">{rows.map(([k, v, tp]) => <Fragment key={k}><div className="k" data-tip={tp}>{k}</div><div className="v">{v}</div></Fragment>)}</div>
);
export { KV };

const TF_NAME_TO_ID: Record<string, string> = { "1m": "1", "5m": "5", "15m": "15", "1h": "60", "4h": "240" };

function Stats() {
  const m = useStore((s) => s.mkt);
  const activeTf = useStore((s) => s.tf);
  const showState = () => m?.state_preview && setState({ modal: { kind: "state", data: { symbol: m.symbol, preview: m.state_preview } } });
  if (!m) return <><Ph code="DES"><span className="drag-handle" title="Drag header to swap panel">⠿</span> Derivatives and flow</Ph><div className="empty">Loading…</div></>;
  const t = m.ticker, st = m.state_preview?.state || {}, dv = st.derivatives || {}, ob = st.order_book || {}, of = st.order_flow || {};
  const fr = isNum(t.fundingRate) ? 100 * t.fundingRate : null;
  const collecting = <span className="muted">collecting…</span>;
  const flow = (f: any, lab: string): [string, React.ReactNode, string?] => f
    ? [lab, <span key={lab}><span className={ud(f.net_taker_flow_usd)}>{sg(f.net_taker_flow_usd / 1e3, 1, "K")}</span> · {fx(100 * f.taker_buy_share, 1)}% buy</span>]
    : [lab, collecting, "Not enough stream history yet: reported as unknown, never as zero"];
  const liq = (a: any, b: any) => (a === null || a === undefined ? collecting : <><span className="dn">{usd(a)}</span> / <span className="up">{usd(b)}</span></>);
  const n = m.state_preview ? JSON.stringify(m.state_preview.state).length : 0;
  const derivsFresh = m.freshness?.derivs_fresh;
  const derivsAge = m.freshness?.derivs_age_s;
  const totalGaps = Object.values<number>(m.gaps || {}).reduce((a, b) => a + b, 0);
  return (
    <>
      <Ph
        code="DES"
        right={
          <>
            {derivsFresh === false ? (
              <span className="tag err" data-tip={derivsAge != null ? `Derivatives poll is ${Math.round(derivsAge)}s old` : "No derivatives snapshot yet"}>derivs stale</span>
            ) : derivsFresh === true ? (
              <span className="tag long" data-tip={derivsAge != null ? `Derivatives synced ${Math.round(derivsAge)}s ago` : "Fresh"}>derivs fresh</span>
            ) : null}
            {totalGaps > 0 && <span className="tag amb" data-tip="Detected candle sequence gaps in stream history">{totalGaps} gaps</span>}
            {n ? <button className="mini" onClick={showState}>Model input, ≈{Math.round(n / 3.6)} tokens</button> : null}
          </>
        }
      >
        <span className="drag-handle" title="Drag header to swap panel">⠿</span> <Sym symbol={m.symbol} size={16} /> derivatives, flow and trend
      </Ph>
      <div className="pb tight scroll">
        <div className="kvcols">
          <div><div className="colh">Derivatives</div><KV rows={[
            ["Funding 8h", <span key="f" className={ud(fr)}>{sg(fr, 4, "%")}</span>, "Positive: longs pay shorts"], ["Annualised", sg(isNum(fr) ? fr * 3 * 365 : null, 1, "%")],
            ["Mark − index", sg(dv.mark_minus_index_bp, 2, " bp")], ["Open interest", "$" + usd(Number(t.openInterestValue))],
            ["OI Δ 1h / 4h", <span key="oi"><span className={ud(dv.open_interest_change_1h_pct)}>{sg(dv.open_interest_change_1h_pct, 2, "%")}</span> / <span className={ud(dv.open_interest_change_4h_pct)}>{sg(dv.open_interest_change_4h_pct, 2, "%")}</span></span>],
            ["Accounts long", isNum(dv.accounts_long_share) ? `${fx(100 * dv.accounts_long_share, 1)}% (${sg(100 * (dv.accounts_long_share_change_1h || 0), 1)} 1h)` : "—"],
          ]} /></div>
          <div><div className="colh">Taker flow and liquidations</div><KV rows={[
            flow(of.last_5m, "Net taker 5m"), flow(of.last_15m, "Net taker 15m"), flow(of.last_60m, "Net taker 60m"),
            ["Liq L/S 15m", liq(dv.long_liquidations_15m_usd, dv.short_liquidations_15m_usd), "Long liquidations (forced selling) / short liquidations (forced buying)"],
            ["Liq L/S 60m", liq(dv.long_liquidations_60m_usd, dv.short_liquidations_60m_usd)],
            ["Stream coverage", `${of.stream_coverage_minutes ?? "—"} min`],
          ]} /></div>
          <div><div className="colh">Book, volatility, context</div><KV rows={[
            ["Spread", ob.available === false ? "stale" : `${fx(ob.spread_bp, 2)} bp`],
            ["Depth ≤10bp B/A", ob.available === false ? "—" : `${usd(ob.bid_depth_within_10bp_usd)} / ${usd(ob.ask_depth_within_10bp_usd)}`],
            ["24h range pos", isNum(st.range_position_24h_0_to_1) ? fx(st.range_position_24h_0_to_1, 2) : "—", "0 = at 24h low, 1 = at high; outside 0..1 = breakout"],
            ["BTC 1h / 4h", st.cross_market?.btc_return_1h_pct !== undefined ? `${sg(st.cross_market.btc_return_1h_pct, 2, "%")} / ${sg(st.cross_market.btc_return_4h_pct, 2, "%")}` : "—"],
            ["Bracket SL / TP", m.state_preview?.meta ? `${fx(m.state_preview.meta.sl_bp / 100, 2)}% / ${fx(m.state_preview.meta.tp_bp / 100, 2)}%` : "—"],
            ["Horizon / cost", m.state_preview?.meta ? `${m.state_preview.meta.horizon_min}m / ${fx(m.state_preview.meta.cost_bp, 1)}bp` : "—"],
          ]} /></div>
        </div>
        <div className="table-scroll">
          <table className="t">
            <thead><tr><th>TF</th><th className="r">Ret 12b %</th><th className="r">vs EMA20</th><th className="r">vs EMA50</th><th className="r">vs EMA200</th><th className="r">RSI14</th><th className="r">ADX14</th><th className="r">+DI − −DI</th><th className="r">ATR %</th><th className="r">BB pos</th><th className="r">Vol ×</th></tr></thead>
            <tbody>
              {Object.entries<any>(st.trend_by_timeframe || {}).map(([tf, b]) => {
                const tfId = TF_NAME_TO_ID[tf];
                return (
                  <tr
                    key={tf}
                    className={`${tfId ? "click " : ""}${tfId === activeTf ? "sel" : ""}`}
                    onClick={tfId ? () => selectTf(tfId) : undefined}
                    data-tip={tfId ? `Click to switch chart timeframe to ${tf}` : undefined}
                  >
                    <td className="amb">{tf}</td>
                    <td className={`r ${ud(b.return_last_12_bars_pct)}`}>{sg(b.return_last_12_bars_pct, 2)}</td><td className={`r ${ud(b.price_vs_ema20_pct)}`}>{sg(b.price_vs_ema20_pct, 2)}</td>
                    <td className={`r ${ud(b.price_vs_ema50_pct)}`}>{sg(b.price_vs_ema50_pct, 2)}</td><td className={`r ${ud(b.price_vs_ema200_pct)}`}>{sg(b.price_vs_ema200_pct, 2)}</td>
                    <td className="r">{fx(b.rsi14, 1)}</td><td className="r">{fx(b.adx14, 1)}</td><td className={`r ${ud(b.di_plus_minus_di)}`}>{sg(b.di_plus_minus_di, 1)}</td>
                    <td className="r">{fx(b.atr14_pct, 3)}</td><td className="r">{fx(b.bollinger_position_0_to_1, 2)}</td><td className="r">{fx(b.volume_vs_20bar_avg, 2)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- blotter */
export async function openDecision(id: number | string) {
  try {
    setState({ modal: { kind: "decision", data: await api(`/api/decision/${encodeURIComponent(String(id))}`) } });
  } catch (e: any) {
    showNotice("Decision unavailable", String(e?.message || e), "bad");
  }
}

function Blotter() {
  const decisions = useStore((s) => s.decisions);
  const symbol = useStore((s) => s.symbol);
  const horizon = useStore((s) => s.ov?.settings.horizon_minutes);
  const rows = Array.isArray(decisions) ? decisions.slice(0, 150) : [];
  if (!rows.length) return <div className="empty">No model decisions yet</div>;
  return (
    <table className="t">
      <thead><tr><th>Time</th><th>Market</th><th>Signal</th><th className="r">Price</th><th className="r">EV long</th><th className="r">EV short</th><th className="r">Setup</th><th className="r">SL/TP %</th><th className="r">ms</th><th>Outcome (labelled)</th><th>Reason / gates</th></tr></thead>
      <tbody>
        {rows.map((d) => {
          const l = d.label;
          const reason = d.reason || d.error_msg || "";
          return (
            <tr key={d.id} className={`click ${d.symbol === symbol ? "sel" : ""}`} onClick={() => openDecision(d.id)}>
              <td className="muted">{dt(d.ts)}</td><td className="sym"><Sym symbol={d.symbol} size={14} /></td>
              <td>{d.error_kind ? <span className="tag err">{d.error_kind}</span> : <><span className={`tag ${d.action}`}>{d.action || "—"}</span>{d.exploration && <> <span className="tag xp">explore</span></>}{d.probe && <> <span className="tag flat">{d.probe}</span></>}</>}</td>
              <td className="r">{isNum(d.price) ? px(d.price) : "—"}</td>
              <td className={`r ${ud(d.ev_long_r)}`}>{sg(d.ev_long_r, 3)}</td><td className={`r ${ud(d.ev_short_r)}`}>{sg(d.ev_short_r, 3)}</td>
              <td className="r">{fx(d.setup_quality, 2)}</td><td className="r">{fx(d.sl_bp / 100, 2)}/{fx(d.tp_bp / 100, 2)}</td><td className="r">{fx(d.latency_ms, 0)}</td>
              <td>{l && !l.unlabelable ? <>L {l.long.outcome.replace("_first", "").toUpperCase()} · S {l.short.outcome.replace("_first", "").toUpperCase()} · <span className={ud(l.return_pct)}>{sg(l.return_pct, 2, "%")}</span></> : <span className="muted">pending, scored after {horizon}m</span>}</td>
              <td className="muted blt-reason" title={reason}>{reason}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export { cssVar };
