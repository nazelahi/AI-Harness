"use client";
// VALID: is there an edge, where does it live, does it survive costs, and is it still there?
// Every model-quality number here uses independent windows only (see /api/validation).
import { useCallback, useEffect, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { setState, useStore } from "@/lib/store";
import { useRuns } from "./Views";
import { ExpandBtn, PhIcon } from "./ui";
import { fx, isNum, sg, ud } from "@/lib/format";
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
  const [stratData, setStratData] = useState<any>(null);
  const [portRisk, setPortRisk] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const reqId = ++reqSeqRef.current;
    const q = new URLSearchParams();
    Object.entries(f).forEach(([k, val]) => val && q.set(k, val));
    try {
      const [valData, siData, stratRes, portRes] = await Promise.all([
        api("/api/validation?" + q),
        api("/api/system-intelligence").catch(() => null),
        api("/api/strategies").catch(() => null),
        api("/api/portfolio-risk").catch(() => null),
      ]);
      if (reqId !== reqSeqRef.current) return;
      setV(valData);
      if (siData) setSi(siData);
      if (stratRes) setStratData(stratRes);
      if (portRes) setPortRisk(portRes);
      setErr(null);
    } catch (e: any) {
      if (reqId !== reqSeqRef.current) return;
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

  const handleEvaluateStrategies = async () => {
    setActionBusy(true);
    try {
      await post("/api/strategies/evaluate", {});
      await load();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const handleModeToggle = async (mode: "auto" | "pinned", pinnedId?: string) => {
    setActionBusy(true);
    try {
      await post("/api/strategies/mode", { mode, pinned_strategy_id: pinnedId });
      await load();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const handlePromoteStrategy = async (id: string, target: string) => {
    setActionBusy(true);
    try {
      await post(`/api/strategies/${encodeURIComponent(id)}/promote`, {
        target,
        ...(target === "PAPER_VALIDATED" ? { paper_validated: true } : {}),
        ...(target === "TESTNET_VALIDATED" ? { testnet_validated: true } : {}),
        ...(target === "APPROVED" ? { operator_approved: true } : {}),
        notes: "Dashboard operator action",
      });
      await load();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setActionBusy(false);
    }
  };

  const hasFilters = Boolean(f.model || f.run || f.tf);
  const toolbar = (
    <div className="toolbar">
      <b><PhIcon code="VALID" size={18} />Validation, independent windows</b>
      <select value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })}>
        <option value="">All models</option>
        {Object.entries<any>(models).map(([p, m]) => <option key={p} value={p}>{m.label}</option>)}
      </select>
      <select value={f.tf} onChange={(e) => setF({ ...f, tf: e.target.value })}>
        <option value="">All trading timeframes</option>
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
  const strategiesList = stratData?.strategies || si?.health?.strategies || [];
  const currentMode = stratData?.mode || si?.health?.adaptive_mode || "auto";
  const pinnedId = stratData?.pinned_strategy_id || si?.health?.pinned_strategy_id || "";
  const pr = portRisk || si?.portfolio_risk || v.portfolio_risk;
  const corrMat = pr?.correlation_matrix;

  return (
    <main className="view on">
      {toolbar}
      {err && <div className="warnbox" style={{ marginBottom: 8 }}>{err}</div>}
      <ValidHeroStrip v={v} />
      <div className="grid-eval">
        {/* Adaptive Strategy Lifecycle & Health Panel */}
        <Panel
          code="STRAT"
          title="Adaptive Strategy Validation & Lifecycle Health"
          span2
          right={
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span className="seg">
                <button
                  type="button"
                  className={currentMode === "auto" ? "on" : ""}
                  disabled={actionBusy}
                  onClick={() => handleModeToggle("auto")}
                >
                  Auto
                </button>
                <button
                  type="button"
                  className={currentMode === "pinned" ? "on" : ""}
                  disabled={actionBusy || (!pinnedId && strategiesList.length === 0)}
                  onClick={() => {
                    const fallbackId =
                      pinnedId ||
                      strategiesList.find((r: any) => r.lifecycle_state !== "SUSPENDED" && r.lifecycle_state !== "RETIRED")?.strategy_id ||
                      strategiesList[0]?.strategy_id;
                    if (!fallbackId) return;
                    return handleModeToggle("pinned", fallbackId);
                  }}
                >
                  Pinned
                </button>
              </span>
              <button className="btn sm" type="button" disabled={actionBusy} onClick={handleEvaluateStrategies}>
                Evaluate All
              </button>
            </div>
          }
          tight
        >
          <div className="table-scroll">
            <table className="t">
              <thead>
                <tr>
                  <th>Strategy</th>
                  <th>Lifecycle State</th>
                  <th className="r">Trades</th>
                  <th className="r">Win Rate</th>
                  <th className="r">Expectancy R</th>
                  <th className="r">Sharpe</th>
                  <th className="r">Net PnL</th>
                  <th className="r">Max DD</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {strategiesList.map((rec: any) => {
                  const perf = rec.performance_summary || {};
                  const state = rec.lifecycle_state || "EXPERIMENTAL";
                  const isPinned = currentMode === "pinned" && pinnedId === rec.strategy_id;
                  const stateTone = state === "ACTIVE" ? "up" : state === "APPROVED" ? "amb" : state === "DEGRADED" ? "warn" : state === "SUSPENDED" ? "dn" : "flat";
                  return (
                    <tr key={rec.strategy_id}>
                      <td>
                        <b>{rec.name}</b> {isPinned && <span className="tag amb">pinned</span>}
                        <div className="muted" style={{ fontSize: 11 }}>{rec.strategy_id}</div>
                      </td>
                      <td>
                        <span className={`tag ${stateTone}`}>{state}</span>
                        {rec.suspended_reason && <div className="muted" style={{ fontSize: 10, maxWidth: 220 }} title={rec.suspended_reason}>{rec.suspended_reason}</div>}
                      </td>
                      <td className="r">{perf.total_trades || 0}</td>
                      <td className="r">{isNum(perf.win_rate) ? `${Math.round(Number(perf.win_rate) * 100)}%` : "—"}</td>
                      <td className={`r ${ud(perf.expectancy_r)}`}>{isNum(perf.expectancy_r) ? `${sg(perf.expectancy_r, 2)}R` : "—"}</td>
                      <td className="r">{fx(perf.sharpe, 2)}</td>
                      <td className={`r ${ud(perf.net_pnl_usdt)}`}>{isNum(perf.net_pnl_usdt) ? `${sg(perf.net_pnl_usdt, 2)}` : "—"}</td>
                      <td className="r dn">{isNum(perf.max_drawdown_pct) ? `−${fx(perf.max_drawdown_pct, 1)}%` : "—"}</td>
                      <td>
                        <div style={{ display: "flex", gap: 5, alignItems: "center" }}>
                          {currentMode !== "pinned" || pinnedId !== rec.strategy_id ? (
                            <button
                              className="btn sm"
                              type="button"
                              disabled={actionBusy || state === "SUSPENDED" || state === "RETIRED"}
                              onClick={() => handleModeToggle("pinned", rec.strategy_id)}
                            >
                              Pin
                            </button>
                          ) : null}
                          {state === "EXPERIMENTAL" ? (
                            <button
                              className="btn sm"
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handlePromoteStrategy(rec.strategy_id, "PAPER_VALIDATED")}
                            >
                              Paper Validated
                            </button>
                          ) : state === "PAPER_VALIDATED" ? (
                            <button
                              className="btn sm"
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handlePromoteStrategy(rec.strategy_id, "TESTNET_VALIDATED")}
                            >
                              Testnet Validated
                            </button>
                          ) : state === "SUSPENDED" || state === "TESTNET_VALIDATED" ? (
                            <button
                              className="btn sm primary"
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handlePromoteStrategy(rec.strategy_id, "APPROVED")}
                            >
                              Approve
                            </button>
                          ) : state === "DEGRADED" ? (
                            <>
                              <button
                                className="btn sm"
                                type="button"
                                disabled={actionBusy}
                                onClick={() => handlePromoteStrategy(rec.strategy_id, "ACTIVE")}
                              >
                                Reactivate
                              </button>
                              <button
                                className="btn sm danger"
                                type="button"
                                disabled={actionBusy}
                                onClick={() => handlePromoteStrategy(rec.strategy_id, "SUSPENDED")}
                              >
                                Suspend
                              </button>
                            </>
                          ) : state === "APPROVED" ? (
                            <button
                              className="btn sm"
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handlePromoteStrategy(rec.strategy_id, "ACTIVE")}
                            >
                              Activate
                            </button>
                          ) : state === "ACTIVE" ? (
                            <button
                              className="btn sm danger"
                              type="button"
                              disabled={actionBusy}
                              onClick={() => handlePromoteStrategy(rec.strategy_id, "SUSPENDED")}
                            >
                              Suspend
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Panel>

        {/* Portfolio Risk & Correlation Matrix Panel */}
        <Panel code="CORR" title="Portfolio Risk &amp; Empirical Correlation Matrix" span2>
          {pr ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
                <div className="eval-hcard" style={{ padding: 10 }}>
                  <div className="ev-ht"><span>Diversified Stop Risk</span></div>
                  <div className="ev-hbig" style={{ fontSize: 20 }}>
                    <span>${fx(pr.diversified_risk_usd, 2)}</span>
                    <span className="ev-hunit">{fx(pr.diversified_risk_pct, 2)}%</span>
                  </div>
                  <div className="ev-hfoot"><span>Undiversified: ${fx(pr.undiversified_risk_usd, 2)}</span></div>
                </div>
                <div className="eval-hcard" style={{ padding: 10 }}>
                  <div className="ev-ht"><span>95% VaR / ES</span></div>
                  <div className="ev-hbig" style={{ fontSize: 20 }}>
                    <span>${fx(pr.var_95_usd, 2)}</span>
                    <span className="ev-hunit">ES ${fx(pr.expected_shortfall_95_usd, 2)}</span>
                  </div>
                  <div className="ev-hfoot"><span>Diversification ratio: {fx(pr.diversification_ratio, 2)}×</span></div>
                </div>
                <div className="eval-hcard" style={{ padding: 10 }}>
                  <div className="ev-ht"><span>Net BTC Beta &amp; HHI</span></div>
                  <div className="ev-hbig" style={{ fontSize: 20 }}>
                    <span className={ud(pr.net_btc_beta_usd)}>${sg(pr.net_btc_beta_usd, 0)}</span>
                    <span className="ev-hunit">HHI {fx(pr.concentration_hhi, 2)}</span>
                  </div>
                  <div className="ev-hfoot"><span>{pr.positions_count} open position{pr.positions_count !== 1 ? "s" : ""}</span></div>
                </div>
              </div>

              {corrMat && Array.isArray(corrMat.symbols) && corrMat.symbols.length > 0 && (
                <div className="table-scroll">
                  <table className="t" style={{ fontSize: 11.5 }}>
                    <thead>
                      <tr>
                        <th>Symbol</th>
                        <th className="r">Beta</th>
                        <th className="r">Horizon Vol</th>
                        {corrMat.symbols.map((s: string) => (
                          <th key={s} className="r">{s.replace("USDT", "")}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {corrMat.symbols.map((sym: string, i: number) => {
                        const beta = corrMat.btc_beta?.[sym] ?? 1;
                        const hVol = corrMat.horizon_vol_pct?.[sym] ?? 1.5;
                        return (
                          <tr key={sym}>
                            <td><b>{sym.replace("USDT", "")}</b></td>
                            <td className={`r ${ud(beta - 1)}`}>{fx(beta, 2)}</td>
                            <td className="r muted">{fx(hVol, 1)}%</td>
                            {corrMat.matrix[i].map((val: number, j: number) => {
                              const isSelf = i === j;
                              const tone = isSelf ? "muted" : val > 0.75 ? "dn" : val < 0.2 ? "up" : "";
                              return (
                                <td key={j} className={`r ${tone}`} style={{ background: !isSelf ? `color-mix(in srgb, var(--accent-hi) ${Math.round(Math.max(0, val) * 18)}%, transparent)` : undefined }}>
                                  {isSelf ? "1.00" : fx(val, 2)}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <div className="muted" style={{ padding: "4px 8px", fontSize: 11 }}>
                    Lookback: {corrMat.lookback_bars} bars ({corrMat.sample_bars} aligned samples) · Timeframe: {corrMat.timeframe}m · {corrMat.sufficient_history ? "Empirical Pearson covariance matrix" : "Fallback prior applied (< 15 bars)"}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="empty">Loading portfolio risk analytics…</div>
          )}
        </Panel>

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
