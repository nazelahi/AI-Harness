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
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams();
    Object.entries(f).forEach(([k, val]) => val && q.set(k, val));
    try {
      setV(await api("/api/validation?" + q));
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
      </div>
    </main>
  );
}
