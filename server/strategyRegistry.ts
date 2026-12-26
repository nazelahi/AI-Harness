import { initDb } from "./db.ts";

export type StrategyLifecycleState =
  | "EXPERIMENTAL"
  | "PAPER_VALIDATED"
  | "TESTNET_VALIDATED"
  | "APPROVED"
  | "ACTIVE"
  | "DEGRADED"
  | "SUSPENDED"
  | "RETIRED";

export interface StrategyRecord {
  strategy_id: string;
  version: string;
  name: string;
  lifecycle_state: StrategyLifecycleState;
  config_json: Record<string, any>;
  symbols: string[];
  markets: string[];
  timeframes: string[];
  risk_profile: Record<string, any>;
  validation_history: Array<{ ts: number; stage: string; summary: string; datasetHash?: string }>;
  performance_summary: Record<string, any>;
  suspended_reason: string | null;
  updated_at: number;
}

export interface StrategyHealthSnapshot {
  netExpectancyR: number | null;
  sampleSize: number;
  drawdownPct: number | null;
  brierScore: number | null;
  ece: number | null;
  slippageDeviationBp: number | null;
  feeDeviationBp: number | null;
  dataQualityScore: number | null; // 0..1, null when unmeasured
  coveragePct: number | null; // 0..100, null when unmeasured
  reconciliationFailures: number | null;
}

export interface StrategyHealthThresholds {
  minSamples: number;
  warnExpectancyR: number;
  suspendExpectancyR: number;
  warnDrawdownPct: number;
  suspendDrawdownPct: number;
  maxBrier: number;
  maxEce: number;
  maxSlippageDeviationBp: number;
  maxFeeDeviationBp: number;
  minDataQualityScore: number;
  minCoveragePct: number;
  maxReconciliationFailures: number;
}

export const DEFAULT_HEALTH_THRESHOLDS: StrategyHealthThresholds = {
  minSamples: 20,
  warnExpectancyR: 0.0,
  suspendExpectancyR: -0.1,
  warnDrawdownPct: 5.0,
  suspendDrawdownPct: 10.0,
  maxBrier: 0.28,
  maxEce: 0.12,
  maxSlippageDeviationBp: 15.0,
  maxFeeDeviationBp: 5.0,
  minDataQualityScore: 0.8,
  minCoveragePct: 70.0,
  maxReconciliationFailures: 2,
};

export interface PromotionEvidence {
  paperValidated?: boolean;
  testnetValidated?: boolean;
  operatorApproved?: boolean;
  oosSamples?: number;
  oosExpectancyR?: number | null;
  notes?: string;
}

const ALLOWED_PROMOTIONS: Record<StrategyLifecycleState, ReadonlySet<StrategyLifecycleState>> = {
  EXPERIMENTAL: new Set(["PAPER_VALIDATED", "SUSPENDED", "RETIRED"]),
  PAPER_VALIDATED: new Set(["TESTNET_VALIDATED", "SUSPENDED", "RETIRED"]),
  TESTNET_VALIDATED: new Set(["APPROVED", "SUSPENDED", "RETIRED"]),
  APPROVED: new Set(["ACTIVE", "SUSPENDED", "RETIRED"]),
  ACTIVE: new Set(["DEGRADED", "SUSPENDED", "RETIRED"]),
  DEGRADED: new Set(["SUSPENDED", "ACTIVE", "RETIRED"]),
  SUSPENDED: new Set(["APPROVED", "PAPER_VALIDATED", "RETIRED"]), // NEVER auto-reactivates straight to ACTIVE
  RETIRED: new Set([]),
};

export function canPromoteStrategy(
  rec: StrategyRecord,
  target: StrategyLifecycleState,
  evidence: PromotionEvidence = {}
): { ok: boolean; reason: string } {
  if (rec.lifecycle_state === target) return { ok: true, reason: "already in target state" };
  if (!ALLOWED_PROMOTIONS[rec.lifecycle_state]?.has(target)) {
    return {
      ok: false,
      reason: `disallowed lifecycle transition ${rec.lifecycle_state} -> ${target}`,
    };
  }
  if (target === "PAPER_VALIDATED" && !evidence.paperValidated) {
    return { ok: false, reason: "PAPER_VALIDATED requires verified paper validation evidence" };
  }
  if (target === "TESTNET_VALIDATED" && !evidence.testnetValidated) {
    return { ok: false, reason: "TESTNET_VALIDATED requires real Binance Testnet verification evidence" };
  }
  if (target === "APPROVED" && !evidence.operatorApproved) {
    return { ok: false, reason: "APPROVED requires explicit operator approval" };
  }
  if (target === "ACTIVE" && rec.lifecycle_state === "SUSPENDED") {
    return { ok: false, reason: "SUSPENDED strategy must pass APPROVED review before returning to ACTIVE" };
  }
  return { ok: true, reason: evidence.notes || `transitioned to ${target}` };
}

export function evaluateStrategyHealth(
  snap: StrategyHealthSnapshot,
  thresholds: StrategyHealthThresholds = DEFAULT_HEALTH_THRESHOLDS
): {
  status: "HEALTHY" | "DEGRADED" | "SUSPENDED";
  suspendNewEntries: boolean;
  preserveProtectiveExits: true;
  reasons: string[];
  unknownMetrics?: string[];
} {
  const reasons: string[] = [];
  const unknownMetrics: string[] = [];
  let degrade = false;
  let suspend = false;

  if (snap.reconciliationFailures == null) {
    unknownMetrics.push("reconciliationFailures");
  } else if (snap.reconciliationFailures >= thresholds.maxReconciliationFailures) {
    suspend = true;
    reasons.push(`reconciliation failures ${snap.reconciliationFailures} >= ${thresholds.maxReconciliationFailures}`);
  }

  if (snap.drawdownPct == null) {
    unknownMetrics.push("drawdownPct");
  } else if (snap.drawdownPct >= thresholds.suspendDrawdownPct) {
    suspend = true;
    reasons.push(`drawdown ${snap.drawdownPct.toFixed(2)}% >= suspend limit ${thresholds.suspendDrawdownPct}%`);
  } else if (snap.drawdownPct >= thresholds.warnDrawdownPct) {
    degrade = true;
    reasons.push(`drawdown ${snap.drawdownPct.toFixed(2)}% >= warn limit ${thresholds.warnDrawdownPct}%`);
  }

  if (snap.netExpectancyR == null) {
    unknownMetrics.push("netExpectancyR");
  } else if (snap.sampleSize >= thresholds.minSamples) {
    if (snap.netExpectancyR < thresholds.suspendExpectancyR) {
      suspend = true;
      reasons.push(`net expectancy ${snap.netExpectancyR}R < ${thresholds.suspendExpectancyR}R`);
    } else if (snap.netExpectancyR < thresholds.warnExpectancyR) {
      degrade = true;
      reasons.push(`net expectancy negative (${snap.netExpectancyR}R)`);
    }
  }

  if (snap.brierScore == null) {
    unknownMetrics.push("brierScore");
  } else if (snap.brierScore > thresholds.maxBrier) {
    degrade = true;
    reasons.push(`Brier score ${snap.brierScore} > ${thresholds.maxBrier}`);
  }

  if (snap.ece == null) {
    unknownMetrics.push("ece");
  } else if (snap.ece > thresholds.maxEce) {
    degrade = true;
    reasons.push(`ECE ${snap.ece} > ${thresholds.maxEce}`);
  }

  if (snap.slippageDeviationBp == null) {
    unknownMetrics.push("slippageDeviationBp");
  } else if (snap.slippageDeviationBp > thresholds.maxSlippageDeviationBp) {
    degrade = true;
    reasons.push(`slippage deviation ${snap.slippageDeviationBp}bp > ${thresholds.maxSlippageDeviationBp}bp`);
  }

  if (snap.feeDeviationBp == null) {
    unknownMetrics.push("feeDeviationBp");
  } else if (snap.feeDeviationBp > thresholds.maxFeeDeviationBp) {
    degrade = true;
    reasons.push(`fee deviation ${snap.feeDeviationBp}bp > ${thresholds.maxFeeDeviationBp}bp`);
  }

  if (snap.dataQualityScore == null) {
    unknownMetrics.push("dataQualityScore");
  } else if (snap.dataQualityScore < thresholds.minDataQualityScore) {
    degrade = true;
    reasons.push(`data quality ${snap.dataQualityScore.toFixed(2)} < ${thresholds.minDataQualityScore}`);
  }

  if (snap.coveragePct == null) {
    unknownMetrics.push("coveragePct");
  } else if (snap.coveragePct < thresholds.minCoveragePct) {
    degrade = true;
    reasons.push(`coverage ${snap.coveragePct.toFixed(1)}% < ${thresholds.minCoveragePct}%`);
  }

  const status = suspend ? "SUSPENDED" : degrade ? "DEGRADED" : "HEALTHY";
  const finalReasons = reasons.length
    ? reasons
    : snap.sampleSize < thresholds.minSamples
      ? [`insufficient completed trade samples (${snap.sampleSize}/${thresholds.minSamples}) — no automatic degradation`]
      : unknownMetrics.length
        ? [`measured strategy health checks nominal (unmeasured: ${unknownMetrics.join(", ")})`]
        : ["all strategy health checks nominal"];
  return {
    status,
    suspendNewEntries: suspend || degrade,
    preserveProtectiveExits: true,
    reasons: finalReasons,
    unknownMetrics,
  };
}

export class StrategyRegistry {
  upsert(rec: StrategyRecord): void {
    const conn = initDb();
    if (!conn) return;
    conn
      .prepare(
        `INSERT OR REPLACE INTO strategy_registry (
          strategy_id, version, name, lifecycle_state, config_json,
          symbols_json, markets_json, timeframes_json, risk_profile_json,
          validation_history_json, performance_summary_json, suspended_reason, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rec.strategy_id,
        rec.version,
        rec.name,
        rec.lifecycle_state,
        JSON.stringify(rec.config_json),
        JSON.stringify(rec.symbols),
        JSON.stringify(rec.markets),
        JSON.stringify(rec.timeframes),
        JSON.stringify(rec.risk_profile),
        JSON.stringify(rec.validation_history),
        JSON.stringify(rec.performance_summary),
        rec.suspended_reason,
        rec.updated_at
      );
  }

  get(strategyId: string): StrategyRecord | null {
    const conn = initDb();
    if (!conn) return null;
    const row = conn.prepare("SELECT * FROM strategy_registry WHERE strategy_id = ?").get(strategyId) as any;
    if (!row) return null;
    return this.mapRow(row);
  }

  list(): StrategyRecord[] {
    const conn = initDb();
    if (!conn) return [];
    const rows = conn.prepare("SELECT * FROM strategy_registry ORDER BY updated_at DESC").all() as any[];
    return rows.map((r) => this.mapRow(r));
  }

  private mapRow(row: any): StrategyRecord {
    const safeParse = (s: string, fallback: any) => {
      try {
        return JSON.parse(s);
      } catch {
        return fallback;
      }
    };
    return {
      strategy_id: String(row.strategy_id),
      version: String(row.version),
      name: String(row.name),
      lifecycle_state: String(row.lifecycle_state) as StrategyLifecycleState,
      config_json: safeParse(row.config_json, {}),
      symbols: safeParse(row.symbols_json, []),
      markets: safeParse(row.markets_json, []),
      timeframes: safeParse(row.timeframes_json, []),
      risk_profile: safeParse(row.risk_profile_json, {}),
      validation_history: safeParse(row.validation_history_json, []),
      performance_summary: safeParse(row.performance_summary_json, {}),
      suspended_reason: row.suspended_reason == null ? null : String(row.suspended_reason),
      updated_at: Number(row.updated_at),
    };
  }

  promote(strategyId: string, target: StrategyLifecycleState, evidence: PromotionEvidence = {}): { ok: boolean; reason: string; record: StrategyRecord | null } {
    const rec = this.get(strategyId);
    if (!rec) return { ok: false, reason: `strategy ${strategyId} not found`, record: null };
    const gate = canPromoteStrategy(rec, target, evidence);
    if (!gate.ok) return { ok: false, reason: gate.reason, record: rec };

    const prev = rec.lifecycle_state;
    if (prev === target) {
      return { ok: true, reason: `strategy ${strategyId} already in ${target}`, record: rec };
    }
    rec.lifecycle_state = target;
    rec.suspended_reason = target === "SUSPENDED" || target === "DEGRADED" ? gate.reason : null;
    rec.validation_history.push({ ts: Date.now() / 1000, stage: target, summary: gate.reason });
    rec.updated_at = Date.now() / 1000;
    this.upsert(rec);
    this.recordHealthEvent(strategyId, prev, target, target === "SUSPENDED" || target === "DEGRADED", [gate.reason]);
    return { ok: true, reason: gate.reason, record: rec };
  }

  /**
   * Persist health evaluation. If degraded/suspended, NEVER auto-reactivates on subsequent
   * nominal readings or restarts — explicit operator review/approval is required!
   */
  evaluateAndPersistHealth(
    strategyId: string,
    snap: StrategyHealthSnapshot,
    thresholds: StrategyHealthThresholds = DEFAULT_HEALTH_THRESHOLDS
  ) {
    const rec = this.get(strategyId);
    const evalRes = evaluateStrategyHealth(snap, thresholds);
    if (!rec) return { ...evalRes, persistedState: null };

    // Sticky suspension/degradation: never auto-reactivate without explicit approval!
    if (rec.lifecycle_state === "SUSPENDED" || rec.lifecycle_state === "RETIRED") {
      return {
        status: rec.lifecycle_state,
        suspendNewEntries: true,
        preserveProtectiveExits: true as const,
        reasons: rec.suspended_reason ? [`sticky ${rec.lifecycle_state}: ${rec.suspended_reason}`] : evalRes.reasons,
        persistedState: rec.lifecycle_state,
      };
    }

    if (rec.lifecycle_state === "DEGRADED" && evalRes.status === "HEALTHY") {
      return {
        status: "DEGRADED" as const,
        suspendNewEntries: true,
        preserveProtectiveExits: true as const,
        reasons: rec.suspended_reason ? [`sticky DEGRADED: ${rec.suspended_reason}`] : evalRes.reasons,
        persistedState: "DEGRADED" as StrategyLifecycleState,
      };
    }

    if (evalRes.status === "SUSPENDED" || (evalRes.status === "DEGRADED" && rec.lifecycle_state === "ACTIVE")) {
      const prev = rec.lifecycle_state;
      const next: StrategyLifecycleState = evalRes.status === "SUSPENDED" ? "SUSPENDED" : "DEGRADED";
      rec.lifecycle_state = next;
      rec.suspended_reason = evalRes.reasons.join("; ");
      rec.updated_at = Date.now() / 1000;
      this.upsert(rec);
      this.recordHealthEvent(strategyId, prev, next, true, evalRes.reasons);
    }

    return { ...evalRes, persistedState: rec.lifecycle_state };
  }

  private recordHealthEvent(
    strategyId: string,
    prevState: string,
    nextState: string,
    suspendEntries: boolean,
    reasons: string[]
  ): void {
    const conn = initDb();
    if (!conn) return;
    try {
      conn
        .prepare(
          `INSERT INTO strategy_health_events (ts, strategy_id, prev_state, next_state, suspend_entries, reasons_json)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(Date.now() / 1000, strategyId, prevState, nextState, suspendEntries ? 1 : 0, JSON.stringify(reasons));
    } catch {
      // best-effort audit log
    }
  }
}
