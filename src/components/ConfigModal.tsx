"use client";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Brain, CheckCircle2, RotateCcw, Search } from "lucide-react";
import { api, post } from "@/lib/api";
import { loadOverview } from "@/lib/data";
import { fx } from "@/lib/format";
import { setState, useStore } from "@/lib/store";
import { Switch } from "./ui";

type CfgField = {
  k: string;
  env: string;
  kind: "float" | "int" | "bool" | "choice";
  min: number | null;
  max: number | null;
  group: string;
  label: string;
  help: string;
  choices: string[] | null;
  restart: boolean;
};

type ConfigContext = {
  bracket_mode?: "vol" | "atr";
  entry_mode?: "maker" | "taker";
  open_trades?: number;
  unresolved_emergencies?: number;
};

const INACTIVE_REASONS: Record<string, (d: Record<string, any>, ctx: ConfigContext | null) => string | null> = {
  backstop_mult: (d) => (d.exit_mode === "exchange" ? "managed exit only" : null),
  exit_chase_step_bp: (d) => (d.exit_mode === "exchange" ? "managed exit only" : null),
  exit_chase_max_bp: (d) => (d.exit_mode === "exchange" ? "managed exit only" : null),
  sl_atr: (_d, ctx) => (ctx?.bracket_mode === "vol" ? "atr bracket mode only" : null),
  tp_atr: (_d, ctx) => (ctx?.bracket_mode === "vol" ? "atr bracket mode only" : null),
  min_sl_bp: (_d, ctx) => (ctx?.bracket_mode === "vol" ? "atr bracket mode only" : null),
  min_sl_bp_vol: (_d, ctx) => (ctx?.bracket_mode === "atr" ? "vol bracket mode only" : null),
  max_horizon_mult: (_d, ctx) => (ctx?.bracket_mode === "atr" ? "vol bracket mode only" : null),
  max_venue_divergence_bp: (d) => (d.venue === "binance" ? "testnet vs mainnet only" : null),
};

function validateField(f: CfgField, raw: any): string | null {
  if (f.kind === "bool" || f.kind === "choice") return null;
  if (raw === "" || raw === null || raw === undefined) return "Required";
  const n = Number(raw);
  if (!Number.isFinite(n)) return "Must be a valid number";
  if (f.kind === "int" && !Number.isInteger(n)) return "Must be a whole number";
  if (f.min !== null && f.max !== null && (n < f.min || n > f.max)) {
    return `Range: ${f.min}–${f.max}`;
  }
  return null;
}

function RiskEnvelopeCard({ draft }: { draft: Record<string, any> }) {
  const riskTrade = Math.max(0.01, Number(draft.risk_per_trade_pct || 0.5));
  const exploreRisk = Math.max(0, Number(draft.explore_risk_pct || 0));
  const maxOpenRisk = Math.max(0.1, Number(draft.max_open_risk_pct || 2));
  const dailyLoss = Math.max(0.1, Number(draft.daily_loss_limit_pct || 3));
  const ddThrottle = Math.max(0, Number(draft.dd_throttle_pct || 0));
  const maxPos = Math.max(1, Number(draft.max_positions || 1));
  const maxSame = Math.max(1, Number(draft.max_same_side || 1));
  const maxLev = Math.max(1, Number(draft.max_leverage || 1));
  const maxNotional = Math.max(0, Number(draft.max_notional_usdt || 0));

  const slotsFit = riskTrade > 0 ? maxOpenRisk / riskTrade : 0;
  const scaleMax = Math.max(maxOpenRisk, dailyLoss, riskTrade, 1);
  const W = 400;
  const openW = Math.min(W - 12, (maxOpenRisk / scaleMax) * (W - 12));
  const slotCount = Math.min(12, Math.max(1, Math.floor(slotsFit)));
  const slotW = Math.max(4, ((riskTrade / scaleMax) * (W - 12)) - 2);
  const dailyX = 6 + (dailyLoss / scaleMax) * (W - 12);

  return (
    <div className="strat-vcard">
      <div className="strat-vh">
        <span>Risk budget &amp; exposure envelope</span>
        <span className="muted mono">{fx(slotsFit, 1)}× strict slots · {maxLev}× lev cap</span>
      </div>
      <svg viewBox={`0 0 ${W} 68`} width="100%" className="strat-svg" aria-label="Risk allocation bar">
        <rect x={6} y={16} width={W - 12} height={18} rx={5} fill="rgba(148,163,184,0.1)" stroke="rgba(148,163,184,0.22)" />
        <rect x={6} y={16} width={Math.max(4, openW)} height={18} rx={5} fill="var(--accent-soft)" stroke="var(--line-hi)" />
        {Array.from({ length: slotCount }).map((_, i) => {
          const sx = 8 + i * ((riskTrade / scaleMax) * (W - 12));
          if (sx + 2 > 6 + openW) return null;
          const cw = Math.min(slotW, Math.max(2, 6 + openW - sx - 1));
          return <rect key={i} x={sx} y={19} width={cw} height={12} rx={3} fill="rgba(46,224,165,0.65)" />;
        })}
        <line x1={dailyX} y1={10} x2={dailyX} y2={42} stroke="var(--down)" strokeWidth={1.8} strokeDasharray="3 2" />
        <text x={Math.min(W - 44, Math.max(28, dailyX))} y={8} textAnchor="middle" fill="var(--down)">Daily halt {fx(dailyLoss, 1)}%</text>
        <text x={6} y={54}>0%</text>
        <text x={Math.min(W - 60, Math.max(40, 6 + openW))} y={54} textAnchor="middle" fill="var(--accent-hi)">Max open {fx(maxOpenRisk, 1)}%</text>
        <text x={W - 6} y={54} textAnchor="end">Scale {fx(scaleMax, 1)}%</text>
      </svg>
      <div className="strat-metrics">
        <div>
          <span>Strict / Explore risk</span>
          <b className="mono">{fx(riskTrade, 2)}% / {fx(exploreRisk, 2)}%</b>
        </div>
        <div>
          <span>Position caps</span>
          <b className="mono">{maxPos} open · {maxSame} same-side</b>
        </div>
        <div>
          <span>Throttle &amp; Notional</span>
          <b className="mono">DD {fx(ddThrottle, 1)}% · ${Math.round(maxNotional).toLocaleString()}</b>
        </div>
      </div>
    </div>
  );
}

function VenueQuotaCard({ draft, keys }: { draft: Record<string, any>; keys: any }) {
  const isLive = draft.venue === "binance";
  const venuesMap = keys?.binance_venues || keys?.bybit_venues;
  const hasVenueKeys = !!venuesMap?.[draft.venue]?.api_key?.set;
  const makerFee = Number(draft.maker_fee_bp ?? 2);
  const takerFee = Number(draft.taker_fee_bp ?? 5);
  const entrySlip = Number(draft.slippage_bp ?? 1.5);
  const stopSlip = Number(draft.stop_slip_bp ?? 5);

  const makerRt = Math.max(0, makerFee * 2);
  const managedStopRt = Math.max(0, makerFee + takerFee + stopSlip);
  const takerStopRt = Math.max(0, takerFee * 2 + entrySlip + stopSlip);
  const maxBp = Math.max(makerRt, managedStopRt, takerStopRt, 10);

  return (
    <div className="strat-vcard">
      <div className="strat-vh">
        <span>Venue cost profile &amp; model quota</span>
        <span className="muted mono">{isLive ? "BINANCE FUTURES" : "BINANCE TESTNET"} · {hasVenueKeys ? "keys ready" : "keys missing"}</span>
      </div>
      <div className="cfg-costbars">
        <div className="cfg-cbar">
          <span>Maker 2-leg</span>
          <div className="ev-meter-track"><span style={{ width: `${(makerRt / maxBp) * 100}%`, background: "var(--up)" }} /></div>
          <b className="mono">{fx(makerRt, 1)}bp</b>
        </div>
        <div className="cfg-cbar">
          <span>Maker + Stop</span>
          <div className="ev-meter-track"><span style={{ width: `${(managedStopRt / maxBp) * 100}%`, background: "var(--accent-hi)" }} /></div>
          <b className="mono">{fx(managedStopRt, 1)}bp</b>
        </div>
        <div className="cfg-cbar">
          <span>Taker + Stop</span>
          <div className="ev-meter-track"><span style={{ width: `${(takerStopRt / maxBp) * 100}%`, background: "var(--warn)" }} /></div>
          <b className="mono">{fx(takerStopRt, 1)}bp</b>
        </div>
      </div>
      <div className="strat-metrics">
        <div>
          <span>Exit engine</span>
          <b className="mono">{draft.exit_mode === "managed" ? `Managed (${draft.backstop_mult}×)` : `Exchange (${draft.tpsl_trigger})`}</b>
        </div>
        <div>
          <span>Cost realism</span>
          <b className="mono">{draft.cost_realism ? "EV fee/slip active" : "Off"}</b>
        </div>
        <div>
          <span>Model budget</span>
          <b className="mono">{draft.kairos_max_requests_per_hour}/h · {draft.kairos_concurrency}× · {draft.kairos_timeout_s}s</b>
        </div>
      </div>
    </div>
  );
}

export function ConfigModal({
  Dialog,
  PhIcon,
  refreshAllViews,
}: {
  Dialog: React.ComponentType<{ className?: string; children: React.ReactNode }>;
  PhIcon: React.ComponentType<{ code: string }>;
  refreshAllViews: () => Promise<void>;
}) {
  const [meta, setMeta] = useState<CfgField[] | null>(null);
  const [cur, setCur] = useState<Record<string, any>>({});
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [context, setContext] = useState<ConfigContext | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [q, setQ] = useState("");
  const [activeGroup, setActiveGroup] = useState<string>("all");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const kairos = useStore((s) => s.ov?.kairos);
  const [confirmVenue, setConfirmVenue] = useState(false);
  const [keys, setKeys] = useState<any>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api("/api/config").then((r: any) => {
      setMeta(r.fields);
      setCur(r.values);
      setDraft(r.values);
      setContext(r.context || null);
    });

  useEffect(() => {
    load().catch((e) => setMsg({ ok: false, text: String(e?.message || e) }));
    api("/api/keys").then(setKeys).catch(() => {});
  }, []);

  const changed = useMemo(
    () => (meta ? meta.filter((f) => draft[f.k] !== cur[f.k]) : []),
    [meta, draft, cur]
  );
  const changedKeys = useMemo(() => new Set(changed.map((f) => f.k)), [changed]);

  const fieldErrors = useMemo(() => {
    const out: Record<string, string> = {};
    if (!meta) return out;
    for (const f of meta) {
      const err = validateField(f, draft[f.k]);
      if (err) out[f.k] = err;
    }
    return out;
  }, [meta, draft]);

  const crossWarnings = useMemo(() => {
    const w: string[] = [];
    if (Number(draft.max_same_side) > Number(draft.max_positions)) {
      w.push(`Max same side (${draft.max_same_side}) exceeds Max positions (${draft.max_positions}).`);
    }
    if (Number(draft.max_open_risk_pct) < Number(draft.risk_per_trade_pct)) {
      w.push(`Max open risk (${draft.max_open_risk_pct}%) is lower than single-trade risk (${draft.risk_per_trade_pct}%).`);
    }
    if (Number(draft.min_sl_bp) > Number(draft.max_sl_bp) || Number(draft.min_sl_bp_vol) > Number(draft.max_sl_bp)) {
      w.push("A minimum stop bp floor exceeds the Max stop bp ceiling.");
    }
    if (Number(draft.exit_chase_max_bp) < Number(draft.exit_chase_step_bp)) {
      w.push(`Exit chase max (${draft.exit_chase_max_bp}bp) is below one chase step (${draft.exit_chase_step_bp}bp).`);
    }
    return w;
  }, [draft]);

  if (!meta) {
    return (
      <Dialog className="keys strat-sheet">
        <div className="ph"><PhIcon code="CONFIG" /><span className="ph-title">Settings</span></div>
        <p style={{ padding: "16px 0" }}>{msg?.text || "Loading settings…"}</p>
      </Dialog>
    );
  }

  const venueChange = changed.find((f) => f.restart);
  const openTrades = Number(context?.open_trades || 0);
  const unresolvedEmergencies = Number(context?.unresolved_emergencies || 0);
  const venueBlockedByOpen = !!venueChange && openTrades > 0;
  const venueBlockedByEmergency = !!venueChange && unresolvedEmergencies > 0;
  const venueBlocked = venueBlockedByOpen || venueBlockedByEmergency;
  const hasFieldErrors = changed.some((f) => !!fieldErrors[f.k]);

  const allGroups = [...new Set(meta.map((f) => f.group))];
  const shown = meta.filter((f) => {
    if (activeGroup !== "all" && f.group !== activeGroup) return false;
    if (onlyChanged && !changedKeys.has(f.k)) return false;
    if (!q.trim()) return true;
    return `${f.label} ${f.group} ${f.env} ${f.help}`.toLowerCase().includes(q.trim().toLowerCase());
  });
  const visibleGroups = [...new Set(shown.map((f) => f.group))];

  const apply = async (confirmedVenue = false) => {
    if (hasFieldErrors || venueBlocked) return;
    const body: Record<string, any> = {};
    changed.forEach((f) => {
      body[f.k] = f.kind === "float" || f.kind === "int" ? Number(draft[f.k]) : draft[f.k];
    });
    if (venueChange && !confirmedVenue) {
      setConfirmVenue(true);
      return;
    }
    setConfirmVenue(false);
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/config", {
        ...body,
        ...(venueChange?.k === "venue" && draft.venue === "binance" ? { confirm_live: true } : {}),
      });
      setCur(r.values);
      setDraft(r.values);
      if (r.venue_switched) {
        await refreshAllViews();
        setMsg({ ok: true, text: `Switched venue to ${String(r.values?.venue).toUpperCase()}, started a new run and turned auto-trade off.` });
      } else {
        setMsg({ ok: true, text: r.unchanged ? "Nothing changed." : `Saved ${changed.length} setting${changed.length > 1 ? "s" : ""}. Applies immediately to new entries and decisions.` });
        loadOverview().catch(() => {});
      }
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const renderControl = (f: CfgField) => {
    const v = draft[f.k];
    if (f.kind === "bool") {
      return <Switch checked={!!v} onChange={(x) => setDraft({ ...draft, [f.k]: x })} label={f.label} tone="ok" />;
    }
    if (f.kind === "choice") {
      const venuesMap = keys?.binance_venues || keys?.bybit_venues;
      return (
        <span className="seg">
          {f.choices!.map((c) => {
            const noKeys = f.k === "venue" && c !== cur.venue && venuesMap && !venuesMap?.[c]?.api_key?.set;
            return (
              <button
                key={c}
                type="button"
                className={v === c ? "on" : ""}
                disabled={!!noKeys}
                data-tip={noKeys ? `No ${c} keys saved yet: add them in KEYS first` : undefined}
                onClick={() => {
                  setConfirmVenue(false);
                  setDraft({ ...draft, [f.k]: c });
                }}
              >
                {c}
              </button>
            );
          })}
        </span>
      );
    }
    return (
      <div className="strat-numwrap">
        <input
          type="number"
          step={f.kind === "int" ? 1 : "any"}
          min={f.min ?? undefined}
          max={f.max ?? undefined}
          value={v ?? ""}
          onChange={(e) => setDraft({ ...draft, [f.k]: e.target.value === "" ? "" : Number(e.target.value) })}
        />
      </div>
    );
  };

  return (
    <Dialog className="keys strat-sheet">
      <div className="ph">
        <PhIcon code="CONFIG" />
        <span className="ph-title">Settings</span>
        <span className="ph-r">applied immediately · venue switch starts a new run</span>
      </div>

      <div className="strat-body">
        <div className="cfg-keysbar">
          <div className="cfg-kleft">
            <Brain size={17} strokeWidth={1.7} style={{ color: "var(--accent-hi)", flex: "none" }} />
            <span>
              <b>Active AI Provider ({kairos?.label || kairos?.provider || "Gemini"}):</b>{" "}
              {kairos?.provider === "gemini" || !kairos?.provider
                ? keys?.gemini?.set ? `Saved (${keys.gemini.hint})` : "Not configured"
                : kairos?.configured
                  ? `Ready${kairos?.model ? ` (${kairos.model})` : ""}`
                  : "Not configured"}{" "}
              · Strategy &amp; brackets are under <b>Strategy</b>.
            </span>
          </div>
          <div className="cfg-kactions">
            <button className="btn sm" type="button" onClick={() => setState({ modal: { kind: "strategy" } })}>Open Strategy</button>
            <button className="btn sm primary" type="button" onClick={() => setState({ modal: { kind: "keys" } })}>Configure Keys</button>
          </div>
        </div>

        <div className="strat-hero">
          <RiskEnvelopeCard draft={draft} />
          <VenueQuotaCard draft={draft} keys={keys} />
        </div>

        {crossWarnings.length > 0 && (
          <div className="warnbox" style={{ margin: "0 0 12px", display: "flex", alignItems: "flex-start", gap: 8 }}>
            <AlertTriangle size={15} style={{ color: "var(--warn)", flex: "none", marginTop: 2 }} />
            <div>
              {crossWarnings.map((w) => <div key={w}>{w}</div>)}
            </div>
          </div>
        )}

        <div className="strat-tabs">
          <div className="cfg-search">
            <Search size={13} aria-hidden="true" />
            <input type="text" placeholder="Filter settings or env…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="seg">
            <button type="button" className={activeGroup === "all" ? "on" : ""} onClick={() => setActiveGroup("all")}>
              All ({meta.length})
            </button>
            {allGroups.map((g) => (
              <button key={g} type="button" className={activeGroup === g ? "on" : ""} onClick={() => setActiveGroup(g)}>
                {g}
              </button>
            ))}
          </div>
          {changed.length > 0 && (
            <button type="button" className={`btn sm${onlyChanged ? " primary" : ""}`} onClick={() => setOnlyChanged((v) => !v)}>
              {onlyChanged ? "Showing modified" : `Modified (${changed.length})`}
            </button>
          )}
        </div>

        <div className="strat-sections">
          {visibleGroups.length === 0 ? (
            <div className="empty" style={{ padding: "18px 0" }}>No settings match “{q}”.</div>
          ) : (
            visibleGroups.map((g) => {
              const list = shown.filter((f) => f.group === g);
              return (
                <section key={g} className="strat-sec">
                  <div className="strat-sech">{g}</div>
                  <div className="strat-grid">
                    {list.map((f) => {
                      const isMod = changedKeys.has(f.k);
                      const err = fieldErrors[f.k];
                      const inactive = INACTIVE_REASONS[f.k]?.(draft, context) || null;
                      return (
                        <div key={f.k} className={`strat-field${isMod ? " mod" : ""}${inactive ? " dim" : ""}${err ? " has-err" : ""}`}>
                          <div className="strat-ftop">
                            <div className="strat-fmeta">
                              <span className="strat-flabel" data-tip={f.env}>
                                {f.label}
                                {isMod && <span className="strat-moddot"> · modified</span>}
                                {inactive && <span className="strat-inact"> · {inactive}</span>}
                              </span>
                              <span className="strat-fhelp">
                                {f.help}
                                {f.min !== null && f.max !== null ? `${f.help ? " · " : ""}Allowed ${f.min}–${f.max}` : ""}
                              </span>
                              {err && <span className="cfg-ferr">{err}</span>}
                            </div>
                            <div className="strat-fctl">{renderControl(f)}</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })
          )}
        </div>

        {confirmVenue && venueChange && (
          <div className="warnbox" style={{ margin: "12px 0 0" }}>
            <b className="amb">
              {draft.venue === "binance" ? "Confirm LIVE Binance Futures switch." : "Confirm venue switch."}
            </b>{" "}
            Switching to {String(draft.venue).toUpperCase()} starts a new run and turns auto-trade off.
            {draft.venue === "binance" && " Real funds will be used once auto-trade is re-enabled."}
            <div className="keyactions" style={{ marginTop: 8 }}>
              <button className={`btn ${draft.venue === "binance" ? "danger" : "primary"}`} type="button" disabled={busy} onClick={() => apply(true)}>
                Confirm switch to {String(draft.venue).toUpperCase()}
              </button>
              <button className="btn ghost" type="button" onClick={() => setConfirmVenue(false)}>Cancel</button>
            </div>
          </div>
        )}

        {msg && (
          <div className={msg.ok ? "strat-msg ok" : "strat-msg bad"} role="status">
            {msg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{msg.text}</span>
          </div>
        )}

        <div className="strat-actions">
          <button
            className="btn primary"
            type="button"
            disabled={busy || !changed.length || hasFieldErrors || venueBlocked}
            data-tip={
              venueBlockedByOpen
                ? `Close ${openTrades} open bot trade(s) before switching venue`
                : venueBlockedByEmergency
                  ? `Resolve ${unresolvedEmergencies} pending emergency failure(s) before switching venue`
                  : undefined
            }
            onClick={() => apply(false)}
          >
            {busy ? "Saving…" : venueChange ? "Switch venue and apply" : "Apply"}
            {changed.length ? ` ${changed.length} change${changed.length > 1 ? "s" : ""}` : ""}
          </button>
          <button
            className="btn"
            type="button"
            disabled={busy || !changed.length}
            onClick={() => {
              setConfirmVenue(false);
              setDraft(cur);
              setOnlyChanged(false);
              setMsg(null);
            }}
          >
            <RotateCcw size={13} /> Reset
          </button>
          <button className="btn ghost" type="button" onClick={() => setState({ modal: null })}>Close</button>
          {(venueBlockedByOpen || venueBlockedByEmergency) && (
            <span className="muted" style={{ marginLeft: "auto", fontSize: 11.5, color: "var(--warn)" }}>
              {venueBlockedByOpen
                ? `Close ${openTrades} open trade${openTrades > 1 ? "s" : ""} before switching venue`
                : `Resolve ${unresolvedEmergencies} pending emergency failure${unresolvedEmergencies > 1 ? "s" : ""} before switching venue`}
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
