"use client";
import { fx, isNum, sg, ud } from "@/lib/format";
import { Sym } from "./ui";

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const ciTxt = (c: any) => (c && isNum(c[0]) ? `[${sg(c[0], 2)}, ${sg(c[1], 2)}]` : "—");

function CiWhisker({
  skill,
  ci,
  maxAbs = 0.25,
  tip,
}: {
  skill?: number | null;
  ci?: [number, number] | null;
  maxAbs?: number;
  tip?: string;
}) {
  const toPct = (v: number) => 50 + Math.max(-50, Math.min(50, (v / maxAbs) * 50));
  const lo = ci && isNum(ci[0]) ? toPct(Number(ci[0])) : null;
  const hi = ci && isNum(ci[1]) ? toPct(Number(ci[1])) : null;
  const pt = isNum(skill) ? toPct(Number(skill)) : null;
  const wholePos = ci && isNum(ci[0]) && Number(ci[0]) > 0;
  const wholeNeg = ci && isNum(ci[1]) && Number(ci[1]) < 0;
  const tone = wholePos ? "var(--up)" : wholeNeg ? "var(--down)" : "var(--warn)";
  return (
    <div className="val-ci" data-tip={tip}>
      <span className="val-ci-zero" />
      {lo !== null && hi !== null && (
        <span
          className="val-ci-bar"
          style={{ left: `${Math.min(lo, hi)}%`, width: `${Math.max(2, Math.abs(hi - lo))}%`, background: tone }}
        />
      )}
      {pt !== null && <span className="val-ci-dot" style={{ left: `${pt}%`, background: tone }} />}
    </div>
  );
}

/* ================================================================ 1. Validation Hero Strip */
export function ValidHeroStrip({ v }: { v: any }) {
  const ov = v.overall || {};
  const wf = v.walk_forward || {};
  const ec = v.edge_vs_cost || {};
  const dr = v.drift || {};
  const em = ec.model_side_all_bars || {};

  const ind = Number(v.independent_windows || 0);
  const lab = Math.max(ind, Number(v.labelled || 0));
  const dec = Math.max(lab, Number(v.decisions || 0));
  const indRatio = dec > 0 ? ind / dec : 0;
  const labRatio = dec > 0 ? lab / dec : 0;

  const grossBp = isNum(em.gross_edge_bp) ? Number(em.gross_edge_bp) : null;
  const costBp = isNum(em.cost_bp) ? Number(em.cost_bp) : null;
  const maxBp = Math.max(10, Math.abs(grossBp || 0), Math.abs(costBp || 0));

  const phRows = ["bracket", "direction", "big_move"]
    .map((k) => ({ k, r: dr[k] }))
    .filter((x) => x.r);
  const maxPhRatio = phRows.length
    ? Math.max(...phRows.map((x) => (x.r.threshold > 0 ? Number(x.r.ph || 0) / Number(x.r.threshold) : 0)))
    : 0;

  return (
    <div className="eval-hero">
      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Independent windows</span>
          <span className="ev-hsub">{v.decisions || 0} total dec</span>
        </div>
        <div className="ev-hbig">
          <span>{ind}</span>
          <span className="ev-hunit">of {lab} labelled</span>
        </div>
        <div className="ev-meter-track" data-tip={`${ind} independent non-overlapping windows · ${lab} labelled · ${dec} total decisions`}>
          <span style={{ width: `${labRatio * 100}%`, background: "color-mix(in srgb, var(--accent-hi) 30%, transparent)" }} />
          <span style={{ width: `${indRatio * 100}%`, background: "var(--accent-hi)" }} />
        </div>
        <div className="ev-hfoot">
          <span>Non-overlapping test samples</span>
          <span className="mono">{dec > 0 ? `${Math.round(indRatio * 100)}%` : "—"}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Bracket skill (90% CI)</span>
          <span className="ev-hsub">{ov.bracket?.verdict ?? "—"}</span>
        </div>
        <div className="ev-hbig">
          <span className={ud(ov.bracket?.skill)}>{sg(ov.bracket?.skill, 3)}</span>
          <span className="ev-hunit">{ciTxt(ov.bracket?.ci90)}</span>
        </div>
        <CiWhisker
          skill={ov.bracket?.skill}
          ci={ov.bracket?.ci90}
          maxAbs={0.25}
          tip={`Bracket skill: ${sg(ov.bracket?.skill, 3)} · 90% CI ${ciTxt(ov.bracket?.ci90)}`}
        />
        <div className="ev-hfoot">
          <span>Entire CI &gt; 0 = validated</span>
          <span className="mono">{ov.bracket?.verdict ?? "—"}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Big-move skill (90% CI)</span>
          <span className="ev-hsub">{ov.big_move?.verdict ?? "—"}</span>
        </div>
        <div className="ev-hbig">
          <span className={ud(ov.big_move?.skill)}>{sg(ov.big_move?.skill, 3)}</span>
          <span className="ev-hunit">{ciTxt(ov.big_move?.ci90)}</span>
        </div>
        <CiWhisker
          skill={ov.big_move?.skill}
          ci={ov.big_move?.ci90}
          maxAbs={0.25}
          tip={`Big-move skill: ${sg(ov.big_move?.skill, 3)} · 90% CI ${ciTxt(ov.big_move?.ci90)}`}
        />
        <div className="ev-hfoot">
          <span>Out-of-sample skill ({wf.folds?.length || 0} folds)</span>
          <span className={`mono ${ud(wf.oos_bracket_skill)}`}>{sg(wf.oos_bracket_skill, 3)}</span>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Gross edge vs cost</span>
          <span className="ev-hsub">net {sg(em.net_bp, 1)}bp</span>
        </div>
        <div className="ev-hbig">
          <span className={ud(em.gross_edge_bp)}>{grossBp !== null ? `${sg(grossBp, 1)}bp` : "—"}</span>
          <span className="ev-hunit">vs {costBp !== null ? `${fx(costBp, 1)}bp` : "—"} cost</span>
        </div>
        <div className="ev-dual-rows compact">
          <div className="ev-dual-r">
            <span className="ev-lbl">Gross</span>
            <div className="ev-bipolar">
              <span className="ev-bipolar-zero" />
              {grossBp !== null && (
                <span
                  className={`ev-bipolar-fill ${grossBp >= 0 ? "up" : "dn"}`}
                  style={
                    grossBp >= 0
                      ? { left: "50%", width: `${Math.min(50, (grossBp / maxBp) * 50)}%` }
                      : { right: "50%", width: `${Math.min(50, (Math.abs(grossBp) / maxBp) * 50)}%` }
                  }
                />
              )}
            </div>
            <span className={`ev-val ${ud(grossBp)}`}>{grossBp !== null ? sg(grossBp, 1) : "—"}</span>
          </div>
          <div className="ev-dual-r">
            <span className="ev-lbl">Cost</span>
            <div className="ev-meter-track">
              {costBp !== null && <span style={{ width: `${clamp01(costBp / maxBp) * 100}%`, background: "var(--warn)" }} />}
            </div>
            <span className="ev-val">{costBp !== null ? fx(costBp, 1) : "—"}</span>
          </div>
        </div>
      </div>

      <div className="eval-hcard">
        <div className="ev-ht">
          <span>Drift monitor</span>
          <span className="ev-hsub">Page-Hinkley test</span>
        </div>
        <div className="ev-hbig">
          <span className={dr.alarm ? "dn" : "up"}>{dr.alarm ? "ALARM" : "OK"}</span>
          <span className="ev-hunit">{dr.alarm ? (dr.questions || []).join(", ") : "no decay"}</span>
        </div>
        <div className="ev-meter-track" data-tip={`Max PH / threshold ratio: ${(maxPhRatio * 100).toFixed(0)}%`}>
          <span
            style={{
              width: `${clamp01(maxPhRatio) * 100}%`,
              background: dr.alarm ? "var(--down)" : maxPhRatio > 0.7 ? "var(--warn)" : "var(--up)",
            }}
          />
        </div>
        <div className="ev-hfoot">
          <span>Brier gap vs rolling window</span>
          <span className="mono">{(maxPhRatio * 100).toFixed(0)}% of limit</span>
        </div>
      </div>
    </div>
  );
}

/* ================================================================ 2. Symbol Forest Plot + Table */
export function SymbolForestPanel({ v }: { v: any }) {
  const syms = Object.entries<any>(v.per_symbol || {});
  if (!syms.length) return <div className="empty">Needs labelled decisions</div>;

  const allVals = syms.flatMap(([, b]) => [
    Number(b.bracket?.skill || 0),
    Number(b.bracket?.ci90?.[0] ?? 0),
    Number(b.bracket?.ci90?.[1] ?? 0),
  ]);
  const maxAbs = Math.max(0.15, ...allVals.map((x) => Math.abs(x))) * 1.15;
  const W = 400, rowH = 28, PT = 16, PB = 18, H = PT + syms.length * rowH + PB;
  const PL = 66, PR = 20;
  const x = (val: number) => PL + ((val + maxAbs) / (2 * maxAbs)) * (W - PL - PR);
  const zx = x(0);

  return (
    <div className="val-sym-grid">
      <div className="val-forest">
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
          <rect x={zx} y={PT} width={Math.max(0, W - PR - zx)} height={H - PT - PB} fill="color-mix(in srgb, var(--up) 5%, transparent)" />
          <line x1={zx} x2={zx} y1={PT} y2={H - PB} stroke="var(--faint)" strokeDasharray="3 3" />
          <text x={zx} y={10} textAnchor="middle">skill 0</text>
          <text x={PL} y={10} textAnchor="start">-{fx(maxAbs, 2)}</text>
          <text x={W - PR} y={10} textAnchor="end">+{fx(maxAbs, 2)}</text>

          {syms.map(([sym, b], i) => {
            const cy = PT + i * rowH + rowH * 0.52;
            const sk = isNum(b.bracket?.skill) ? Number(b.bracket.skill) : null;
            const c0 = isNum(b.bracket?.ci90?.[0]) ? Number(b.bracket.ci90[0]) : null;
            const c1 = isNum(b.bracket?.ci90?.[1]) ? Number(b.bracket.ci90[1]) : null;
            const validated = Boolean(v.validated?.[sym]?.ok);
            const tone = validated ? "var(--up)" : c1 !== null && c1 < 0 ? "var(--down)" : "var(--warn)";
            return (
              <g
                key={sym}
                data-tip={`${sym} (${b.bracket.independent_windows} windows)\nBracket skill: ${sg(sk, 3)} · 90% CI ${ciTxt(b.bracket.ci90)}\nVerdict: ${b.bracket.verdict || "—"}\n${v.validated?.[sym]?.ok ? "Validated for strict trading" : v.validated?.[sym]?.why || ""}`}
              >
                <line x1={PL} x2={W - PR} y1={cy} y2={cy} stroke="var(--line-2)" />
                <text x={PL - 6} y={cy + 3} textAnchor="end" style={{ fill: validated ? "var(--up)" : "var(--text)", fontWeight: 600 }}>
                  {sym.replace(/USDT$/, "")}
                </text>
                {c0 !== null && c1 !== null && (
                  <>
                    <line x1={x(c0)} x2={x(c1)} y1={cy} y2={cy} stroke={tone} strokeWidth={2.5} strokeLinecap="round" />
                    <line x1={x(c0)} x2={x(c0)} y1={cy - 4} y2={cy + 4} stroke={tone} strokeWidth={1.6} />
                    <line x1={x(c1)} x2={x(c1)} y1={cy - 4} y2={cy + 4} stroke={tone} strokeWidth={1.6} />
                  </>
                )}
                {sk !== null && <circle cx={x(sk)} cy={cy} r={4} fill={tone} stroke="var(--svg-cutout)" strokeWidth={1.5} />}
              </g>
            );
          })}
          <text x={W / 2} y={H - 3} textAnchor="middle">90% bootstrap CI · green = entire interval &gt; 0</text>
        </svg>
      </div>

      <div className="table-scroll">
        <table className="t">
          <thead>
            <tr>
              <th>Symbol</th>
              <th className="r">Win</th>
              <th className="r">Bracket skill</th>
              <th className="r">90% CI</th>
              <th>Verdict</th>
              <th className="r">Dir</th>
              <th className="r">Big mv</th>
              <th className="r">Ret dist</th>
              <th>Strict</th>
            </tr>
          </thead>
          <tbody>
            {syms.map(([sym, b]) => {
              const vd = b.bracket.verdict || "—";
              const vCls = vd === "skill" ? "up" : vd === "no skill" ? "dn" : vd === "undecided" ? "amb" : "muted";
              return (
                <tr key={sym}>
                  <td className="sym"><Sym symbol={sym} size={14} /></td>
                  <td className="r">{b.bracket.independent_windows}</td>
                  <td className={`r ${ud(b.bracket.skill)}`}>{sg(b.bracket.skill, 3)}</td>
                  <td className="r muted">{ciTxt(b.bracket.ci90)}</td>
                  <td><span className={`vchip ${vCls}`}>{vd.toUpperCase()}</span></td>
                  <td className={`r ${ud(b.direction?.skill)}`}>{sg(b.direction?.skill, 3)}</td>
                  <td className={`r ${ud(b.big_move?.skill)}`}>{sg(b.big_move?.skill, 3)}</td>
                  <td className={`r ${ud(b.return_distribution?.skill)}`}>{sg(b.return_distribution?.skill, 3)}</td>
                  <td className="wrap">{v.validated?.[sym]?.ok ? <span className="tag long">validated</span> : <span className="muted">{v.validated?.[sym]?.why}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ================================================================ 3. 24h UTC Hourly Edge with Session Bands */
export function HourEdgeChart({ rows }: { rows: any[] }) {
  const by: Record<number, any> = {};
  (rows || []).forEach((r) => (by[r.key] = r));
  const vals: (number | null)[] = Array.from({ length: 24 }, (_, h) => (isNum(by[h]?.model_side_mean_r) ? Number(by[h].model_side_mean_r) : null));
  if (vals.every((x) => x === null)) return <div className="empty">Needs labelled decisions</div>;

  const mx = Math.max(0.25, ...vals.filter((x): x is number => x !== null).map((x) => Math.abs(x))) * 1.15;
  const W = 500, H = 152, PL = 38, PR = 12, PT = 18, PB = 24;
  const plotW = W - PL - PR;
  const bw = plotW / 24;
  const y = (val: number) => PT + ((mx - val) / (2 * mx)) * (H - PT - PB);
  const y0 = y(0);

  const sessions = [
    { start: 0, end: 7, name: "Asia", bg: "color-mix(in srgb, var(--accent-hi) 5%, transparent)" },
    { start: 7, end: 13, name: "Europe", bg: "color-mix(in srgb, var(--info) 5%, transparent)" },
    { start: 13, end: 21, name: "US", bg: "rgba(217, 164, 38, 0.04)" },
    { start: 21, end: 24, name: "Late", bg: "rgba(148, 163, 184, 0.03)" },
  ];

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
      {sessions.map((s) => (
        <g key={s.name}>
          <rect x={PL + s.start * bw} y={PT} width={(s.end - s.start) * bw} height={H - PT - PB} fill={s.bg} />
          <text x={PL + ((s.start + s.end) / 2) * bw} y={PT - 5} textAnchor="middle" style={{ fontSize: "9.5px", fill: "var(--faint)" }}>
            {s.name}
          </text>
        </g>
      ))}
      <line x1={PL} x2={W - PR} y1={y0} y2={y0} stroke="var(--faint)" strokeDasharray="3 3" />
      <text x={PL - 6} y={y0 + 3} textAnchor="end">0R</text>
      <text x={PL - 6} y={PT + 6} textAnchor="end">+{fx(mx, 2)}</text>
      <text x={PL - 6} y={H - PB} textAnchor="end">-{fx(mx, 2)}</text>

      {vals.map((v, h) => {
        if (v === null) return null;
        const cy = y(v);
        const hgt = Math.max(2, Math.abs(cy - y0));
        return (
          <rect
            key={h}
            x={PL + h * bw + 2}
            y={v >= 0 ? cy : y0}
            width={Math.max(4, bw - 4)}
            height={hgt}
            rx={2}
            fill={v >= 0 ? "var(--up)" : "var(--down)"}
            fillOpacity={0.85}
            data-tip={`${String(h).padStart(2, "0")}:00 UTC · model side ${sg(v, 2)}R · ${by[h].independent_windows} windows · skill ${sg(by[h].bracket_skill, 3)}`}
          />
        );
      })}
      {[0, 6, 12, 18, 23].map((h) => (
        <text key={h} x={PL + h * bw + bw / 2} y={H - 6} textAnchor="middle">{String(h).padStart(2, "0")}</text>
      ))}
    </svg>
  );
}

/* ================================================================ 4. Visual Group Table (Session, Regime, Event) */
export function VisualGroupTable({ rows, label }: { rows: any[]; label: string }) {
  if (!rows?.length) return <div className="empty">Needs labelled decisions</div>;
  const maxR = Math.max(0.25, ...rows.map((r) => Math.abs(Number(r.model_side_mean_r || 0))));
  return (
    <div className="table-scroll">
      <table className="t">
        <thead>
          <tr>
            <th>{label}</th>
            <th className="r">Win</th>
            <th className="r">Skill</th>
            <th className="r">Model side R</th>
            <th className="r">Trades</th>
            <th className="r">PnL</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const mr = isNum(r.model_side_mean_r) ? Number(r.model_side_mean_r) : null;
            const pct = mr !== null ? Math.min(50, (Math.abs(mr) / maxR) * 50) : 0;
            return (
              <tr key={String(r.key)} data-tip={`${r.key}: ${r.independent_windows} windows · trades ${r.trades} · win ${isNum(r.trade_win_rate) ? `${(100 * r.trade_win_rate).toFixed(0)}%` : "—"} · avg R ${sg(r.trade_avg_r, 2)}`}>
                <td className="amb">{String(r.key)}</td>
                <td className="r">{r.independent_windows}</td>
                <td className={`r ${ud(r.bracket_skill)}`}>{sg(r.bracket_skill, 3)}</td>
                <td className="r">
                  <div className="ev-inline-bar">
                    <div className="ev-bipolar">
                      <span className="ev-bipolar-zero" />
                      {mr !== null && (
                        <span
                          className={`ev-bipolar-fill ${mr >= 0 ? "up" : "dn"}`}
                          style={mr >= 0 ? { left: "50%", width: `${pct}%` } : { right: "50%", width: `${pct}%` }}
                        />
                      )}
                    </div>
                    <span className={ud(mr)}>{sg(mr, 2)}</span>
                  </div>
                </td>
                <td className="r">{r.trades}</td>
                <td className={`r ${ud(r.trade_pnl)}`}>{r.trades ? sg(r.trade_pnl) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ================================================================ 5. Walk-Forward Folds Chart + Table */
export function WalkForwardVisual({ wf }: { wf: any }) {
  const folds: any[] = wf?.folds || [];
  if (!folds.length) return <div className="empty">{wf?.note || "Needs labelled decisions"}</div>;

  const W = 520, H = 185, PL = 42, PR = 18, PT = 18, PB = 28;
  const vals = folds.flatMap((f) => [Number(f.policy_mean_r || 0), Number(f.base_only_mean_r || 0)]);
  const maxAbs = Math.max(0.25, ...vals.map((v) => Math.abs(v))) * 1.15;
  const y = (v: number) => PT + ((maxAbs - v) / (2 * maxAbs)) * (H - PT - PB);
  const y0 = y(0);
  const slotW = (W - PL - PR) / folds.length;
  const bw = Math.min(20, Math.max(8, slotW * 0.28));

  return (
    <div className="val-sym-grid">
      <div>
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
          <line x1={PL} x2={W - PR} y1={y0} y2={y0} stroke="#586e75" strokeDasharray="3 3" />
          <text x={PL - 6} y={y0 + 3} textAnchor="end">0.00R</text>
          <text x={PL - 6} y={PT + 6} textAnchor="end">+{fx(maxAbs, 2)}R</text>
          <text x={PL - 6} y={H - PB} textAnchor="end">-{fx(maxAbs, 2)}R</text>
          {folds.map((f, i) => {
            const cx = PL + slotW * (i + 0.5);
            const pR = isNum(f.policy_mean_r) ? Number(f.policy_mean_r) : 0;
            const bR = isNum(f.base_only_mean_r) ? Number(f.base_only_mean_r) : 0;
            return (
              <g
                key={f.fold}
                data-tip={`Fold ${f.fold} (train ${f.train_windows} / test ${f.test_windows})\nWeight w: ${fx(f.weight_model, 2)} · OOS skill: ${sg(f.oos_bracket_skill, 3)}\nPolicy: ${sg(pR, 2)}R (${f.policy_trades}t) vs Base-only: ${sg(bR, 2)}R (${f.base_only_trades}t)`}
              >
                <rect x={cx - bw - 2} y={pR >= 0 ? y(pR) : y0} width={bw} height={Math.max(2, Math.abs(y(pR) - y0))} rx={2} fill="var(--up)" fillOpacity={0.85} />
                <rect x={cx + 2} y={bR >= 0 ? y(bR) : y0} width={bw} height={Math.max(2, Math.abs(y(bR) - y0))} rx={2} fill="var(--info)" fillOpacity={0.65} />
                <text x={cx} y={H - 8} textAnchor="middle">F{f.fold}</text>
              </g>
            );
          })}
        </svg>
        <div className="ev-leg-row" style={{ marginTop: 4 }}>
          <span className="ev-leg"><i className="sw" style={{ background: "var(--up)" }} />Policy OOS R</span>
          <span className="ev-leg"><i className="sw" style={{ background: "var(--info)" }} />Base-only OOS R</span>
        </div>
      </div>

      <div className="table-scroll">
        <table className="t">
          <thead>
            <tr>
              <th>Fold</th>
              <th className="r">Train / Test</th>
              <th className="r">w</th>
              <th className="r">OOS skill</th>
              <th className="r">Policy R</th>
              <th className="r">Base R</th>
            </tr>
          </thead>
          <tbody>
            {folds.map((r: any) => (
              <tr key={r.fold}>
                <td className="amb">{r.fold}</td>
                <td className="r">{r.train_windows} / {r.test_windows}</td>
                <td className="r">{fx(r.weight_model, 2)}</td>
                <td className={`r ${ud(r.oos_bracket_skill)}`}>{sg(r.oos_bracket_skill, 3)}</td>
                <td className={`r ${ud(r.policy_mean_r)}`}>{sg(r.policy_mean_r, 2)} <span className="muted">({r.policy_trades})</span></td>
                <td className={`r ${ud(r.base_only_mean_r)}`}>{sg(r.base_only_mean_r, 2)} <span className="muted">({r.base_only_trades})</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ================================================================ 6. Edge vs Cost Visual */
export function EdgeCostVisual({ ec, liveCost }: { ec: Record<string, any>; liveCost: any }) {
  const entries = Object.entries<any>(ec || {});
  if (!entries.length) return <div className="empty">No edge vs cost samples yet</div>;
  const maxBp = Math.max(10, ...entries.map(([, r]) => Math.max(Math.abs(r.gross_edge_bp || 0), Math.abs(r.cost_bp || 0), Math.abs(r.net_bp || 0))));
  return (
    <div className="ev-card-stack">
      <div className="ev-qlist">
        {entries.map(([k, r]) => {
          const gross = Number(r.gross_edge_bp || 0);
          const cost = Number(r.cost_bp || 0);
          const net = Number(r.net_bp || 0);
          return (
            <div
              className="ev-qrow"
              key={k}
              data-tip={`${k.replace(/_/g, " ")} (n=${r.n})\nGross: ${sg(gross, 1)}bp (${sg(r.gross_edge_r, 3)}R)\nCost: ${fx(cost, 1)}bp · Net: ${sg(net, 1)}bp (${sg(r.net_r, 3)}R)`}
            >
              <div className="ev-qhead">
                <span className="amb ev-qname">{k.replace(/_/g, " ")}</span>
                <span className="ev-qmeta">n={r.n} · cost {r.n ? `${fx(cost, 1)}bp` : "—"}</span>
                <span className={`ev-qskill mono ${ud(net)}`}>{r.n ? `${sg(net, 1)}bp` : "—"}</span>
              </div>
              <div className="ev-qtracks">
                <div className="ev-qbar">
                  {r.n > 0 && (
                    <>
                      <span
                        className={`ev-qfill ${gross >= cost ? "up" : "dn"}`}
                        style={{ width: `${clamp01(Math.max(0, gross) / maxBp) * 100}%` }}
                      />
                      <span className="ev-qtick clim" style={{ left: `${clamp01(cost / maxBp) * 100}%` }} title={`Cost ${fx(cost, 1)}bp`} />
                    </>
                  )}
                </div>
                <span className="ev-qnums mono">
                  gross <b className={ud(gross)}>{r.n ? sg(gross, 1) : "—"}</b> / net <b className={ud(net)}>{r.n ? sg(net, 1) : "—"}</b>bp
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="muted">
        Bar = gross edge · White tick = execution cost ({liveCost?.entry_mode || "taker"}: target {fx(liveCost?.target_bp, 1)}bp · stop {fx(liveCost?.stop_bp, 1)}bp · time {fx(liveCost?.time_bp, 1)}bp).
      </div>
    </div>
  );
}

/* ================================================================ 7. Drift Rolling Skill & PH Gauge */
function WideSpark({ xs }: { xs: (number | null)[] }) {
  const v = xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
  if (v.length < 2) return <span className="muted">not enough windows</span>;
  const W = 230, H = 40, lo = Math.min(-0.2, ...v), hi = Math.max(0.2, ...v);
  const y = (x: number) => H - 3 - ((x - lo) / (hi - lo)) * (H - 6);
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * W},${y(x)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="spark">
      <line x1={0} x2={W} y1={y(0)} y2={y(0)} stroke="#586e75" strokeDasharray="3 3" />
      <polyline points={pts} fill="none" stroke="var(--amber)" strokeWidth={1.6} />
      <circle cx={W} cy={y(v[v.length - 1])} r={3} fill={v[v.length - 1] >= 0 ? "var(--up)" : "var(--down)"} />
    </svg>
  );
}

export function DriftVisual({ dr }: { dr: any }) {
  const qs = ["bracket", "direction", "big_move"].filter((g) => dr[g]);
  if (!qs.length) return <div className="empty">No drift history yet</div>;
  return (
    <div className="ev-card-stack">
      <div className="ev-qlist">
        {qs.map((g) => {
          const r = dr[g];
          const phRatio = r.threshold > 0 ? clamp01(Number(r.ph || 0) / Number(r.threshold)) : 0;
          return (
            <div className="ev-qrow" key={g}>
              <div className="ev-qhead">
                <span className="amb ev-qname">{g}</span>
                <span className="ev-qmeta">PH {fx(r.ph, 2)} / {fx(r.threshold, 1)}</span>
                <span className={`ev-qskill mono ${ud(r.recent_skill)}`}>{sg(r.recent_skill, 3)}</span>
                <span className={`mono ${r.alarm ? "dn" : "up"}`} style={{ fontSize: 11, fontWeight: 700 }}>
                  {r.alarm ? "ALARM" : "OK"}
                </span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) 90px", gap: 10, alignItems: "center" }}>
                <WideSpark xs={r.rolling_skill || []} />
                <div className="ev-meter-track" data-tip={`Page-Hinkley statistic ${fx(r.ph, 2)} of ${fx(r.threshold, 1)} alarm limit`}>
                  <span style={{ width: `${phRatio * 100}%`, background: r.alarm ? "var(--down)" : phRatio > 0.7 ? "var(--warn)" : "var(--up)" }} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="muted">On alarm the model&apos;s weight drops to 0 (base) or trading pauses.</div>
    </div>
  );
}

/* ================================================================ 8. Validation Execution & Markout Trajectory */
export function ValidExecVisual({ ex }: { ex: any }) {
  const mk = ex.markout_bp_after_entry || {};
  const pts = [
    { label: "0m", val: 0 },
    ...(mk["1"] ? [{ label: "+1m", val: Number(mk["1"].mean || 0), n: mk["1"].n }] : []),
    ...(mk["5"] ? [{ label: "+5m", val: Number(mk["5"].mean || 0), n: mk["5"].n }] : []),
    ...(mk["15"] ? [{ label: "+15m", val: Number(mk["15"].mean || 0), n: mk["15"].n }] : []),
  ];
  const hasMarkout = pts.length > 1;
  const distStr = (d: any, unit = "bp") => (d ? `${sg(d.mean, 1)}${unit} mean · p50 ${sg(d.p50, 1)} · p90 ${sg(d.p90, 1)} (n=${d.n})` : "—");

  return (
    <div className="ev-card-stack">
      {hasMarkout && (() => {
        const W = 400, H = 104, PL = 38, PR = 18, PT = 14, PB = 22;
        const maxM = Math.max(5, ...pts.map((p) => Math.abs(p.val))) * 1.2;
        const x = (i: number) => PL + (i / (pts.length - 1)) * (W - PL - PR);
        const y = (v: number) => PT + ((maxM - v) / (2 * maxM)) * (H - PT - PB);
        const y0 = y(0);
        const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.val).toFixed(1)}`).join(" ");
        const last = pts[pts.length - 1].val;
        return (
          <div>
            <div className="ev-bk-title" style={{ marginBottom: 4 }}>Post-entry markout (bp in our favour)</div>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" className="ev-svg">
              <line x1={PL} x2={W - PR} y1={y0} y2={y0} stroke="#586e75" strokeDasharray="3 3" />
              <text x={PL - 6} y={y0 + 3} textAnchor="end">0</text>
              <text x={PL - 6} y={PT + 6} textAnchor="end">+{fx(maxM, 0)}</text>
              <text x={PL - 6} y={H - PB} textAnchor="end">-{fx(maxM, 0)}</text>
              <path d={path} fill="none" stroke={last >= 0 ? "var(--up)" : "var(--down)"} strokeWidth={2} />
              {pts.map((p, i) => (
                <g key={p.label} data-tip={i === 0 ? "Entry reference (0bp)" : `${p.label} markout: ${sg(p.val, 2)}bp (n=${(p as any).n})`}>
                  <circle cx={x(i)} cy={y(p.val)} r={3.8} fill={p.val >= 0 ? "var(--up)" : "var(--down)"} stroke="var(--svg-cutout)" strokeWidth={1.5} />
                  <text x={x(i)} y={H - 5} textAnchor="middle">{p.label}</text>
                </g>
              ))}
            </svg>
          </div>
        );
      })()}

      {ex.maker?.orders > 0 && (
        <div className="ev-meter-row" data-tip={`Maker entries: ${ex.maker.filled}/${ex.maker.orders} filled · missed ${ex.maker.missed_trades} trades (their R ${sg(ex.maker.missed_mean_r, 2)})`}>
          <div className="ev-meter-top">
            <span className="muted">Maker entry fill rate</span>
            <b className="mono">{ex.maker.filled}/{ex.maker.orders} ({fx(100 * (ex.maker.fill_rate || 0), 0)}%)</b>
          </div>
          <div className="ev-meter-track">
            <span style={{ width: `${clamp01(ex.maker.fill_rate || 0) * 100}%`, background: "var(--accent-hi)" }} />
          </div>
        </div>
      )}

      <div className="ev-stat-grid cols2">
        <div><span>Trades / closed</span><b className="mono">{ex.trades ?? 0} / {ex.closed ?? 0}</b></div>
        <div><span>Entry latency</span><b className="mono">{distStr(ex.entry_latency_ms, "ms")}</b></div>
        <div><span>Impl. shortfall</span><b className="mono">{distStr(ex.implementation_shortfall_bp)}</b></div>
        <div><span>Entry slip (testnet)</span><b className="mono">{distStr(ex.entry_slip_vs_testnet_bp)}</b></div>
        <div><span>Stop exit slip</span><b className="mono">{distStr(ex.stop_exit_slip_bp)}</b></div>
        <div><span>Fees</span><b className="mono">{distStr(ex.fees_bp)}</b></div>
        {ex.impact_proxy_bp && <div className="span2-mini"><span>Impact proxy</span><b className="mono">{distStr(ex.impact_proxy_bp)}</b></div>}
      </div>
    </div>
  );
}

/* ================================================================ 9. Calibration Weights Visual */
export function ValidCalVisual({ cal }: { cal: any }) {
  const entries = Object.entries<any>(cal?.report || {}).filter(([, r]) => Boolean(r));
  if (!entries.length) return <div className="empty">No calibration report yet</div>;
  return (
    <div className="ev-qlist">
      {entries.map(([g, r]) => {
        const wEntries = Object.entries<any>(r.weights || {});
        const wVal = wEntries.length ? Number(wEntries[0][1]) : 0.5;
        const overridden = Boolean(cal.overrides?.[g === "bracket" ? "long_bracket" : g]);
        return (
          <div
            className="ev-qrow"
            key={g}
            data-tip={`${g} (${r.independent_windows} windows)\nModel Brier: ${fx(r.brier_model ?? r.brier_kairos, 4)} vs Base: ${fx(r.brier_base_rates, 4)}\nSkill: ${sg(r.kairos_skill_vs_base, 3)}${overridden ? " · drift override 0" : ""}`}
          >
            <div className="ev-qhead">
              <span className="amb ev-qname">{g}</span>
              <span className="ev-qmeta">
                {r.independent_windows}w · Brier {fx(r.brier_model ?? r.brier_kairos, 3)} / {fx(r.brier_base_rates, 3)}
              </span>
              <span className={`ev-qskill mono ${ud(r.kairos_skill_vs_base)}`}>{sg(r.kairos_skill_vs_base, 3)}</span>
            </div>
            <div className="ev-qtracks">
              <div className="ev-meter-track">
                <span style={{ width: `${clamp01(overridden ? 0 : wVal) * 100}%`, background: overridden ? "var(--down)" : r.fitted ? "var(--up)" : "var(--warn)" }} />
              </div>
              <span className="ev-qnums mono">
                {wEntries.map(([k, w]) => `${k} ${fx(w, 2)}`).join(" · ")}
                {r.fitted ? "" : " (prior)"}
                {overridden ? " · drift 0" : ""}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
