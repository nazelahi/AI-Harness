"use client";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCcw } from "lucide-react";
import { api, post } from "@/lib/api";
import { loadMonitor, loadOverview } from "@/lib/data";
import { fx } from "@/lib/format";
import { setState } from "@/lib/store";
import { Switch } from "./ui";

type GroupId = "bracket" | "signals" | "execution" | "risk";

type Field = {
  k: string;
  group: GroupId;
  label: string;
  help: string;
  kind: "choice" | "bool" | "num" | "regimes";
  choices?: string[];
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  inactiveWhen?: (d: Record<string, any>) => string | null;
};

const GROUPS: { id: "all" | GroupId; label: string }[] = [
  { id: "all", label: "All" },
  { id: "bracket", label: "Brackets & Risk" },
  { id: "signals", label: "Signals & Gates" },
  { id: "execution", label: "Liquidity & Entry" },
  { id: "risk", label: "Regimes & Guard" },
];

const KNOWN_REGIMES = [
  { id: "trend_up/normal_vol", label: "Trend Up" },
  { id: "trend_down/normal_vol", label: "Trend Down" },
  { id: "range/low_vol", label: "Range / Low Vol" },
];

const FIELDS: Field[] = [
  {
    k: "bracket_mode",
    group: "bracket",
    label: "Bracket sizing model",
    kind: "choice",
    choices: ["vol", "atr"],
    help: "vol scales stop to GARCH horizon volatility (with a cost floor); atr uses fixed 1.5× ATR with a 40bp floor.",
  },
  {
    k: "sl_sigma",
    group: "bracket",
    label: "Stop distance (σ)",
    kind: "num",
    step: 0.1,
    min: 0.2,
    max: 6,
    unit: "σ",
    help: "Stop width in standard deviations of the forecast horizon move.",
    inactiveWhen: (d) => (d.bracket_mode === "atr" ? "vol mode only" : null),
  },
  {
    k: "reward_risk",
    group: "bracket",
    label: "Reward : risk ratio",
    kind: "num",
    step: 0.1,
    min: 0.5,
    max: 6,
    unit: "R",
    help: "Target distance expressed as a multiple of the stop distance (Target = Stop × R:R).",
    inactiveWhen: (d) => (d.bracket_mode === "atr" ? "vol mode only" : null),
  },
  {
    k: "max_cost_r",
    group: "bracket",
    label: "Max cost share of 1R",
    kind: "num",
    step: 0.05,
    min: 0.05,
    max: 0.8,
    unit: "R",
    help: "Caps fees + stop slippage at this fraction of 1R by raising the minimum stop floor.",
    inactiveWhen: (d) => (d.bracket_mode === "atr" ? "vol mode only" : null),
  },
  {
    k: "auto_horizon",
    group: "bracket",
    label: "Auto-extend horizon",
    kind: "bool",
    help: "Extends holding horizon when the cost floor makes the stop wider than raw volatility.",
    inactiveWhen: (d) => (d.bracket_mode === "atr" ? "vol mode only" : null),
  },
  {
    k: "be_trigger_r",
    group: "bracket",
    label: "Break-even trigger",
    kind: "num",
    step: 0.25,
    min: 0,
    max: 4,
    unit: "R",
    help: "Moves protective stop to entry once unrealized profit reaches this R multiple (0 = disabled).",
  },
  {
    k: "trade_trigger",
    group: "signals",
    label: "Trade trigger cadence",
    kind: "choice",
    choices: ["events", "every_bar"],
    help: "events enters only on catalyst bars (flow burst, range break, liq/OI spike); decisions still score every bar.",
  },
  {
    k: "direction_source",
    group: "signals",
    label: "Direction authority",
    kind: "choice",
    choices: ["model", "flow", "agree"],
    help: "Choose whether calibrated model EV, live order flow imbalance, or both agreeing picks trade side.",
  },
  {
    k: "symmetrize",
    group: "signals",
    label: "Mirror averaging",
    kind: "bool",
    help: "Evaluates real + inverted market context and averages probabilities to cancel directional bias (2× requests).",
  },
  {
    k: "require_big_move",
    group: "signals",
    label: "Require above-base move",
    kind: "bool",
    help: "Requires calibrated P(move ≥ 1 stop) to beat historical base rate before entering.",
  },
  {
    k: "require_validated",
    group: "signals",
    label: "Require validated skill",
    kind: "bool",
    help: "Allows strict trades only on symbols whose 90% skill confidence interval sits strictly above zero.",
  },
  {
    k: "prefilter_quiet_bars",
    group: "signals",
    label: "Skip quiet bars (save quota)",
    kind: "bool",
    help: "Skips automatic model calls when a bar is already blocked by event, regime, or spread gates.",
  },
  {
    k: "entry_mode",
    group: "execution",
    label: "Order entry style",
    kind: "choice",
    choices: ["maker", "taker"],
    help: "maker posts a post-only limit at best bid/ask (lower fees, zero entry slip); taker uses capped IOC.",
  },
  {
    k: "maker_wait_s",
    group: "execution",
    label: "Maker rest timeout",
    kind: "num",
    step: 5,
    min: 5,
    max: 300,
    unit: "s",
    help: "Seconds a post-only limit entry rests before cancelling.",
    inactiveWhen: (d) => (d.entry_mode === "taker" ? "maker mode only" : null),
  },
  {
    k: "maker_fallback_taker",
    group: "execution",
    label: "Maker timeout → IOC",
    kind: "bool",
    help: "Crosses spread with capped IOC if post-only entry times out while spread and edge still qualify.",
    inactiveWhen: (d) => (d.entry_mode === "taker" ? "maker mode only" : null),
  },
  {
    k: "max_spread_bp",
    group: "execution",
    label: "Max book spread",
    kind: "num",
    step: 1,
    min: 1,
    max: 100,
    unit: "bp",
    help: "Skips entry when top-of-book bid/ask spread exceeds this threshold.",
  },
  {
    k: "min_depth_mult",
    group: "execution",
    label: "Min 10bp book depth",
    kind: "num",
    step: 1,
    min: 1,
    max: 50,
    unit: "×",
    help: "Required resting orderbook depth within 10bp as a multiple of position notional.",
  },
  {
    k: "dynamic_sizing",
    group: "risk",
    label: "Dynamic position sizing",
    kind: "bool",
    help: "Scales risk by calibrated edge, volatility regime, run drawdown, and same-side correlation.",
  },
  {
    k: "drift_action",
    group: "risk",
    label: "On skill drift alert",
    kind: "choice",
    choices: ["base", "pause", "alert"],
    help: "base falls back to 0 model weight; pause halts strict trades; alert logs diagnostics only.",
  },
  {
    k: "allowed_regimes",
    group: "risk",
    label: "Allowed market regimes",
    kind: "regimes",
    help: "Restrict trading to selected market regimes; leave all unselected to trade every regime.",
  },
];

function computeLiveCosts(draft: Record<string, any>, costs: any) {
  const makerFee = Number(costs?.maker_fee_bp ?? 2);
  const takerFee = Number(costs?.taker_fee_bp ?? 5);
  const slip = Number(costs?.slippage_bp ?? 1.5);
  const stopSlip = Number(costs?.stop_slip_bp ?? 5);
  const timeSlip = Number(costs?.time_exit_slip_bp ?? 2);
  const isMaker = draft.entry_mode !== "taker";
  const entryCost = isMaker ? makerFee : takerFee + slip;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    isMaker,
    entry_bp: r2(entryCost),
    target_bp: r2(entryCost + makerFee),
    stop_bp: r2(entryCost + takerFee + stopSlip),
    time_bp: r2(entryCost + takerFee + timeSlip),
  };
}

function BracketSchematic({
  draft,
  costs,
  bounds,
}: {
  draft: Record<string, any>;
  costs: any;
  bounds: any;
}) {
  const live = computeLiveCosts(draft, costs);
  const isVol = draft.bracket_mode !== "atr";
  const atrRatio = bounds?.tp_atr && bounds?.sl_atr ? Number(bounds.tp_atr) / Math.max(0.1, Number(bounds.sl_atr)) : 1.5;
  const rr = Math.max(0.2, isVol ? Number(draft.reward_risk || 1.5) : atrRatio);
  const maxCostR = Math.max(0.05, Number(draft.max_cost_r || 0.2));
  const beR = Math.max(0, Number(draft.be_trigger_r || 0));
  const minVolSl = Number(bounds?.min_sl_bp_vol ?? 25);
  const minAtrSl = Number(bounds?.min_sl_bp ?? 40);
  const minStopFloorBp = isVol ? Math.max(minVolSl, live.stop_bp / maxCostR) : minAtrSl;

  const winBeGross = 1 / (1 + rr);
  const netLoss = 1 + (isVol ? maxCostR : live.stop_bp / Math.max(1, minAtrSl));
  const netWin = Math.max(0.1, rr - (isVol ? (live.target_bp / Math.max(1, minStopFloorBp)) : live.target_bp / Math.max(1, minAtrSl)));
  const winBeNet = netLoss / (netLoss + netWin);

  const W = 420;
  const H = 112;
  const padL = 22;
  const padR = 22;
  const minR = -1.25;
  const maxR = Math.max(2.2, rr + 0.35);
  const xOf = (r: number) => padL + ((r - minR) / (maxR - minR)) * (W - padL - padR);
  const xStop = xOf(-1);
  const xZero = xOf(0);
  const xTp = xOf(rr);
  const xBe = beR > 0 && beR < rr ? xOf(beR) : null;
  const costRatioW = Math.max(4, Math.min(xZero - xStop, (xZero - xStop) * (isVol ? Math.min(0.85, maxCostR) : Math.min(0.85, live.stop_bp / Math.max(1, minAtrSl)))));

  return (
    <div className="strat-vcard">
      <div className="strat-vh">
        <span>Bracket &amp; R-payoff geometry</span>
        <span className="muted mono">{isVol ? `${fx(draft.sl_sigma || 1, 1)}σ GARCH` : `${fx(bounds?.sl_atr ?? 1.5, 1)}× ATR`} · {fx(rr, 2)}R target</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="strat-svg" aria-label="Bracket payoff schematic">
        <line x1={padL} y1={52} x2={W - padR} y2={52} stroke="rgba(148,163,184,0.22)" strokeWidth={1} />
        {/* Risk zone (-1R to 0) */}
        <rect x={xStop} y={40} width={Math.max(2, xZero - xStop)} height={24} rx={4} fill="rgba(244,107,101,0.18)" stroke="rgba(244,107,101,0.45)" />
        {/* Cost drag share inside 1R */}
        <rect x={xZero - costRatioW} y={40} width={costRatioW} height={24} rx={2} fill="rgba(217,164,38,0.28)" />
        {/* Reward zone (0 to +RR) */}
        <rect x={xZero} y={40} width={Math.max(2, xTp - xZero)} height={24} rx={4} fill="rgba(46,224,165,0.16)" stroke="rgba(46,224,165,0.45)" />
        {/* Entry line */}
        <line x1={xZero} y1={22} x2={xZero} y2={82} stroke="var(--text)" strokeWidth={1.6} />
        <text x={xZero} y={15} textAnchor="middle" fill="var(--text)">Entry 0R</text>
        {/* Stop marker */}
        <line x1={xStop} y1={32} x2={xStop} y2={74} stroke="var(--down)" strokeWidth={2} />
        <text x={xStop} y={90} textAnchor="middle" fill="var(--down)">-1R Stop</text>
        <text x={xStop} y={102} textAnchor="middle">{fx(minStopFloorBp, 0)}bp floor</text>
        {/* Break-even trigger */}
        {xBe !== null && (
          <>
            <line x1={xBe} y1={28} x2={xBe} y2={72} stroke="var(--warn)" strokeWidth={1.4} strokeDasharray="3 2" />
            <text x={xBe} y={22} textAnchor="middle" fill="var(--warn)">BE +{fx(beR, 2)}R</text>
          </>
        )}
        {/* Target marker */}
        <line x1={xTp} y1={32} x2={xTp} y2={74} stroke="var(--up)" strokeWidth={2} />
        <text x={xTp} y={90} textAnchor="middle" fill="var(--up)">+{fx(rr, 2)}R Target</text>
        <text x={xTp} y={102} textAnchor="middle">{isVol ? `${fx(minStopFloorBp * rr, 0)}bp+` : `${fx(minAtrSl * atrRatio, 0)}bp+`}</text>
      </svg>
      <div className="strat-metrics">
        <div>
          <span>Break-even win</span>
          <b className="mono">{Math.round(winBeNet * 100)}% <em className="muted">({Math.round(winBeGross * 100)}% gross)</em></b>
        </div>
        <div>
          <span>Cost floor</span>
          <b className="mono">{fx(minStopFloorBp, 1)} bp</b>
        </div>
        <div>
          <span>{live.isMaker ? "Maker" : "Taker"} fees+slip</span>
          <b className="mono">T {fx(live.target_bp, 1)} · S {fx(live.stop_bp, 1)} · X {fx(live.time_bp, 1)}bp</b>
        </div>
      </div>
    </div>
  );
}

function PipelineSchematic({ draft }: { draft: Record<string, any> }) {
  const regCount = Array.isArray(draft.allowed_regimes) ? draft.allowed_regimes.length : 0;
  const reqMult = draft.symmetrize ? "2× calls" : "1× calls";
  const stages = [
    {
      step: "1. Bar Gate",
      main: draft.trade_trigger === "every_bar" ? "Every bar" : "Events only",
      sub: `${draft.prefilter_quiet_bars ? "Skip quiet" : "Eval all"} · ${regCount ? `${regCount} regimes` : "All regimes"}`,
      tone: draft.trade_trigger === "events" ? "accent" : "warn",
    },
    {
      step: "2. Signal",
      main: draft.direction_source === "agree" ? "Model + Flow" : draft.direction_source === "flow" ? "Order Flow" : "Model EV",
      sub: `${reqMult}${draft.require_validated ? " · Valid only" : ""}${draft.require_big_move ? " · Big move" : ""}`,
      tone: draft.symmetrize ? "up" : "accent",
    },
    {
      step: "3. Book & Entry",
      main: draft.entry_mode === "maker" ? `Maker ${draft.maker_wait_s ?? 60}s` : "Taker IOC",
      sub: `≤${draft.max_spread_bp ?? 8}bp · ≥${draft.min_depth_mult ?? 5}×${draft.entry_mode === "maker" && draft.maker_fallback_taker ? " · →IOC" : ""}`,
      tone: draft.entry_mode === "maker" ? "up" : "warn",
    },
    {
      step: "4. Size & Guard",
      main: draft.dynamic_sizing ? "Dynamic 1R" : "Fixed 1R",
      sub: `Drift: ${draft.drift_action || "base"}${Number(draft.be_trigger_r || 0) > 0 ? ` · BE ${draft.be_trigger_r}R` : ""}`,
      tone: draft.drift_action === "pause" ? "warn" : "accent",
    },
  ];

  return (
    <div className="strat-vcard">
      <div className="strat-vh">
        <span>Decision &amp; execution pipeline</span>
        <span className="muted mono">{draft.symmetrize ? "Mirror active (2× quota)" : "Single-pass (1× quota)"}</span>
      </div>
      <div className="strat-pipe">
        {stages.map((st, idx) => (
          <div key={st.step} className={`strat-node tone-${st.tone}`}>
            <div className="strat-nstep">{st.step}</div>
            <div className="strat-nmain">{st.main}</div>
            <div className="strat-nsub">{st.sub}</div>
            {idx < stages.length - 1 && <span className="strat-arrow" aria-hidden="true">→</span>}
          </div>
        ))}
      </div>
      <div className="strat-metrics">
        <div>
          <span>Strict gates</span>
          <b className="mono">{[draft.require_big_move && "BigMove", draft.require_validated && "Validated", draft.trade_trigger === "events" && "Events"].filter(Boolean).join(" · ") || "Minimal"}</b>
        </div>
        <div>
          <span>Execution fallback</span>
          <b className="mono">{draft.entry_mode === "maker" ? (draft.maker_fallback_taker ? "Maker → IOC" : "Maker cancel") : "Direct IOC"}</b>
        </div>
        <div>
          <span>Drift policy</span>
          <b className="mono">{String(draft.drift_action || "base").toUpperCase()}</b>
        </div>
      </div>
    </div>
  );
}

export function StrategyModal({
  Dialog,
  PhIcon,
}: {
  Dialog: React.ComponentType<{ className?: string; children: React.ReactNode }>;
  PhIcon: React.ComponentType<{ code: string }>;
}) {
  const [cur, setCur] = useState<any>(null);
  const [draft, setDraft] = useState<any>({});
  const [costs, setCosts] = useState<any>(null);
  const [bounds, setBounds] = useState<any>(null);
  const [openTrades, setOpenTrades] = useState<number>(0);
  const [group, setGroup] = useState<"all" | GroupId>("all");
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [customRegime, setCustomRegime] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = async () => {
    const r: any = await api("/api/strategy");
    setCur(r.strategy);
    setDraft(r.strategy);
    setCosts(r.costs);
    setBounds(r.bounds || null);
    setOpenTrades(Number(r.open_trades || 0));
  };

  useEffect(() => {
    load().catch((e) => setMsg({ ok: false, text: String(e?.message || e) }));
  }, []);

  const changed = useMemo(
    () => (cur ? FIELDS.filter((f) => JSON.stringify(draft[f.k]) !== JSON.stringify(cur[f.k])) : []),
    [cur, draft]
  );
  const changedKeys = useMemo(() => new Set(changed.map((f) => f.k)), [changed]);

  if (!cur) {
    return (
      <Dialog className="keys strat-sheet">
        <div className="ph"><PhIcon code="STRAT" /><span className="ph-title">Strategy</span></div>
        <p style={{ padding: "16px 0" }}>{msg?.text || "Loading strategy parameters…"}</p>
      </Dialog>
    );
  }

  const apply = async () => {
    const body: any = {};
    for (const f of changed) {
      if (f.kind === "num") {
        const n = Number(draft[f.k]);
        if (draft[f.k] === "" || !Number.isFinite(n)) {
          setMsg({ ok: false, text: `${f.label} requires a valid number.` });
          return;
        }
        if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) {
          setMsg({ ok: false, text: `${f.label} must be between ${f.min ?? "-∞"} and ${f.max ?? "∞"}.` });
          return;
        }
        body[f.k] = n;
      } else {
        body[f.k] = draft[f.k];
      }
    }
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/strategy", body);
      await load();
      loadOverview().catch(() => {});
      loadMonitor().catch(() => {});
      setMsg({
        ok: true,
        text: r.unchanged ? "Nothing changed." : `Applied ${changed.length} change${changed.length > 1 ? "s" : ""}. Started ${r.run?.name || "new run"}.`,
      });
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const toggleRegime = (id: string) => {
    const list: string[] = Array.isArray(draft.allowed_regimes) ? draft.allowed_regimes : [];
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    setDraft({ ...draft, allowed_regimes: next });
  };

  const addCustomRegimes = () => {
    const tokens = customRegime
      .split(",")
      .map((x) => x.trim().toLowerCase())
      .filter(Boolean);
    if (!tokens.length) return;
    const list: string[] = Array.isArray(draft.allowed_regimes) ? draft.allowed_regimes : [];
    setDraft({ ...draft, allowed_regimes: Array.from(new Set([...list, ...tokens])) });
    setCustomRegime("");
  };

  const renderControl = (f: Field) => {
    const v = draft[f.k];
    if (f.kind === "bool") {
      return <Switch checked={!!v} onChange={(x) => setDraft({ ...draft, [f.k]: x })} label={f.label} tone="ok" />;
    }
    if (f.kind === "choice") {
      return (
        <span className="seg">
          {f.choices!.map((c) => (
            <button
              key={c}
              type="button"
              className={v === c ? "on" : ""}
              aria-pressed={v === c}
              onClick={() => setDraft({ ...draft, [f.k]: c })}
            >
              {c.replace("_", " ")}
            </button>
          ))}
        </span>
      );
    }
    if (f.kind === "regimes") {
      const activeList: string[] = Array.isArray(v) ? v : [];
      const extra = activeList.filter((r) => !KNOWN_REGIMES.some((k) => k.id === r));
      return (
        <div className="strat-regimes">
          <div className="strat-rchips">
            <button
              type="button"
              className={`btn sm${activeList.length === 0 ? " primary" : ""}`}
              onClick={() => setDraft({ ...draft, allowed_regimes: [] })}
            >
              All regimes
            </button>
            {KNOWN_REGIMES.map((kr) => {
              const on = activeList.includes(kr.id);
              return (
                <button
                  key={kr.id}
                  type="button"
                  className={`btn sm${on ? " primary" : ""}`}
                  aria-pressed={on}
                  onClick={() => toggleRegime(kr.id)}
                >
                  {kr.label}
                </button>
              );
            })}
            {extra.map((ex) => (
              <button
                key={ex}
                type="button"
                className="btn sm primary"
                onClick={() => toggleRegime(ex)}
                title="Click to remove"
              >
                {ex} ×
              </button>
            ))}
          </div>
          <div className="strat-rcustom">
            <input
              type="text"
              placeholder="Add custom regime key…"
              value={customRegime}
              onChange={(e) => setCustomRegime(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustomRegimes();
                }
              }}
            />
            {customRegime.trim() && (
              <button type="button" className="btn sm" onClick={addCustomRegimes}>
                Add
              </button>
            )}
          </div>
        </div>
      );
    }
    return (
      <div className="strat-numwrap">
        <input
          type="number"
          step={f.step}
          min={f.min}
          max={f.max}
          value={v ?? ""}
          onChange={(e) => setDraft({ ...draft, [f.k]: e.target.value === "" ? "" : Number(e.target.value) })}
        />
        {f.unit && <span className="strat-unit">{f.unit}</span>}
      </div>
    );
  };

  const visibleGroups = GROUPS.filter((g) => g.id !== "all" && (group === "all" || group === g.id));

  return (
    <Dialog className="keys strat-sheet">
      <div className="ph">
        <PhIcon code="STRAT" />
        <span className="ph-title">Strategy Architecture</span>
        <span className="ph-r">
          {openTrades > 0 ? `${openTrades} open trade${openTrades > 1 ? "s" : ""} · flat required` : "applies while flat · starts a new run"}
        </span>
      </div>

      <div className="strat-body">
        {openTrades > 0 && (
          <div className="warnbox" style={{ margin: "0 0 12px", display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={15} style={{ color: "var(--warn)", flex: "none" }} />
            <span>
              <b className="amb">{openTrades} open bot trade{openTrades > 1 ? "s" : ""}.</b> Close open bot trades before applying strategy changes.
            </span>
          </div>
        )}

        <div className="strat-hero">
          <BracketSchematic draft={draft} costs={costs} bounds={bounds} />
          <PipelineSchematic draft={draft} />
        </div>

        <div className="strat-tabs">
          <div className="seg">
            {GROUPS.map((g) => {
              const count = g.id === "all" ? FIELDS.length : FIELDS.filter((f) => f.group === g.id).length;
              return (
                <button
                  key={g.id}
                  type="button"
                  className={group === g.id ? "on" : ""}
                  onClick={() => setGroup(g.id)}
                >
                  {g.label} ({count})
                </button>
              );
            })}
          </div>
          {changed.length > 0 && (
            <button
              type="button"
              className={`btn sm${onlyChanged ? " primary" : ""}`}
              onClick={() => setOnlyChanged((v) => !v)}
            >
              {onlyChanged ? "Showing modified" : `Modified (${changed.length})`}
            </button>
          )}
          <span className="ml-auto text-xs-muted">
            Slippage source: {costs?.source?.stop_slip === "measured" ? `measured (${costs.source.measured_stops} stops)` : "default prior"}
          </span>
        </div>

        <div className="strat-sections">
          {visibleGroups.map((g) => {
            const list = FIELDS.filter((f) => f.group === g.id && (!onlyChanged || changedKeys.has(f.k)));
            if (!list.length) return null;
            return (
              <section key={g.id} className="strat-sec">
                <div className="strat-sech">{g.label}</div>
                <div className="strat-grid">
                  {list.map((f) => {
                    const isMod = changedKeys.has(f.k);
                    const inactiveNote = f.inactiveWhen?.(draft) || null;
                    return (
                      <div
                        key={f.k}
                        className={`strat-field${isMod ? " mod" : ""}${inactiveNote ? " dim" : ""}${f.kind === "regimes" ? " span2" : ""}`}
                      >
                        <div className="strat-ftop">
                          <div className="strat-fmeta">
                            <span className="strat-flabel">
                              {f.label}
                              {isMod && <span className="strat-moddot"> · modified</span>}
                              {inactiveNote && <span className="strat-inact"> · {inactiveNote}</span>}
                            </span>
                            <span className="strat-fhelp">{f.help}</span>
                          </div>
                          <div className="strat-fctl">{renderControl(f)}</div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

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
            disabled={busy || !changed.length || openTrades > 0}
            data-tip={openTrades > 0 ? "Close open bot trades first" : undefined}
            onClick={apply}
          >
            {busy ? "Applying…" : `Apply${changed.length ? ` ${changed.length} change${changed.length > 1 ? "s" : ""}` : ""}`}
          </button>
          <button
            className="btn"
            type="button"
            disabled={busy || !changed.length}
            onClick={() => {
              setDraft(cur);
              setOnlyChanged(false);
              setMsg(null);
            }}
          >
            <RotateCcw size={13} /> Reset
          </button>
          <button className="btn ghost" type="button" onClick={() => setState({ modal: null })}>
            Close
          </button>
          {changed.length > 0 && (
            <span className="ml-auto text-xs-muted">
              Modified: {changed.map((f) => f.label).join(" · ")}
            </span>
          )}
        </div>
      </div>
    </Dialog>
  );
}
