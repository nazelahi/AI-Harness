"use client";
// VALID: is there an edge, where does it live, does it survive costs, and is it still there?
// Every model-quality number here uses independent windows only (see /api/validation).
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { setState, useStore } from "@/lib/store";
import { useRuns } from "./Views";
import { ExpandBtn, PhIcon } from "./ui";
import { RefreshCw, Workflow } from "lucide-react";
import {
  DriftVisual,
  EdgeCostVisual,
  HourEdgeChart,
  SymbolForestPanel,
  ValidCalVisual,
  ValidExecVisual,
  ValidHeroStrip,
  VisualGroupTable,
  WalkForwardVisual,
} from "./ValidVisuals";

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

export function ValidationView() {
  const st = useStore((s) => s.ov?.settings);
  const rev = useStore((s) => s.rev.eval);
  const models = st?.models || {};
  const runs = useRuns(rev);
  const [f, setF] = useState({ model: "", run: "", tf: "" });
  const [v, setV] = useState<any>(null);
  const [si, setSi] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    Object.entries(f).forEach(([k, val]) => val && q.set(k, val));
    try {
      const [valData, siData] = await Promise.all([
        api("/api/validation?" + q),
        api("/api/system-intelligence").catch(() => null),
      ]);
      setV(valData);
      if (siData) setSi(siData);
      setErr(null);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [f]);

  useEffect(() => {
    const id = setTimeout(() => { load(); }, 150);
    return () => clearTimeout(id);
  }, [load, rev]);

  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) load(); }, 15_000);
    return () => clearInterval(id);
  }, [load]);

  const hasFilters = Boolean(f.model || f.run || f.tf);
  const toolbar = (
    <div className="toolbar">
      <b><PhIcon code="VALID" size={18} />Validation, independent windows</b>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}>
        <option value="">Active model</option>
        {Object.entries<any>(models).map(([p, m]) => <option key={p} value={p}>{m.label}</option>)}
      </select>
      <select value={f.tf} onChange={(e) => setF({ ...f, tf: e.target.value })}>
        <option value="">Active trading timeframe</option>
        {st && Object.entries<any>(st.tf_profiles).map(([tf, p]) => <option key={tf} value={tf}>Trading every {p.label.toLowerCase()}</option>)}
      </select>
      <select value={f.run} onChange={(e) => setF({ ...f, run: e.target.value })} aria-label="Filter by run">
        <option value="">All runs</option>
        {(runs?.runs || []).map((r: any) => <option key={r.id} value={String(r.id)}>Run #{r.id} · {r.name}</option>)}
      </select>
      {hasFilters && <button className="btn" type="button" onClick={() => setF({ model: "", run: "", tf: "" })}>Reset</button>}
      <button className="btn" type="button" onClick={() => load()}><RefreshCw size={14} strokeWidth={1.7} aria-hidden="true" />Refresh</button>
      <button className="btn primary" type="button" onClick={() => setState({ modal: { kind: "strategy" } })}><Workflow size={14} strokeWidth={1.7} aria-hidden="true" />Strategy</button>
    </div>
  );

  if (err && !v) return <main className="view on">{toolbar}<div className="empty"><p className="dn">{err}</p><button className="btn sm" type="button" onClick={() => load()}>Retry</button></div></main>;
  if (!v) return <main className="view on">{toolbar}<div className="empty">Computing validation…</div></main>;

  const wf = v.walk_forward || {}, ec = v.edge_vs_cost || {}, dr = v.drift || {}, ex = v.execution || {}, cal = v.calibration || {};

  return (
    <main className="view on">
      {toolbar}
      {err && <div className="warnbox" style={{ marginBottom: 8 }}>{err}</div>}
      <ValidHeroStrip v={v} />
      <div className="grid-eval">
        <Panel code="SYM" title="Skill against base rates · per symbol (90% bootstrap interval)" span2 tight>
          <SymbolForestPanel v={v} />
          <div className="muted" style={{ padding: "6px 12px" }}>
            Skill = 1 − Brier(model) / Brier(base rates) on non-overlapping windows. Strict trades are enabled only when the entire 90% interval sits above 0.
          </div>
        </Panel>

        <Panel code="HOUR" title="Model side realised R by hour (UTC) · trading sessions">
          <HourEdgeChart rows={v.by_hour_utc} />
        </Panel>

        <Panel code="SESS" title="By trading session" tight>
          <VisualGroupTable rows={v.by_session} label="Session" />
        </Panel>

        <Panel code="RGM" title="By regime (GARCH volatility × trend)" tight>
          <VisualGroupTable rows={v.by_regime} label="Regime" />
        </Panel>

        <Panel code="EVT" title="By market event on the decision bar" tight>
          <VisualGroupTable rows={v.by_event} label="Event" />
        </Panel>

        <Panel code="WF" title="Walk-forward · weights fitted before each fold, scored out-of-sample" span2>
          <WalkForwardVisual wf={wf} />
        </Panel>

        <Panel code="COST" title="Edge vs execution cost">
          <EdgeCostVisual ec={ec} liveCost={v.live_cost_model} />
        </Panel>

        <Panel code="DRFT" title="Drift · rolling skill &amp; Page-Hinkley monitor">
          <DriftVisual dr={dr} />
        </Panel>

        <Panel code="EXEC" title="Execution quality &amp; post-entry markouts">
          <ValidExecVisual ex={ex} />
        </Panel>

        <Panel code="CAL" title="Calibration weights in use (independent windows)">
          <ValidCalVisual cal={cal} />
        </Panel>

        {si && (
          <Panel code="SYS" title="Signal, Execution, Statistical &amp; Strategy Health Intelligence" span2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, padding: 8, fontSize: 12 }}>
              <div>
                <div className="muted" style={{ marginBottom: 4 }}><b>Signal Integrity</b></div>
                <div>VALID: {si.signal?.recent_counts?.VALID ?? 0} · CAUTION: {si.signal?.recent_counts?.CAUTION ?? 0}</div>
                <div>RESTRICTED: {si.signal?.recent_counts?.RESTRICTED ?? 0} · INVALID: {si.signal?.recent_counts?.INVALID ?? 0}</div>
                <div className="muted">Live exploration: {si.signal?.exploration_live_authorized ? "authorized" : "paper only"}</div>
              </div>
              <div>
                <div className="muted" style={{ marginBottom: 4 }}><b>Execution Intelligence</b></div>
                <div>Entry: {si.execution?.entry_mode} · TP: {si.execution?.target_exit_mode} ({si.execution?.market_type})</div>
                <div>Cost (bp): TP {si.execution?.costs?.target_bp ?? "—"} · SL {si.execution?.costs?.stop_bp ?? "—"} · Fund {si.execution?.costs?.funding_bp ?? 0}</div>
                <div className="muted">Fallbacks: {si.execution?.fallback_trades ?? 0} · Risk breaches: {si.execution?.risk_breach_trades ?? 0}</div>
              </div>
              <div>
                <div className="muted" style={{ marginBottom: 4 }}><b>Statistical OOS Isolation</b></div>
                <div>Split: T={si.validation?.splitCounts?.training ?? 0} / V={si.validation?.splitCounts?.validation ?? 0} / OOS={si.validation?.splitCounts?.oos ?? 0}</div>
                <div>Overlap: {si.validation?.overlapDetected ? "DETECTED" : "none"} · Edge: {si.validation?.edgeStatus?.status ?? "—"}</div>
                <div className="muted">Portfolio OOS: {si.validation?.portfolio?.status ?? "INSUFFICIENT_EVIDENCE"}</div>
              </div>
              <div>
                <div className="muted" style={{ marginBottom: 4 }}><b>System &amp; Strategy Health</b></div>
                <div>Trading halt: {si.health?.halted_reason ? si.health.halted_reason : "none"}</div>
                <div>Reconciling: {si.health?.reconciliation_pending ? "yes" : "no"}</div>
                <div className="muted">Strategies: {si.health?.strategies?.length ?? 0} · Risk incidents: {si.health?.recent_incidents?.length ?? 0}</div>
              </div>
            </div>
          </Panel>
        )}
      </div>
    </main>
  );
}
