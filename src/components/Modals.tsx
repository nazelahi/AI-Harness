"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api, post } from "@/lib/api";
import { loadMarket, loadMonitor, loadOverview, loadPerf, selectTf } from "@/lib/data";
import { setState, useStore, useVenue } from "@/lib/store";
import { age, dt, fx, hrs, sg, short, ud, usd } from "@/lib/format";
import { buildInspectorFromDecision } from "@/lib/neuralCore";
import { PhIcon, Sym } from "./ui";
import { X } from "lucide-react";

const StrategyModal = lazy(() => import("./StrategyModal").then((m) => ({ default: m.StrategyModal })));
const ConfigModal = lazy(() => import("./ConfigModal").then((m) => ({ default: m.ConfigModal })));
const KeysModal = lazy(() => import("./KeysModal").then((m) => ({ default: m.KeysModal })));
const InfoModal = lazy(() => import("./InfoModal").then((m) => ({ default: m.InfoModal })));

function Dialog({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    const onClose = () => setState({ modal: null });
    d.addEventListener("close", onClose);
    return () => d.removeEventListener("close", onClose);
  }, []);
  return (
    <dialog ref={ref} className={className} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <form method="dialog"><button className="iconbtn close" aria-label="Close"><X size={16} strokeWidth={1.7} /></button></form>
      {children}
    </dialog>
  );
}

const J = ({ x }: { x: unknown }) => <pre className="code">{JSON.stringify(x, null, 1) ?? "—"}</pre>;

export function Modals() {
  const modal = useStore((s) => s.modal);
  useEffect(() => {
    if (modal?.kind !== "keys") cancelRestartWait();
    return () => {
      cancelRestartWait();
    };
  }, [modal?.kind]);
  if (!modal) return null;
  return (
    <Suspense fallback={null}>
      {modal.kind === "decision" && <DecisionModal d={modal.data} />}
      {modal.kind === "state" && <StateModal data={modal.data} />}
      {modal.kind === "keys" && <KeysModal Dialog={Dialog} PhIcon={PhIcon} refreshAllViews={refreshAllViews} waitForRestart={waitForRestart} />}
      {modal.kind === "help" && <HelpModal />}
      {modal.kind === "info" && <InfoModal Dialog={Dialog} PhIcon={PhIcon} />}
      {modal.kind === "tf" && <TfModal tf={modal.data} />}
      {modal.kind === "universe" && <UniverseModal />}
      {modal.kind === "strategy" && <StrategyModal Dialog={Dialog} PhIcon={PhIcon} />}
      {modal.kind === "config" && <ConfigModal Dialog={Dialog} PhIcon={PhIcon} refreshAllViews={refreshAllViews} />}
      {modal.kind === "confirm" && <ConfirmModal d={modal.data} />}
      {modal.kind === "prompt" && <PromptModal d={modal.data} />}
      {modal.kind === "notice" && <NoticeModal d={modal.data} />}
    </Suspense>
  );
}

function ConfirmModal({ d }: { d: { title: string; message: string; confirmLabel?: string; danger?: boolean; requirePhrase?: string; onConfirm: () => void | Promise<void> } }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const phraseMatch = !d.requirePhrase || typed.trim().toUpperCase() === d.requirePhrase.toUpperCase();
  const go = async () => {
    if (!phraseMatch) return;
    setBusy(true);
    setErr(null);
    try {
      await d.onConfirm();
      setState((s) => (s.modal?.kind === "confirm" && s.modal.data === d ? { modal: null } : {}));
    } catch (e: any) {
      setErr(String(e?.message || e));
      setBusy(false);
    }
  };
  return (
    <Dialog className="keys">
      <div className="ph"><PhIcon code="CONF" /><span className="ph-title">{d.title}</span></div>
      <div style={{ margin: "10px 18px" }}>
        <p style={{ whiteSpace: "pre-line", margin: "0 0 8px" }}>{d.message}</p>
        {d.requirePhrase && (
          <label className="fld" style={{ marginBottom: 10 }}>
            Type <code>{d.requirePhrase}</code> to confirm
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              placeholder={d.requirePhrase}
              onChange={(e) => setTyped(e.target.value)}
              autoFocus
            />
          </label>
        )}
        {err && <div className="keymsg bad">{err}</div>}
        <div className="keyactions">
          <button className={`btn ${d.danger ? "danger" : "primary"}`} type="button" disabled={busy || !phraseMatch} onClick={go}>
            {busy ? "Working…" : (d.confirmLabel || "Confirm")}
          </button>
          <button className="btn ghost" type="button" disabled={busy} onClick={() => setState({ modal: null })}>Cancel</button>
        </div>
      </div>
    </Dialog>
  );
}

function PromptModal({ d }: { d: { title: string; message: string; initialValue?: string; placeholder?: string; min?: number; max?: number; onSubmit: (value: string) => void | Promise<void> } }) {
  const [val, setVal] = useState(d.initialValue ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await d.onSubmit(val);
      setState((s) => (s.modal?.kind === "prompt" ? { modal: null } : {}));
    } catch (e2: any) {
      setErr(String(e2?.message || e2));
      setBusy(false);
    }
  };
  return (
    <Dialog className="keys">
      <div className="ph"><PhIcon code="SET" /><span className="ph-title">{d.title}</span></div>
      <form onSubmit={submit} style={{ margin: "10px 18px" }}>
        <p style={{ whiteSpace: "pre-line", margin: "0 0 10px" }}>{d.message}</p>
        <div className="prompt-row" style={{ margin: "0 0 8px" }}>
          <input
            type="number"
            min={d.min}
            max={d.max}
            value={val}
            placeholder={d.placeholder}
            autoFocus
            onChange={(e) => setVal(e.target.value)}
          />
        </div>
        {err && <div className="keymsg bad">{err}</div>}
        <div className="keyactions">
          <button className="btn primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Apply"}</button>
          <button className="btn ghost" type="button" disabled={busy} onClick={() => setState({ modal: null })}>Cancel</button>
        </div>
      </form>
    </Dialog>
  );
}

function NoticeModal({ d }: { d: { title: string; message: string; tone?: "ok" | "bad" | "warn" } }) {
  return (
    <Dialog className="keys">
      <div className="ph"><PhIcon code="INFO" /><span className="ph-title">{d.title}</span></div>
      <div style={{ margin: "10px 18px" }}>
        <p className={d.tone === "bad" ? "dn" : undefined} style={{ whiteSpace: "pre-line", margin: "0 0 10px" }}>{d.message}</p>
        <div className="keyactions">
          <button className="btn primary" type="button" onClick={() => setState({ modal: null })}>OK</button>
        </div>
      </div>
    </Dialog>
  );
}

function DecisionModal({ d }: { d: any }) {
  const v = buildInspectorFromDecision(d);
  return (
    <Dialog>
      <div className="ph"><PhIcon code="DEC" /><span className="ph-title">Signal Detail Inspector · #{v.decisionId} · {v.symbol} · {dt(v.ts)}</span></div>
      <div className="nc-insp-grid">
        <div className="nc-insp-col">
          <h4>Decision &amp; Provider</h4>
          <dl className="nc-insp-dl">
            <div><dt>Action</dt><dd className={`mono ${v.action === "long" ? "up" : v.action === "short" ? "dn" : "muted"}`}>{v.action.toUpperCase()}</dd></div>
            <div><dt>Provider</dt><dd className="mono">{v.provider}{v.model ? ` (${v.model})` : ""}</dd></div>
            <div><dt>Fallback</dt><dd className="mono">{v.fallbackOccurred ? `Yes: ${v.fallbackReason || "fallback"}` : "No"}</dd></div>
            <div><dt>Latency</dt><dd className="mono">{v.latencyMs != null ? `${Math.round(v.latencyMs)} ms` : "—"}</dd></div>
            <div><dt>{v.consensusPerformed ? "Consensus" : "AI mode"}</dt><dd className="mono">{v.consensusPerformed ? "Executed" : "Single provider"}</dd></div>
            {d.decision_json?.strategy_post_ai_evaluation && (
              <div>
                <dt>Post-AI check</dt>
                <dd
                  className={`mono ${
                    d.decision_json.strategy_post_ai_evaluation.selection_status === "SELECTED" ? "up" : "dn"
                  }`}
                >
                  {d.decision_json.strategy_post_ai_evaluation.selection_status}
                  {d.decision_json.strategy_post_ai_evaluation.proposed_direction
                    ? ` · ${String(d.decision_json.strategy_post_ai_evaluation.proposed_direction).toUpperCase()}`
                    : ""}
                </dd>
              </div>
            )}
          </dl>
        </div>
        <div className="nc-insp-col">
          <h4>Forecast Integrity</h4>
          <dl className="nc-insp-dl">
            <div><dt>State</dt><dd className={`mono ${v.integrityState === "VALID" ? "nc-txt-teal" : v.integrityState === "CAUTION" ? "nc-txt-warn" : v.integrityState ? "dn" : "muted"}`}>{v.integrityState || "Not recorded"}</dd></div>
            <div><dt>Coherence</dt><dd className="mono">{v.coherence != null ? fx(v.coherence, 3) : "—"}</dd></div>
            <div><dt>Flags</dt><dd className="mono">{v.coherenceFlags.length ? v.coherenceFlags.join(", ") : "None"}</dd></div>
            <div><dt>Warnings</dt><dd className="mono">{v.integrityWarnings.length ? v.integrityWarnings.join("; ") : "None"}</dd></div>
            <div><dt>Rejections</dt><dd className="mono dn">{v.integrityReasons.length ? v.integrityReasons.join("; ") : "None"}</dd></div>
          </dl>
        </div>
        <div className="nc-insp-col">
          <h4>Quant EV &amp; Costs</h4>
          <dl className="nc-insp-dl">
            <div><dt>EV Long</dt><dd className={`mono ${ud(v.evLongR)}`}>{sg(v.evLongR, 3)}R</dd></div>
            <div><dt>EV Short</dt><dd className={`mono ${ud(v.evShortR)}`}>{sg(v.evShortR, 3)}R</dd></div>
            <div><dt>Req. Edge</dt><dd className="mono">{v.requiredEdgeR != null ? `${fx(v.requiredEdgeR, 2)}R` : "—"}</dd></div>
            <div><dt>Costs (T/S/Tm)</dt><dd className="mono">{v.targetCostBp != null ? `${fx(v.targetCostBp, 1)} / ${fx(v.stopCostBp, 1)} / ${fx(v.timeCostBp, 1)} bp` : "—"}</dd></div>
            <div><dt>Spread</dt><dd className="mono">{v.spreadBp != null ? `${fx(v.spreadBp, 2)} bp` : "—"}</dd></div>
          </dl>
        </div>
        <div className="nc-insp-col">
          <h4>Features &amp; Outcome</h4>
          <dl className="nc-insp-dl">
            <div><dt>Regime</dt><dd className="mono">{v.regime || "—"}</dd></div>
            <div><dt>Events</dt><dd className="mono">{v.events.length ? v.events.join(", ") : "None"}</dd></div>
            <div><dt>Flow Score</dt><dd className="mono">{v.flowScore != null ? sg(v.flowScore, 2) : "—"}</dd></div>
            <div><dt>P(up) cal/raw</dt><dd className="mono">{v.pUp != null ? `${(v.pUp * 100).toFixed(1)}%` : "—"} / {v.pUpRaw != null ? `${(v.pUpRaw * 100).toFixed(1)}%` : "—"}</dd></div>
            <div><dt>Setup Quality</dt><dd className="mono">{v.setupQuality != null ? `${fx(v.setupQuality, 2)} / 4` : "—"}</dd></div>
          </dl>
        </div>
      </div>
      {(v.reason || v.errorMsg) && (
        <p className={v.errorMsg ? "dn" : "muted"} style={{ marginTop: 4 }}>
          {v.errorMsg ? `Error: ${v.errorMsg}` : `Reason / gates: ${v.reason}`}
        </p>
      )}
      {d.issues_json?.length > 0 && <p className="dn">Contract issues: {d.issues_json.join("; ")}</p>}
      <details style={{ margin: "8px 18px 0" }}>
        <summary className="muted" style={{ fontSize: 12 }}>Raw persisted payloads (state, answers, policy, label, probes)</summary>
        <p style={{ margin: "8px 0" }}>question set {d.qset_version} · {fx(d.latency_ms, 0)} ms · {d.request_bytes ?? "—"} bytes · attempts {d.attempts ?? "—"} · request_id {d.request_id || "—"}</p>
        <div className="mgrid" style={{ marginLeft: 0, marginRight: 0 }}>
          <div><h3>State sent</h3><J x={d.state_json} /></div>
          <div><h3>Raw answers</h3><J x={d.answers_json} /><h3>Usage · model metadata</h3><J x={{ usage: d.usage_json, meta: d.model_meta_json }} /></div>
          <div><h3>Policy decision</h3><J x={d.decision_json} /><h3>Realised label</h3><J x={d.label_json || "pending"} /></div>
          <div><h3>Questions</h3><J x={d.questions_json} />{d.probes?.length > 0 && <><h3>Probes</h3><J x={d.probes} /></>}</div>
        </div>
      </details>
    </Dialog>
  );
}

function StateModal({ data }: { data: any }) {
  const p = data.preview, n = JSON.stringify(p.state).length;
  return (
    <Dialog>
      <div className="ph"><PhIcon code="STATE" /><span className="ph-title">Exact state sent to the model · {data.symbol}</span></div>
      <p>{n} chars ≈ {Math.round(n / 3.6)} tokens. Built {age(Date.now() / 1000 - p.ts)} ago.</p>
      <div><J x={p.state} /></div>
    </Dialog>
  );
}

function HelpModal() {
  const rows: [string, string][] = [
    ["BTC · ETH · SOL …", "Load a symbol into chart, model signal, book and stats"], ["ASK", "Ask the active model now for the loaded symbol (1 request)"],
    ["PRB", "Ask + repeat & mirror consistency probes (4 requests)"], ["1M 5M 15M 1H 4H", "Chart timeframe (view only)"],
    ["POS 10", "Max open positions (1–50); new entries only"], ["TF 1M · TF 5M · TF 15M · TF 1H", "Trading timeframe: how often the model decides and trades"], ["MODEL", "Open API keys & Google Gemini AI provider settings"],
    ["UNIV", "Choose the symbols the bot watches and trades"], ["STRAT", "Strategy: brackets, entries, mirror averaging, triggers, filters, sizing"],
    ["CONFIG · VENUE", "Every other setting: venue (Binance Futures / Testnet), costs, risk, gates, execution, model budget"],
    ["THEME · DARK · LIGHT · CYAN", "Cycle or switch between Dark, Light, and Deep Cyan themes"],
    ["MON EVAL VALID TRD NEWS LOG", "Switch screen (F1 F2 F6 F3 F4 F5)"], ["KEYS · HELP", "API keys · this list"], ["/", "Focus the symbol / command field from anywhere"],
  ];
  return (
    <Dialog className="keys">
      <div className="ph"><PhIcon code="HELP" /><span className="ph-title">Commands</span></div>
      <div className="table-scroll"><table className="t" style={{ marginTop: 6 }}><tbody>{rows.map(([k, v]) => <tr key={k}><td><span className="kbd">{k}</span></td><td className="wrap">{v}</td></tr>)}</tbody></table></div>
    </Dialog>
  );
}

function TfModal({ tf }: { tf: string }) {
  const st = useStore((s) => s.ov?.settings);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const nxt = st?.tf_profiles?.[tf];
  useEffect(() => {
    if (st && nxt && tf === st.decision_tf) {
      setState({ modal: null, cmdHint: `Already trading every ${nxt.label.toLowerCase()}` });
    }
  }, [st, nxt, tf]);
  if (!st || !nxt || tf === st.decision_tf) return null;
  const cur = st.tf_profiles[st.decision_tf];
  const budget = st.kairos_max_requests_per_hour, over = nxt.required_rph > budget;
  const tok = (rph: number) => `~${Math.round((rph * 14800) / 1e5) / 10}M`;
  const Row = ({ k, a, b }: { k: string; a: string; b: string }) => <><div className="h">{k}</div><div className="old">{a}</div><div className="new">{b}</div></>;
  const go = async (raise: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      await post("/api/decision-tf", { tf, raise_budget: raise });
      setState({ modal: null });
      await loadOverview();
      selectTf(tf);
    } catch (e: any) {
      setErr(String(e?.message || e));
      setBusy(false);
    }
  };
  return (
    <Dialog className="keys">
      <div className="ph"><PhIcon code="TF" /><span className="ph-title">Switch trading timeframe</span></div>
      <div style={{ margin: "8px 10px" }}>
        <div className="table-scroll">
          <div className="tfgrid">
            <Row k="" a={"Now: " + cur.label.toLowerCase()} b={"New: " + nxt.label.toLowerCase()} />
            <Row k="Model asked" a={`every ${cur.label} close`} b={`every ${nxt.label} close`} />
            <Row k="Max hold / time-stop" a={hrs(cur.horizon_minutes)} b={hrs(nxt.horizon_minutes)} />
            <Row
              k="Stop sized from"
              a={st.bracket_mode === "atr" ? `${cur.atr_tf}m ATR × ${st.sl_atr} (≥ ${st.min_sl_bp}bp)` : `${cur.label} vol × ${st.sl_sigma ?? 1}σ (≥ ${st.min_sl_bp_vol ?? st.min_sl_bp}bp)`}
              b={st.bracket_mode === "atr" ? `${nxt.atr_tf}m ATR × ${st.sl_atr} (≥ ${st.min_sl_bp}bp)` : `${nxt.label} vol × ${st.sl_sigma ?? 1}σ (≥ ${st.min_sl_bp_vol ?? st.min_sl_bp}bp)`}
            />
            <Row k="Model requests / hour" a={`~${cur.required_rph}`} b={`~${nxt.required_rph}`} />
            <Row k="Input tokens / hour" a={tok(cur.required_rph)} b={tok(nxt.required_rph)} />
          </div>
        </div>
        <p className="muted" style={{ margin: "8px 0 0" }}>Takes effect at the next {nxt.label} bar close. Open positions keep their original time-stop. Every decision is stamped with its timeframe, so EVAL can compare them separately. Saved to settings.</p>
        {over && <div className="warnbox"><b className="amb">Budget.</b> {nxt.label} needs ~{nxt.required_rph} requests/hour but the cap is {budget}. With the current cap, about {Math.round(100 * (1 - budget / nxt.required_rph))}% of bars would be skipped.</div>}
        {tf === "1" && <div className="warnbox"><b className="amb">1m note.</b> The model typically answers in a few seconds, so 1m entries land shortly into the next bar, and the {st.bracket_mode === "atr" ? st.min_sl_bp : (st.min_sl_bp_vol ?? st.min_sl_bp)}bp stop floor means fees take a larger share of R per trade.</div>}
        {err && <div className="keymsg bad">{err}</div>}
      </div>
      <div className="keyactions" style={{ margin: "8px 10px" }}>
        {over ? <><button className="btn primary" disabled={busy} onClick={() => go(true)}>Switch and raise cap to {nxt.required_rph}/h</button><button className="btn" disabled={busy} onClick={() => go(false)}>Switch, keep cap {budget}</button></>
          : <button className="btn primary" disabled={busy} onClick={() => go(false)}>Switch to {nxt.label.toLowerCase()}</button>}
        <button className="btn ghost" disabled={busy} onClick={() => setState({ modal: null })}>Cancel</button>
      </div>
    </Dialog>
  );
}

type Msg = { ok: boolean; text: string } | null;
let restartWaitTimer: ReturnType<typeof setTimeout> | null = null;
let restartWaitToken = 0;
function cancelRestartWait() {
  restartWaitToken += 1;
  if (restartWaitTimer) {
    clearTimeout(restartWaitTimer);
    restartWaitTimer = null;
  }
}
/** If the engine actually restarted externally, wait for /api/overview before reloading. */
function waitForRestart(onFail: (m: string) => void): () => void {
  cancelRestartWait();
  const token = restartWaitToken;
  const t0 = Date.now();
  const wait = async () => {
    restartWaitTimer = null;
    if (token !== restartWaitToken) return;
    try {
      await api("/api/overview");
      if (token === restartWaitToken) location.reload();
    } catch {
      if (token !== restartWaitToken) return;
      if (Date.now() - t0 < 90_000) restartWaitTimer = setTimeout(wait, 1500);
      else onFail("service did not come back within 90 s");
    }
  };
  restartWaitTimer = setTimeout(wait, 4000);
  return () => {
    if (token === restartWaitToken) cancelRestartWait();
  };
}

async function refreshAllViews() {
  await Promise.all([loadOverview(), loadMonitor(), loadMarket(), loadPerf()].map((p) => p.catch(() => {})));
}

/* ---------------------------------------------------------------- symbol universe */
function UniverseModal() {
  const venue = useVenue();
  const [u, setU] = useState<any>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/universe").then((x) => { setU(x); setSel(x.selected); }).catch((e) => setErr(e.message));
  }, []);
  const toggle = (sym: string) => setSel((cur) => (cur.includes(sym) ? cur.filter((x) => x !== sym) : cur.length >= (u?.max_symbols ?? 30) ? cur : [...cur, sym]));
  const need = u ? Math.round(sel.length * u.rph_per_symbol) : 0;
  const over = u && need > u.budget_per_hour;
  const added: string[] = u ? sel.filter((x) => !u.selected.includes(x)) : [];
  const dropped: string[] = u ? u.selected.filter((x: string) => !sel.includes(x)) : [];
  const changed = added.length + dropped.length > 0;
  const typed = q.trim().toUpperCase();
  const typedSym = typed && !typed.endsWith("USDT") ? typed + "USDT" : typed;
  const rows = (u?.candidates || []).filter((c: any) => !typed || c.symbol.includes(typed));
  const apply = async (raise: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      await post("/api/symbols", { symbols: sel, raise_budget: raise });
      await refreshAllViews();
      setState({ modal: null, cmdHint: `Markets updated (${sel.length} active)` });
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  return (
    <Dialog>
      <div className="ph"><PhIcon code="UNIV" /><span className="ph-title">Markets to trade</span><span className="ph-r">market data &amp; orders on Binance {venue.isLive ? "Futures" : "Testnet"}</span></div>
      <p>Pick the perps the bot watches and trades. Each needs ~{u ? fx(u.rph_per_symbol, 1) : "—"} model requests/hour at the current {u?.decision_tf}m trading timeframe (one per bar close, plus consistency probes). Only perps listed on both mainnet and {venue.name} can be chosen. Entries take only {venue.isLive ? "mainnet" : "testnet"} liquidity within {u?.max_entry_slip_bp}bp of the best price, so a thin book means small or unfilled orders.</p>
      <div className="unibar">
        <input type="text" placeholder="filter or type a symbol" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="pill">{sel.length} of {u?.max_symbols ?? 30} selected</span>
        <span className={`pill${over ? " bad" : ""}`}>~{need} of {u?.budget_per_hour ?? "—"} model requests/h</span>
        {changed && <span className="muted">+{added.map(short).join(" +") || "0"} · −{dropped.map(short).join(" −") || "0"}</span>}
        <span style={{ marginLeft: "auto" }} />
        <button className="btn sm" onClick={() => u && setSel(u.selected)}>Reset</button>
      </div>
      {typedSym && u && !u.candidates.some((c: any) => c.symbol === typedSym) && (
        <div className="unibar">
          <span className="muted">{typedSym} is not in the top {u.candidates.length} by turnover.</span>
          <button className="btn sm" disabled={sel.length >= (u?.max_symbols ?? 30)} onClick={() => !sel.includes(typedSym) && sel.length < (u?.max_symbols ?? 30) && setSel([...sel, typedSym])}>Add {typedSym} (checked on apply)</button>
        </div>
      )}
      {!u ? <div className="empty">{err || `Loading the universe and ${venue.name} books…`}</div> : (
        <div className="unigrid">
          <table className="t">
            <thead><tr><th /><th>Symbol</th><th className="r">24h turnover $</th><th className="r">24h</th><th>{venue.isLive ? "Futures" : "Testnet"}</th><th className="r">{venue.isLive ? "Mainnet" : "Testnet"} bid / ask ≤20bp $</th><th className="r">Spread bp</th><th>Note</th></tr></thead>
            <tbody>
              {rows.map((c: any) => {
                const on = sel.includes(c.symbol);
                const b = (venue.isLive ? c.mainnet_book : c.testnet_book) || c.depth;
                const venueListed = Boolean(c.venue_listed ?? c.testnet);
                const can = c.mainnet && venueListed;
                return (
                  <tr key={c.symbol} className={`click ${on ? "on sel" : ""}`} onClick={() => can && toggle(c.symbol)} style={can ? undefined : { opacity: 0.55, cursor: "not-allowed" }}>
                    <td><input type="checkbox" readOnly checked={on} disabled={!can} /></td>
                    <td className="sym"><Sym symbol={c.symbol} /></td>
                    <td className="r">{usd(c.turnover24h)}</td>
                    <td className={`r ${ud(c.pct24h)}`}>{sg(c.pct24h, 2, "%")}</td>
                    <td>{(venue.isLive ? c.mainnet : venueListed) ? <span className="tag long">listed</span> : <span className="tag err">not listed</span>}</td>
                    <td className="r">{b?.ok ? `${usd(b.bid_usd_20bp)} / ${usd(b.ask_usd_20bp)}` : b ? <span className="muted">{b.reason}</span> : "—"}</td>
                    <td className="r">{b?.ok ? fx(b.spread_bp, 2) : "—"}</td>
                    <td>{c.asset_type !== "crypto" && <span className="tag amb" data-tip={`Listed as a ${c.asset_type} perp: tracks a market with trading hours.`}>{String(c.asset_type).toUpperCase()}</span>} {b?.ok && b.thin ? <span className="tag part" data-tip={`Less than one max-size order ($${usd(u.thin_depth_usd)}) rests within 20bp on one side: entries will be partly filled`}>THIN BOOK</span> : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {over && <div className="warnbox" style={{ margin: "6px 10px" }}><b className="amb">Budget.</b> {sel.length} symbols need ~{need} model requests/hour, above the cap of {u.budget_per_hour}. Remove symbols, switch to a slower trading timeframe, or raise the cap.</div>}
      {err && <div className="keymsg bad" style={{ margin: "6px 10px" }}>{err}</div>}
      <div className="keyactions" style={{ margin: "8px 10px" }}>
        {over
          ? <button className="btn primary" disabled={busy || !changed} onClick={() => apply(true)}>Apply and raise cap to {need}/h</button>
          : <button className="btn primary" disabled={busy || !changed || !sel.length} onClick={() => apply(false)}>Apply {sel.length} markets</button>}
        <button className="btn ghost" onClick={() => setState({ modal: null })}>Cancel</button>
        <span className="muted">Applying saves settings and hot-reloads market feeds in place without restarting. Open positions keep being managed; a symbol with an open bot trade cannot be removed. Auto-trade stays as it is.</span>
      </div>
    </Dialog>
  );
}




