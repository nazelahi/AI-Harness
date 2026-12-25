"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { loadNews } from "@/lib/data";
import { getState, setState, useModelLabel, useStore, useVenue, safeHref } from "@/lib/store";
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
import { ArrowDownUp, Download, ExternalLink, Minus, RefreshCw, Search, Sparkles, TrendingDown, TrendingUp, X } from "lucide-react";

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

function tradeNetPnl(t: any): number {
  if (isNum(t.net_pnl_usdt)) return Number(t.net_pnl_usdt);
  const gross = isNum(t.gross_pnl_usdt) ? Number(t.gross_pnl_usdt) : Number(t.realized_pnl ?? t.pnl_usdt ?? 0);
  const comm = isNum(t.commissions_usdt) ? Number(t.commissions_usdt) : Number(t.fees ?? 0);
  const fund = Number(t.funding_usdt ?? 0);
  return gross - comm + fund;
}

function tradeGrossPnl(t: any): number {
  if (isNum(t.gross_pnl_usdt)) return Number(t.gross_pnl_usdt);
  return Number(t.realized_pnl ?? t.pnl_usdt ?? 0);
}

function tradeCommissions(t: any): number {
  if (isNum(t.commissions_usdt)) return Number(t.commissions_usdt);
  return Number(t.fees ?? 0);
}

function TradesSummaryStrip({ trades, posBySym, ledger }: { trades: any[]; posBySym: Map<string, any>; ledger?: any }) {
  if (!trades.length && !ledger) return null;
  const closed = trades.filter((t) => t.status === "closed");
  const open = trades.filter((t) => t.status === "open" || t.status === "opening");
  const unfilled = trades.filter((t) => t.status === "unfilled");
  const denom = Math.max(1, trades.length);

  const sortedClosed = [...closed].sort((a, b) => (a.closed_ts || a.opened_ts || 0) - (b.closed_ts || b.opened_ts || 0));
  let cum = 0;
  const pts = sortedClosed.map((t, i) => {
    const pnl = tradeNetPnl(t);
    cum += pnl;
    return { i: i + 1, cum, pnl, symbol: t.symbol };
  });
  const totalNet = cum;
  const totalGross = closed.reduce((s, t) => s + tradeGrossPnl(t), 0);
  const totalComm = closed.reduce((s, t) => s + tradeCommissions(t), 0);
  const totalFund = closed.reduce((s, t) => s + Number(t.funding_usdt || 0), 0);
  const wins = closed.filter((t) => tradeNetPnl(t) > 0).length;
  const winRate = closed.length ? wins / closed.length : null;
  const openUpnl = open.reduce((s, t) => s + Number((posBySym.get(`${t.symbol}:${t.side}`) || posBySym.get(t.symbol))?.upnl || 0), 0);

  const longClosed = closed.filter((t) => t.side === "long");
  const shortClosed = closed.filter((t) => t.side === "short");
  const longPnl = longClosed.reduce((s, t) => s + tradeNetPnl(t), 0);
  const shortPnl = shortClosed.reduce((s, t) => s + tradeNetPnl(t), 0);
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
        <div className="ev-hfoot">
          <span>Open uPnL</span>
          <span className={`mono ${ud(openUpnl)}`}>{open.length ? `${sg(openUpnl)} USDT` : "—"}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht"><span>True Net Realized &amp; win</span><span className="ev-hsub">{closed.length ? `${wins}/${closed.length} wins` : "no closed"}</span></div>
        <div className="ev-hbig">
          <span className={ud(totalNet)}>{closed.length ? sg(totalNet) : "—"}</span>
          <span className="ev-hunit">{closed.length ? `USDT · ${winRate !== null ? `${Math.round(winRate * 100)}% win` : ""}` : ""}</span>
        </div>
        <div className="ev-meter-track">
          {winRate !== null && <span style={{ width: `${winRate * 100}%`, background: winRate >= 0.5 ? "var(--up)" : "var(--warn)" }} />}
        </div>
        <div className="ev-hfoot">
          <span>Gross {sg(totalGross, 2)} · Fee −{fx(totalComm, 2)}</span>
          <span className={`mono ${ud(totalFund)}`}>Fund {sg(totalFund, 2)}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht"><span>Net equity curve</span><span className="ev-hsub">{pts.length} closed</span></div>
        {pts.length >= 1 ? (
          <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg" style={{ height: 46 }}>
            <line x1={PAD} x2={W - PAD} y1={sy(0)} y2={sy(0)} stroke="var(--faint)" strokeDasharray="3 3" />
            <polyline points={linePts} fill="none" stroke={totalNet >= 0 ? "var(--up)" : "var(--down)"} strokeWidth={1.8} />
            <circle cx={sx(pts.length)} cy={sy(totalNet)} r={3} fill={totalNet >= 0 ? "var(--up)" : "var(--down)"} />
          </svg>
        ) : <div className="muted" style={{ fontSize: 11.5, padding: "10px 0" }}>No closed trades in filter</div>}
      </div>

      <div className="eval-hcard">
        <div className="ev-ht">
          <span>{ledger ? "Exchange ledger reconciliation" : "Long vs short Net PnL"}</span>
          <span className="ev-hsub">{ledger ? (ledger.income_complete ? "SYNCED" : "PARTIAL") : `${longClosed.length}L / ${shortClosed.length}S`}</span>
        </div>
        {ledger ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5, marginTop: 4 }} className="mono">
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Exchange Net</span>
              <span className={ud(ledger.exchange_net_realized_pnl_usdt)}>{sg(ledger.exchange_net_realized_pnl_usdt, 2)} USDT</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Bot + Manual</span>
              <span>{sg(ledger.bot_net_realized_pnl_usdt, 2)} / {sg(ledger.manual_net_realized_pnl_usdt, 2)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span className="muted">Ledger Gap</span>
              <span className={Math.abs(ledger.reconciliation_gap_usdt || 0) > 1 ? "dn" : "up"}>
                {sg(ledger.reconciliation_gap_usdt, 2)} · {ledger.unreconciled_trades_count || 0} unrec
              </span>
            </div>
          </div>
        ) : (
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
        )}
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
  const [ledger, setLedger] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const runs = useRuns(rev);
  useEffect(() => {
    let cancel = false;
    Promise.all([
      api<any[]>(run ? `/api/trades?run=${run}` : "/api/trades"),
      api<any>(run ? `/api/accounting?run=${run}` : "/api/accounting?scope=all").catch(() => null),
    ])
      .then(([r, acctRes]) => {
        if (!cancel) {
          setTs(r);
          setLedger(acctRes?.ledger || null);
          setErr(null);
        }
      })
      .catch((e) => { if (!cancel) setErr(String(e?.message || e)); });
    return () => { cancel = true; };
  }, [rev, run]);
  const posBySym = new Map<string, any>();
  for (const p of positions) {
    const sym = String(p.symbol || "");
    const side = p.side === "long" || p.side === "short" ? p.side : p.positionSide === "LONG" ? "long" : p.positionSide === "SHORT" ? "short" : "";
    if (side) posBySym.set(`${sym}:${side}`, p);
    if (!posBySym.has(sym)) posBySym.set(sym, p);
  }
  const syms = Array.from(new Set((ts || []).map((t) => String(t.symbol)))).sort();
  const filtered = (ts || []).filter((t) => (!statusF || t.status === statusF) && (!symF || t.symbol === symF));
  const curRun = run ? (runs?.runs || []).find((r: any) => r.id === run) : null;
  const runTitle = curRun ? `Run #${curRun.id} · ${curRun.name}` : run ? `Run ${run}` : "all runs";
  return (
    <main className="view on">
      <section className="pnl mb-2_5" style={{ overflow: "visible" }}>
        <div className="ph"><PhIcon code="RUNS" />Test run<span className="ph-r">Net PnL after commissions &amp; attributed funding · signals and skill from market labels</span></div>
        {runs ? <RunPicker runs={runs.runs} overall={runs.overall} sel={run} onSel={setRun} /> : <div className="empty">Loading runs…</div>}
      </section>
      {((ts && filtered.length > 0) || ledger) && <TradesSummaryStrip trades={filtered} posBySym={posBySym} ledger={ledger} />}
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
                <thead><tr><th>Run</th><th>Opened</th><th>Market</th><th>Side</th><th>Strategy</th><th>Mode</th><th className="r">Qty (req)</th><th className="r">Ref</th><th className="r">Entry</th><th className="r">Slip bp</th><th className="r">TP</th><th className="r">SL</th>
                  <th>Status</th><th>Exit</th><th className="r">Exit px</th><th className="r">Fills</th><th className="r">Gross</th><th className="r">Comm</th><th className="r">Fund</th><th className="r">Net PnL</th><th className="r">Net R</th><th className="r">EV R</th><th>Dec</th></tr></thead>
                <tbody>
                  {filtered.map((t) => {
                    const live = (t.status === "open" || t.status === "opening") ? (posBySym.get(`${t.symbol}:${t.side}`) || posBySym.get(t.symbol)) : null;
                    const grossPnl = t.status === "closed" ? tradeGrossPnl(t) : (isNum(t.partial_realized_pnl_usdt) && Number(t.partial_realized_pnl_usdt) !== 0 ? Number(t.partial_realized_pnl_usdt) : null);
                    const comm = tradeCommissions(t);
                    const fund = Number(t.funding_usdt ?? 0);
                    const netPnl = t.status === "closed" ? tradeNetPnl(t) : live ? live.upnl : (isNum(t.net_pnl_usdt) && Number(t.net_pnl_usdt) !== 0 ? Number(t.net_pnl_usdt) : null);
                    const initRisk = Number(t.initial_risk_usd || t.risk_usd || 0);
                    const r = isNum(t.r_mult) ? Number(t.r_mult) : isNum(netPnl) && initRisk > 0 ? Number(netPnl) / initRisk : null;
                    const mode = t.mode || t.notes;
                    const partial = t.requested_qty && t.qty < t.requested_qty * (1 - 1e-9);
                    const partialCount = Array.isArray(t.partial_closes) ? t.partial_closes.length : 0;
                    const stratShort = t.strategy_name || t.strategy_id || "trend-momentum";
                    return (
                      <tr key={t.id}>
                        <td className="amb">{t.run_id ?? "—"}</td><td className="muted">{dt(t.opened_ts)}</td><td className="sym"><Sym symbol={t.symbol} size={14} /></td><td><span className={`tag ${t.side}`}>{t.side}</span></td>
                        <td className="muted" style={{ fontSize: 11 }}>{stratShort}</td>
                        <td>{mode === "exploration" ? <span className="tag xp">explore</span> : mode === "strict" ? <span className="tag amb">strict</span> : ""}</td>
                        <td className="r">
                          {t.qty}
                          {partial && <span className="tag part" data-tip={`Filled/remaining ${t.qty} of ${t.requested_qty}`}> part</span>}
                          {partialCount > 0 && <span className="tag amb" data-tip={`${partialCount} partial close(s) booked: gross ${sg(t.partial_realized_pnl_usdt, 2)}`}> ×{partialCount}</span>}
                        </td>
                        <td className="r muted">{t.ref_price ?? "—"}</td><td className="r">{t.entry_price ?? "—"}</td><td className={`r ${ud(-(t.entry_slip_bp ?? 0))}`}>{isNum(t.entry_slip_bp) ? sg(t.entry_slip_bp, 1) : "—"}</td>
                        <td className="r">{t.tp_price}</td><td className="r">{t.sl_price}</td>
                        <td>{t.status}</td><td>{t.close_reason || (live ? "live" : "")}</td><td className="r">{isNum(t.exit_price) ? Number(t.exit_price).toPrecision(8) : live?.mark ? Number(live.mark).toPrecision(8) : "—"}</td>
                        <td className="r">{t.exit_fills ?? "—"}</td>
                        <td className={`r ${ud(grossPnl)}`}>{isNum(grossPnl) ? sg(grossPnl, 2) : "—"}</td>
                        <td className="r muted">{fx(comm, 3)}</td>
                        <td className={`r ${ud(fund)}`}>{fund !== 0 ? sg(fund, 3) : "0"}</td>
                        <td className={`r ${ud(netPnl)}`}>{isNum(netPnl) ? <>{sg(netPnl, 2)}{live && <span className="muted"> u</span>}</> : "—"}</td>
                        <td className={`r ${ud(r)}`}>{sg(r)}</td><td className="r">{sg(t.ev_r, 3)}</td>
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
  const [impF, setImpF] = useState<"all" | "high" | "medium" | "low">("all");
  const [sentF, setSentF] = useState<"all" | "bullish" | "bearish" | "mixed">("all");
  const [sortBy, setSortBy] = useState<"time" | "impact">("time");
  const [hlFilter, setHlFilter] = useState<"all" | "rated" | "macro">("all");
  const [hlQuery, setHlQuery] = useState("");
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { loadNews().catch(() => {}); }, []);
  const analyze = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r: any = await post("/api/news/analyze", {});
      const latestNews = getState().news;
      setState({ news: { headlines: r.headlines || latestNews.headlines, forecasts: r.forecasts || latestNews.forecasts } });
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
  const headlineById = new Map<string, any>(allHeadlines.map((h: any) => [h.id, h]));
  const impRank = (imp: string) => (imp === "high" ? 3 : imp === "medium" ? 2 : 1);
  const fmtHorizon = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`);
  const dirArrow = (d: string) => (d === "bullish" || d === "long" ? "▲" : d === "bearish" || d === "short" ? "▼" : "•");
  const dirTone = (d: string) => (d === "bullish" || d === "long" ? "up" : d === "bearish" || d === "short" ? "dn" : d === "mixed" ? "amb" : "muted");

  const ratedHeadlineCount = headlines.filter((h: any) => byId.has(h.id)).length;
  const macroHeadlineCount = headlines.filter((h: any) => Boolean(h.market_wide)).length;
  const hlQ = hlQuery.trim().toLowerCase();
  const visibleHeadlines = headlines.filter((h: any) => {
    if (hlFilter === "rated" && !byId.has(h.id)) return false;
    if (hlFilter === "macro" && !h.market_wide) return false;
    if (hlQ && !`${h.title || ""} ${h.source || ""}`.toLowerCase().includes(hlQ)) return false;
    return true;
  });
  const hasHlFilters = hlFilter !== "all" || hlQ.length > 0;

  const sentCounts = { bullish: 0, bearish: 0, mixed: 0, neutral: 0 };
  const impCounts = { high: 0, medium: 0, low: 0 };
  for (const f of forecasts) {
    if (f.sentiment in sentCounts) (sentCounts as any)[f.sentiment]++;
    if (f.impact in impCounts) (impCounts as any)[f.impact]++;
  }
  const fDenom = Math.max(1, forecasts.length);

  const visibleForecasts = forecasts
    .filter((f: any) => (impF === "all" || f.impact === impF) && (sentF === "all" || f.sentiment === sentF))
    .slice()
    .sort((a: any, b: any) => {
      if (sortBy === "impact") {
        const dr = impRank(b.impact) - impRank(a.impact);
        if (dr !== 0) return dr;
      }
      return (b.published_ts || b.analyzed_ts || 0) - (a.published_ts || a.analyzed_ts || 0);
    });
  const hasCatFilters = impF !== "all" || sentF !== "all";
  const toggleExpand = (id: string) => setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));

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
        <section className="pnl cat-panel" style={{ height: 540, display: "flex", flexDirection: "column" }}>
          <div className="ph" style={{ flex: "none" }}>
            <PhIcon code="CAT" />
            <span className="ph-title">{modelLabel} event catalysts</span>
            <span className="ph-r">
              {forecasts.length ? `${visibleForecasts.length}${hasCatFilters ? ` of ${forecasts.length}` : ""} analyzed · 4h context` : "awaiting headlines"}
              <ExpandBtn />
            </span>
          </div>

          {forecasts.length > 0 && (
            <div className="cat-toolbar" role="toolbar" aria-label="Filter catalysts">
              <div className="cat-seg" role="group" aria-label="Filter by impact">
                {(["all", "high", "medium", "low"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`cat-seg-btn${impF === v ? " is-on" : ""}${v === "high" ? " t-dn" : v === "medium" ? " t-warn" : ""}`}
                    onClick={() => setImpF(v)}
                    aria-pressed={impF === v}
                  >
                    {v === "all" ? "All" : v === "medium" ? "Med" : v[0].toUpperCase() + v.slice(1)}
                    {v !== "all" && <span className="cat-seg-n mono">{impCounts[v]}</span>}
                  </button>
                ))}
              </div>
              <div className="cat-seg" role="group" aria-label="Filter by sentiment">
                {(["all", "bullish", "bearish", "mixed"] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`cat-seg-btn${sentF === v ? " is-on" : ""}${v === "bullish" ? " t-up" : v === "bearish" ? " t-dn" : v === "mixed" ? " t-warn" : ""}`}
                    onClick={() => setSentF(v)}
                    aria-pressed={sentF === v}
                  >
                    {v === "all" ? "Any" : v === "bullish" ? "Bull" : v === "bearish" ? "Bear" : "Mixed"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="cat-sort-btn"
                onClick={() => setSortBy((s) => (s === "time" ? "impact" : "time"))}
                data-tip="Toggle sort order between newest and highest impact"
              >
                <ArrowDownUp size={11} strokeWidth={1.8} aria-hidden="true" />
                <span>{sortBy === "time" ? "Newest" : "Impact"}</span>
              </button>
            </div>
          )}

          <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {visibleForecasts.length ? (
              <div className="cat-list scroll">
                {visibleForecasts.slice(0, 30).map((f: any) => {
                  const linked = headlineById.get(f.id);
                  const href = safeHref(linked?.link || f.link);
                  const ts = f.published_ts || f.analyzed_ts;
                  const summary = String(f.summary || "").trim();
                  const longSum = summary.length > 145;
                  const isOpen = Boolean(openIds[f.id]);
                  const sent = String(f.sentiment || "neutral").toLowerCase();
                  const imp = String(f.impact || "low").toLowerCase();
                  const impClass = imp === "high" ? "dn" : imp === "medium" ? "amb" : "cat-teal";
                  const SentIcon = sent === "bullish" ? TrendingUp : sent === "bearish" ? TrendingDown : Minus;

                  return (
                    <article key={f.id} className="cat-item">
                      <div className="cat-meta">
                        <span className={`cat-sent ${dirTone(sent)}`}>
                          <SentIcon size={12} strokeWidth={2} aria-hidden="true" />
                          <span>{sent[0].toUpperCase() + sent.slice(1)}</span>
                        </span>
                        <span className="cat-sep" aria-hidden="true">·</span>
                        <span className={`cat-imp ${impClass}`}>
                          {imp === "high" ? "High impact" : imp === "medium" ? "Med impact" : "Low impact"}
                        </span>
                        {f.horizon_min != null && (
                          <>
                            <span className="cat-sep" aria-hidden="true">·</span>
                            <span className="mono muted">{fmtHorizon(Number(f.horizon_min))}</span>
                          </>
                        )}
                        {linked?.source && (
                          <>
                            <span className="cat-sep" aria-hidden="true">·</span>
                            <span className="cat-src">{linked.source}</span>
                          </>
                        )}
                        <time className="cat-time mono muted">{ts ? dt(ts) : "—"}</time>
                      </div>

                      <h4 className="cat-title">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" className="cat-link">
                            <span>{f.title}</span>
                            <ExternalLink size={11} strokeWidth={1.8} className="cat-ext" aria-hidden="true" />
                          </a>
                        ) : (
                          f.title
                        )}
                      </h4>

                      {summary && (
                        <div className="cat-sum-wrap">
                          <p className={`cat-sum${!isOpen && longSum ? " is-clamped" : ""}`}>{summary}</p>
                          {longSum && (
                            <button type="button" className="cat-more-btn" onClick={() => toggleExpand(f.id)}>
                              {isOpen ? "Show less" : "Read more"}
                            </button>
                          )}
                        </div>
                      )}

                      {Array.isArray(f.affected_symbols) && f.affected_symbols.length > 0 && (
                        <div className="cat-assets">
                          {f.affected_symbols.map((a: any) => {
                            const active = symF === a.symbol;
                            return (
                              <button
                                key={a.symbol}
                                type="button"
                                className={`cat-asset${active ? " is-on" : ""}`}
                                onClick={() => setSymF(active ? "" : a.symbol)}
                                data-tip={`Filter news by ${short(a.symbol)} (${a.direction || "neutral"}, ${Math.round((a.confidence || 0) * 100)}% conf)`}
                              >
                                <Sym symbol={a.symbol} size={12} />
                                <span className={`cat-asset-d mono ${dirTone(String(a.direction || ""))}`}>
                                  {dirArrow(String(a.direction || ""))}
                                </span>
                                <span className="cat-asset-c mono">{Math.round((a.confidence || 0) * 100)}%</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : forecasts.length > 0 && hasCatFilters ? (
              <div className="cat-empty">
                <p>No catalysts match the selected impact or sentiment filters.</p>
                <button type="button" className="btn" onClick={() => { setImpF("all"); setSentF("all"); }}>
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="cat-empty">
                <p>{symF ? `No analyzed catalysts for ${short(symF)}.` : "No analyzed headlines yet. Score incoming RSS items to surface market-moving catalysts."}</p>
                {!symF && configured && (
                  <button type="button" className="btn primary" disabled={busy} onClick={analyze}>
                    <Sparkles size={13} strokeWidth={1.7} aria-hidden="true" />
                    {busy ? "Analyzing…" : "Analyze headlines"}
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
        <section className="pnl cat-panel" style={{ height: 540, display: "flex", flexDirection: "column" }}>
          <div className="ph" style={{ flex: "none" }}>
            <PhIcon code="TOP" />
            <span className="ph-title">Headlines</span>
            <span className="ph-r">
              {headlines.length ? `${visibleHeadlines.length}${hasHlFilters ? ` of ${headlines.length}` : ""} items` : "empty"}
              <ExpandBtn />
            </span>
          </div>

          {headlines.length > 0 && (
            <div className="cat-toolbar" role="toolbar" aria-label="Filter headlines">
              <div className="cat-seg" role="group" aria-label="Filter headline scope">
                <button
                  type="button"
                  className={`cat-seg-btn${hlFilter === "all" ? " is-on" : ""}`}
                  onClick={() => setHlFilter("all")}
                  aria-pressed={hlFilter === "all"}
                >
                  All <span className="cat-seg-n mono">{headlines.length}</span>
                </button>
                <button
                  type="button"
                  className={`cat-seg-btn${hlFilter === "rated" ? " is-on" : ""}`}
                  onClick={() => setHlFilter("rated")}
                  aria-pressed={hlFilter === "rated"}
                >
                  Rated <span className="cat-seg-n mono">{ratedHeadlineCount}</span>
                </button>
                <button
                  type="button"
                  className={`cat-seg-btn${hlFilter === "macro" ? " is-on t-warn" : ""}`}
                  onClick={() => setHlFilter("macro")}
                  aria-pressed={hlFilter === "macro"}
                >
                  Macro <span className="cat-seg-n mono">{macroHeadlineCount}</span>
                </button>
              </div>
              <div className="hl-search">
                <Search size={12} strokeWidth={1.8} className="hl-search-ic" aria-hidden="true" />
                <input
                  type="text"
                  value={hlQuery}
                  onChange={(e) => setHlQuery(e.target.value)}
                  placeholder="Filter title or source…"
                  aria-label="Filter headlines"
                />
                {hlQuery && (
                  <button type="button" className="hl-search-clr" onClick={() => setHlQuery("")} aria-label="Clear headline search">
                    <X size={11} strokeWidth={2} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="pb tight" style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            {visibleHeadlines.length ? (
              <div className="cat-list scroll">
                {visibleHeadlines.map((h: any) => {
                  const href = safeHref(h.link);
                  const fc = byId.get(h.id);
                  const fcSent = fc ? String(fc.sentiment || "neutral").toLowerCase() : "";
                  const fcImp = fc ? String(fc.impact || "low").toLowerCase() : "";
                  const symsList: string[] = Array.isArray(h.symbols) ? h.symbols : [];
                  return (
                    <article key={h.id} className="hl-item">
                      <div className="cat-meta">
                        <span className="cat-src">{h.source || "Feed"}</span>
                        {fc && (
                          <>
                            <span className="cat-sep" aria-hidden="true">·</span>
                            <span className={`cat-imp ${fcImp === "high" ? "dn" : fcImp === "medium" ? "amb" : "cat-teal"}`}>
                              {fcImp === "high" ? "High" : fcImp === "medium" ? "Med" : "Low"}
                            </span>
                            <span className="cat-sep" aria-hidden="true">·</span>
                            <span className={`cat-sent ${dirTone(fcSent)}`}>
                              {fcSent[0].toUpperCase() + fcSent.slice(1)}
                            </span>
                          </>
                        )}
                        {h.market_wide && (
                          <>
                            <span className="cat-sep" aria-hidden="true">·</span>
                            <span className="hl-macro">Market-wide</span>
                          </>
                        )}
                        <time className="cat-time mono muted">{h.published_ts ? dt(h.published_ts) : "—"}</time>
                      </div>

                      <h4 className="hl-title">
                        {href ? (
                          <a href={href} target="_blank" rel="noopener noreferrer" className="cat-link">
                            <span>{h.title}</span>
                            <ExternalLink size={11} strokeWidth={1.8} className="cat-ext" aria-hidden="true" />
                          </a>
                        ) : (
                          h.title
                        )}
                      </h4>

                      {symsList.length > 0 && (
                        <div className="cat-assets">
                          {symsList.map((s) => {
                            const active = symF === s;
                            return (
                              <button
                                key={s}
                                type="button"
                                className={`cat-asset${active ? " is-on" : ""}`}
                                onClick={() => setSymF(active ? "" : s)}
                                data-tip={`Filter news by ${short(s)}`}
                              >
                                <Sym symbol={s} size={12} />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            ) : headlines.length > 0 && hasHlFilters ? (
              <div className="cat-empty">
                <p>No headlines match the current filter or search.</p>
                <button type="button" className="btn" onClick={() => { setHlFilter("all"); setHlQuery(""); }}>
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="cat-empty">
                <p>{symF ? `No headlines mentioning ${short(symF)}.` : "No RSS headlines loaded yet. Refresh to pull the latest market feeds."}</p>
                {!symF && (
                  <button type="button" className="btn" onClick={() => loadNews().catch(() => {})}>
                    <RefreshCw size={13} strokeWidth={1.7} aria-hidden="true" />
                    Refresh feeds
                  </button>
                )}
              </div>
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

  const logReqRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++logReqRef.current;
    try {
      const [eList, dObj] = await Promise.all([api<any[]>("/api/events"), api<any>("/api/diagnostics")]);
      if (reqId !== logReqRef.current) return;
      setEv(eList);
      setDiag(dObj);
      setErr(null);
    } catch (e: any) {
      if (reqId !== logReqRef.current) return;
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
        <input className="field" type="text" placeholder="Filter messages" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: "1 1 130px", maxWidth: 165, minWidth: 110 }} />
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
