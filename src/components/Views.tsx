"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { loadNews } from "@/lib/data";
import { setState, useModelLabel, useStore, useVenue, safeHref } from "@/lib/store";
import { dt, fx, isNum, sg, short, ud, age } from "@/lib/format";
import { openDecision } from "./Monitor";
import { ExpandBtn, PhIcon, Sym } from "./ui";
import {
  BaseRateDumbbellVisual,
  CalibrationCurvePanel,
  ConsistencyVisualPanel,
  EvalHeroStrip,
  EvMonotonicityVisual,
  ExecVisualPanel,
  MarketVisualPanel,
  OpsVisualPanel,
  PitHistogramVisual,
  QuestionScoresVisual,
  TradingPerformanceVisual,
} from "./EvalVisuals";
import { Download, RefreshCw, Sparkles } from "lucide-react";

const Panel = ({ code, title, span2, tight, right, children }: { code: string; title: string; span2?: boolean; tight?: boolean; right?: React.ReactNode; children: React.ReactNode }) => (
  <section className={`pnl${span2 ? " span2" : ""}`}>
    <div className="ph">
      <PhIcon code={code} />
      <span className="ph-title">{title}</span>
      <span className="ph-r">{right}<ExpandBtn /></span>
    </div>
    <div className={`pb${tight ? " tight" : ""}`}>{children}</div>
  </section>
);

export function EvalView() {
  const st = useStore((s) => s.ov?.settings);
  const venue = useVenue();
  const revEval = useStore((s) => s.rev.eval);
  const [f, setF] = useState({ symbol: "", tf: "", hours: "", qset: "", run: "", model: "" });
  const models = useStore((s) => s.ov?.settings.models) || {};
  const runsData = useRuns(revEval);
  const [m, setM] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const evalReqRef = useRef(0);
  const hasFilters = Boolean(f.symbol || f.tf || f.hours || f.qset || f.run || f.model);

  const buildQuery = useCallback(() => {
    const q = new URLSearchParams();
    if (f.tf) q.set("tf", f.tf);
    if (f.symbol) q.set("symbol", f.symbol);
    if (f.hours) q.set("hours", f.hours);
    if (f.qset) q.set("qset", f.qset);
    if (f.run) q.set("run", f.run);
    if (f.model) q.set("model", f.model);
    return q;
  }, [f]);

  const load = useCallback(async () => {
    const reqId = ++evalReqRef.current;
    try {
      const data = await api("/api/metrics?" + buildQuery());
      if (reqId !== evalReqRef.current) return;
      setM(data);
      setErr(null);
    } catch (e: any) {
      if (reqId !== evalReqRef.current) return;
      setErr(String(e?.message || e));
    }
  }, [buildQuery]);

  useEffect(() => { load().catch(() => {}); }, [load, revEval]);
  useEffect(() => {
    const id = setInterval(() => {
      if (!document.hidden) load().catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, [load]);

  const report = async () => {
    try {
      const q = buildQuery();
      const qs = q.toString();
      const md = await api<string>("/api/report" + (qs ? `?${qs}` : ""));
      const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = `model-report-${f.model || "all"}-${new Date().toISOString().slice(0, 16)}.md`;
        a.click();
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (e: any) {
      setErr(e?.message || "Failed to export report");
    }
  };
  const toolbar = (
    <div className="toolbar">
      <b><PhIcon code="EVAL" size={18} />Model evaluation</b>
      <select value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })}><option value="">All markets</option>{st?.symbols.map((s: string) => <option key={s} value={s}>{s}</option>)}</select>
      <select value={f.tf} onChange={(e) => setF({ ...f, tf: e.target.value })}><option value="">All trading timeframes</option>{st && Object.entries<any>(st.tf_profiles).map(([tf, p]) => <option key={tf} value={tf}>Trading every {p.label.toLowerCase()}</option>)}</select>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}><option value="">All models</option>{Object.entries<any>(models).map(([p, m2]) => <option key={p} value={p}>{m2.label}</option>)}</select>
      <select value={f.run} onChange={(e) => setF({ ...f, run: e.target.value })}><option value="">All runs</option>{runsData?.runs.map((r: any) => <option key={r.id} value={String(r.id)}>Run {r.id}{r.current ? " (live)" : ""} · {runSetup(r)}</option>)}</select>
      <select value={f.qset} onChange={(e) => setF({ ...f, qset: e.target.value })} data-tip="Question set: v2 adds base-rate anchoring, direction and big_move"><option value="">All question sets</option><option value="perp-v2">Questions v2</option><option value="perp-v1">Questions v1</option></select>
      <select value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })}><option value="">All time</option><option value="24">Last 24 h</option><option value="6">Last 6 h</option><option value="4">Last 4 h</option></select>
      {hasFilters && <button className="btn" type="button" onClick={() => setF({ symbol: "", tf: "", hours: "", qset: "", run: "", model: "" })}>Reset</button>}
      <button className="btn" onClick={() => load()}><RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />Refresh</button>
      <button className="btn primary" onClick={report}><Download size={14} strokeWidth={1.8} aria-hidden="true" />Export report</button>
    </div>
  );
  if (err && !m) return <main className="view on">{toolbar}<div className="empty"><p className="dn">{err}</p><button className="btn sm" type="button" onClick={() => load()}>Retry</button></div></main>;
  if (!m) return <main className="view on">{toolbar}<div className="empty">Computing metrics…</div></main>;

  const mq = m.model_quality, ops = m.ops, edge = m.edge, cons = m.consistency, t = m.trading, ex = t.execution || {};
  const pendingCount = Number(m.pending_labels || 0);
  const pit = mq.return_distribution?.pit_histogram_quintiles;
  const vb = m.vs_base_rates || {}, cw = m.calibration_weights || {};
  const perSymbol: any[] = m.per_symbol || [];

  return (
    <main className="view on">
      {toolbar}
      <EvalHeroStrip m={m} venue={venue} />
      <div className="grid-eval">
        <Panel code="FIND" title="Findings" span2>
          <ul className="obs">
            {(m.observations || []).map((o: string, i: number) => <li key={i}>{o}</li>)}
            {!m.observations?.length && <li>No findings yet.</li>}
          </ul>
        </Panel>

        <Panel
          code="PNL"
          title={`${venue.label} trading · Cumulative PnL & breakdown${t.realism_trades ? " · cost realism" : ""}`}
          right={t.closed ? `${t.closed} closed · ${sg(t.net_pnl_usdt)} USDT` : undefined}
          span2
        >
          <TradingPerformanceVisual t={t} venueName={venue.name} />
        </Panel>

        <Panel code="CAL" title="Calibration · P(target first) reliability">
          <CalibrationCurvePanel
            longCal={mq.long_bracket?.calibration_target_first}
            shortCal={mq.short_bracket?.calibration_target_first}
            horizon={st?.horizon_minutes}
            pending={pendingCount}
            etaS={m.next_label_eta_s}
          />
        </Panel>

        <Panel code="EDGE" title="Realised R by predicted EV">
          <EvMonotonicityVisual
            items={edge.by_predicted_ev}
            spearmanR={edge.spearman_ev_vs_realised_r}
            horizon={st?.horizon_minutes}
            pending={pendingCount}
            etaS={m.next_label_eta_s}
          />
        </Panel>

        <Panel code="PIT" title="Return distribution · PIT quintiles">
          <PitHistogramVisual
            pit={pit}
            horizon={st?.horizon_minutes}
            pending={pendingCount}
            etaS={m.next_label_eta_s}
          />
        </Panel>

        <Panel code="PRB" title="Consistency & symmetry probes">
          <ConsistencyVisualPanel cons={cons} />
        </Panel>

        <Panel code="SCOR" title="Per-question error vs baselines">
          <QuestionScoresVisual
            mq={mq}
            horizon={st?.horizon_minutes}
            pending={pendingCount}
            etaS={m.next_label_eta_s}
          />
        </Panel>

        <Panel code="BASE" title="Model vs base rates · blend weights">
          <BaseRateDumbbellVisual
            vb={vb}
            cw={cw}
            horizon={st?.horizon_minutes}
            pending={pendingCount}
            etaS={m.next_label_eta_s}
          />
          <div className="muted" style={{ marginTop: 6 }}>
            Decisions use w · model + (1 − w) · base rates (w fitted on non-overlapping windows at n≥30; 0.50 prior until then). VALID (F6) has intervals &amp; walk-forward splits.
          </div>
        </Panel>

        <Panel
          code="SYM"
          title="Per-market skill & PnL (click bubble or row to filter)"
          right={f.symbol ? `Filtered: ${short(f.symbol)}` : `${perSymbol.length} markets`}
          span2
          tight
        >
          <MarketVisualPanel
            perSymbol={perSymbol}
            activeSymbol={f.symbol}
            onToggleSymbol={(sym) => setF({ ...f, symbol: f.symbol === sym ? "" : sym })}
          />
        </Panel>

        <Panel code="OPS" title="Operations & response health">
          <OpsVisualPanel ops={ops} actions={m.policy?.actions || {}} />
        </Panel>

        <Panel code="EXEC" title={`Execution quality · ${venue.name} fills`}>
          <ExecVisualPanel ex={ex} attemptsByStatus={t.attempts_by_status || {}} />
        </Panel>

        <Panel code="RAW" title="Raw metrics" span2>
          <details><summary>show JSON</summary><pre className="code">{JSON.stringify(m, null, 1)}</pre></details>
        </Panel>
      </div>
    </main>
  );
}

const pct0 = (x: any) => (isNum(x) ? (100 * Number(x)).toFixed(0) + "%" : "—");
const when = (r: any) => (r.started_ts ? `${dt(r.started_ts)} → ${r.ended_ts ? dt(r.ended_ts) : "now"}` : "—");

const runSetup = (r: any) => String(r.name || "").replace(/^Run \d+ · /, "");
const runModel = (r: any) => (r.config_json?.model_provider ? String(r.config_json.model_provider).toUpperCase() : "GEMINI");

/** Run picker: one line when closed, a compact list when open, and the chosen run's numbers in a strip. */
function RunPicker({ runs, overall, sel, onSel }: { runs: any[]; overall: any; sel: number | null; onSel: (id: number | null) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener("calibrain:close-popovers", close);
    return () => window.removeEventListener("calibrain:close-popovers", close);
  }, []);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  const list = [...runs].reverse(); // newest first
  const cur = sel === null ? overall : runs.find((r) => r.id === sel) || overall;
  const label = (r: any, isAll: boolean) => (
    <>
      <b className="amb">{isAll ? "All runs" : `Run ${r.id}`}</b>{!isAll && r.current && <span className="tag long">live</span>}
      <span className="rp-setup">{isAll ? "all runs combined" : runSetup(r)}</span>
    </>
  );
  const pick = (id: number | null) => { onSel(id); setOpen(false); };
  const item = (r: any, isAll = false) => (
    <button key={isAll ? "all" : r.id} className={`rp-item ${(isAll ? sel === null : sel === r.id) ? "on" : ""}`} onClick={() => pick(isAll ? null : r.id)}>
      <div className="rp-l1">{label(r, isAll)}</div>
      <div className="rp-l2">
        <span>{when(r)}</span>
        {!isAll && <span>{runModel(r)} · {r.config_json?.exploration_mode ? "explore" : "strict"} · {(r.config_json?.symbols || []).length} sym</span>}
        <span>{r.closed ?? 0} trades{r.open_trades ? ` +${r.open_trades} open` : ""}</span>
        <span className={ud(r.net_pnl)}>{sg(r.net_pnl)} $</span>
        <span>win {pct0(r.win_rate)}</span>
      </div>
    </button>
  );
  const stat = (l: string, v: React.ReactNode, cls = "", tip?: string) => <div className="rp-stat" data-tip={tip}><span>{l}</span><b className={cls}>{v}</b></div>;
  return (
    <div className="runpick" ref={ref}>
      <button className={`rp-btn ${open ? "open" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open}>
        {cur ? label(cur, sel === null) : "Loading runs…"}<span className="rp-caret">▾</span>
      </button>
      {cur && (
        <div className="rp-stats">
          {stat("Period", when(cur))}
          {sel !== null && stat("Model", `${runModel(cur)} · ${cur.config_json?.qset || "—"}`)}
          {stat("Trades", <>{cur.closed ?? 0}{cur.open_trades ? <span className="muted"> +{cur.open_trades}</span> : null}</>)}
          {stat("Net PnL $", sg(cur.net_pnl), ud(cur.net_pnl))}
          {stat("Fees $", fx(cur.fees))}
          {stat("Win", pct0(cur.win_rate))}
          {stat("Avg R", sg(cur.avg_r, 2), ud(cur.avg_r))}
          {stat("PF", fx(cur.profit_factor, 2))}
          {stat("Entry / stop slip", `${isNum(cur.entry_slip_bp) ? sg(cur.entry_slip_bp, 1) : "—"} / ${isNum(cur.stop_slip_bp) ? sg(cur.stop_slip_bp, 1) : "—"}`, "", "bp; + = worse")}
          {stat("Signals S / X", `${cur.strict_n || 0}·${sg(cur.strict_r, 2)}R / ${cur.explore_n || 0}·${sg(cur.explore_r, 2)}R`, "", "Strict / explore signals scored on mainnet labels (traded or not)")}
          {stat("Skill L / S", `${sg(cur.skill_long, 2)} / ${sg(cur.skill_short, 2)}`, ud(cur.skill_long))}
          {stat("Requests", `${cur.decisions ?? "—"} · ${cur.labelled ?? "—"} lab`)}
        </div>
      )}
      {open && <div className="rp-menu">{overall && item(overall, true)}{list.map((r) => item(r))}</div>}
    </div>
  );
}

export function useRuns(rev: number) {
  const [data, setData] = useState<{ runs: any[]; overall: any } | null>(null);
  useEffect(() => { api("/api/runs").then(setData).catch(() => {}); }, [rev]);
  return data;
}

function TradesSummaryStrip({ trades, posBySym }: { trades: any[]; posBySym: Map<string, any> }) {
  if (!trades.length) return null;
  const closed = trades.filter((t) => t.status === "closed");
  const open = trades.filter((t) => t.status === "open" || t.status === "opening");
  const unfilled = trades.filter((t) => t.status === "unfilled");
  const denom = Math.max(1, trades.length);

  const sortedClosed = [...closed].sort((a, b) => (a.closed_ts || a.opened_ts || 0) - (b.closed_ts || b.opened_ts || 0));
  let cum = 0;
  const pts = sortedClosed.map((t, i) => {
    const pnl = Number(t.realized_pnl || 0);
    cum += pnl;
    return { i: i + 1, cum, pnl, symbol: t.symbol };
  });
  const totalRealized = cum;
  const wins = closed.filter((t) => Number(t.realized_pnl || 0) > 0).length;
  const winRate = closed.length ? wins / closed.length : null;
  const openUpnl = open.reduce((s, t) => s + Number(posBySym.get(t.symbol)?.upnl || 0), 0);

  const longClosed = closed.filter((t) => t.side === "long");
  const shortClosed = closed.filter((t) => t.side === "short");
  const longPnl = longClosed.reduce((s, t) => s + Number(t.realized_pnl || 0), 0);
  const shortPnl = shortClosed.reduce((s, t) => s + Number(t.realized_pnl || 0), 0);
  const maxSide = Math.max(1, Math.abs(longPnl), Math.abs(shortPnl));

  const W = 210, H = 44, PAD = 4;
  const ys = [0, ...pts.map((p) => p.cum)];
  const lo = Math.min(0, ...ys), hi = Math.max(0, ...ys);
  const rng = Math.max(1, hi - lo);
  const sx = (i: number) => PAD + (i / Math.max(1, pts.length)) * (W - 2 * PAD);
  const sy = (v: number) => H - PAD - ((v - lo) / rng) * (H - 2 * PAD);
  const linePts = [{ i: 0, cum: 0 }, ...pts].map((p) => `${sx(p.i).toFixed(1)},${sy(p.cum).toFixed(1)}`).join(" ");

  return (
    <div className="trd-strip">
      <div className="eval-hcard">
        <div className="ev-ht"><span>Filtered trades</span><span className="ev-hsub">{trades.length} total</span></div>
        <div className="ev-hbig"><span>{closed.length}</span><span className="ev-hunit">closed · {open.length} open · {unfilled.length} unfilled</span></div>
        <div className="ev-stackbar" data-tip={`Closed: ${closed.length} · Open: ${open.length} · Unfilled: ${unfilled.length}`}>
          {closed.length > 0 && <span className="seg-up" style={{ width: `${(closed.length / denom) * 100}%` }} />}
          {open.length > 0 && <span className="seg-warn" style={{ width: `${(open.length / denom) * 100}%` }} />}
          {unfilled.length > 0 && <span className="seg-dn" style={{ width: `${(unfilled.length / denom) * 100}%` }} />}
        </div>
        <div className="ev-hfoot"><span>Open uPnL</span><span className={`mono ${ud(openUpnl)}`}>{open.length ? `${sg(openUpnl)} USDT` : "—"}</span></div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht"><span>Filtered PnL &amp; win rate</span><span className="ev-hsub">{closed.length ? `${wins}/${closed.length} wins` : "no closed"}</span></div>
        <div className="ev-hbig">
          <span className={ud(totalRealized)}>{closed.length ? sg(totalRealized) : "—"}</span>
          <span className="ev-hunit">{closed.length ? `USDT · ${winRate !== null ? `${Math.round(winRate * 100)}% win` : ""}` : ""}</span>
        </div>
        <div className="ev-meter-track">
          {winRate !== null && <span style={{ width: `${winRate * 100}%`, background: winRate >= 0.5 ? "var(--up)" : "var(--warn)" }} />}
        </div>
        <div className="ev-hfoot">
          <span>Fees {fx(closed.reduce((s, t) => s + Number(t.fees || 0), 0))} USDT</span>
          <span className="mono">{closed.length ? `avg ${sg(totalRealized / closed.length)}/t` : "—"}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht"><span>Filtered equity curve</span><span className="ev-hsub">{pts.length} closed</span></div>
        {pts.length >= 1 ? (
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg" style={{ height: 46 }}>
            <line x1={PAD} x2={W - PAD} y1={sy(0)} y2={sy(0)} stroke="#586e75" strokeDasharray="3 3" />
            <polyline points={linePts} fill="none" stroke={totalRealized >= 0 ? "var(--up)" : "var(--down)"} strokeWidth={1.8} />
            <circle cx={sx(pts.length)} cy={sy(totalRealized)} r={3} fill={totalRealized >= 0 ? "var(--up)" : "var(--down)"} />
          </svg>
        ) : <div className="muted" style={{ fontSize: 11.5, padding: "10px 0" }}>No closed trades in filter</div>}
      </div>

      <div className="eval-hcard">
        <div className="ev-ht"><span>Long vs short PnL</span><span className="ev-hsub">{longClosed.length}L / {shortClosed.length}S</span></div>
        <div className="ev-dual-rows compact" style={{ marginTop: 4 }}>
          <div className="ev-dual-r">
            <span className="ev-lbl up">Long</span>
            <div className="ev-meter-track">
              <span style={{ width: `${(Math.abs(longPnl) / maxSide) * 100}%`, background: longPnl >= 0 ? "var(--up)" : "var(--down)" }} />
            </div>
            <span className={`ev-val ${ud(longPnl)}`}>{longClosed.length ? sg(longPnl) : "—"}</span>
          </div>
          <div className="ev-dual-r">
            <span className="ev-lbl dn">Short</span>
            <div className="ev-meter-track">
              <span style={{ width: `${(Math.abs(shortPnl) / maxSide) * 100}%`, background: shortPnl >= 0 ? "var(--up)" : "var(--down)" }} />
            </div>
            <span className={`ev-val ${ud(shortPnl)}`}>{shortClosed.length ? sg(shortPnl) : "—"}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function TradesView() {
  const venue = useVenue();
  const rev = useStore((s) => s.rev.trades);
  const positions: any[] = useStore((s) => s.ov?.account?.positions) || [];
  const [run, setRun] = useState<number | null>(null);
  const [statusF, setStatusF] = useState<string>("");
  const [symF, setSymF] = useState<string>("");
  const [ts, setTs] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const runs = useRuns(rev);
  useEffect(() => {
    let cancel = false;
    api<any[]>(run ? `/api/trades?run=${run}` : "/api/trades")
      .then((r) => { if (!cancel) { setTs(r); setErr(null); } })
      .catch((e) => { if (!cancel) setErr(String(e?.message || e)); });
    return () => { cancel = true; };
  }, [rev, run]);
  const posBySym = new Map<string, any>(positions.map((p) => [p.symbol, p]));
  const syms = Array.from(new Set((ts || []).map((t) => String(t.symbol)))).sort();
  const filtered = (ts || []).filter((t) => (!statusF || t.status === statusF) && (!symF || t.symbol === symF));
  const curRun = run ? (runs?.runs || []).find((r: any) => r.id === run) : null;
  const runTitle = curRun ? `Run #${curRun.id} · ${curRun.name}` : run ? `Run ${run}` : "all runs";
  return (
    <main className="view on">
      <section className="pnl mb-2_5" style={{ overflow: "visible" }}>
        <div className="ph"><PhIcon code="RUNS" />Test run<span className="ph-r">PnL from Binance closed-PnL · signals and skill from market labels</span></div>
        {runs ? <RunPicker runs={runs.runs} overall={runs.overall} sel={run} onSel={setRun} /> : <div className="empty">Loading runs…</div>}
      </section>
      {ts && filtered.length > 0 && <TradesSummaryStrip trades={filtered} posBySym={posBySym} />}
      <section className="pnl">
        <div className="ph">
          <PhIcon code="TRD" />
          <span className="ph-title">Bot trades · {runTitle} · {venue.label}</span>
          <span className="ph-r" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <select className="mini-select" value={statusF} onChange={(e) => setStatusF(e.target.value)} aria-label="Filter by status">
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="opening">Opening</option>
              <option value="closed">Closed</option>
              <option value="unfilled">Unfilled</option>
            </select>
            <select className="mini-select" value={symF} onChange={(e) => setSymF(e.target.value)} aria-label="Filter by market">
              <option value="">All markets</option>
              {syms.map((s) => <option key={s} value={s}>{short(s)}</option>)}
            </select>
            {(statusF || symF) && <button className="mini" type="button" onClick={() => { setStatusF(""); setSymF(""); }}>Reset</button>}
            <span>{filtered.length}{ts && filtered.length !== ts.length ? ` of ${ts.length}` : ""}</span>
            <ExpandBtn />
          </span>
        </div>
        <div className="pb tight scroll">
          {err && !ts ? <div className="empty dn">{err}</div> : !ts ? <div className="empty">Loading…</div> : !filtered.length ? <div className="empty">{ts.length ? "No trades match the active filters." : "No trades yet. They appear once a model key is set and auto-trade is on."}</div> : (
            <div className="table-scroll">
              <table className="t">
                <thead><tr><th>Run</th><th>Opened</th><th>Market</th><th>Side</th><th>Mode</th><th className="r">Qty (req)</th><th className="r">Ref</th><th className="r">Entry</th><th className="r">Slip bp</th><th className="r">TP</th><th className="r">SL</th>
                  <th>Status</th><th>Exit</th><th className="r">Exit px</th><th className="r">Exit slip</th><th className="r">Fills</th><th className="r">PnL</th><th className="r">Fees</th><th className="r">R</th><th className="r">EV R</th><th>Dec</th></tr></thead>
                <tbody>
                  {filtered.map((t) => {
                    const live = (t.status === "open" || t.status === "opening") ? posBySym.get(t.symbol) : null;
                    const pnl = isNum(t.realized_pnl) ? t.realized_pnl : live ? live.upnl : null;
                    const r = isNum(t.r_mult) ? Number(t.r_mult) : isNum(pnl) && t.risk_usd ? Number(pnl) / Number(t.risk_usd) : null;
                    const mode = t.mode || t.notes;
                    const partial = t.requested_qty && t.qty < t.requested_qty * (1 - 1e-9);
                    return (
                      <tr key={t.id}>
                        <td className="amb">{t.run_id ?? "—"}</td><td className="muted">{dt(t.opened_ts)}</td><td className="sym"><Sym symbol={t.symbol} size={14} /></td><td><span className={`tag ${t.side}`}>{t.side}</span></td>
                        <td>{mode === "exploration" ? <span className="tag xp">explore</span> : mode === "strict" ? <span className="tag amb">strict</span> : ""}</td>
                        <td className="r">{t.qty}{partial && <span className="tag part" data-tip={`IOC filled ${t.qty} of ${t.requested_qty}`}> partial</span>}</td>
                        <td className="r muted">{t.ref_price ?? "—"}</td><td className="r">{t.entry_price ?? "—"}</td><td className={`r ${ud(-(t.entry_slip_bp ?? 0))}`}>{isNum(t.entry_slip_bp) ? sg(t.entry_slip_bp, 1) : "—"}</td>
                        <td className="r">{t.tp_price}</td><td className="r">{t.sl_price}</td>
                        <td>{t.status}</td><td>{t.close_reason || (live ? "live" : "")}</td><td className="r">{isNum(t.exit_price) ? Number(t.exit_price).toPrecision(8) : live?.mark ? Number(live.mark).toPrecision(8) : "—"}</td>
                        <td className={`r ${ud(-(t.exit_slip_bp ?? 0))}`}>{isNum(t.exit_slip_bp) ? sg(t.exit_slip_bp, 1) : "—"}</td><td className="r">{t.exit_fills ?? "—"}</td>
                        <td className={`r ${ud(pnl)}`}>{isNum(pnl) ? <>{sg(pnl)}{live && <span className="muted"> u</span>}</> : "—"}</td><td className="r">{fx(t.fees, 3)}</td><td className={`r ${ud(r)}`}>{sg(r)}</td><td className="r">{sg(t.ev_r, 3)}</td>
                        <td>{t.decision_id > 0 && <a href="#" onClick={(e) => { e.preventDefault(); openDecision(t.decision_id); }}>#{t.decision_id}</a>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}

export function NewsView() {
  const n = useStore((s) => s.news);
  const configured = useStore((s) => s.ov?.kairos?.configured);
  const modelLabel = useModelLabel();
  const [busy, setBusy] = useState(false);
  const [symF, setSymF] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { loadNews().catch(() => {}); }, []);
  const analyze = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r: any = await post("/api/news/analyze", {});
      setState({ news: { headlines: r.headlines || n.headlines, forecasts: r.forecasts || n.forecasts } });
    } catch (e: any) {
      setErr(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };
  const allForecasts = n.forecasts || [];
  const allHeadlines = n.headlines || [];
  const symSet = new Set<string>();
  for (const f of allForecasts) for (const a of f.affected_symbols || []) if (a.symbol) symSet.add(a.symbol);
  for (const h of allHeadlines) for (const s of h.symbols || []) if (s) symSet.add(s);
  const syms = Array.from(symSet).sort();

  const forecasts = symF ? allForecasts.filter((f: any) => (f.affected_symbols || []).some((a: any) => a.symbol === symF)) : allForecasts;
  const headlines = symF ? allHeadlines.filter((h: any) => (h.symbols || []).includes(symF)) : allHeadlines;
  const byId = new Map<string, any>(allForecasts.map((f: any) => [f.id, f]));
  const sentTag = (s: string) => (s === "bullish" ? "long" : s === "bearish" ? "short" : s === "mixed" ? "amb" : "flat");
  const impTag = (imp: string) => (imp === "high" ? "err" : imp === "medium" ? "amb" : "flat");

  const sentCounts = { bullish: 0, bearish: 0, mixed: 0, neutral: 0 };
  const impCounts = { high: 0, medium: 0, low: 0 };
  for (const f of forecasts) {
    if (f.sentiment in sentCounts) (sentCounts as any)[f.sentiment]++;
    if (f.impact in impCounts) (impCounts as any)[f.impact]++;
  }
  const fDenom = Math.max(1, forecasts.length);

  return (
    <main className="view on">
      <div className="toolbar">
        <b><PhIcon code="NEWS" size={18} />Market News &amp; {modelLabel} Catalyst Signals</b>
        <select value={symF} onChange={(e) => setSymF(e.target.value)} aria-label="Filter news by symbol">
          <option value="">All markets</option>
          {syms.map((s) => <option key={s} value={s}>{short(s)}</option>)}
        </select>
        {symF && <button className="btn" type="button" onClick={() => setSymF("")}>Reset</button>}
        <span className="grow" />
        <button className="btn" type="button" onClick={() => loadNews().catch(() => {})}><RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />Refresh</button>
        <button className="btn primary" type="button" disabled={busy || !configured} onClick={analyze}
          data-tip={configured ? `Analyze latest headlines with ${modelLabel} and inject high/medium catalysts into symbol forecasts` : "Configure GEMINI_API_KEY in Keys or enable Apple Intelligence on macOS 26+"}>
          <Sparkles size={14} strokeWidth={1.7} aria-hidden="true" />{busy ? "Analyzing…" : "Analyze headlines"}
        </button>
      </div>
      {err && <div className="warnbox" style={{ marginBottom: 8 }}>{err}</div>}

      {(allForecasts.length > 0 || allHeadlines.length > 0) && (
        <div className="news-strip">
          <div className="eval-hcard">
            <div className="ev-ht"><span>Catalyst sentiment</span><span className="ev-hsub">{forecasts.length} analyzed</span></div>
            <div className="ev-stackbar" style={{ height: 9 }}>
              {sentCounts.bullish > 0 && <span className="seg-up" style={{ width: `${(sentCounts.bullish / fDenom) * 100}%` }} data-tip={`Bullish: ${sentCounts.bullish}`} />}
              {sentCounts.mixed > 0 && <span className="seg-warn" style={{ width: `${(sentCounts.mixed / fDenom) * 100}%` }} data-tip={`Mixed: ${sentCounts.mixed}`} />}
              {sentCounts.bearish > 0 && <span className="seg-dn" style={{ width: `${(sentCounts.bearish / fDenom) * 100}%` }} data-tip={`Bearish: ${sentCounts.bearish}`} />}
              {sentCounts.neutral > 0 && <span style={{ width: `${(sentCounts.neutral / fDenom) * 100}%`, background: "var(--faint)" }} data-tip={`Neutral: ${sentCounts.neutral}`} />}
            </div>
            <div className="ev-leg-row">
              <span className="ev-leg"><i className="sw" style={{ background: "var(--up)" }} />Bull <b>{sentCounts.bullish}</b></span>
              <span className="ev-leg"><i className="sw" style={{ background: "var(--down)" }} />Bear <b>{sentCounts.bearish}</b></span>
              <span className="ev-leg"><i className="sw" style={{ background: "var(--warn)" }} />Mixed <b>{sentCounts.mixed}</b></span>
            </div>
          </div>
          <div className="eval-hcard">
            <div className="ev-ht"><span>Impact distribution</span><span className="ev-hsub">{forecasts.length} rated · {headlines.length} feed</span></div>
            <div className="ev-stackbar" style={{ height: 9 }}>
              {impCounts.high > 0 && <span className="seg-dn" style={{ width: `${(impCounts.high / fDenom) * 100}%` }} data-tip={`High impact: ${impCounts.high}`} />}
              {impCounts.medium > 0 && <span className="seg-warn" style={{ width: `${(impCounts.medium / fDenom) * 100}%` }} data-tip={`Medium impact: ${impCounts.medium}`} />}
              {impCounts.low > 0 && <span style={{ width: `${(impCounts.low / fDenom) * 100}%`, background: "var(--accent-hi)" }} data-tip={`Low impact: ${impCounts.low}`} />}
            </div>
            <div className="ev-leg-row">
              <span className="ev-leg"><i className="sw" style={{ background: "var(--down)" }} />High <b>{impCounts.high}</b></span>
              <span className="ev-leg"><i className="sw" style={{ background: "var(--warn)" }} />Med <b>{impCounts.medium}</b></span>
              <span className="ev-leg"><i className="sw" style={{ background: "var(--accent-hi)" }} />Low <b>{impCounts.low}</b></span>
            </div>
          </div>
        </div>
      )}

      <div className="grid-eval">
        <section className="pnl" style={{ height: 500, display: "flex", flexDirection: "column" }}>
          <div className="ph" style={{ flex: "none" }}><PhIcon code="CAT" /><span className="ph-title">{modelLabel} event catalysts</span><span className="ph-r">{forecasts.length ? `${forecasts.length} analyzed · injected into 4h context` : "awaiting headlines"}<ExpandBtn /></span></div>
          <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {forecasts.length ? (
              <div className="table-scroll" style={{ flex: 1, height: "100%", overflow: "auto" }}>
                <table className="t">
                  <thead><tr><th>Time</th><th>Impact</th><th>Sentiment</th><th>Horizon</th><th>Affected</th><th>Headline &amp; implication</th></tr></thead>
                  <tbody>
                    {forecasts.slice(0, 25).map((f: any) => (
                      <tr key={f.id}>
                        <td className="muted">{f.published_ts ? dt(f.published_ts) : dt(f.analyzed_ts)}</td>
                        <td><span className={`tag ${impTag(f.impact)}`}>{f.impact}</span></td>
                        <td><span className={`tag ${sentTag(f.sentiment)}`}>{f.sentiment}</span></td>
                        <td className="r">{f.horizon_min}m</td>
                        <td>
                          {(f.affected_symbols || []).map((a: any) => (
                            <span
                              key={a.symbol}
                              className={`tag ${sentTag(a.direction)} mr-1_5 cursor-pointer`}
                              onClick={() => setSymF(symF === a.symbol ? "" : a.symbol)}
                            >
                              <Sym symbol={a.symbol} size={11} /> {Math.round((a.confidence || 0) * 100)}%
                            </span>
                          ))}
                        </td>
                        <td className="wrap">
                          <div>{f.title}</div>
                          <div className="muted">{f.summary}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">{symF ? `No analyzed catalysts for ${short(symF)}.` : "No analyzed headlines yet — click Analyze headlines or wait for incoming RSS items."}</div>
            )}
          </div>
        </section>
        <section className="pnl" style={{ height: 500, display: "flex", flexDirection: "column" }}>
          <div className="ph" style={{ flex: "none" }}><PhIcon code="TOP" /><span className="ph-title">Headlines</span><span className="ph-r">{headlines.length ? `${headlines.length} items` : "empty"}<ExpandBtn /></span></div>
          <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {headlines.length ? (
              <div className="table-scroll" style={{ flex: 1, height: "100%", overflow: "auto" }}>
                <table className="t"><tbody>
                  {headlines.map((h: any) => {
                    const href = safeHref(h.link);
                    const fc = byId.get(h.id);
                    return (
                      <tr key={h.id}>
                        <td className="muted">{h.published_ts ? dt(h.published_ts) : ""}</td>
                        <td className="amb">{h.source}</td>
                        <td className="wrap">
                          {fc && <span className={`tag ${sentTag(fc.sentiment)} mr-1_5`}>{fc.impact} · {fc.sentiment}</span>}
                          {href ? <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: "var(--text)" }}>{h.title}</a> : h.title}{" "}
                          {h.symbols.map((s: string) => (
                            <span
                              key={s}
                              className="tag flat"
                              style={{ cursor: "pointer", marginRight: 3 }}
                              onClick={() => setSymF(symF === s ? "" : s)}
                            >
                              <Sym symbol={s} size={12} />
                            </span>
                          ))}
                          {h.market_wide && <> <span className="tag amb">market-wide</span></>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody></table>
              </div>
            ) : (
              <div className="empty">{symF ? `No headlines mentioning ${short(symF)}.` : "No RSS headlines loaded yet — click Refresh or wait for the feed poll."}</div>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

export function LogView() {
  const revEvents = useStore((s) => s.rev.events);
  const revDiag = useStore((s) => s.rev.diagnostics);
  const [ev, setEv] = useState<any[]>([]);
  const [diag, setDiag] = useState<any>(null);
  const [tab, setTab] = useState<"all" | "diag" | "events">("all");
  const [cat, setCat] = useState<string>("");
  const [sevF, setSevF] = useState<string>("");
  const [q, setQ] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [eList, dObj] = await Promise.all([api<any[]>("/api/events"), api<any>("/api/diagnostics")]);
      setEv(eList);
      setDiag(dObj);
      setErr(null);
    } catch (e: any) {
      setErr(String(e?.message || e));
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => { load().catch(() => {}); }, 80);
    return () => clearTimeout(id);
  }, [revEvents, revDiag, load]);

  const lvl = (l: string) => (l === "error" || l === "critical" ? "err" : l === "trade" ? "long" : l === "warn" ? "amb" : "flat");
  const matchSev = (val: string) => {
    if (!sevF) return true;
    const s = String(val || "").toLowerCase();
    if (sevF === "warn_err") return s === "warn" || s === "error" || s === "critical";
    return s === sevF;
  };
  const ql = q.trim().toLowerCase();
  const matchQ = (row: any) => !ql || `${row.message || row.msg || ""} ${row.category || row.kind || ""} ${row.symbol || ""}`.toLowerCase().includes(ql);

  const allDiags: any[] = diag?.diagnostics || [];
  const diags = allDiags.filter((d: any) => (!cat || d.category === cat) && matchSev(d.severity) && matchQ(d));
  const filteredEv = ev.filter((e: any) => matchSev(e.level) && matchQ(e));
  const cats = Array.from(new Set<string>(allDiags.map((d: any) => String(d.category || "")).filter(Boolean)));
  const ps = diag?.private_stream;
  const pers = diag?.persistence;

  const sevCounts = { err: 0, warn: 0, trade: 0, info: 0 };
  for (const d of allDiags) {
    const s = String(d.severity || "").toLowerCase();
    if (s === "error" || s === "critical") sevCounts.err++;
    else if (s === "warn") sevCounts.warn++;
    else sevCounts.info++;
  }
  for (const e of ev) {
    const s = String(e.level || "").toLowerCase();
    if (s === "error" || s === "critical") sevCounts.err++;
    else if (s === "warn") sevCounts.warn++;
    else if (s === "trade") sevCounts.trade++;
    else sevCounts.info++;
  }
  const sevDenom = Math.max(1, sevCounts.err + sevCounts.warn + sevCounts.trade + sevCounts.info);

  return (
    <main className="view on">
      <div className="toolbar">
        <b><PhIcon code="LOG" size={18} />Diagnostics &amp; Event Log</b>
        <span className="seg" role="group" aria-label="Log view">
          <button type="button" className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>All</button>
          <button type="button" className={tab === "diag" ? "on" : ""} onClick={() => setTab("diag")}>Diagnostics ({allDiags.length})</button>
          <button type="button" className={tab === "events" ? "on" : ""} onClick={() => setTab("events")}>Events ({ev.length})</button>
        </span>
        {tab !== "events" && (
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Diagnostic category">
            <option value="">All categories</option>
            {cats.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <select value={sevF} onChange={(e) => setSevF(e.target.value)} aria-label="Filter by severity">
          <option value="">All severities</option>
          <option value="warn_err">Warn &amp; Error</option>
          <option value="trade">Trades</option>
          <option value="info">Info</option>
        </select>
        <input className="field" type="text" placeholder="Filter messages" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 165 }} />
        {(cat || sevF || q) && <button className="btn" type="button" onClick={() => { setCat(""); setSevF(""); setQ(""); }}>Reset</button>}
        <button className="btn sm" type="button" onClick={() => load()}>
          <RefreshCw size={13} strokeWidth={1.7} aria-hidden="true" />Refresh
        </button>
      </div>
      {err && <div className="warnbox mb-2_5">{err}</div>}
      {!diag && !err ? (
        <div className="empty">Loading diagnostics…</div>
      ) : diag && tab !== "events" && (() => {
        const nowSec = Date.now() / 1000;
        const persErr = pers?.last_save_error || pers?.last_load_error;
        const renewTxt = ps?.lastRenewTs ? `renewed ${age(nowSec - ps.lastRenewTs)} ago` : ps?.listenKeyActive ? "listen key active" : "no listen key";
        const lastSaveTxt = pers?.last_save_at ? ` · last ${age(nowSec - pers.last_save_at)} ago` : "";
        return (
          <div className="log-strip">
            <div className="eval-hcard" data-tip={ps?.lastError || undefined}>
              <div className="ev-ht"><span>Private user stream</span></div>
              <div className="ev-hbig"><span className={ps?.connected ? "up" : ps ? "dn" : "muted"}>{ps ? (ps.connected ? "Connected" : "Disconnected") : "Inactive"}</span></div>
              <div className="ev-hfoot"><span>{ps ? (ps.lastError ? ps.lastError : `reconnects ${ps.reconnectAttempts ?? 0} · ${renewTxt}`) : "No exchange keys"}</span></div>
            </div>
            <div className="eval-hcard" data-tip={persErr || pers?.corrupt_backup_path || undefined}>
              <div className="ev-ht"><span>Persistence</span></div>
              <div className="ev-hbig"><span className={persErr || pers?.last_save_ok === false ? "dn" : "up"}>{persErr || pers?.last_save_ok === false ? "Error" : "Healthy"}</span></div>
              <div className="ev-hfoot"><span>{persErr ? persErr : `saves ${pers?.saves_ok ?? 0} · fails ${pers?.save_failures ?? 0}${lastSaveTxt}`}</span></div>
            </div>
            <div className="eval-hcard">
              <div className="ev-ht"><span>Reconciliation &amp; halt</span></div>
              <div className="ev-hbig"><span className={diag.reconciliation_pending || diag.halted_reason ? "dn" : "up"}>{diag.reconciliation_pending ? "Pending" : diag.halted_reason ? "Halted" : "Verified"}</span></div>
              <div className="ev-hfoot"><span>{diag.halted_reason || diag.sync_error || "Exchange state aligned"}</span></div>
            </div>
            <div className="eval-hcard">
              <div className="ev-ht"><span>Signal &amp; alert mix</span><span className="ev-hsub">{allDiags.length + ev.length} entries</span></div>
              <div className="ev-stackbar" style={{ height: 9, marginTop: 4 }}>
                {sevCounts.trade > 0 && <span className="seg-up" style={{ width: `${(sevCounts.trade / sevDenom) * 100}%` }} data-tip={`Trades: ${sevCounts.trade}`} />}
                {sevCounts.warn > 0 && <span className="seg-warn" style={{ width: `${(sevCounts.warn / sevDenom) * 100}%` }} data-tip={`Warnings: ${sevCounts.warn}`} />}
                {sevCounts.err > 0 && <span className="seg-dn" style={{ width: `${(sevCounts.err / sevDenom) * 100}%` }} data-tip={`Errors: ${sevCounts.err}`} />}
                {sevCounts.info > 0 && <span style={{ width: `${(sevCounts.info / sevDenom) * 100}%`, background: "var(--accent-hi)", opacity: 0.45 }} data-tip={`Info: ${sevCounts.info}`} />}
              </div>
              <div className="ev-leg-row">
                <span className="ev-leg"><i className="sw" style={{ background: "var(--up)" }} />Trade <b>{sevCounts.trade}</b></span>
                <span className="ev-leg"><i className="sw" style={{ background: "var(--warn)" }} />Warn <b>{sevCounts.warn}</b></span>
                <span className="ev-leg"><i className="sw" style={{ background: "var(--down)" }} />Err <b>{sevCounts.err}</b></span>
              </div>
            </div>
          </div>
        );
      })()}
      <div className="grid-eval">
        {tab !== "events" && (
          <section className="pnl" style={{ height: 480, display: "flex", flexDirection: "column" }}>
            <div className="ph" style={{ flex: "none" }}><PhIcon code="DIAG" /><span className="ph-title">Structured diagnostics</span><span className="ph-r">{diags.length}{diags.length !== allDiags.length ? ` of ${allDiags.length}` : ""} entries<ExpandBtn /></span></div>
            <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
              {diags.length ? (
                <div className="table-scroll" style={{ flex: 1, height: "100%", overflow: "auto" }}>
                  <table className="t">
                    <thead><tr><th>Time</th><th>Severity</th><th>Category</th><th>Market</th><th>Message</th></tr></thead>
                    <tbody>
                      {diags.map((d: any) => (
                        <tr key={d.id}>
                          <td className="muted">{dt(d.ts)}</td>
                          <td><span className={`tag ${lvl(d.severity)}`}>{String(d.severity)}</span></td>
                          <td className="amb">{d.category}</td>
                          <td className="sym">{d.symbol ? <Sym symbol={d.symbol} size={14} /> : ""}</td>
                          <td className="wrap">{d.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <div className="empty">{allDiags.length ? "No diagnostic entries match the active filters" : "No diagnostic entries recorded"}</div>}
            </div>
          </section>
        )}
        {tab !== "diag" && (
          <section className="pnl" style={{ height: 480, display: "flex", flexDirection: "column" }}>
            <div className="ph" style={{ flex: "none" }}><PhIcon code="LOG" /><span className="ph-title">System events</span><span className="ph-r">{filteredEv.length}{filteredEv.length !== ev.length ? ` of ${ev.length}` : ""} · live<ExpandBtn /></span></div>
            <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
              {filteredEv.length ? (
                <div className="table-scroll" style={{ flex: 1, height: "100%", overflow: "auto" }}>
                  <table className="t">
                    <thead><tr><th>Time</th><th>Level</th><th>Kind</th><th>Market</th><th>Message</th></tr></thead>
                    <tbody>{filteredEv.map((e) => <tr key={e.id}><td className="muted">{dt(e.ts)}</td><td><span className={`tag ${lvl(e.level)}`}>{String(e.level)}</span></td><td>{e.kind}</td><td className="sym">{e.symbol ? <Sym symbol={e.symbol} size={14} /> : ""}</td><td className="wrap">{e.message ?? e.msg}</td></tr>)}</tbody>
                  </table>
                </div>
              ) : <div className="empty">{ev.length ? "No system events match the active filters" : "No system events recorded yet"}</div>}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
