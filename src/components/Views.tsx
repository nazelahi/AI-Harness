"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { loadNews } from "@/lib/data";
import { setState, useStore, useVenue, safeHref } from "@/lib/store";
import { dt, fx, isNum, sg, short, ud } from "@/lib/format";
import { KV, openDecision } from "./Monitor";
import { ExpandBtn, PhIcon, Sym } from "./ui";
import { Download, RefreshCw, Sparkles } from "lucide-react";

/* ---------------------------------------------------------------- charts for EVAL (hand-drawn SVG) */
function Reliability({ cal, horizon }: { cal: any; horizon?: number }) {
  if (!cal?.bins?.length) return <div className="empty">Needs labelled decisions (each is scored {horizon || 120} min after it is made)</div>;
  const W = 420, H = 250, P = 34, x = (v: number) => P + v * (W - 2 * P), y = (v: number) => H - P - v * (H - 2 * P), mxN = Math.max(...cal.bins.map((b: any) => b.n));
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(1)} stroke="#0e424f" /><line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} stroke="#0e424f" />
            <text x={x(t)} y={H - P + 14} textAnchor="middle">{t * 100}%</text><text x={P - 6} y={y(t) + 3} textAnchor="end">{t * 100}%</text>
          </g>
        ))}
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="#586e75" strokeDasharray="4 4" />
        {cal.bins.map((b: any) => (
          <circle key={b.bin} cx={x(b.mean_pred)} cy={y(b.observed)} r={4 + 6 * Math.sqrt(b.n / mxN)} fill="var(--accent-hi)" stroke="#002b36" strokeWidth={2}
            data-tip={`predicted ${(100 * b.mean_pred).toFixed(1)}% → observed ${(100 * b.observed).toFixed(1)}%\nn = ${b.n}`} />
        ))}
        <text x={W / 2} y={H - 3} textAnchor="middle">predicted probability → · observed frequency ↑</text>
      </svg>
      <div className="muted">On the dashed line = calibrated · ECE {fx(cal.ece, 3)} · dot size = sample count</div>
    </>
  );
}

function HBars({ items, vk, lk, unit = "", signed = true }: { items: any[]; vk: string; lk: string; unit?: string; signed?: boolean }) {
  if (!items?.length) return <div className="empty">Needs labelled decisions</div>;
  const W = 420, rh = 24, H = items.length * rh + 8, L = 120, R = 56, mx = Math.max(0.01, ...items.map((i) => Math.abs(i[vk])));
  const z = signed ? L + (W - L - R) / 2 : L, sc = (signed ? (W - L - R) / 2 : W - L - R) / mx;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%">
      {signed && <line x1={z} x2={z} y1={0} y2={H} stroke="#586e75" />}
      {items.map((it, i) => {
        const v = it[vk], w = Math.abs(v) * sc, x0 = v >= 0 ? z : z - w, yy = 4 + i * rh;
        return (
          <g key={i}>
            <text x={L - 6} y={yy + 13} textAnchor="end">{it[lk]}</text>
            <rect x={x0} y={yy + 3} width={Math.max(w, 1)} height={14} fill={signed ? (v >= 0 ? "var(--up)" : "var(--down)") : "var(--amber)"}
              data-tip={`${it[lk]}: ${fx(v, 3)}${unit}${it.n !== undefined ? ` · n=${it.n}` : ""}${it.win_rate !== undefined ? ` · win ${(100 * it.win_rate).toFixed(0)}%` : ""}`} />
            <text x={W - 4} y={yy + 13} textAnchor="end">{signed ? sg(v, 2) : fx(v, 0)}{unit}</text>
          </g>
        );
      })}
    </svg>
  );
}

const Panel = ({ code, title, span2, tight, children }: { code: string; title: string; span2?: boolean; tight?: boolean; children: React.ReactNode }) => (
  <section className={`pnl${span2 ? " span2" : ""}`}><div className="ph"><PhIcon code={code} /><span className="ph-title">{title}</span><span className="ph-r"><ExpandBtn /></span></div><div className={`pb${tight ? " tight" : ""}`}>{children}</div></section>
);

const dist = (d: any, unit = "bp") => (d ? `${sg(d.mean, 1)}${unit} mean · p90 ${sg(d.p90, 1)} · max ${sg(d.max, 1)} (n=${d.n})` : "—");

export function EvalView() {
  const st = useStore((s) => s.ov?.settings);
  const venue = useVenue();
  const [f, setF] = useState({ symbol: "", tf: "", hours: "", qset: "", run: "", model: "" });
  const models = useStore((s) => s.ov?.settings.models) || {};
  const runsData = useRuns(0);
  const [m, setM] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const q = new URLSearchParams();
    if (f.tf) q.set("tf", f.tf);
    if (f.symbol) q.set("symbol", f.symbol);
    if (f.hours) q.set("hours", f.hours);
    if (f.qset) q.set("qset", f.qset);
    if (f.run) q.set("run", f.run);
    if (f.model) q.set("model", f.model);
    try {
      setM(await api("/api/metrics?" + q));
      setErr(null);
    } catch (e: any) {
      setErr(String(e?.message || e));
    }
  }, [f]);
  useEffect(() => { load().catch(() => {}); }, [load]);
  const report = async () => {
    const md = await api<string>("/api/report" + (f.model ? `?model=${f.model}` : ""));
    const url = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = `model-report-${f.model || "all"}-${new Date().toISOString().slice(0, 16)}.md`;
      a.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };
  const toolbar = (
    <div className="toolbar">
      <b><PhIcon code="EVAL" size={18} />Model evaluation</b>
      <select value={f.symbol} onChange={(e) => setF({ ...f, symbol: e.target.value })}><option value="">All markets</option>{st?.symbols.map((s: string) => <option key={s} value={s}>{s}</option>)}</select>
      <select value={f.tf} onChange={(e) => setF({ ...f, tf: e.target.value })}><option value="">All trading timeframes</option>{st && Object.entries<any>(st.tf_profiles).map(([tf, p]) => <option key={tf} value={tf}>Trading every {p.label.toLowerCase()}</option>)}</select>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}><option value="">All models</option>{Object.entries<any>(models).map(([p, m2]) => <option key={p} value={p}>{m2.label}</option>)}</select>
      <select value={f.run} onChange={(e) => setF({ ...f, run: e.target.value })}><option value="">All runs</option>{runsData?.runs.map((r: any) => <option key={r.id} value={String(r.id)}>Run {r.id}{r.current ? " (live)" : ""}</option>)}</select>
      <select value={f.qset} onChange={(e) => setF({ ...f, qset: e.target.value })} data-tip="Question set: v2 adds base-rate anchoring, direction and big_move"><option value="perp-v2">Questions v2</option><option value="perp-v1">Questions v1</option><option value="">All question sets</option></select>
      <select value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })}><option value="">All time</option><option value="24">Last 24 h</option><option value="6">Last 6 h</option><option value="4">Last 4 h</option></select>
      <button className="btn" onClick={() => load()}><RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />Refresh</button>
      <button className="btn primary" onClick={report}><Download size={14} strokeWidth={1.8} aria-hidden="true" />Export report</button>
    </div>
  );
  if (err && !m) return <main className="view on">{toolbar}<div className="empty"><p className="dn">{err}</p><button className="btn sm" type="button" onClick={() => load()}>Retry</button></div></main>;
  if (!m) return <main className="view on">{toolbar}<div className="empty">Computing metrics…</div></main>;
  const mq = m.model_quality, ops = m.ops, edge = m.edge, cons = m.consistency, t = m.trading, ex = t.execution || {};
  const pct = (x: any) => (isNum(x) ? (100 * Number(x)).toFixed(0) + "%" : "—");
  const cells: [string, React.ReactNode, string][] = [
    ["Model requests", ops.requests, `${ops.ok} ok · err ${fx(100 * (ops.error_rate || 0), 1)}%`], ["Labelled", m.labelled, "scored against reality"],
    ["Latency p50", isNum(ops.latency_ms_p50) ? fx(ops.latency_ms_p50, 0) + " ms" : "—", `p90 ${isNum(ops.latency_ms_p90) ? fx(ops.latency_ms_p90, 0) : "—"} ms`],
    ["Brier skill long", sg(mq.long_bracket?.skill_vs_climatology, 3), "> 0 beats base rates"], ["Brier skill short", sg(mq.short_bracket?.skill_vs_climatology, 3), "> 0 beats base rates"],
    ["AUC target first", `${fx(mq.long_bracket?.auc_target_first, 2)} / ${fx(mq.short_bracket?.auc_target_first, 2)}`, "long / short · 0.50 = random"],
    ["ρ(EV, realised R)", sg(edge.spearman_ev_vs_realised_r, 3), `n = ${edge.n || 0} side-decisions`],
    ["Strict signals R", sg(edge.strict_signals_mean_r, 3), `n = ${edge.strict_signals_n || 0} · win ${pct(edge.strict_signals_win_rate)}`],
    ["Explore signals R", sg(edge.exploration_signals_mean_r, 3), `n = ${edge.exploration_signals_n || 0} · win ${pct(edge.exploration_signals_win_rate)}`],
    [`${venue.isLive ? "Live Futures" : "Testnet"} net PnL`, <span key="p" className={ud(t.net_pnl_usdt)}>{sg(t.net_pnl_usdt)}</span>,
      t.realism_trades ? `${t.closed} trades · Binance ${sg(t.venue_pnl_usdt)} − realism ${fx(t.realism_adj_usdt)}` : `${t.closed} trades · from Binance closed-PnL`],
  ];
  const qr = (b: any, k = "brier") => b && b.n ? (
    <tr key={b.name}><td className="amb">{b.name}</td><td className="r">{b.n}</td><td className="r">{fx(b[k], 4)}</td><td className="r">{fx(b[k + "_climatology"], 4)}</td><td className="r">{fx(b[k + "_uniform"], 4)}</td>
      <td className={`r ${ud(b.skill_vs_climatology)}`}>{sg(b.skill_vs_climatology, 3)}</td><td className="r">{fx(b.accuracy_argmax, 3)} / {fx(b.accuracy_majority_baseline, 3)}</td></tr>
  ) : null;
  const mr = mq.mean_reversion, pit = mq.return_distribution?.pit_histogram_quintiles;
  const bq = (b: any) => b && b.n ? (
    <tr key={b.name}><td className="amb">{b.name}</td><td className="r">{b.n}</td><td className="r">{fx(b.brier, 4)}</td><td className="r">{fx(b.brier_climatology, 4)}</td><td className="r">—</td>
      <td className={`r ${ud(b.skill_vs_climatology)}`}>{sg(b.skill_vs_climatology, 3)}</td><td className="r">AUC {fx(b.auc, 3)}</td></tr>
  ) : null;
  const vb = m.vs_base_rates || {}, cw = m.calibration_weights || {};
  return (
    <main className="view on">
      {toolbar}
      <div className="strip">{cells.map(([l, n, s]) => <div className="cell" key={l}><div className="l">{l}</div><div className="n">{n}</div><div className="s">{s}</div></div>)}</div>
      <div className="grid-eval">
        <Panel code="FIND" title="Findings" span2><ul className="obs">{(m.observations || []).map((o: string, i: number) => <li key={i}>{o}</li>)}{!m.observations?.length && <li>No findings yet.</li>}</ul></Panel>
        <Panel code="CAL" title="Calibration · P(long target first)"><Reliability cal={mq.long_bracket?.calibration_target_first} horizon={st?.horizon_minutes} /></Panel>
        <Panel code="CAL" title="Calibration · P(short target first)"><Reliability cal={mq.short_bracket?.calibration_target_first} horizon={st?.horizon_minutes} /></Panel>
        <Panel code="EDGE" title="Realised R by predicted EV"><HBars items={edge.by_predicted_ev} vk="mean_realised_r" lk="ev_bucket" unit="R" /><div className="muted">Predicted EV bucket → mean realised bracket R net of costs, over every labelled bar and both sides.</div></Panel>
        <Panel code="PIT" title="Return distribution · PIT histogram">{pit ? <><HBars items={pit.map((n: number, i: number) => ({ q: `Q${i + 1}`, v: n, n }))} vk="v" lk="q" signed={false} /><div className="muted">Flat = calibrated · U-shape = overconfident · hump = underconfident</div></> : <div className="empty">Needs labelled decisions</div>}</Panel>
        <Panel code="SCOR" title="Per-question scores vs baselines" tight>
          <div className="table-scroll">
            <table className="t"><thead><tr><th>Question</th><th className="r">n</th><th className="r">Score</th><th className="r">Climat.</th><th className="r">Uniform</th><th className="r">Skill</th><th className="r">Acc / majority</th></tr></thead>
              <tbody>{qr(mq.long_bracket)}{qr(mq.short_bracket)}{qr(mq.return_distribution, "rps")}{qr(mq.regime)}
                {bq(mq.direction)}{bq(mq.big_move)}
                {mr && <tr><td className="amb">mean_reversion</td><td className="r">{mr.n}</td><td className="r">{fx(mr.brier, 4)}</td><td className="r">{fx(mr.brier_climatology, 4)}</td><td className="r">—</td><td className={`r ${ud(mr.skill_vs_climatology)}`}>{sg(mr.skill_vs_climatology, 3)}</td><td className="r">AUC {fx(mr.auc, 3)}</td></tr>}</tbody></table>
          </div>
          <div className="muted" style={{ padding: "4px 8px" }}>Multiclass Brier, or RPS for ordered bins. Lower is better. Skill = 1 − score / climatology.</div>
        </Panel>
        <Panel code="BASE" title="Model vs the base rates it was given · calibration weights" tight>
          {Object.keys(vb).length ? (
            <div className="table-scroll">
              <table className="t">
                <thead><tr><th>Question</th><th className="r">n</th><th className="r">Brier model</th><th className="r">Brier base rates</th><th className="r">Skill vs base</th><th className="r">Best w</th><th className="r">w in use</th></tr></thead>
                <tbody>
                  {Object.entries<any>(vb).map(([k, r]) => (
                    <tr key={k}><td className="amb">{k}</td><td className="r">{r.n}</td><td className="r">{fx(r.brier_kairos, 4)}</td><td className="r">{fx(r.brier_base_rates, 4)}</td>
                      <td className={`r ${ud(r.kairos_skill_vs_base)}`}>{sg(r.kairos_skill_vs_base, 3)}</td><td className="r">{fx(r.best_w, 2)}</td>
                      <td className="r">{fx(typeof cw.weights?.[k] === "object" ? cw.weights[k].model : cw.weights?.[k], 2)}{cw.report?.[k]?.fitted ? "" : " prior"}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <div className="empty">Needs labelled v2 decisions (each is scored after its horizon)</div>}
          <div className="muted" style={{ padding: "4px 8px" }}>Decisions use w · model + (1 − w) · base rates. w is fitted on independent (non-overlapping) labelled windows once a question has 30; until then it is 0.5. Long and short brackets share one weight. Skill &gt; 0 = the model adds information beyond the base rates. Weights are fitted per model and per trading timeframe. The VALID screen (F6) has intervals, splits and walk-forward results.</div>
        </Panel>
        <Panel code="PRB" title="Consistency probes" tight><KV rows={[
          ["Repeat probes", cons.repeat_probes], ["Identical answers", fx(cons.repeat_identical_share, 3)], ["Mean max |Δp| on repeat", fx(cons.repeat_max_abs_prob_diff_mean, 4)],
          ["Mirror probes", cons.mirror_probes], ["Mirror abs error", fx(cons.mirror_abs_error_mean, 4), "|P long target (orig) − P short target (mirrored)|; 0 = symmetric"],
          ["Mirror lean flips", fx(cons.mirror_lean_flips_sign_share, 3)], ["Coherence mean", fx(cons.coherence_mean, 3)], ["Both sides EV > 0", cons.both_sides_positive_ev], ["Both targets > 50%", cons.both_targets_above_50pct],
        ]} /></Panel>
        <Panel code="OPS" title="Operations" tight><KV rows={[
          ["Errors", Object.entries<any>(ops.errors || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "none"], ["Contract issues", ops.responses_with_issues],
          ["Latency p99", isNum(ops.latency_ms_p99) ? fx(ops.latency_ms_p99, 0) + " ms" : "—"], ["Input tokens mean / max", `${fx(ops.input_tokens_mean, 0)} / ${ops.input_tokens_max ?? "—"}`],
          ["Retried", ops.retried_requests], ["Policy actions", Object.entries<any>(m.policy?.actions || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "—"],
        ]} /></Panel>
        <Panel code="PNL" title={`${venue.label} trading · Binance closed-PnL, every fill${t.realism_trades ? " · cost realism" : ""}`} tight>{t.closed ? <KV rows={[
          ["Closed trades", t.closed], ["Net PnL (after fees)", <span key="n" className={ud(t.net_pnl_usdt)}>{sg(t.net_pnl_usdt)} USDT</span>], ["Fees", `${fx(t.fees_usdt)} USDT`],
          ...(t.realism_trades ? [
            ["Binance-reported PnL", `${sg(t.venue_pnl_usdt)} USDT`, "Exchange closed-PnL before re-booking"],
            ["Realism charge", `${fx(t.realism_adj_usdt)} USDT`, `${t.realism_trades} trades · slippage vs mainnet book walk + fee schedule + funding`],
            ["Funding", `${sg(t.funding_usdt)} USDT`, "Mainnet funding settlements held through; + = paid"],
          ] as [string, React.ReactNode, string][] : []),
          ["Win rate", fx(t.win_rate, 3)], ["Profit factor", fx(t.profit_factor, 2)], ["Avg realised R", sg(t.avg_r, 3), "PnL ÷ (qty × |entry − live stop|)"], ["Avg predicted EV", sg(t.avg_predicted_ev_r, 3) + "R"],
          ["Max drawdown", `${fx(t.max_drawdown_usdt)} USDT`],
          ["By mode", Object.entries<any>(t.by_mode || {}).map(([k, v]) => `${k} ${v.n} · ${sg(v.pnl)} · win ${(100 * v.win_rate).toFixed(0)}%`).join(" | ") || "—"],
          ["Exit reasons", Object.entries<any>(t.by_reason || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "—"],
        ]} /> : <div className="empty">No closed {venue.name} trades yet</div>}</Panel>
        <Panel code="EXEC" title={`Execution quality · ${venue.name} fills`} tight><KV rows={[
          ["Entry slippage", dist(ex.entry_slip_bp), "Fill vs best venue price at order time; + = worse"],
          ...(ex.venue_entry_slip_bp ? [["Entry slippage (Binance)", dist(ex.venue_entry_slip_bp), "Fill as Binance reported it"]] as [string, React.ReactNode, string][] : []),
          ...(Object.keys(ex.maker_fill_check || {}).length ? [["Maker fills", Object.entries<any>(ex.maker_fill_check).map(([k, v]) => `${k} ${v}`).join(" · "), "through = mainnet traded past our price (real fill likely) · touch = queue-dependent"]] as [string, React.ReactNode, string][] : []),
          ...(Object.keys(ex.tp_fill_check || {}).length ? [["Target fills", Object.entries<any>(ex.tp_fill_check).map(([k, v]) => `${k} ${v}`).join(" · "), "same check for resting take-profits"]] as [string, React.ReactNode, string][] : []),
          ["Stop exit slippage", dist(ex.stop_exit_slip_bp), "Stop fill vs trigger; + = worse"],
          ["Target exit slippage", dist(ex.target_exit_slip_bp), "Target fill vs trigger; + = worse"],
          ["Entry latency", ex.entry_latency_ms ? `${fx(ex.entry_latency_ms.p50, 0)} ms p50 · p90 ${fx(ex.entry_latency_ms.p90, 0)}` : "—", "Order sent → fill confirmed"],
          ["Fill ratio", isNum(ex.fill_ratio_mean) ? `${fx(100 * ex.fill_ratio_mean, 1)}%` : "—", "Filled ÷ requested (IOC takes only liquidity inside the cap)"],
          ["Multi-fill exits", ex.multi_fill_exits ?? "—"], ["Worst trade", isNum(ex.worst_r) ? sg(ex.worst_r, 2) + "R" : "—"],
          ["Entry attempts", Object.entries<any>(t.attempts_by_status || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "—"],
        ]} /></Panel>
        <Panel code="RAW" title="Raw metrics" span2><details><summary>show JSON</summary><pre className="code">{JSON.stringify(m, null, 1)}</pre></details></Panel>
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

export function TradesView() {
  const venue = useVenue();
  const rev = useStore((s) => s.rev.trades);
  const [run, setRun] = useState<number | null>(null);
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
  return (
    <main className="view on">
      <section className="pnl" style={{ marginBottom: 4, overflow: "visible" }}>
        <div className="ph"><PhIcon code="RUNS" />Test run<span className="ph-r">PnL from Binance closed-PnL · signals and skill from market labels</span></div>
        {runs ? <RunPicker runs={runs.runs} overall={runs.overall} sel={run} onSel={setRun} /> : <div className="empty">Loading runs…</div>}
      </section>
      <section className="pnl">
        <div className="ph"><PhIcon code="TRD" /><span className="ph-title">Bot trades · {run ? `Run ${run}` : "all runs"} · {venue.label}</span><span className="ph-r">P&amp;L, fees and exit price summed from verified exchange fills<ExpandBtn /></span></div>
        <div className="pb tight scroll">
          {err ? <div className="empty dn">{err}</div> : !ts ? <div className="empty">Loading…</div> : !ts.length ? <div className="empty">No trades yet. They appear once a model key is set and auto-trade is on.</div> : (
            <div className="table-scroll">
              <table className="t">
                <thead><tr><th>Run</th><th>Opened</th><th>Market</th><th>Side</th><th>Mode</th><th className="r">Qty (req)</th><th className="r">Ref</th><th className="r">Entry</th><th className="r">Slip bp</th><th className="r">TP</th><th className="r">SL</th>
                  <th>Status</th><th>Exit</th><th className="r">Exit px</th><th className="r">Exit slip</th><th className="r">Fills</th><th className="r">PnL</th><th className="r">Fees</th><th className="r">R</th><th className="r">EV R</th><th>Dec</th></tr></thead>
                <tbody>
                  {ts.map((t) => {
                    const r = isNum(t.r_mult) ? t.r_mult : isNum(t.realized_pnl) && t.risk_usd ? t.realized_pnl / t.risk_usd : null;
                    const mode = t.mode || t.notes;
                    const partial = t.requested_qty && t.qty < t.requested_qty * (1 - 1e-9);
                    return (
                      <tr key={t.id}>
                        <td className="amb">{t.run_id ?? "—"}</td><td className="muted">{dt(t.opened_ts)}</td><td className="sym"><Sym symbol={t.symbol} size={14} /></td><td><span className={`tag ${t.side}`}>{t.side}</span></td>
                        <td>{mode === "exploration" ? <span className="tag xp">explore</span> : mode === "strict" ? <span className="tag amb">strict</span> : ""}</td>
                        <td className="r">{t.qty}{partial && <span className="tag part" data-tip={`IOC filled ${t.qty} of ${t.requested_qty}`}> partial</span>}</td>
                        <td className="r muted">{t.ref_price ?? "—"}</td><td className="r">{t.entry_price ?? "—"}</td><td className={`r ${ud(-(t.entry_slip_bp ?? 0))}`}>{isNum(t.entry_slip_bp) ? sg(t.entry_slip_bp, 1) : "—"}</td>
                        <td className="r">{t.tp_price}</td><td className="r">{t.sl_price}</td>
                        <td>{t.status}</td><td>{t.close_reason || ""}</td><td className="r">{isNum(t.exit_price) ? Number(t.exit_price).toPrecision(8) : "—"}</td>
                        <td className={`r ${ud(-(t.exit_slip_bp ?? 0))}`}>{isNum(t.exit_slip_bp) ? sg(t.exit_slip_bp, 1) : "—"}</td><td className="r">{t.exit_fills ?? "—"}</td>
                        <td className={`r ${ud(t.realized_pnl)}`}>{sg(t.realized_pnl)}</td><td className="r">{fx(t.fees, 3)}</td><td className={`r ${ud(r)}`}>{sg(r)}</td><td className="r">{sg(t.ev_r, 3)}</td>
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
  const [busy, setBusy] = useState(false);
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
  const forecasts = n.forecasts || [];
  const byId = new Map<string, any>(forecasts.map((f: any) => [f.id, f]));
  const sentTag = (s: string) => (s === "bullish" ? "long" : s === "bearish" ? "short" : s === "mixed" ? "amb" : "flat");
  const impTag = (imp: string) => (imp === "high" ? "err" : imp === "medium" ? "amb" : "flat");
  return (
    <main className="view on">
      <div className="toolbar">
        <b><PhIcon code="NEWS" size={18} />Market News &amp; Gemini Catalyst Signals</b>
        <span className="grow" />
        <button className="btn" type="button" onClick={() => loadNews().catch(() => {})}><RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />Refresh</button>
        <button className="btn primary" type="button" disabled={busy || !configured} onClick={analyze}
          data-tip={configured ? "Analyze latest headlines with Gemini and inject high/medium catalysts into symbol forecasts" : "Configure GEMINI_API_KEY in Secrets to enable"}>
          <Sparkles size={14} strokeWidth={1.7} aria-hidden="true" />{busy ? "Analyzing…" : "Analyze headlines"}
        </button>
      </div>
      {err && <div className="warnbox" style={{ marginBottom: 8 }}>{err}</div>}
      <div className="grid-eval">
        <section className="pnl span2">
          <div className="ph"><PhIcon code="CAT" /><span className="ph-title">Gemini event catalysts</span><span className="ph-r">{forecasts.length ? `${forecasts.length} analyzed · injected into 4h context` : "awaiting headlines"}<ExpandBtn /></span></div>
          <div className="pb tight">
            {forecasts.length ? (
              <div className="table-scroll">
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
                            <span key={a.symbol} className={`tag ${sentTag(a.direction)}`} style={{ marginRight: 4 }}>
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
              <div className="empty">No analyzed headlines yet — click Analyze headlines or wait for incoming RSS items.</div>
            )}
          </div>
        </section>
        <section className="pnl span2">
          <div className="ph"><PhIcon code="TOP" /><span className="ph-title">Headlines</span><span className="ph-r"><ExpandBtn /></span></div>
          <div className="pb tight">
            <table className="t"><tbody>
              {n.headlines.map((h: any) => {
                const href = safeHref(h.link);
                const fc = byId.get(h.id);
                return (
                  <tr key={h.id}>
                    <td className="muted">{h.published_ts ? dt(h.published_ts) : ""}</td>
                    <td className="amb">{h.source}</td>
                    <td className="wrap">
                      {fc && <span className={`tag ${sentTag(fc.sentiment)}`} style={{ marginRight: 6 }}>{fc.impact} · {fc.sentiment}</span>}
                      {href ? <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: "var(--text)" }}>{h.title}</a> : h.title}{" "}
                      {h.symbols.map((s: string) => <span key={s} className="tag flat"><Sym symbol={s} size={12} /></span>)}
                      {h.market_wide && <> <span className="tag amb">market-wide</span></>}
                    </td>
                  </tr>
                );
              })}
            </tbody></table>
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
    const id = setTimeout(() => { load().catch(() => {}); }, 150);
    return () => clearTimeout(id);
  }, [revEvents, revDiag, load]);

  const lvl = (l: string) => (l === "error" || l === "critical" ? "err" : l === "trade" ? "long" : l === "warn" ? "amb" : "flat");
  const diags: any[] = (diag?.diagnostics || []).filter((d: any) => !cat || d.category === cat);
  const cats = Array.from(new Set<string>((diag?.diagnostics || []).map((d: any) => String(d.category || "")).filter(Boolean)));
  const ps = diag?.private_stream;
  const pers = diag?.persistence;

  return (
    <main className="view on">
      <div className="toolbar">
        <b><PhIcon code="LOG" size={18} />Diagnostics &amp; Event Log</b>
        <span className="seg" role="group" aria-label="Log view">
          <button type="button" className={tab === "all" ? "on" : ""} onClick={() => setTab("all")}>All</button>
          <button type="button" className={tab === "diag" ? "on" : ""} onClick={() => setTab("diag")}>Diagnostics ({diag?.diagnostics?.length ?? 0})</button>
          <button type="button" className={tab === "events" ? "on" : ""} onClick={() => setTab("events")}>Events ({ev.length})</button>
        </span>
        {tab !== "events" && (
          <select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Diagnostic category">
            <option value="">All categories</option>
            {cats.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <button className="btn sm" type="button" onClick={() => load()}>
          <RefreshCw size={13} strokeWidth={1.7} aria-hidden="true" />Refresh
        </button>
      </div>
      {err && <div className="warnbox" style={{ marginBottom: 10 }}>{err}</div>}
      {diag && tab !== "events" && (
        <div className="strip">
          <div className="cell">
            <div className="l">Private user stream</div>
            <div className={`n ${ps?.connected ? "up" : ps ? "dn" : "muted"}`}>{ps ? (ps.connected ? "Connected" : "Disconnected") : "Inactive"}</div>
            <div className="s">{ps ? `reconnects ${ps.reconnect_attempts ?? 0} · renewals ${ps.listen_key_renewals ?? 0}` : "No exchange keys"}</div>
          </div>
          <div className="cell">
            <div className="l">Persistence</div>
            <div className={`n ${pers?.last_error ? "dn" : "up"}`}>{pers?.last_error ? "Error" : "Healthy"}</div>
            <div className="s">saves {pers?.saves_ok ?? 0} · fails {pers?.saves_failed ?? 0} · recoveries {pers?.corrupt_recoveries ?? 0}</div>
          </div>
          <div className="cell">
            <div className="l">Reconciliation &amp; halt</div>
            <div className={`n ${diag.reconciliation_pending || diag.halted_reason ? "dn" : "up"}`}>
              {diag.reconciliation_pending ? "Pending" : diag.halted_reason ? "Halted" : "Verified"}
            </div>
            <div className="s">{diag.halted_reason || diag.sync_error || "Exchange state aligned"}</div>
          </div>
        </div>
      )}
      <div className="grid-eval">
        {tab !== "events" && (
          <section className="pnl span2">
            <div className="ph"><PhIcon code="DIAG" /><span className="ph-title">Structured diagnostics</span><span className="ph-r">{diags.length} entries<ExpandBtn /></span></div>
            <div className="pb tight">
              {diags.length ? (
                <div className="table-scroll">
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
              ) : <div className="empty">No diagnostic entries recorded</div>}
            </div>
          </section>
        )}
        {tab !== "diag" && (
          <section className="pnl span2">
            <div className="ph"><PhIcon code="LOG" /><span className="ph-title">System events</span><span className="ph-r">live<ExpandBtn /></span></div>
            <div className="pb tight">
              {ev.length ? (
                <div className="table-scroll">
                  <table className="t">
                    <thead><tr><th>Time</th><th>Level</th><th>Kind</th><th>Market</th><th>Message</th></tr></thead>
                    <tbody>{ev.map((e) => <tr key={e.id}><td className="muted">{dt(e.ts)}</td><td><span className={`tag ${lvl(e.level)}`}>{String(e.level)}</span></td><td>{e.kind}</td><td className="sym">{e.symbol ? <Sym symbol={e.symbol} size={14} /> : ""}</td><td className="wrap">{e.message ?? e.msg}</td></tr>)}</tbody>
                  </table>
                </div>
              ) : <div className="empty">No system events recorded yet</div>}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
