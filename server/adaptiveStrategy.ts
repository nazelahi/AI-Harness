import { computeTradeFinancials, type TradeAccountingLike } from "./accounting.ts";
import type { Settings } from "./config.ts";
import type { RegimeDetectionResult } from "./regime.ts";
import {
  StrategyRegistry,
  canPromoteStrategy,
  type PromotionEvidence,
  type StrategyHealthSnapshot,
  type StrategyLifecycleState,
  type StrategyRecord,
  evaluateStrategyHealth,
} from "./strategyRegistry.ts";
import {
  type EdgeExpirationStatus,
  type ValidationObservation,
  buildSegmentedValidationReport,
  evaluateEdgeExpiration,
} from "./validation.ts";

export interface StrategyParameters {
  preferred_regimes: string[];
  avoid_regimes: string[];
  direction_source_pref: "model" | "agree" | "flow";
  sl_sigma_mult: number;
  reward_risk: number;
  min_edge_r: number;
  risk_scale: number;
  require_big_move: boolean;
  description: string;
}

export interface AdaptiveStrategyCandidate {
  strategy_id: string;
  name: string;
  lifecycle_state: StrategyLifecycleState;
  score: number;
  regime_match: "exact" | "prefix" | "neutral" | "mismatch";
  risk_scale: number;
  oos_sharpe: number | null;
  expectancy_r: number | null;
  closed_trades: number;
  eligible: boolean;
  reason: string;
}

export interface AdaptiveSelectionResult {
  mode: "auto" | "pinned";
  strategy_id: string;
  strategy_name: string;
  lifecycle_state: StrategyLifecycleState;
  regime: string;
  risk_scale: number;
  effective_min_edge_r: number | null;
  effective_reward_risk: number | null;
  effective_sl_sigma_mult: number;
  reason: string;
  blocked: boolean;
  candidates: AdaptiveStrategyCandidate[];
}

export const DEFAULT_STRATEGY_PROFILES: Array<{
  strategy_id: string;
  version: string;
  name: string;
  lifecycle_state: StrategyLifecycleState;
  params: StrategyParameters;
}> = [
  {
    strategy_id: "trend-momentum-v1",
    version: "1.0.0",
    name: "Trend Momentum",
    lifecycle_state: "ACTIVE",
    params: {
      preferred_regimes: [
        "trend_up/normal_vol",
        "trend_down/normal_vol",
        "trend_up/high_vol",
        "trend_down/high_vol",
        "trend_up/*",
        "trend_down/*",
        "breakout/*",
      ],
      avoid_regimes: ["chop_turbulent/*"],
      direction_source_pref: "model",
      sl_sigma_mult: 1.0,
      reward_risk: 1.5,
      min_edge_r: 0.15,
      risk_scale: 1.0,
      require_big_move: true,
      description: "Primary directional continuation profile calibrated for persistent trend regimes.",
    },
  },
  {
    strategy_id: "mean-reversion-v1",
    version: "1.0.0",
    name: "Range Mean Reversion",
    lifecycle_state: "APPROVED",
    params: {
      preferred_regimes: ["range/low_vol", "range/normal_vol", "range/*", "squeeze/low_vol", "reversal/*"],
      avoid_regimes: ["trend_up/high_vol", "trend_down/high_vol", "chop_turbulent/*"],
      direction_source_pref: "model",
      sl_sigma_mult: 0.9,
      reward_risk: 1.25,
      min_edge_r: 0.14,
      risk_scale: 0.85,
      require_big_move: false,
      description: "Mean-reversion bracket tuning for range-bound low-efficiency markets.",
    },
  },
  {
    strategy_id: "vol-breakout-v1",
    version: "1.0.0",
    name: "Volatility Expansion Breakout",
    lifecycle_state: "APPROVED",
    params: {
      preferred_regimes: [
        "breakout/*",
        "squeeze/*",
        "trend_up/high_vol",
        "trend_down/high_vol",
        "trend_up/extreme_vol",
        "trend_down/extreme_vol",
      ],
      avoid_regimes: ["range/low_vol", "chop_turbulent/extreme_vol"],
      direction_source_pref: "model",
      sl_sigma_mult: 1.15,
      reward_risk: 1.8,
      min_edge_r: 0.18,
      risk_scale: 0.8,
      require_big_move: true,
      description: "Wider stop + expanded target ratio built for compression breakouts and fast tape.",
    },
  },
  {
    strategy_id: "defensive-carry-v1",
    version: "1.0.0",
    name: "Defensive Regime Guard",
    lifecycle_state: "APPROVED",
    params: {
      preferred_regimes: ["chop_turbulent/*", "*/extreme_vol"],
      avoid_regimes: [],
      direction_source_pref: "agree",
      sl_sigma_mult: 1.25,
      reward_risk: 1.35,
      min_edge_r: 0.25,
      risk_scale: 0.5,
      require_big_move: true,
      description: "Half-size defensive profile requiring stronger EV edge during turbulent or extreme-vol regimes.",
    },
  },
  {
    strategy_id: "order-flow-imbalance-v1",
    version: "1.0.0",
    name: "Order-Flow Imbalance",
    lifecycle_state: "EXPERIMENTAL",
    params: {
      preferred_regimes: ["trend_up/*", "trend_down/*", "squeeze/*", "range/*"],
      avoid_regimes: ["chop_turbulent/extreme_vol"],
      direction_source_pref: "flow",
      sl_sigma_mult: 0.95,
      reward_risk: 1.4,
      min_edge_r: 0.16,
      risk_scale: 0.75,
      require_big_move: false,
      description: "Microstructure order-flow strategy requiring live CVD, top-5 book imbalance, OI, and funding feeds.",
    },
  },
];

function matchRegimePattern(regime: string, patterns: string[]): "exact" | "prefix" | "none" {
  const clean = regime.toLowerCase();
  const trendPrefix = `${clean.split("/")[0]}/*`;
  const volSuffix = clean.includes("/") ? `*/${clean.split("/")[1]}` : "";
  for (const p of patterns) {
    if (p.toLowerCase() === clean) return "exact";
  }
  for (const p of patterns) {
    const low = p.toLowerCase();
    if (low === trendPrefix || (volSuffix && low === volSuffix)) return "prefix";
  }
  return "none";
}

export class AdaptiveStrategyManager {
  readonly registry: StrategyRegistry;
  private memoryFallback = new Map<string, StrategyRecord>();

  constructor(registry = new StrategyRegistry()) {
    this.registry = registry;
    this.ensureDefaultStrategies();
  }

  private readAllRaw(): StrategyRecord[] {
    const rows = this.registry.list();
    if (rows.length > 0) {
      for (const r of rows) this.memoryFallback.set(r.strategy_id, r);
      return rows;
    }
    return [...this.memoryFallback.values()];
  }

  private saveRecord(rec: StrategyRecord): void {
    this.memoryFallback.set(rec.strategy_id, rec);
    this.registry.upsert(rec);
  }

  private getRecord(strategyId: string): StrategyRecord | null {
    return this.registry.get(strategyId) || this.memoryFallback.get(strategyId) || null;
  }

  ensureDefaultStrategies(): StrategyRecord[] {
    const existing = new Map(this.readAllRaw().map((d) => [d.strategy_id, d]));
    const now = Date.now() / 1000;
    for (const seed of DEFAULT_STRATEGY_PROFILES) {
      if (!existing.has(seed.strategy_id)) {
        const rec: StrategyRecord = {
          strategy_id: seed.strategy_id,
          version: seed.version,
          name: seed.name,
          lifecycle_state: seed.lifecycle_state,
          config_json: seed.params as unknown as Record<string, any>,
          symbols: [],
          markets:
            seed.strategy_id === "order-flow-imbalance-v1" || seed.strategy_id === "defensive-carry-v1"
              ? ["binance-futures"]
              : ["binance-futures", "spot"],
          timeframes: ["5", "15", "60"],
          risk_profile: {
            sl_sigma_mult: seed.params.sl_sigma_mult,
            reward_risk: seed.params.reward_risk,
            risk_scale: seed.params.risk_scale,
          },
          validation_history: [],
          performance_summary: {
            total_trades: 0,
            win_rate: 0,
            expectancy_r: 0,
            sharpe: 0,
            net_pnl_usdt: 0,
            max_drawdown_pct: 0,
          },
          suspended_reason: null,
          updated_at: now,
        };
        this.saveRecord(rec);
      } else if (
        seed.strategy_id !== "order-flow-imbalance-v1" &&
        seed.strategy_id !== "defensive-carry-v1"
      ) {
        const cur = existing.get(seed.strategy_id)!;
        if (
          Array.isArray(cur.markets) &&
          cur.markets.length === 1 &&
          cur.markets[0] === "binance-futures"
        ) {
          this.saveRecord({ ...cur, markets: ["binance-futures", "spot"], updated_at: now });
        }
      }
    }
    return this.readAllRaw();
  }

  listStrategies(): StrategyRecord[] {
    return this.ensureDefaultStrategies();
  }

  promoteStrategy(
    strategyId: string,
    target: StrategyLifecycleState,
    evidence: PromotionEvidence = {}
  ): { ok: boolean; reason: string; record: StrategyRecord | null } {
    this.ensureDefaultStrategies();
    const res = this.registry.promote(strategyId, target, evidence);
    if (res.ok && res.record) {
      this.memoryFallback.set(res.record.strategy_id, res.record);
      return res;
    }
    const mem = this.memoryFallback.get(strategyId);
    if (!this.registry.get(strategyId) && mem) {
      // Headless memory fallback when DB unavailable — STILL enforce lifecycle promotion gates!
      const gate = canPromoteStrategy(mem, target, evidence);
      if (!gate.ok) return { ok: false, reason: gate.reason, record: mem };
      mem.lifecycle_state = target;
      mem.suspended_reason = target === "SUSPENDED" || target === "DEGRADED" ? gate.reason : null;
      mem.validation_history.push({ ts: Date.now() / 1000, stage: target, summary: gate.reason });
      mem.updated_at = Date.now() / 1000;
      return { ok: true, reason: gate.reason, record: mem };
    }
    return res;
  }

  selectForContext(
    regimeInfo: RegimeDetectionResult | string,
    s: Settings
  ): AdaptiveSelectionResult {
    const defs = this.listStrategies();
    const regime = typeof regimeInfo === "string" ? regimeInfo : regimeInfo.regime;
    const confidence = typeof regimeInfo === "string" ? 0.6 : regimeInfo.confidence;
    const mode: "auto" | "pinned" = s.adaptive_strategy_mode === "pinned" ? "pinned" : "auto";
    const pinnedId = (s.pinned_strategy_id || "").trim();

    if (mode === "pinned" && pinnedId) {
      const def = defs.find((d) => d.strategy_id === pinnedId);
      if (!def) {
        return {
          mode,
          strategy_id: pinnedId,
          strategy_name: pinnedId,
          lifecycle_state: "SUSPENDED",
          regime,
          risk_scale: 0,
          effective_min_edge_r: null,
          effective_reward_risk: null,
          effective_sl_sigma_mult: 1.0,
          reason: `Pinned strategy ${pinnedId} not found in registry`,
          blocked: true,
          candidates: [],
        };
      }
      const allowDegraded = Boolean(s.allow_degraded_strategy_entries);
      if (
        def.lifecycle_state === "SUSPENDED" ||
        def.lifecycle_state === "RETIRED" ||
        def.lifecycle_state === "EXPERIMENTAL" ||
        (!allowDegraded && def.lifecycle_state === "DEGRADED")
      ) {
        return {
          mode,
          strategy_id: def.strategy_id,
          strategy_name: def.name,
          lifecycle_state: def.lifecycle_state,
          regime,
          risk_scale: 0,
          effective_min_edge_r: null,
          effective_reward_risk: null,
          effective_sl_sigma_mult: 1.0,
          reason: `Pinned strategy ${def.name} is ${def.lifecycle_state} (${def.suspended_reason || "requires re-approval"})`,
          blocked: true,
          candidates: [],
        };
      }
      const p = (def.config_json || {}) as Partial<StrategyParameters>;
      const healthScale = def.lifecycle_state === "DEGRADED" ? 0.5 : 1.0;
      const riskScale = Math.round(Math.max(0.1, Number(p.risk_scale ?? 1.0) * healthScale) * 1000) / 1000;
      return {
        mode,
        strategy_id: def.strategy_id,
        strategy_name: def.name,
        lifecycle_state: def.lifecycle_state,
        regime,
        risk_scale: riskScale,
        effective_min_edge_r: p.min_edge_r ?? null,
        effective_reward_risk: p.reward_risk ?? null,
        effective_sl_sigma_mult: Number(p.sl_sigma_mult ?? 1.0) || 1.0,
        reason: `Pinned to ${def.name} (${def.lifecycle_state}) in regime ${regime}`,
        blocked: false,
        candidates: [
          {
            strategy_id: def.strategy_id,
            name: def.name,
            lifecycle_state: def.lifecycle_state,
            score: 1,
            regime_match: matchRegimePattern(regime, p.preferred_regimes || []) !== "none" ? "exact" : "neutral",
            risk_scale: riskScale,
            oos_sharpe: def.performance_summary?.sharpe ?? null,
            expectancy_r: def.performance_summary?.expectancy_r ?? null,
            closed_trades: Number(def.performance_summary?.total_trades ?? 0),
            eligible: true,
            reason: "Manually pinned",
          },
        ],
      };
    }

    const allowDegraded = Boolean(s.allow_degraded_strategy_entries);
    const candidates: AdaptiveStrategyCandidate[] = defs.map((def) => {
      const p = (def.config_json || {}) as Partial<StrategyParameters>;
      const eligible =
        def.lifecycle_state === "ACTIVE" ||
        def.lifecycle_state === "APPROVED" ||
        (allowDegraded && def.lifecycle_state === "DEGRADED");

      const prefMatch = matchRegimePattern(regime, p.preferred_regimes || []);
      const avoidMatch = matchRegimePattern(regime, p.avoid_regimes || []);

      const regimeMatch: AdaptiveStrategyCandidate["regime_match"] =
        avoidMatch !== "none"
          ? "mismatch"
          : prefMatch === "exact"
            ? "exact"
            : prefMatch === "prefix"
              ? "prefix"
              : "neutral";

      let score = 0;
      if (!eligible) {
        score = -999;
      } else {
        if (regimeMatch === "exact") score += 2.0 * confidence;
        else if (regimeMatch === "prefix") score += 1.2 * confidence;
        else if (regimeMatch === "mismatch") score -= 1.5;

        if (def.lifecycle_state === "ACTIVE") score += 0.45;
        else if (def.lifecycle_state === "APPROVED") score += 0.25;
        else if (def.lifecycle_state === "DEGRADED") score -= 0.75;

        const rawTrades = Number(def.performance_summary?.total_trades ?? 0);
        const nTrades = Number.isFinite(rawTrades) ? rawTrades : 0;
        const rawExpR = Number(def.performance_summary?.expectancy_r ?? 0);
        const rawSharpe = Number(def.performance_summary?.sharpe ?? 0);
        const expR = Number.isFinite(rawExpR) ? rawExpR : 0;
        const sharpe = Number.isFinite(rawSharpe) ? rawSharpe : 0;
        if (nTrades >= 5) {
          score += Math.max(-1.0, Math.min(1.5, expR * 2.0));
          score += Math.max(-0.8, Math.min(1.0, sharpe * 0.3));
        }
      }
      if (!Number.isFinite(score)) score = 0;

      const healthScale = def.lifecycle_state === "DEGRADED" ? 0.5 : 1.0;
      const riskScale = Math.round(Math.max(0.1, Number(p.risk_scale ?? 1.0) * healthScale) * 1000) / 1000;

      return {
        strategy_id: def.strategy_id,
        name: def.name,
        lifecycle_state: def.lifecycle_state,
        score: Math.round(score * 1000) / 1000,
        regime_match: regimeMatch,
        risk_scale: eligible ? riskScale : 0,
        oos_sharpe: def.performance_summary?.sharpe ?? null,
        expectancy_r: def.performance_summary?.expectancy_r ?? null,
        closed_trades: Number(def.performance_summary?.total_trades ?? 0),
        eligible,
        reason: !eligible
          ? `${def.lifecycle_state}: ${def.suspended_reason || "ineligible"}`
          : `${regimeMatch} regime fit · ${def.lifecycle_state}`,
      };
    });

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates.find((c) => c.eligible);
    if (!best) {
      return {
        mode,
        strategy_id: "none",
        strategy_name: "None (All Suspended)",
        lifecycle_state: "SUSPENDED",
        regime,
        risk_scale: 0,
        effective_min_edge_r: null,
        effective_reward_risk: null,
        effective_sl_sigma_mult: 1.0,
        reason: "No non-suspended strategies remain in registry",
        blocked: true,
        candidates,
      };
    }

    const bestDef = defs.find((d) => d.strategy_id === best.strategy_id)!;
    const p = (bestDef.config_json || {}) as Partial<StrategyParameters>;

    return {
      mode,
      strategy_id: bestDef.strategy_id,
      strategy_name: bestDef.name,
      lifecycle_state: bestDef.lifecycle_state,
      regime,
      risk_scale: best.risk_scale,
      effective_min_edge_r: p.min_edge_r ?? null,
      effective_reward_risk: p.reward_risk ?? null,
      effective_sl_sigma_mult: Number(p.sl_sigma_mult ?? 1.0) || 1.0,
      reason: `Selected ${bestDef.name} (${best.regime_match} fit for ${regime}, score ${best.score.toFixed(2)})`,
      blocked: false,
      candidates,
    };
  }

  /**
   * Re-evaluate health & OOS stats for strategies given realized closed trades & labelled decisions.
   * Preserves sticky SUSPENDED freezes (only explicit promotion resets SUSPENDED).
   */
  evaluateStrategies(
    allTrades: TradeAccountingLike[],
    allDecisions: any[],
    opts: { persist?: boolean; recentDecisionsForExpiration?: any[]; equityUsdt?: number | null } = {}
  ): Array<{
    strategy: StrategyRecord;
    health: ReturnType<typeof evaluateStrategyHealth> & { persistedState?: StrategyLifecycleState | null };
    edge_expiration: EdgeExpirationStatus;
  }> {
    const defs = this.listStrategies();
    const out: Array<{
      strategy: StrategyRecord;
      health: ReturnType<typeof evaluateStrategyHealth> & { persistedState?: StrategyLifecycleState | null };
      edge_expiration: EdgeExpirationStatus;
    }> = [];

    const now = Date.now() / 1000;
    const closedAll = allTrades.filter((t) => t.status === "closed");
    const tradeByDecisionId = new Map<number, TradeAccountingLike>();
    for (const t of closedAll) {
      const decId = (t as any).decision_id;
      if (decId != null && !tradeByDecisionId.has(decId)) {
        tradeByDecisionId.set(decId, t);
      }
    }

    const computeEce = (pairs: Array<{ p: number; y: number }>, bins = 5): number | null => {
      if (pairs.length < 10) return null;
      let total = 0;
      for (let b = 0; b < bins; b++) {
        const lo = b / bins;
        const hi = (b + 1) / bins;
        const slice = pairs.filter((pt) => pt.p >= lo && (b === bins - 1 ? pt.p <= hi : pt.p < hi));
        if (!slice.length) continue;
        const avgP = slice.reduce((acc, pt) => acc + pt.p, 0) / slice.length;
        const avgY = slice.reduce((acc, pt) => acc + pt.y, 0) / slice.length;
        total += (slice.length / pairs.length) * Math.abs(avgP - avgY);
      }
      return Math.round(total * 10000) / 10000;
    };

    for (const def of defs) {
      // Strict originating-strategy attribution: do NOT silently reassign unattributed legacy trades
      // to a different strategy when evaluating live strategy health.
      const stratTrades = closedAll.filter((t) => {
        const rawSid = (t as any).strategy_id;
        return typeof rawSid === "string" && rawSid.trim() === def.strategy_id;
      });

      let wins = 0;
      let sumR = 0;
      let countR = 0;
      let netPnl = 0;
      const rSeries: number[] = [];
      const slipDevs: number[] = [];
      const feeDevs: number[] = [];
      let reconFailures = 0;
      let reconciledKnown = 0;

      const chronoTrades = [...stratTrades].sort(
        (a, b) => Number(a.closed_ts ?? a.opened_ts ?? 0) - Number(b.closed_ts ?? b.opened_ts ?? 0)
      );
      for (const t of chronoTrades) {
        const fin = computeTradeFinancials(t);
        netPnl += fin.net_pnl_usdt;
        if (fin.net_pnl_usdt > 0) wins++;
        if (fin.net_r_multiple != null && Number.isFinite(fin.net_r_multiple)) {
          rSeries.push(fin.net_r_multiple);
          sumR += fin.net_r_multiple;
          countR++;
        }
        const entrySlip = (t as any).entry_slip_bp;
        if (typeof entrySlip === "number" && Number.isFinite(entrySlip)) {
          slipDevs.push(Math.abs(entrySlip));
        }
        const notional = Number((t as any).notional || 0);
        const estComm = Number((t as any).estimated_commission_usdt);
        if (Number.isFinite(estComm) && notional > 0 && Number.isFinite(fin.commissions_usdt)) {
          feeDevs.push(Math.abs(((fin.commissions_usdt - estComm) / notional) * 10000));
        }
        const reconFlag = (t as any).reconciled;
        if (typeof reconFlag === "boolean") {
          reconciledKnown++;
          if (!reconFlag) reconFailures++;
        }
      }

      const meanR = countR > 0 ? sumR / countR : null;
      const expR = meanR != null ? Math.round(meanR * 1000) / 1000 : null;
      let sharpe: number | null = null;
      if (rSeries.length >= 3 && meanR != null) {
        const sd = Math.sqrt(
          rSeries.reduce((a, b) => a + (b - meanR) * (b - meanR), 0) / (rSeries.length - 1)
        );
        sharpe = sd > 1e-6 ? Math.round(((meanR / sd) * Math.sqrt(252)) * 100) / 100 : 0;
      }

      let peak = 0;
      let cum = 0;
      let maxDdAbs = 0;
      for (const t of chronoTrades) {
        const fin = computeTradeFinancials(t);
        cum += fin.net_pnl_usdt;
        if (cum > peak) peak = cum;
        const dd = peak - cum;
        if (dd > maxDdAbs) maxDdAbs = dd;
      }
      // Drawdown is only meaningful when there is at least one closed trade and a known account equity.
      const baseEquity =
        opts.equityUsdt != null && Number.isFinite(opts.equityUsdt) && opts.equityUsdt > 0
          ? opts.equityUsdt
          : null;
      const rawStart = baseEquity != null ? baseEquity - cum : 0;
      const peakEquity =
        baseEquity != null
          ? rawStart > 0
            ? rawStart + peak
            : Math.max(baseEquity, peak)
          : 0;
      const maxDdPct: number | null =
        chronoTrades.length > 0 && baseEquity != null && peakEquity > 0
          ? Math.round(Math.min(100, (maxDdAbs / peakEquity) * 100) * 100) / 100
          : null;

      const stratDecs = allDecisions.filter((d) => {
        const rawSid = d.decision_json?.strategy_id;
        return typeof rawSid === "string" && rawSid.trim() === def.strategy_id;
      });

      let brierScore: number | null = null;
      const probPairs: Array<{ p: number; y: number }> = [];
      const scored = stratDecs.filter((d) => d.label_json?.direction != null && (d.decision_json?.p_up != null || d.parsed_json?.direction?.p != null));
      for (const d of scored) {
        const p = Number(d.decision_json?.p_up ?? d.parsed_json?.direction?.p);
        if (Number.isFinite(p) && p >= 0 && p <= 1) {
          probPairs.push({ p, y: d.label_json.direction ? 1 : 0 });
        }
      }
      if (probPairs.length >= 5) {
        const bSum = probPairs.reduce((acc, pt) => acc + (pt.p - pt.y) * (pt.p - pt.y), 0);
        brierScore = Math.round((bSum / probPairs.length) * 10000) / 10000;
      }
      const ece = computeEce(probPairs);

      const slippageDeviationBp =
        slipDevs.length > 0 ? Math.round((slipDevs.reduce((a, b) => a + b, 0) / slipDevs.length) * 100) / 100 : null;
      const feeDeviationBp =
        feeDevs.length > 0 ? Math.round((feeDevs.reduce((a, b) => a + b, 0) / feeDevs.length) * 100) / 100 : null;
      const dataQualityScore: number | null =
        stratDecs.length > 0
          ? Math.round((stratDecs.filter((d) => d.decision_json?.data_sufficient !== false).length / stratDecs.length) * 1000) / 1000
          : null;
      const coveragePct: number | null =
        stratDecs.length > 0
          ? Math.round((stratDecs.filter((d) => d.label_json != null).length / stratDecs.length) * 1000) / 10
          : null;

      const healthSnap: StrategyHealthSnapshot = {
        netExpectancyR: expR,
        sampleSize: stratTrades.length,
        drawdownPct: maxDdPct,
        brierScore,
        ece,
        slippageDeviationBp,
        feeDeviationBp,
        dataQualityScore,
        coveragePct,
        reconciliationFailures: reconciledKnown > 0 ? reconFailures : null,
      };

      const persistedEval =
        opts.persist !== false
          ? this.registry.evaluateAndPersistHealth(def.strategy_id, healthSnap)
          : evaluateStrategyHealth(healthSnap);

      const obsSrc = opts.recentDecisionsForExpiration
        ? opts.recentDecisionsForExpiration.filter((d) => {
            const rawSid = d.decision_json?.strategy_id;
            return typeof rawSid === "string" && rawSid.trim() === def.strategy_id;
          })
        : stratDecs;
      const obs: ValidationObservation[] = obsSrc
        .filter((d) => !d.probe && d.label_json && (d.decision_json?.p_up != null || d.parsed_json?.direction?.p != null))
        .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0))
        .slice(-200)
        .map((d) => {
          const tr = tradeByDecisionId.get(d.id);
          const fin = tr ? computeTradeFinancials(tr) : null;
          return {
            id: d.id,
            ts: d.ts,
            endTs: d.ts + (d.horizon_min || 30) * 60,
            symbol: d.symbol,
            timeframe: d.decision_tf,
            regime: d.decision_json?.regime || "unknown",
            strategyId: d.decision_json?.strategy_id || def.strategy_id,
            provider: d.model_provider,
            side: d.action || "flat",
            predictedPUp: Number(d.decision_json?.p_up ?? d.parsed_json?.direction?.p ?? 0.5),
            actualUp: d.label_json?.direction ? 1 : 0,
            basePUp: 0.5,
            netR: fin?.net_r_multiple ?? null,
            executed: Boolean(tr),
          };
        });

      const edgeExp = evaluateEdgeExpiration(obs);

      const refreshed = this.getRecord(def.strategy_id) || { ...def };
      // If headless without SQLite, still enforce sticky suspension in memoryFallback
      if (!this.registry.get(def.strategy_id) && opts.persist !== false) {
        if (refreshed.lifecycle_state !== "SUSPENDED" && refreshed.lifecycle_state !== "RETIRED") {
          if (persistedEval.status === "SUSPENDED") {
            refreshed.lifecycle_state = "SUSPENDED";
            refreshed.suspended_reason = persistedEval.reasons.join("; ");
          } else if (persistedEval.status === "DEGRADED" && refreshed.lifecycle_state === "ACTIVE") {
            refreshed.lifecycle_state = "DEGRADED";
            refreshed.suspended_reason = persistedEval.reasons.join("; ");
          }
        }
      }

      if (opts.persist !== false) {
        refreshed.performance_summary = {
          total_trades: stratTrades.length,
          win_rate: stratTrades.length > 0 ? Math.round((wins / stratTrades.length) * 1000) / 1000 : null,
          expectancy_r: expR,
          sharpe,
          net_pnl_usdt: stratTrades.length > 0 ? Math.round(netPnl * 100) / 100 : null,
          max_drawdown_pct: maxDdPct,
          brier_score: brierScore,
          ece,
          slippage_deviation_bp: slippageDeviationBp,
          fee_deviation_bp: feeDeviationBp,
          data_quality_score: dataQualityScore,
          coverage_pct: coveragePct,
          reconciliation_failures: reconciledKnown > 0 ? reconFailures : null,
          health_status: persistedEval.status,
          health_evaluated_at: now,
          unmeasured_metrics: (persistedEval as any).unknownMetrics || [],
        };
        if (obs.length >= 10 && stratTrades.length > 0) {
          const segReport = buildSegmentedValidationReport(obs, { nTrials: defs.length, minSamples: 10 });
          const isRoutineSnapshot = (entry: { summary?: string }) =>
            typeof entry?.summary === "string" && entry.summary.startsWith("n=") && entry.summary.includes(" OOS_PF=");
          const auditEntries = refreshed.validation_history.filter((e) => !isRoutineSnapshot(e));
          const routineEntries = refreshed.validation_history.filter((e) => isRoutineSnapshot(e));
          refreshed.validation_history = [
            ...auditEntries.slice(-20),
            ...routineEntries.slice(-4),
            {
              ts: now,
              stage: refreshed.lifecycle_state,
              summary: `n=${stratTrades.length} exp=${expR ?? "n/a"}R sharpe=${sharpe ?? "n/a"} OOS_PF=${segReport.portfolio.profitFactor ?? "n/a"}`,
            },
          ];
        }
        refreshed.updated_at = now;
        this.saveRecord(refreshed);
      }

      const finalDef = this.getRecord(def.strategy_id) || refreshed;
      out.push({
        strategy: finalDef,
        health: {
          status: persistedEval.status === "SUSPENDED" ? "SUSPENDED" : persistedEval.status === "DEGRADED" ? "DEGRADED" : "HEALTHY",
          suspendNewEntries: persistedEval.suspendNewEntries,
          preserveProtectiveExits: true,
          reasons: persistedEval.reasons,
          persistedState: finalDef.lifecycle_state,
        },
        edge_expiration: edgeExp,
      });
    }

    return out;
  }
}
