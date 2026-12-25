"use client";
import { useId, useState } from "react";
import { fx, isNum, sg, ud } from "@/lib/format";
import { Seg, Sym } from "./ui";

export function formatEta(etaS?: number | null): string {
  if (!isNum(etaS)) return "";
  const s = Math.max(0, Math.round(Number(etaS)));
  if (s <= 60) return "due within 1m";
  if (s < 3600) return `next in ~${Math.ceil(s / 60)}m`;
  return `next in ~${(s / 3600).toFixed(1)}h`;
}

export function PendingLabelsEmpty({ horizon, pending, etaS }: { horizon?: number; pending?: number; etaS?: number | null }) {
  if (pending && pending > 0) {
    const eta = formatEta(etaS);
    return (
      <div className="empty">
        Awaiting horizon labels — <b className="amb">{pending}</b> decision{pending === 1 ? "" : "s"} pending{eta ? ` (${eta})` : ""}
      </div>
    );
  }
  return <div className="empty">Needs labelled decisions (each is scored {horizon || 120} min after it is made)</div>;
}

const pctStr = (x: any, d = 0) => (isNum(x) ? `${(100 * Number(x)).toFixed(d)}%` : "—");
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function BipolarBar({ value, max = 0.25, tip }: { value?: number | null; max?: number; tip?: string }) {
  const num = isNum(value) ? Number(value) : null;
  const pct = num === null ? 0 : Math.min(50, (Math.abs(num) / max) * 50);
  const pos = (num ?? 0) >= 0;
  return (
    <div className="ev-bipolar" data-tip={tip}>
      <span className="ev-bipolar-zero" />
      {num !== null && (
        <span
          className={`ev-bipolar-fill ${pos ? "up" : "dn"}`}
          style={pos ? { left: "50%", width: `${pct}%` } : { right: "50%", width: `${pct}%` }}
        />
      )}
    </div>
  );
}

function RadialGauge({ ratio, label, tone = "up" }: { ratio?: number | null; label: string; tone?: "up" | "dn" | "accent" }) {
  const r = 20;
  const c = 2 * Math.PI * r;
  const v = isNum(ratio) ? clamp01(Number(ratio)) : 0;
  const stroke = tone === "dn" ? "var(--down)" : tone === "accent" ? "var(--accent-hi)" : "var(--up)";
  return (
    <div className="ev-ring" data-tip={isNum(ratio) ? `${label}: ${(v * 100).toFixed(1)}%` : `${label}: —`}>
      <svg viewBox="0 0 52 52" width={52} height={52} aria-hidden="true">
        <circle cx={26} cy={26} r={r} fill="none" stroke="rgba(148, 163, 184, 0.14)" strokeWidth={5} />
        {isNum(ratio) && (
          <circle
            cx={26}
            cy={26}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth={5}
            strokeLinecap="round"
            strokeDasharray={`${v * c} ${c}`}
            transform="rotate(-90 26 26)"
          />
        )}
        <text x={26} y={29} textAnchor="middle" className="ev-ring-txt">
          {isNum(ratio) ? `${Math.round(v * 100)}%` : "—"}
        </text>
      </svg>
    </div>
  );
}

/* ================================================================ 1. Hero Visual Command Strip */
export function EvalHeroStrip({ m, venue }: { m: any; venue: { isLive: boolean; name: string; label: string } }) {
  const mq = m.model_quality || {};
  const ops = m.ops || {};
  const edge = m.edge || {};
  const t = m.trading || {};
  const acts = m.policy?.actions || {};
  const totalActs = (acts.long || 0) + (acts.short || 0) + (acts.flat || 0);
  const reqTotal = Math.max(0, Number(ops.requests || 0));
  const lab = Number(m.labelled || 0);
  const pend = Number(m.pending_labels || 0);
  const errs = Number(ops.error_count || 0);
  const denom = Math.max(1, lab + pend + errs);
  const etaStr = formatEta(m.next_label_eta_s);

  const lSkill = mq.long_bracket?.skill_vs_climatology;
  const sSkill = mq.short_bracket?.skill_vs_climatology;
  const lAuc = mq.long_bracket?.auc_target_first;
  const sAuc = mq.short_bracket?.auc_target_first;

  const p50 = isNum(ops.latency_ms_p50) ? Number(ops.latency_ms_p50) : null;
  const p90 = isNum(ops.latency_ms_p90) ? Number(ops.latency_ms_p90) : null;
  const p99 = isNum(ops.latency_ms_p99) ? Number(ops.latency_ms_p99) : null;
  const latMax = Math.max(2000, p99 || p90 || p50 || 2000);
  const okRate = reqTotal > 0 ? Number(ops.ok || 0) / reqTotal : null;

  const spR = edge.spearman_ev_vs_realised_r;
  const strictR = edge.strict_signals_mean_r;
  const exploreR = edge.exploration_signals_mean_r;

  return (
    <div className="eval-hero">
      {/* 1. Decision Funnel & Policy Split */}
      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Decision pipeline</span>
          <span className="ev-hsub">{reqTotal} req · {ops.ok || 0} ok</span>
        </div>
        <div className="ev-hbig">
          <span>{lab}</span>
          <span className="ev-hunit">labelled{pend > 0 ? ` · ${pend} pending` : ""}</span>
        </div>
        <div
          className="ev-stackbar"
          data-tip={`Labelled: ${lab} · Pending: ${pend}${etaStr ? ` (${etaStr})` : ""} · Errors: ${errs}`}
        >
          {lab > 0 && <span className="seg-up" style={{ width: `${(lab / denom) * 100}%` }} />}
          {pend > 0 && <span className="seg-warn" style={{ width: `${(pend / denom) * 100}%` }} />}
          {errs > 0 && <span className="seg-dn" style={{ width: `${(errs / denom) * 100}%` }} />}
        </div>
        <div className="ev-hfoot">
          <span>
            {totalActs > 0
              ? `Policy L ${acts.long || 0} · S ${acts.short || 0} · F ${acts.flat || 0}`
              : pend > 0 && etaStr
                ? etaStr
                : "No policy actions yet"}
          </span>
          {totalActs > 0 && (
            <span className="ev-minipill">
              <i style={{ width: `${((acts.long || 0) / totalActs) * 100}%`, background: "var(--up)" }} />
              <i style={{ width: `${((acts.short || 0) / totalActs) * 100}%`, background: "var(--down)" }} />
              <i style={{ width: `${((acts.flat || 0) / totalActs) * 100}%`, background: "var(--faint)" }} />
            </span>
          )}
        </div>
      </div>

      {/* 2. Calibration Skill & AUC */}
      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Bracket skill vs base</span>
          <span className="ev-hsub">&gt; 0 beats climatology</span>
        </div>
        <div className="ev-dual-rows">
          <div className="ev-dual-r">
            <span className="ev-lbl">Long</span>
            <BipolarBar value={lSkill} max={0.25} tip={`Long bracket skill: ${sg(lSkill, 3)} · AUC ${fx(lAuc, 3)}`} />
            <span className={`ev-val ${ud(lSkill)}`}>{sg(lSkill, 3)}</span>
          </div>
          <div className="ev-dual-r">
            <span className="ev-lbl">Short</span>
            <BipolarBar value={sSkill} max={0.25} tip={`Short bracket skill: ${sg(sSkill, 3)} · AUC ${fx(sAuc, 3)}`} />
            <span className={`ev-val ${ud(sSkill)}`}>{sg(sSkill, 3)}</span>
          </div>
        </div>
        <div className="ev-hfoot">
          <span>AUC target-first (0.50 = random)</span>
          <span className="mono">{fx(lAuc, 2)} / {fx(sAuc, 2)}</span>
        </div>
      </div>

      {/* 3. EV Edge & Signal Quality */}
      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Predicted EV edge</span>
          <span className="ev-hsub">n = {edge.n || 0} side-decisions</span>
        </div>
        <div className="ev-hbig">
          <span className={ud(spR)}>{isNum(spR) ? sg(spR, 3) : "—"}</span>
          <span className="ev-hunit">Spearman ρ(EV, R)</span>
        </div>
        <div className="ev-dual-rows compact">
          <div className="ev-dual-r">
            <span className="ev-lbl">Strict R</span>
            <BipolarBar value={strictR} max={0.6} tip={`Strict signals: n=${edge.strict_signals_n || 0} · mean ${sg(strictR, 3)}R · win ${pctStr(edge.strict_signals_win_rate)}`} />
            <span className={`ev-val ${ud(strictR)}`}>{isNum(strictR) ? `${sg(strictR, 2)}R` : "—"}</span>
          </div>
          <div className="ev-dual-r">
            <span className="ev-lbl">Explore R</span>
            <BipolarBar value={exploreR} max={0.6} tip={`Explore signals: n=${edge.exploration_signals_n || 0} · mean ${sg(exploreR, 3)}R · win ${pctStr(edge.exploration_signals_win_rate)}`} />
            <span className={`ev-val ${ud(exploreR)}`}>{isNum(exploreR) ? `${sg(exploreR, 2)}R` : "—"}</span>
          </div>
        </div>
      </div>

      {/* 4. Latency & Operational Health */}
      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Latency & reliability</span>
          <span className="ev-hsub">OK {pctStr(okRate, 1)} · err {fx(100 * (ops.error_rate || 0), 1)}%</span>
        </div>
        <div className="ev-hbig">
          <span>{p50 !== null ? `${fx(p50, 0)} ms` : "—"}</span>
          <span className="ev-hunit">p50{p90 !== null ? ` · p90 ${fx(p90, 0)}` : ""}</span>
        </div>
        <div
          className="ev-ruler"
          data-tip={`Latency p50: ${p50 ?? "—"}ms · p90: ${p90 ?? "—"}ms · p99: ${p99 ?? "—"}ms`}
        >
          <span className="ev-ruler-track" />
          {p50 !== null && <span className="ev-ruler-dot p50" style={{ left: `${clamp01(p50 / latMax) * 100}%` }} />}
          {p90 !== null && <span className="ev-ruler-dot p90" style={{ left: `${clamp01(p90 / latMax) * 100}%` }} />}
          {p99 !== null && <span className="ev-ruler-dot p99" style={{ left: `${clamp01(p99 / latMax) * 100}%` }} />}
        </div>
        <div className="ev-hfoot">
          <span>p99 {p99 !== null ? `${fx(p99, 0)} ms` : "—"} · issues {ops.responses_with_issues || 0}</span>
          <span>{isNum(ops.input_tokens_mean) ? `~${fx(ops.input_tokens_mean, 0)} tok` : "—"}</span>
        </div>
      </div>

      {/* 5. Trading Net PnL & Win Rate Ring */}
      <div className="eval-hcard eval-hcard-pnl">
        <div className="ev-hpnl-body">
          <div className="ev-hpnl-main">
            <div className="ev-ht">
              <span>{venue.isLive ? "Live Futures" : "Testnet"} net PnL</span>
            </div>
            <div className="ev-hbig">
              <span className={ud(t.net_pnl_usdt)}>{t.closed ? `${sg(t.net_pnl_usdt)}` : "0.00"}</span>
              <span className="ev-hunit">USDT</span>
            </div>
            <div className="ev-hfoot">
              <span>
                {t.closed} trade{t.closed === 1 ? "" : "s"} · PF {fx(t.profit_factor, 2)} · DD {fx(t.max_drawdown_usdt)}
              </span>
            </div>
          </div>
          <RadialGauge
            ratio={t.win_rate}
            label="Win rate"
            tone={isNum(t.win_rate) && Number(t.win_rate) < 0.4 ? "dn" : "up"}
          />
        </div>
        {t.realism_trades > 0 && (
          <div className="ev-hnote">
            Binance {sg(t.venue_pnl_usdt)} − realism {fx(t.realism_adj_usdt)} USDT
          </div>
        )}
      </div>
    </div>
  );
}

/* ================================================================ 2. Interactive Calibration Curves (Long / Short / Both) */
export function CalibrationCurvePanel({
  longCal,
  shortCal,
  horizon,
  pending,
  etaS,
}: {
  longCal: any;
  shortCal: any;
  horizon?: number;
  pending?: number;
  etaS?: number | null;
}) {
  const [mode, setMode] = useState<"both" | "long" | "short">("both");
  const hasL = Boolean(longCal?.bins?.length);
  const hasS = Boolean(shortCal?.bins?.length);

  if (!hasL && !hasS) {
    return <PendingLabelsEmpty horizon={horizon} pending={pending} etaS={etaS} />;
  }

  const showL = (mode === "both" || mode === "long") && hasL;
  const showS = (mode === "both" || mode === "short") && hasS;

  const W = 540, H = 266, PL = 42, PR = 20, PT = 16, PB = 58;
  const plotW = W - PL - PR;
  const plotH = H - PT - PB;
  const x = (v: number) => PL + clamp01(v) * plotW;
  const y = (v: number) => PT + (1 - clamp01(v)) * plotH;

  const lBins: any[] = hasL ? [...longCal.bins].sort((a, b) => a.mean_pred - b.mean_pred) : [];
  const sBins: any[] = hasS ? [...shortCal.bins].sort((a, b) => a.mean_pred - b.mean_pred) : [];
  const mxN = Math.max(1, ...lBins.map((b) => b.n), ...sBins.map((b) => b.n));

  const bandPoly = [
    `${x(0)},${y(0.05)}`,
    `${x(0.95)},${y(1)}`,
    `${x(1)},${y(1)}`,
    `${x(1)},${y(0.95)}`,
    `${x(0.05)},${y(0)}`,
    `${x(0)},${y(0)}`,
  ].join(" ");

  const toPath = (bins: any[]) =>
    bins.map((b, i) => `${i === 0 ? "M" : "L"}${x(b.mean_pred).toFixed(1)},${y(b.observed).toFixed(1)}`).join(" ");

  const densityY0 = H - 22;
  const densityH = 18;

  return (
    <div className="ev-cal-wrap">
      <div className="ev-subbar">
        <Seg
          label="Calibration curve series"
          value={mode}
          onChange={setMode}
          options={[
            { v: "both", label: "Long + Short" },
            { v: "long", label: "Long only", disabled: !hasL },
            { v: "short", label: "Short only", disabled: !hasS },
          ]}
        />
        <div className="ev-cal-metrics">
          {hasL && (
            <span className="ev-leg">
              <i className="sw" style={{ background: "var(--up)" }} />
              Long ECE <b className="mono">{fx(longCal.ece, 3)}</b>
            </span>
          )}
          {hasS && (
            <span className="ev-leg">
              <i className="sw" style={{ background: "var(--info)" }} />
              Short ECE <b className="mono">{fx(shortCal.ece, 3)}</b>
            </span>
          )}
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
        {/* ±5pp ideal corridor */}
        <polygon points={bandPoly} fill="color-mix(in srgb, var(--accent-hi) 7%, transparent)" />
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(1)} stroke="var(--line-2)" />
            <line x1={x(0)} x2={x(1)} y1={y(t)} y2={y(t)} stroke="var(--line-2)" />
            <text x={x(t)} y={y(0) + 14} textAnchor="middle">{Math.round(t * 100)}%</text>
            <text x={PL - 8} y={y(t) + 3} textAnchor="end">{Math.round(t * 100)}%</text>
          </g>
        ))}
        {/* Ideal calibration diagonal */}
        <line x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} stroke="var(--faint)" strokeDasharray="4 4" strokeWidth={1.2} />
        <text x={x(0.86)} y={y(0.92)} textAnchor="middle" fill="var(--muted)">y = x ideal (±5pp band)</text>

        {/* Long series */}
        {showL && (
          <g>
            {lBins.map((b) => (
              <line
                key={`ls-${b.bin}`}
                x1={x(b.mean_pred)}
                x2={x(b.mean_pred)}
                y1={y(b.mean_pred)}
                y2={y(b.observed)}
                stroke="rgba(46, 224, 165, 0.36)"
                strokeWidth={1.4}
              />
            ))}
            {lBins.length > 1 && (
              <path d={toPath(lBins)} fill="none" stroke="var(--up)" strokeWidth={2.2} strokeLinejoin="round" />
            )}
            {lBins.map((b) => {
              const gap = (b.observed - b.mean_pred) * 100;
              return (
                <circle
                  key={`lc-${b.bin}`}
                  cx={x(b.mean_pred)}
                  cy={y(b.observed)}
                  r={4.2 + 5.8 * Math.sqrt(b.n / mxN)}
                  fill="var(--up)"
                  fillOpacity={0.9}
                  stroke="var(--svg-cutout)"
                  strokeWidth={2}
                  data-tip={`Long target first · predicted ${(100 * b.mean_pred).toFixed(1)}% → observed ${(100 * b.observed).toFixed(1)}% (${gap >= 0 ? "+" : ""}${gap.toFixed(1)}pp)\nn = ${b.n}`}
                />
              );
            })}
          </g>
        )}

        {/* Short series */}
        {showS && (
          <g>
            {sBins.map((b) => (
              <line
                key={`ss-${b.bin}`}
                x1={x(b.mean_pred)}
                x2={x(b.mean_pred)}
                y1={y(b.mean_pred)}
                y2={y(b.observed)}
                stroke="color-mix(in srgb, var(--info) 38%, transparent)"
                strokeWidth={1.4}
              />
            ))}
            {sBins.length > 1 && (
              <path d={toPath(sBins)} fill="none" stroke="var(--info)" strokeWidth={2.2} strokeLinejoin="round" />
            )}
            {sBins.map((b) => {
              const gap = (b.observed - b.mean_pred) * 100;
              return (
                <circle
                  key={`sc-${b.bin}`}
                  cx={x(b.mean_pred)}
                  cy={y(b.observed)}
                  r={4.2 + 5.8 * Math.sqrt(b.n / mxN)}
                  fill="var(--info)"
                  fillOpacity={0.88}
                  stroke="var(--svg-cutout)"
                  strokeWidth={2}
                  data-tip={`Short target first · predicted ${(100 * b.mean_pred).toFixed(1)}% → observed ${(100 * b.observed).toFixed(1)}% (${gap >= 0 ? "+" : ""}${gap.toFixed(1)}pp)\nn = ${b.n}`}
                />
              );
            })}
          </g>
        )}

        {/* Sample density strip along bottom */}
        <line x1={PL} x2={W - PR} y1={densityY0} y2={densityY0} stroke="var(--line)" />
        <text x={PL - 8} y={densityY0 - 4} textAnchor="end" fontSize={9}>n</text>
        {showL &&
          lBins.map((b) => {
            const bh = Math.max(2, (b.n / mxN) * densityH);
            return (
              <rect
                key={`ld-${b.bin}`}
                x={x(b.mean_pred) - (showS ? 5 : 4)}
                y={densityY0 - bh}
                width={showS ? 4.5 : 8}
                height={bh}
                rx={1.5}
                fill="var(--up)"
                opacity={0.55}
                data-tip={`Long bin n = ${b.n} at ${(100 * b.mean_pred).toFixed(0)}%`}
              />
            );
          })}
        {showS &&
          sBins.map((b) => {
            const bh = Math.max(2, (b.n / mxN) * densityH);
            return (
              <rect
                key={`sd-${b.bin}`}
                x={x(b.mean_pred) + (showL ? 1 : -4)}
                y={densityY0 - bh}
                width={showL ? 4.5 : 8}
                height={bh}
                rx={1.5}
                fill="var(--info)"
                opacity={0.55}
                data-tip={`Short bin n = ${b.n} at ${(100 * b.mean_pred).toFixed(0)}%`}
              />
            );
          })}
        <text x={W / 2} y={H - 4} textAnchor="middle">
          predicted P(target first) → · bubble size &amp; bottom bars = sample count
        </text>
      </svg>
    </div>
  );
}

/* ================================================================ 3. Predicted EV → Realised R Column + Trend Chart */
export function EvMonotonicityVisual({
  items,
  spearmanR,
  horizon,
  pending,
  etaS,
}: {
  items: any[];
  spearmanR?: number | null;
  horizon?: number;
  pending?: number;
  etaS?: number | null;
}) {
  if (!items?.length) return <PendingLabelsEmpty horizon={horizon} pending={pending} etaS={etaS} />;
  const W = 440, H = 204, PL = 42, PR = 16, PT = 20, PB = 34;
  const vals = items.map((d) => Number(d.mean_realised_r || 0));
  const minV = Math.min(0, ...vals);
  const maxV = Math.max(0.08, ...vals);
  const span = Math.max(0.15, maxV - minV) * 1.18;
  const lo = minV < 0 ? minV * 1.18 : 0;
  const hi = lo + span;
  const y = (v: number) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const y0 = y(0);
  const slotW = (W - PL - PR) / items.length;
  const bw = Math.min(54, Math.max(22, slotW * 0.56));
  const pts = items.map((d, i) => ({
    cx: PL + slotW * (i + 0.5),
    cy: y(Number(d.mean_realised_r || 0)),
    v: Number(d.mean_realised_r || 0),
    d,
  }));
  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.cx.toFixed(1)},${p.cy.toFixed(1)}`).join(" ");

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
        <line x1={PL} x2={W - PR} y1={y0} y2={y0} stroke="var(--faint)" strokeDasharray="3 3" />
        <text x={PL - 7} y={y0 + 3} textAnchor="end">0.00R</text>
        <text x={PL - 7} y={PT + 6} textAnchor="end">{sg(hi, 2)}R</text>
        {lo < 0 && <text x={PL - 7} y={H - PB} textAnchor="end">{sg(lo, 2)}R</text>}
        {pts.map(({ cx, cy, v, d }, i) => {
          const top = v >= 0 ? cy : y0;
          const h = Math.max(3, Math.abs(y0 - cy));
          const x0 = cx - bw / 2;
          return (
            <g key={i}>
              <rect
                x={x0}
                y={top}
                width={bw}
                height={h}
                rx={4}
                fill={v >= 0 ? "var(--up)" : "var(--down)"}
                fillOpacity={0.72}
                data-tip={`${d.ev_bucket}: mean ${sg(v, 3)}R · n = ${d.n} side-decisions`}
              />
              <text
                x={cx}
                y={v >= 0 ? Math.max(12, cy - 6) : Math.min(H - PB - 4, cy + 13)}
                textAnchor="middle"
                style={{ fill: v >= 0 ? "var(--up)" : "var(--down)", fontWeight: 600 }}
              >
                {sg(v, 2)}R
              </text>
              <text x={cx} y={H - 16} textAnchor="middle">{d.ev_bucket}</text>
              <text x={cx} y={H - 4} textAnchor="middle" style={{ fill: "var(--faint)", fontSize: "9.5px" }}>
                n={d.n}
              </text>
            </g>
          );
        })}
        {pts.length > 1 && (
          <path d={linePath} fill="none" stroke="var(--text)" strokeWidth={1.6} strokeOpacity={0.75} pointerEvents="none" />
        )}
        {pts.map((p, i) => (
          <circle key={`pt-${i}`} cx={p.cx} cy={p.cy} r={3.5} fill="var(--svg-cutout)" stroke="var(--text)" strokeWidth={1.6} pointerEvents="none" />
        ))}
      </svg>
      <div className="muted">
        Higher predicted EV buckets should rise monotonically left → right · Spearman ρ = <b className={ud(spearmanR)}>{isNum(spearmanR) ? sg(spearmanR, 3) : "—"}</b>
      </div>
    </>
  );
}

/* ================================================================ 4. PIT Histogram with Uniform Corridor */
export function PitHistogramVisual({ pit, horizon, pending, etaS }: { pit?: number[] | null; horizon?: number; pending?: number; etaS?: number | null }) {
  const total = Array.isArray(pit) ? pit.reduce((a, b) => a + b, 0) : 0;
  if (!pit?.length || total === 0) return <PendingLabelsEmpty horizon={horizon} pending={pending} etaS={etaS} />;
  const shares = pit.map((n) => (n / total) * 100);
  const W = 440, H = 204, PL = 38, PR = 16, PT = 18, PB = 32;
  const maxPct = Math.max(35, ...shares) * 1.08;
  const bw = (W - PL - PR) / shares.length;
  const y = (pct: number) => H - PB - (pct / maxPct) * (H - PT - PB);
  const y20 = y(20);
  const y15 = y(15);
  const y25 = y(25);

  const edgeAvg = (shares[0] + shares[4]) / 2;
  const midAvg = (shares[1] + shares[2] + shares[3]) / 3;
  const maxDev = Math.max(...shares.map((s) => Math.abs(s - 20)));
  const shape =
    total < 15
      ? "small sample"
      : maxDev <= 6
        ? "near-uniform (well calibrated)"
        : edgeAvg > midAvg + 6
          ? "U-shaped (overconfident)"
          : midAvg > edgeAvg + 6
            ? "hump-shaped (underconfident)"
            : shares[0] > shares[4] + 8
              ? "left-skewed"
              : "right-skewed";

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
        {/* 15-25% ideal tolerance band */}
        <rect x={PL} y={y25} width={W - PL - PR} height={Math.max(0, y15 - y25)} fill="color-mix(in srgb, var(--accent-hi) 9%, transparent)" />
        {[0, 20, 40].filter((t) => t <= maxPct + 2).map((t) => (
          <g key={t}>
            <line
              x1={PL}
              x2={W - PR}
              y1={y(t)}
              y2={y(t)}
              stroke={t === 20 ? "var(--accent-hi)" : "var(--line-2)"}
              strokeDasharray={t === 20 ? "4 4" : undefined}
              strokeOpacity={t === 20 ? 0.65 : 1}
            />
            <text x={PL - 7} y={y(t) + 3} textAnchor="end">{t}%</text>
          </g>
        ))}
        {shares.map((pct, i) => {
          const barH = Math.max(3, y(0) - y(pct));
          const x0 = PL + i * bw + 10;
          const w0 = Math.max(16, bw - 20);
          const diff = Math.abs(pct - 20);
          const color = diff <= 6 ? "var(--accent-hi)" : diff <= 12 ? "var(--warn)" : "var(--down)";
          return (
            <g key={i}>
              <rect
                x={x0}
                y={y(pct)}
                width={w0}
                height={barH}
                rx={4}
                fill={color}
                fillOpacity={0.82}
                data-tip={`Q${i + 1}: ${pct.toFixed(1)}% (${pit[i]}/${total}) · ideal uniform = 20%`}
              />
              <text x={x0 + w0 / 2} y={Math.max(12, y(pct) - 5)} textAnchor="middle" style={{ fill: color, fontWeight: 600 }}>
                {pct.toFixed(0)}%
              </text>
              <text x={x0 + w0 / 2} y={H - 16} textAnchor="middle">Q{i + 1}</text>
              <text x={x0 + w0 / 2} y={H - 4} textAnchor="middle" style={{ fill: "var(--faint)", fontSize: "9.5px" }}>
                n={pit[i]}
              </text>
            </g>
          );
        })}
        <text x={W - PR} y={y20 - 5} textAnchor="end" style={{ fill: "var(--accent-hi)" }}>20% uniform ideal</text>
      </svg>
      <div className="muted">
        Distribution shape: <b className="amb">{shape}</b> · flat near 20% = calibrated
      </div>
    </>
  );
}

/* ================================================================ 5. Cumulative PnL & Drawdown + Trading Breakdowns */
export function TradingPerformanceVisual({ t, venueName }: { t: any; venueName: string }) {
  const uid = useId().replace(/:/g, "");
  const curve: any[] = t.equity_curve || [];
  const hasTrades = t.closed > 0;

  if (!hasTrades) {
    const attempts = Object.entries<number>(t.attempts_by_status || {});
    return (
      <div className="empty">
        <div>No closed {venueName} trades match the active filters</div>
        {attempts.length > 0 && (
          <div className="muted" style={{ marginTop: 6 }}>
            Attempts: {attempts.map(([k, v]) => `${k} ${v}`).join(" · ")}
          </div>
        )}
      </div>
    );
  }

  // Build points starting at trade 0 = $0.00
  const ptsRaw = [
    { idx: 0, cum: 0, dd: 0, pnl: 0, symbol: "", side: "", r: null, reason: null },
    ...curve.map((p, i) => ({
      idx: i + 1,
      cum: Number(p.cum_pnl || 0),
      dd: Number(p.dd || 0),
      pnl: Number(p.pnl || 0),
      symbol: p.symbol,
      side: p.side,
      r: p.r,
      reason: p.reason,
    })),
  ];

  // Fallback if equity_curve wasn't populated (shouldn't happen)
  if (ptsRaw.length === 1) {
    ptsRaw.push({ idx: 1, cum: Number(t.net_pnl_usdt || 0), dd: Number(t.max_drawdown_usdt || 0), pnl: Number(t.net_pnl_usdt || 0), symbol: "", side: "", r: t.avg_r, reason: null });
  }

  const W = 560, H = 224, PL = 52, PR = 18, PT = 18, PB = 42;
  const cums = ptsRaw.map((p) => p.cum);
  const minC = Math.min(0, ...cums);
  const maxC = Math.max(0, ...cums);
  const pad = Math.max(2, (maxC - minC) * 0.14);
  const lo = minC - (minC < 0 ? pad : pad * 0.3);
  const hi = maxC + (maxC > 0 ? pad : pad * 0.3);
  const nMax = Math.max(1, ptsRaw.length - 1);
  const x = (i: number) => PL + (i / nMax) * (W - PL - PR);
  const y = (v: number) => PT + ((hi - v) / Math.max(0.01, hi - lo)) * (H - PT - PB);
  const y0 = y(0);

  const lineD = ptsRaw.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.idx).toFixed(1)},${y(p.cum).toFixed(1)}`).join(" ");
  const areaD = `${lineD} L${x(nMax).toFixed(1)},${y0.toFixed(1)} L${x(0).toFixed(1)},${y0.toFixed(1)} Z`;

  const sideEntries = Object.entries<any>(t.by_side || {});
  const modeEntries = Object.entries<any>(t.by_mode || {});
  const reasonEntries = Object.entries<number>(t.by_reason || {}).sort((a, b) => b[1] - a[1]);
  const reasonTotal = Math.max(1, reasonEntries.reduce((s, [, c]) => s + c, 0));
  const maxSideAbs = Math.max(1, ...sideEntries.map(([, v]) => Math.abs(v.pnl || 0)));
  const maxModeAbs = Math.max(1, ...modeEntries.map(([, v]) => Math.abs(v.pnl || 0)));

  const reasonColor = (rsn: string) => {
    if (rsn === "target") return "var(--up)";
    if (rsn === "stop") return "var(--down)";
    if (rsn === "horizon") return "var(--warn)";
    return "var(--accent-hi)";
  };

  return (
    <div className="ev-pnl-grid">
      <div className="ev-pnl-chart">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
          <defs>
            <clipPath id={`clip-up-${uid}`}>
              <rect x={PL} y={PT} width={W - PL - PR} height={Math.max(0, y0 - PT)} />
            </clipPath>
            <clipPath id={`clip-dn-${uid}`}>
              <rect x={PL} y={y0} width={W - PL - PR} height={Math.max(0, H - PB - y0)} />
            </clipPath>
            <linearGradient id={`grad-up-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2ee0a5" stopOpacity={0.34} />
              <stop offset="100%" stopColor="#2ee0a5" stopOpacity={0.03} />
            </linearGradient>
            <linearGradient id={`grad-dn-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f46b65" stopOpacity={0.04} />
              <stop offset="100%" stopColor="#f46b65" stopOpacity={0.34} />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines */}
          {[hi, 0, lo].map((v, idx) => (
            <g key={idx}>
              <line
                x1={PL}
                x2={W - PR}
                y1={y(v)}
                y2={y(v)}
                stroke={v === 0 ? "var(--faint)" : "var(--line-2)"}
                strokeDasharray={v === 0 ? "4 4" : undefined}
              />
              <text x={PL - 8} y={y(v) + 3} textAnchor="end">
                {v === 0 ? "$0" : `${sg(v, Math.abs(v) >= 100 ? 0 : 1)}`}
              </text>
            </g>
          ))}

          {/* Positive & Negative clipped area fills */}
          <path d={areaD} fill={`url(#grad-up-${uid})`} clipPath={`url(#clip-up-${uid})`} />
          <path d={areaD} fill={`url(#grad-dn-${uid})`} clipPath={`url(#clip-dn-${uid})`} />
          <path d={lineD} fill="none" stroke={t.net_pnl_usdt >= 0 ? "var(--up)" : "var(--down)"} strokeWidth={2.2} strokeLinejoin="round" />

          {/* Trade markers */}
          {ptsRaw.slice(1).map((p) => {
            const win = p.pnl >= 0;
            const rStr = isNum(p.r) ? ` (${sg(p.r, 2)}R)` : "";
            return (
              <circle
                key={p.idx}
                cx={x(p.idx)}
                cy={y(p.cum)}
                r={ptsRaw.length > 40 ? 2.8 : 4}
                fill={win ? "var(--up)" : "var(--down)"}
                stroke="var(--svg-cutout)"
                strokeWidth={1.5}
                data-tip={`#${p.idx} ${p.symbol} ${p.side}\nPnL: ${sg(p.pnl)} USDT${rStr}\nCumulative: ${sg(p.cum)} USDT · DD -${fx(p.dd)}${p.reason ? `\nExit: ${p.reason}` : ""}`}
              />
            );
          })}

          <text x={PL} y={H - 12} textAnchor="start">Trade #1</text>
          <text x={W - PR} y={H - 12} textAnchor="end">
            #{nMax} · Net {sg(t.net_pnl_usdt)} USDT · Max DD -{fx(t.max_drawdown_usdt)}
          </text>
        </svg>
      </div>

      <div className="ev-pnl-side">
        {/* Side & Mode breakdown bars */}
        <div className="ev-bk-group">
          <div className="ev-bk-title">Side performance</div>
          {sideEntries.map(([side, v]) => (
            <div className="ev-bk-row" key={side} data-tip={`${side}: ${v.n} trades · ${v.wins} wins (${((v.wins / Math.max(1, v.n)) * 100).toFixed(0)}%) · ${sg(v.pnl)} USDT`}>
              <span className={`ev-bk-name ${side === "long" ? "up" : "dn"}`}>{side}</span>
              <div className="ev-bk-track">
                <span
                  className={v.pnl >= 0 ? "up" : "dn"}
                  style={{ width: `${Math.max(4, (Math.abs(v.pnl) / maxSideAbs) * 100)}%` }}
                />
              </div>
              <span className={`ev-bk-val mono ${ud(v.pnl)}`}>{sg(v.pnl)}</span>
              <span className="ev-bk-meta">{v.n}t · {((v.wins / Math.max(1, v.n)) * 100).toFixed(0)}%</span>
            </div>
          ))}
        </div>

        <div className="ev-bk-group">
          <div className="ev-bk-title">Signal mode</div>
          {modeEntries.map(([mode, v]) => (
            <div className="ev-bk-row" key={mode} data-tip={`${mode}: ${v.n} trades · win ${(100 * v.win_rate).toFixed(0)}% · ${sg(v.pnl)} USDT`}>
              <span className="ev-bk-name">{mode}</span>
              <div className="ev-bk-track">
                <span
                  className={v.pnl >= 0 ? "up" : "dn"}
                  style={{ width: `${Math.max(4, (Math.abs(v.pnl) / maxModeAbs) * 100)}%` }}
                />
              </div>
              <span className={`ev-bk-val mono ${ud(v.pnl)}`}>{sg(v.pnl)}</span>
              <span className="ev-bk-meta">{v.n}t · {(100 * v.win_rate).toFixed(0)}%</span>
            </div>
          ))}
        </div>

        <div className="ev-bk-group">
          <div className="ev-bk-title">Exit reasons</div>
          <div className="ev-stackbar" style={{ height: 10 }}>
            {reasonEntries.map(([rsn, cnt]) => (
              <span
                key={rsn}
                style={{ width: `${(cnt / reasonTotal) * 100}%`, background: reasonColor(rsn) }}
                data-tip={`${rsn}: ${cnt} (${((cnt / reasonTotal) * 100).toFixed(0)}%)`}
              />
            ))}
          </div>
          <div className="ev-leg-row">
            {reasonEntries.map(([rsn, cnt]) => (
              <span className="ev-leg" key={rsn}>
                <i className="sw" style={{ background: reasonColor(rsn) }} />
                {rsn} <b className="mono">{cnt}</b>
              </span>
            ))}
          </div>
        </div>

        <div className="ev-stat-grid">
          <div><span>Fees</span><b className="mono">{fx(t.fees_usdt)} USDT</b></div>
          <div><span>Avg R / EV</span><b className={`mono ${ud(t.avg_r)}`}>{sg(t.avg_r, 2)}R / {sg(t.avg_predicted_ev_r, 2)}R</b></div>
          <div><span>Profit factor</span><b className="mono">{fx(t.profit_factor, 2)}</b></div>
          <div><span>Win rate</span><b className="mono">{pctStr(t.win_rate, 1)}</b></div>
          {t.realism_trades > 0 && (
            <>
              <div><span>Binance PnL</span><b className={`mono ${ud(t.venue_pnl_usdt)}`}>{sg(t.venue_pnl_usdt)}</b></div>
              <div><span>Realism / Fund</span><b className="mono">-{fx(t.realism_adj_usdt)} / {sg(t.funding_usdt)}</b></div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ================================================================ 6. Per-Question Scores Visual Matrix */
export function QuestionScoresVisual({
  mq,
  horizon,
  pending,
  etaS,
}: {
  mq: any;
  horizon?: number;
  pending?: number;
  etaS?: number | null;
}) {
  const rows: { name: string; n: number; metric: string; score: number; clim: number; unif?: number; skill: number | null; extra: string }[] = [];
  const pushMulti = (q: any, key: "brier" | "rps", label: string) => {
    if (!q?.n) return;
    rows.push({
      name: q.name,
      n: q.n,
      metric: label,
      score: Number(q[key] || 0),
      clim: Number(q[`${key}_climatology`] || 0),
      unif: isNum(q[`${key}_uniform`]) ? Number(q[`${key}_uniform`]) : undefined,
      skill: isNum(q.skill_vs_climatology) ? Number(q.skill_vs_climatology) : null,
      extra: `acc ${fx(q.accuracy_argmax, 2)} / maj ${fx(q.accuracy_majority_baseline, 2)}`,
    });
  };
  const pushBin = (q: any) => {
    if (!q?.n) return;
    rows.push({
      name: q.name,
      n: q.n,
      metric: "Brier",
      score: Number(q.brier || 0),
      clim: Number(q.brier_climatology || 0),
      skill: isNum(q.skill_vs_climatology) ? Number(q.skill_vs_climatology) : null,
      extra: `AUC ${fx(q.auc, 3)}`,
    });
  };

  pushMulti(mq.long_bracket, "brier", "Brier");
  pushMulti(mq.short_bracket, "brier", "Brier");
  pushMulti(mq.return_distribution, "rps", "RPS");
  pushMulti(mq.regime, "brier", "Brier");
  pushBin(mq.direction);
  pushBin(mq.big_move);
  pushBin(mq.mean_reversion);

  if (!rows.length) return <PendingLabelsEmpty horizon={horizon} pending={pending} etaS={etaS} />;
  const maxErr = Math.max(0.4, ...rows.map((r) => Math.max(r.score, r.clim, r.unif || 0))) * 1.05;

  return (
    <div className="ev-qlist">
      {rows.map((r) => {
        const beats = r.score <= r.clim;
        return (
          <div
            className="ev-qrow"
            key={r.name}
            data-tip={`${r.name} (n=${r.n})\n${r.metric}: ${fx(r.score, 4)} vs climatology ${fx(r.clim, 4)}${r.unif ? ` · uniform ${fx(r.unif, 4)}` : ""}\nSkill: ${sg(r.skill, 3)} · ${r.extra}`}
          >
            <div className="ev-qhead">
              <span className="amb ev-qname">{r.name}</span>
              <span className="ev-qmeta">n={r.n} · {r.extra}</span>
              <span className={`ev-qskill mono ${ud(r.skill)}`}>{sg(r.skill, 3)}</span>
            </div>
            <div className="ev-qtracks">
              <div className="ev-qbar">
                <span
                  className={`ev-qfill ${beats ? "up" : "dn"}`}
                  style={{ width: `${clamp01(r.score / maxErr) * 100}%` }}
                />
                <span
                  className="ev-qtick clim"
                  style={{ left: `${clamp01(r.clim / maxErr) * 100}%` }}
                  title={`Climatology ${fx(r.clim, 4)}`}
                />
                {r.unif !== undefined && (
                  <span
                    className="ev-qtick unif"
                    style={{ left: `${clamp01(r.unif / maxErr) * 100}%` }}
                    title={`Uniform ${fx(r.unif, 4)}`}
                  />
                )}
              </div>
              <span className="ev-qnums mono">
                {r.metric} <b>{fx(r.score, 3)}</b> <span className="muted">/ {fx(r.clim, 3)}</span>
              </span>
            </div>
          </div>
        );
      })}
      <div className="ev-leg-row" style={{ marginTop: 4 }}>
        <span className="ev-leg"><i className="sw" style={{ background: "var(--up)" }} />Bar = model error (lower is better)</span>
        <span className="ev-leg"><i className="sw tick-c" />White tick = climatology</span>
        <span className="ev-leg"><i className="sw tick-u" />Dashed = uniform</span>
      </div>
    </div>
  );
}

/* ================================================================ 7. Model vs Base Rates Dumbbell & Blend Weight Chart */
export function BaseRateDumbbellVisual({
  vb,
  cw,
  horizon,
  pending,
  etaS,
}: {
  vb: Record<string, any>;
  cw: any;
  horizon?: number;
  pending?: number;
  etaS?: number | null;
}) {
  const entries = Object.entries<any>(vb || {});
  if (!entries.length) return <PendingLabelsEmpty horizon={horizon} pending={pending} etaS={etaS} />;

  const maxB = Math.max(0.4, ...entries.map(([, r]) => Math.max(Number(r.brier_kairos || 0), Number(r.brier_base_rates || 0)))) * 1.12;
  const W = 440, rowH = 38, PT = 16, PB = 20, H = PT + entries.length * rowH + PB;
  const PL = 104, PR = 128; // right side for w slider + skill
  const xB = (v: number) => PL + clamp01(v / maxB) * (W - PL - PR);
  const wTrackX = W - PR + 24;
  const wTrackW = 86;

  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
        <text x={PL} y={10} textAnchor="start">0</text>
        <text x={PL + (W - PL - PR) / 2} y={10} textAnchor="middle">Brier (lower = better)</text>
        <text x={wTrackX + wTrackW / 2} y={10} textAnchor="middle">Weight w (0→1)</text>

        {entries.map(([k, r], i) => {
          const cy = PT + i * rowH + rowH * 0.52;
          const bm = Number(r.brier_kairos || 0);
          const bb = Number(r.brier_base_rates || 0);
          const xm = xB(bm);
          const xb = xB(bb);
          const beats = bm <= bb;
          const wObj = cw.weights?.[k];
          const wInUse = typeof wObj === "object" ? Number(wObj.model ?? 0.5) : Number(wObj ?? 0.5);
          const bestW = Number(r.best_w ?? 0.5);
          const fitted = Boolean(cw.report?.[k]?.fitted);

          return (
            <g
              key={k}
              data-tip={`${k} (n=${r.n})\nModel Brier: ${fx(bm, 4)} vs Base rates: ${fx(bb, 4)}\nSkill vs base: ${sg(r.kairos_skill_vs_base, 3)}\nw in use: ${fx(wInUse, 2)}${fitted ? " (fitted)" : " (prior)"} · best w: ${fx(bestW, 2)}`}
            >
              <line x1={PL} x2={W - PR} y1={cy} y2={cy} stroke="var(--line-2)" />
              <text x={PL - 8} y={cy + 3} textAnchor="end" style={{ fill: "var(--warn)", fontWeight: 600 }}>
                {k}
              </text>
              {/* Dumbbell stem */}
              <line
                x1={xb}
                x2={xm}
                y1={cy}
                y2={cy}
                stroke={beats ? "var(--up)" : "var(--down)"}
                strokeWidth={3}
                strokeLinecap="round"
              />
              {/* Base rate Brier (hollow amber dot) */}
              <circle cx={xb} cy={cy} r={4.5} fill="var(--svg-cutout)" stroke="var(--warn)" strokeWidth={2} />
              {/* Model Brier (solid dot) */}
              <circle cx={xm} cy={cy} r={5} fill={beats ? "var(--up)" : "var(--down)"} stroke="var(--svg-cutout)" strokeWidth={1.5} />
              <text
                x={Math.max(xm, xb) + 7}
                y={cy + 3}
                textAnchor="start"
                style={{ fill: beats ? "var(--up)" : "var(--down)", fontSize: "9.5px" }}
              >
                {sg(r.kairos_skill_vs_base, 3)}
              </text>

              {/* Weight slider 0 -> 1 */}
              <line x1={wTrackX} x2={wTrackX + wTrackW} y1={cy} y2={cy} stroke="rgba(148, 163, 184, 0.25)" strokeWidth={4} strokeLinecap="round" />
              <circle cx={wTrackX + clamp01(bestW) * wTrackW} cy={cy} r={4.5} fill="none" stroke="var(--accent-hi)" strokeWidth={1.5} />
              <circle cx={wTrackX + clamp01(wInUse) * wTrackW} cy={cy} r={4} fill="var(--text)" />
              <text x={wTrackX + wTrackW + 6} y={cy + 3} textAnchor="start" style={{ fontSize: "9.5px" }}>
                {fx(wInUse, 2)}{fitted ? "" : "*"}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="ev-leg-row" style={{ marginTop: 2 }}>
        <span className="ev-leg"><i className="sw" style={{ background: "var(--up)" }} />Solid = model Brier</span>
        <span className="ev-leg"><i className="sw ring-w" />Amber ring = base rates</span>
        <span className="ev-leg"><i className="sw dot-w" />White dot = w in use (* prior) · Teal ring = best w</span>
      </div>
    </>
  );
}

/* ================================================================ 8. Per-Market Quadrant Scatter + Clickable Ranked Bars */
export function MarketVisualPanel({
  perSymbol,
  activeSymbol,
  onToggleSymbol,
}: {
  perSymbol: any[];
  activeSymbol: string;
  onToggleSymbol: (sym: string) => void;
}) {
  if (!perSymbol?.length) {
    return <div className="empty">No decisions or trades match the active filters</div>;
  }

  const scatterPts = perSymbol
    .map((r) => {
      const skills = [r.skill_long, r.skill_short].filter(isNum).map(Number);
      const avgSkill = skills.length ? skills.reduce((a, b) => a + b, 0) / skills.length : null;
      return { ...r, avgSkill };
    })
    .filter((r) => r.avgSkill !== null || r.trades > 0);

  const showScatter = scatterPts.length >= 2 && scatterPts.some((p) => p.avgSkill !== null);
  const maxTrades = Math.max(1, ...perSymbol.map((r) => r.requests || r.trades || 1));
  const maxAbsPnl = Math.max(1, ...perSymbol.map((r) => Math.abs(r.net_pnl_usdt || 0)));

  const renderScatter = () => {
    if (!showScatter) return null;
    const W = 420, H = 228, PL = 46, PR = 20, PT = 22, PB = 34;
    const sks = scatterPts.map((p) => p.avgSkill ?? 0);
    const pnls = scatterPts.map((p) => Number(p.net_pnl_usdt || 0));
    const maxS = Math.max(0.08, ...sks.map((s) => Math.abs(s))) * 1.25;
    const maxP = Math.max(5, ...pnls.map((p) => Math.abs(p))) * 1.22;
    const x = (s: number) => PL + ((s + maxS) / (2 * maxS)) * (W - PL - PR);
    const y = (p: number) => PT + ((maxP - p) / (2 * maxP)) * (H - PT - PB);
    const zx = x(0);
    const zy = y(0);

    return (
      <div className="ev-sym-scatter">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
          {/* Top-right sweet spot (+Skill, +PnL) */}
          <rect x={zx} y={PT} width={Math.max(0, W - PR - zx)} height={Math.max(0, zy - PT)} fill="rgba(46, 224, 165, 0.05)" />
          <line x1={PL} x2={W - PR} y1={zy} y2={zy} stroke="#586e75" strokeDasharray="3 3" />
          <line x1={zx} x2={zx} y1={PT} y2={H - PB} stroke="#586e75" strokeDasharray="3 3" />
          <text x={W - PR - 4} y={PT + 11} textAnchor="end" style={{ fill: "var(--up)", opacity: 0.75 }}>+skill · +PnL</text>
          <text x={PL - 6} y={zy + 3} textAnchor="end">$0</text>
          <text x={PL - 6} y={PT + 8} textAnchor="end">+{fx(maxP, 0)}</text>
          <text x={PL - 6} y={H - PB} textAnchor="end">-{fx(maxP, 0)}</text>
          <text x={zx} y={H - 8} textAnchor="middle">avg skill 0</text>

          {scatterPts.map((p) => {
            const sk = p.avgSkill ?? 0;
            const pnl = Number(p.net_pnl_usdt || 0);
            const cx = x(sk);
            const cy = y(pnl);
            const r = 5 + 8 * Math.sqrt((p.requests || p.trades || 1) / maxTrades);
            const active = activeSymbol === p.symbol;
            const fill = pnl > 0 ? "var(--up)" : pnl < 0 ? "var(--down)" : sk >= 0 ? "var(--accent-hi)" : "var(--warn)";
            const shortSym = p.symbol.replace(/USDT$/, "");
            return (
              <g
                key={p.symbol}
                className="click"
                onClick={() => onToggleSymbol(p.symbol)}
                data-tip={`${p.symbol} (click to ${active ? "clear" : "filter"})\nRequests: ${p.requests} · Labelled: ${p.labelled}\nSkill L: ${sg(p.skill_long, 3)} · Skill S: ${sg(p.skill_short, 3)}\nTrades: ${p.trades} · Win: ${pctStr(p.win_rate)} · PnL: ${sg(p.net_pnl_usdt)} USDT`}
              >
                {active && <circle cx={cx} cy={cy} r={r + 4} fill="none" stroke="var(--accent-hi)" strokeWidth={2} />}
                <circle cx={cx} cy={cy} r={r} fill={fill} fillOpacity={0.78} stroke="var(--svg-cutout)" strokeWidth={1.6} />
                <text x={cx} y={cy - r - 4} textAnchor="middle" style={{ fill: active ? "var(--accent-hi)" : "var(--text)", fontWeight: active ? 700 : 500 }}>
                  {shortSym}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="muted" style={{ marginTop: 2 }}>Click any market bubble or row to toggle filter</div>
      </div>
    );
  };

  return (
    <div className={`ev-sym-wrap${showScatter ? " with-scatter" : ""}`}>
      {renderScatter()}
      <div className="table-scroll">
        <table className="t">
          <thead>
            <tr>
              <th>Market</th>
              <th className="r">Req</th>
              <th className="r">Lab / Pend</th>
              <th className="r">Skill L</th>
              <th className="r">Skill S</th>
              <th className="r">Trades</th>
              <th className="r">Win</th>
              <th className="r">Net PnL</th>
            </tr>
          </thead>
          <tbody>
            {perSymbol.map((row) => {
              const active = activeSymbol === row.symbol;
              const pnlPct = row.trades ? Math.min(100, (Math.abs(row.net_pnl_usdt || 0) / maxAbsPnl) * 100) : 0;
              return (
                <tr
                  key={row.symbol}
                  className={active ? "click sel" : "click"}
                  onClick={() => onToggleSymbol(row.symbol)}
                >
                  <td className="sym"><Sym symbol={row.symbol} size={14} /></td>
                  <td className="r">{row.requests}</td>
                  <td className="r">
                    {row.labelled} <span className="muted">/ {row.pending}</span>
                  </td>
                  <td className="r">
                    <div className="ev-inline-bar">
                      <BipolarBar value={row.skill_long} max={0.3} />
                      <span className={ud(row.skill_long)}>{sg(row.skill_long, 3)}</span>
                    </div>
                  </td>
                  <td className="r">
                    <div className="ev-inline-bar">
                      <BipolarBar value={row.skill_short} max={0.3} />
                      <span className={ud(row.skill_short)}>{sg(row.skill_short, 3)}</span>
                    </div>
                  </td>
                  <td className="r">{row.trades}</td>
                  <td className="r">{row.win_rate != null ? `${(100 * row.win_rate).toFixed(0)}%` : "—"}</td>
                  <td className="r">
                    {row.trades ? (
                      <div className="ev-inline-pnl">
                        <span className="ev-pnl-track">
                          <i className={row.net_pnl_usdt >= 0 ? "up" : "dn"} style={{ width: `${Math.max(6, pnlPct)}%` }} />
                        </span>
                        <span className={ud(row.net_pnl_usdt)}>{sg(row.net_pnl_usdt)}</span>
                      </div>
                    ) : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ================================================================ 9. Consistency, Operations & Execution Visual Panels */
function MeterRow({
  label,
  valueText,
  ratio,
  tone = "accent",
  tip,
}: {
  label: string;
  valueText: string;
  ratio?: number | null;
  tone?: "up" | "dn" | "warn" | "accent";
  tip?: string;
}) {
  const fillColor =
    tone === "up" ? "var(--up)" : tone === "dn" ? "var(--down)" : tone === "warn" ? "var(--warn)" : "var(--accent-hi)";
  return (
    <div className="ev-meter-row" data-tip={tip}>
      <div className="ev-meter-top">
        <span className="muted">{label}</span>
        <b className="mono">{valueText}</b>
      </div>
      <div className="ev-meter-track">
        {isNum(ratio) && (
          <span style={{ width: `${clamp01(Number(ratio)) * 100}%`, background: fillColor }} />
        )}
      </div>
    </div>
  );
}

export function ConsistencyVisualPanel({ cons }: { cons: any }) {
  const coh = cons.coherence_mean;
  const repSame = cons.repeat_identical_share;
  const mirFlip = cons.mirror_lean_flips_sign_share;
  const mirErr = cons.mirror_abs_error_mean;
  const repDiff = cons.repeat_max_abs_prob_diff_mean;
  return (
    <div className="ev-card-stack">
      <div className="ev-meters">
        <MeterRow
          label="Coherence mean"
          valueText={fx(coh, 3)}
          ratio={coh}
          tone={isNum(coh) && Number(coh) >= 0.7 ? "up" : "accent"}
          tip="Mean logical consistency across bracket, direction and return distribution answers (1.0 = fully consistent)"
        />
        <MeterRow
          label="Repeat identical share"
          valueText={pctStr(repSame, 1)}
          ratio={repSame}
          tone="up"
          tip={`Share of repeat probes (n=${cons.repeat_probes || 0}) with |Δp| < 0.01 · mean max |Δp| = ${fx(repDiff, 4)}`}
        />
        <MeterRow
          label="Mirror lean flip rate"
          valueText={pctStr(mirFlip, 1)}
          ratio={mirFlip}
          tone={isNum(mirFlip) && Number(mirFlip) > 0.25 ? "dn" : "warn"}
          tip={`Mirror probes (n=${cons.mirror_probes || 0}) where flipping long/short context inverted directional lean · 0% = symmetric`}
        />
      </div>
      <div className="ev-stat-grid cols2">
        <div><span>Repeat probes</span><b className="mono">{cons.repeat_probes ?? 0} · Δp {fx(repDiff, 4)}</b></div>
        <div><span>Mirror abs err</span><b className="mono">{cons.mirror_probes ?? 0} · {fx(mirErr, 4)}</b></div>
        <div><span>Both sides EV &gt; 0</span><b className="mono">{cons.both_sides_positive_ev ?? 0}</b></div>
        <div><span>Both targets &gt; 50%</span><b className="mono">{cons.both_targets_above_50pct ?? 0}</b></div>
      </div>
    </div>
  );
}

export function OpsVisualPanel({ ops, actions }: { ops: any; actions: Record<string, number> }) {
  const req = Math.max(0, Number(ops.requests || 0));
  const ok = Number(ops.ok || 0);
  const issues = Number(ops.responses_with_issues || 0);
  const cleanOk = Math.max(0, ok - issues);
  const errCnt = Number(ops.error_count || 0);
  const denom = Math.max(1, req);
  const actEntries = Object.entries<number>(actions || {});
  const actDenom = Math.max(1, actEntries.reduce((s, [, v]) => s + v, 0));
  const errText = Object.entries<number>(ops.errors || {}).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
  const tokRatio = isNum(ops.input_tokens_mean) && isNum(ops.input_tokens_max) && ops.input_tokens_max > 0
    ? Number(ops.input_tokens_mean) / Number(ops.input_tokens_max)
    : null;

  return (
    <div className="ev-card-stack">
      <div>
        <div className="ev-meter-top">
          <span className="muted">Response quality ({req} req)</span>
          <b className="mono">{cleanOk} clean · {issues} issues · {errCnt} err</b>
        </div>
        <div className="ev-stackbar" style={{ height: 9, marginTop: 5 }}>
          {cleanOk > 0 && <span className="seg-up" style={{ width: `${(cleanOk / denom) * 100}%` }} data-tip={`Clean OK: ${cleanOk}`} />}
          {issues > 0 && <span className="seg-warn" style={{ width: `${(issues / denom) * 100}%` }} data-tip={`Contract issues: ${issues}`} />}
          {errCnt > 0 && <span className="seg-dn" style={{ width: `${(errCnt / denom) * 100}%` }} data-tip={`Errors: ${errCnt} (${errText})`} />}
        </div>
      </div>

      <div>
        <div className="ev-meter-top">
          <span className="muted">Policy actions</span>
          <b className="mono">{actEntries.map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</b>
        </div>
        {actEntries.length > 0 && (
          <div className="ev-stackbar" style={{ height: 9, marginTop: 5 }}>
            {actEntries.map(([k, v]) => (
              <span
                key={k}
                style={{
                  width: `${(v / actDenom) * 100}%`,
                  background: k === "long" ? "var(--up)" : k === "short" ? "var(--down)" : "var(--faint)",
                }}
                data-tip={`${k}: ${v} (${((v / actDenom) * 100).toFixed(0)}%)`}
              />
            ))}
          </div>
        )}
      </div>

      <MeterRow
        label="Input tokens (mean / max)"
        valueText={`${fx(ops.input_tokens_mean, 0)} / ${ops.input_tokens_max ?? "—"}`}
        ratio={tokRatio}
        tone="accent"
      />

      <div className="ev-stat-grid cols2">
        <div><span>Latency p50 / p90 / p99</span><b className="mono">{isNum(ops.latency_ms_p50) ? `${fx(ops.latency_ms_p50, 0)} / ${fx(ops.latency_ms_p90, 0)} / ${fx(ops.latency_ms_p99, 0)} ms` : "—"}</b></div>
        <div><span>Retries / Errors</span><b className="mono">{ops.retried_requests ?? 0} retried · {errText}</b></div>
      </div>
    </div>
  );
}

export function ExecVisualPanel({ ex, attemptsByStatus }: { ex: any; attemptsByStatus: Record<string, number> }) {
  const slips = [
    { label: "Entry slippage", d: ex.entry_slip_bp, tip: "Fill vs best venue price at order time; + = worse" },
    ...(ex.venue_entry_slip_bp ? [{ label: "Entry (Binance)", d: ex.venue_entry_slip_bp, tip: "Fill as Binance reported it" }] : []),
    { label: "Stop exit slip", d: ex.stop_exit_slip_bp, tip: "Stop fill vs trigger; + = worse" },
    { label: "Target exit slip", d: ex.target_exit_slip_bp, tip: "Target fill vs trigger; + = worse" },
  ];
  const maxSlip = Math.max(10, ...slips.map((s) => Math.max(Math.abs(s.d?.mean || 0), Math.abs(s.d?.p90 || 0), Math.abs(s.d?.max || 0))));
  const attempts = Object.entries<number>(attemptsByStatus || {});
  const makerCheck = Object.entries<number>(ex.maker_fill_check || {});
  const tpCheck = Object.entries<number>(ex.tp_fill_check || {});

  return (
    <div className="ev-card-stack">
      <div className="ev-meters">
        {slips.map(({ label, d, tip }) => {
          const mean = d?.mean;
          const p90 = d?.p90;
          const pctMean = isNum(mean) ? Math.min(100, (Math.abs(Number(mean)) / maxSlip) * 100) : 0;
          const pctP90 = isNum(p90) ? Math.min(100, (Math.abs(Number(p90)) / maxSlip) * 100) : 0;
          const bad = isNum(mean) && Number(mean) > 0;
          return (
            <div className="ev-meter-row" key={label} data-tip={`${tip}${d ? `\nmean ${sg(d.mean, 1)}bp · p50 ${sg(d.p50, 1)} · p90 ${sg(d.p90, 1)} · max ${sg(d.max, 1)} (n=${d.n})` : ""}`}>
              <div className="ev-meter-top">
                <span className="muted">{label}</span>
                <b className="mono">{d ? `${sg(d.mean, 1)}bp mean · p90 ${sg(d.p90, 1)} (n=${d.n})` : "—"}</b>
              </div>
              <div className="ev-meter-track">
                {d && (
                  <>
                    <span style={{ width: `${pctP90}%`, background: "rgba(148, 163, 184, 0.28)" }} />
                    <span style={{ width: `${pctMean}%`, background: bad ? "var(--warn)" : "var(--up)" }} />
                  </>
                )}
              </div>
            </div>
          );
        })}

        <MeterRow
          label="Fill ratio"
          valueText={isNum(ex.fill_ratio_mean) ? `${fx(100 * ex.fill_ratio_mean, 1)}%` : "—"}
          ratio={ex.fill_ratio_mean}
          tone="up"
          tip="Filled ÷ requested (IOC takes only liquidity inside the cap)"
        />
      </div>

      <div className="ev-stat-grid cols2">
        <div><span>Entry latency</span><b className="mono">{ex.entry_latency_ms ? `${fx(ex.entry_latency_ms.p50, 0)} / ${fx(ex.entry_latency_ms.p90, 0)} ms` : "—"}</b></div>
        <div><span>Worst trade / Multi-fill</span><b className={`mono ${ud(ex.worst_r)}`}>{isNum(ex.worst_r) ? `${sg(ex.worst_r, 2)}R` : "—"} · {ex.multi_fill_exits ?? 0}</b></div>
        {makerCheck.length > 0 && (
          <div><span>Maker fills</span><b className="mono">{makerCheck.map(([k, v]) => `${k} ${v}`).join(" · ")}</b></div>
        )}
        {tpCheck.length > 0 && (
          <div><span>Target fills</span><b className="mono">{tpCheck.map(([k, v]) => `${k} ${v}`).join(" · ")}</b></div>
        )}
        <div className="span2-mini"><span>Entry attempts</span><b className="mono">{attempts.map(([k, v]) => `${k} ${v}`).join(" · ") || "—"}</b></div>
      </div>
    </div>
  );
}
