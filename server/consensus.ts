import { bracketEv, RETURN_BIN_IDS, type computeCosts } from "./quant.ts";
import type { ParsedAnswer } from "./modelClient.ts";
import {
  evaluateForecastCoherence,
  validateSevenQuestionForecast,
  type ForecastCoherenceResult,
  type ForecastValidationResult,
} from "./signalIntegrity.ts";

export type SingleProviderFallbackPolicy =
  | "require_dual_consensus"
  | "paper_only_single_provider"
  | "allow_single_provider";

export type CanonicalOperatingMode =
  | "DUAL_PROVIDER_REQUIRED"
  | "ADAPTIVE_PROVIDER"
  | "SINGLE_PROVIDER";

export type ConsensusOperatingMode =
  | CanonicalOperatingMode
  | "SINGLE_PROVIDER_FALLBACK"
  | "CONSENSUS_DISABLED";

export type ConsensusStatus =
  | "AGREEMENT"
  | "PARTIAL_AGREEMENT"
  | "DISAGREEMENT"
  | "INSUFFICIENT_DATA"
  | "PROVIDER_FAILURE"
  | "ADAPTIVE_SINGLE_PROVIDER"
  | "SINGLE_PROVIDER";

export type ConsensusDirection = "LONG" | "SHORT" | "NEUTRAL";

export interface ProviderForecastInput {
  provider: string;
  model?: string;
  status: "ok" | "timeout" | "error" | "unavailable" | "invalid";
  latencyMs: number;
  parsed: Record<string, ParsedAnswer> | null;
  error?: string | null;
  // Phase 2 structured forecast metadata (optional for backwards compatibility)
  forecastId?: string;
  snapshotId?: string;
  forecastTs?: number; // unix ms
  symbol?: string;
  timeframe?: string;
  marketRegime?: string | null;
  horizonMin?: number;
  uncertainty?: number | null;
  holdProb?: number | null;
  setupQuality?: number | null;
  invalidatingConditions?: string[];
  reasoningSummary?: string | null;
  calibrationVersion?: string | null;
  calibrated?: boolean;
  aborted?: boolean;
  attempts?: number;
  rawUsage?: Record<string, any> | null;
}

export interface ValidatedProviderForecast extends ProviderForecastInput {
  validation: ForecastValidationResult | null;
  coherence: ForecastCoherenceResult | null;
  evLong: number | null;
  evShort: number | null;
  direction: "long" | "short" | "flat";
  directionalPreference: ConsensusDirection;
  pUp: number | null;
  holdProb: number | null;
  setupQuality: number | null;
  uncertainty: number | null;
  rejectionReasons: string[];
  usable: boolean;
}

export interface ProviderOutcomeObservation {
  provider: string;
  modelId?: string | null;
  model?: string | null;
  predictedPUp: number;
  actualUp: 0 | 1;
  predictedSide: "long" | "short" | "flat";
  sideWon?: 0 | 1;
  responded: boolean;
  ts?: number; // unix ms or sec; sorted chronologically when present
  marketRegime?: string | null;
  horizonMin?: number | null;
  symbol?: string | null;
  marketType?: string | null;
  strategyId?: string | null;
}

export interface ProviderRegimeReliability {
  sampleSize: number;
  brierScore: number | null;
  logLoss: number | null;
  directionAccuracy: number | null;
}

export interface ProviderReliabilityStats {
  provider: string;
  providerId: string;
  modelId: string | null;
  calibrationKey: string;
  sampleSize: number;
  totalAttempts: number;
  coverage: number;
  directionAccuracy: number | null;
  brierScore: number | null;
  logLoss: number | null;
  calibrationError: number | null;
  precision?: number | null;
  recall?: number | null;
  falsePositiveRate?: number | null;
  falseNegativeRate?: number | null;
  longSampleSize: number;
  shortSampleSize: number;
  longWinRate: number | null;
  shortWinRate: number | null;
  status: "sufficient" | "insufficient_evidence";
  calibrated: boolean;
  calibrationVersion: string;
  regimeStats: Record<string, ProviderRegimeReliability>;
  horizonStats?: Record<string, ProviderRegimeReliability>;
  symbolStats?: Record<string, ProviderRegimeReliability>;
  marketTypeStats?: Record<string, ProviderRegimeReliability>;
  strategyStats?: Record<string, ProviderRegimeReliability>;
  segmentStats?: Record<string, ProviderRegimeReliability>;
  weight: number;
}

export interface ConsensusPolicy {
  fallbackPolicy: SingleProviderFallbackPolicy;
  isLiveVenue: boolean;
  maxProbDisagreement: number;
  maxEvDisagreementR: number;
  minSampleForWeighting: number;
  slBp: number;
  tpBp: number;
  costs: ReturnType<typeof computeCosts>;
  /** Directional cost models (fixes asymmetric unsigned funding penalty in consensus). */
  costsLong?: ReturnType<typeof computeCosts>;
  costsShort?: ReturnType<typeof computeCosts>;
  // Phase 2 strict validation & mode controls (optional for backwards compatibility)
  operatingMode?: ConsensusOperatingMode;
  expectedSnapshotId?: string;
  expectedSymbol?: string;
  expectedTimeframe?: string;
  expectedHorizonMin?: number;
  expectedMarketRegime?: string | null;
  maxForecastAgeS?: number;
  nowMs?: number;
  requireCalibrationForWeighting?: boolean;
  /** Phase 2.1: Require sufficient out-of-sample calibration for live authorization (defaults true in DUAL_PROVIDER_REQUIRED). */
  requireCalibrationForLive?: boolean;
  /** Phase 2.1: Require snapshot/symbol/timeframe/horizon/regime metadata on each forecast (defaults true when expectedSnapshotId is set). */
  requireProviderMetadata?: boolean;
  /** Phase 3.1: Explicitly approved provider IDs (used in ADAPTIVE_PROVIDER mode). */
  approvedProviders?: readonly string[];
  /** Phase 3.1: Minimum healthy providers required (default 2 in DUAL_PROVIDER_REQUIRED, user-configured 1..approved pool size in ADAPTIVE_PROVIDER). */
  minProviders?: number;
  /** Phase 3.1: Explicit operator confirmation required before weakening live trading to single-provider authorization. */
  allowSingleProviderLive?: boolean;
  /** Phase 2.1: Required provider identities for genuine dual consensus (defaults to ["gemini", "apple"]). */
  requiredProviders?: readonly string[];
  /** Full adaptive selection audit log entries captured before inference (standby, exclusions, promotions). */
  preSelectionLog?: ProviderSelectionRecord[];
}

export interface ProviderSelectionRecord {
  provider: string;
  model: string | null;
  role: "primary" | "secondary" | "fallback";
  selected: boolean;
  reason: string;
}

export interface AdaptiveCandidateInput {
  providerId: string;
  modelId?: string | null;
  configured: boolean;
  healthState: string;
  latencyMs?: number | null;
  calibrated?: boolean;
  sampleSize?: number;
  unavailableReason?: string | null;
}

export interface AdaptiveSelectionResult {
  selected: string[];
  standby: string[];
  excluded: string[];
  roles: Record<string, "primary" | "secondary" | "fallback">;
  selectionLog: ProviderSelectionRecord[];
}

function adaptiveHealthTier(state: string): number {
  switch (String(state || "").toUpperCase()) {
    case "AVAILABLE":
      return 3;
    case "CONFIGURED":
    case "DEGRADED":
    case "NOT_VERIFIED":
    case "INITIALIZING":
      return 2;
    case "TIMEOUT":
    case "UNAVAILABLE":
    case "ERROR":
      return 1;
    case "PERMISSION_DENIED":
    case "NOT_CONFIGURED":
    default:
      return 0;
  }
}

/**
 * Deterministically select and rank adaptive providers strictly inside the approved allowlist.
 * Ranks by: health tier > calibration > preferred primary/secondary > latency > stable id order.
 */
export function selectAdaptiveProviderCandidates(params: {
  approvedProviders: readonly string[];
  preferredPrimary?: string | null;
  preferredSecondary?: string | null;
  candidates: readonly AdaptiveCandidateInput[];
  targetCount?: number;
}): AdaptiveSelectionResult {
  const approvedSet = new Set(params.approvedProviders.map((p) => p.trim().toLowerCase()).filter(Boolean));
  const prefPrimary = params.preferredPrimary ? params.preferredPrimary.trim().toLowerCase() : null;
  const prefSecondary = params.preferredSecondary ? params.preferredSecondary.trim().toLowerCase() : null;
  const targetCount = Math.max(1, Math.min(4, Math.trunc(params.targetCount ?? 2)));

  const seen = new Set<string>();
  const eligible: Array<AdaptiveCandidateInput & { id: string; tier: number; calRank: number; prefRank: number; latRank: number }> = [];
  const excluded: string[] = [];
  const selectionLog: ProviderSelectionRecord[] = [];

  for (const c of params.candidates) {
    const id = String(c.providerId || "").trim().toLowerCase();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (!approvedSet.has(id)) {
      excluded.push(id);
      selectionLog.push({
        provider: id,
        model: c.modelId ?? null,
        role: "fallback",
        selected: false,
        reason: "excluded: not in approved_providers allowlist",
      });
      continue;
    }
    const normHealth = String(c.healthState || "").toUpperCase();
    if (!c.configured) {
      excluded.push(id);
      selectionLog.push({
        provider: id,
        model: c.modelId ?? null,
        role: id === prefPrimary ? "primary" : id === prefSecondary ? "secondary" : "fallback",
        selected: false,
        reason: c.unavailableReason || "excluded: provider not configured",
      });
      continue;
    }
    if (normHealth === "PERMISSION_DENIED") {
      excluded.push(id);
      selectionLog.push({
        provider: id,
        model: c.modelId ?? null,
        role: id === prefPrimary ? "primary" : id === prefSecondary ? "secondary" : "fallback",
        selected: false,
        reason: c.unavailableReason || "excluded: PERMISSION_DENIED",
      });
      continue;
    }
    const tier = adaptiveHealthTier(normHealth);
    const calRank = c.calibrated ? 1 : 0;
    const prefRank = id === prefPrimary ? 2 : id === prefSecondary ? 1 : 0;
    const latRank = c.latencyMs != null && Number.isFinite(c.latencyMs) && c.latencyMs >= 0 ? c.latencyMs : Number.POSITIVE_INFINITY;
    eligible.push({ ...c, id, tier, calRank, prefRank, latRank });
  }

  eligible.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.calRank !== a.calRank) return b.calRank - a.calRank;
    if (b.prefRank !== a.prefRank) return b.prefRank - a.prefRank;
    if (a.latRank !== b.latRank) return a.latRank - b.latRank;
    return a.id.localeCompare(b.id);
  });

  const selected: string[] = [];
  const standby: string[] = [];
  const roles: Record<string, "primary" | "secondary" | "fallback"> = {};

  for (let i = 0; i < eligible.length; i += 1) {
    const e = eligible[i];
    const role: "primary" | "secondary" | "fallback" =
      i === 0 ? "primary" : i === 1 ? "secondary" : "fallback";
    roles[e.id] = role;
    const detail = [
      `health=${e.healthState || "UNKNOWN"}`,
      e.calibrated ? `cal=yes(n=${e.sampleSize ?? 0})` : "cal=no",
      e.latencyMs != null && Number.isFinite(e.latencyMs) ? `lat=${Math.round(e.latencyMs)}ms` : null,
      e.id === prefPrimary ? "preferred=primary" : e.id === prefSecondary ? "preferred=secondary" : null,
    ]
      .filter(Boolean)
      .join(", ");
    if (i < targetCount) {
      selected.push(e.id);
      selectionLog.push({
        provider: e.id,
        model: e.modelId ?? null,
        role,
        selected: true,
        reason: `adaptive selected (${role}; ${detail})`,
      });
    } else {
      standby.push(e.id);
      selectionLog.push({
        provider: e.id,
        model: e.modelId ?? null,
        role: "fallback",
        selected: false,
        reason: `adaptive standby (${detail})`,
      });
    }
  }

  return { selected, standby, excluded, roles, selectionLog };
}

export interface ConsensusProviderSummary {
  provider: string;
  model: string | null;
  forecastId: string | null;
  snapshotId: string | null;
  status: string;
  direction: ConsensusDirection;
  evLong: number | null;
  evShort: number | null;
  pUp: number | null;
  holdProb: number | null;
  setupQuality: number | null;
  latencyMs: number;
  usable: boolean;
  error: string | null;
  rejectionReasons: string[];
  calibrationVersion: string;
  calibrated: boolean;
}

export interface ConsensusResult {
  mode: "dual_consensus" | "single_provider_fallback" | "single_provider" | "no_valid_forecast";
  operatingMode: ConsensusOperatingMode;
  canonicalMode: CanonicalOperatingMode;
  consensusPerformed: boolean;
  singleProvider: boolean;
  status: ConsensusStatus;
  direction: ConsensusDirection;
  confidence: number | null;
  disagreementScore: number | null;
  primaryProvider?: string | null;
  primaryForecastId?: string | null;
  geminiForecastId: string | null;
  appleForecastId: string | null;
  secondaryProvider?: string | null;
  secondaryForecastId?: string | null;
  snapshotId: string | null;
  combinedExpectedValue: number | null;
  combinedEvLong: number | null;
  combinedEvShort: number | null;
  calibrated: boolean;
  calibrationVersions: Record<string, string>;
  createdAt: number;
  providersEvaluated: ValidatedProviderForecast[];
  providerResults: ConsensusProviderSummary[];
  usableProviders: string[];
  unavailableOrFailed: Array<{ provider: string; status: string; error: string | null }>;
  selectionLog: ProviderSelectionRecord[];
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  directionAgreement: boolean | null;
  consensusDirection: "long" | "short" | "flat";
  probabilityDisagreement: number | null;
  maxProbDisagreement: number;
  evDisagreementR: number | null;
  evDisagreementLongR: number | null;
  evDisagreementShortR: number | null;
  maxEvDisagreementR: number;
  providerIdentityValid: boolean;
  providerIdentityErrors: string[];
  providerIndependence?: { independent: boolean; sharedModels: string[]; warning: string | null };
  calibrationRequiredForLive: boolean;
  coherenceComparison: Record<string, number | null>;
  blendedParsed: Record<string, ParsedAnswer> | null;
  weightsUsed: Record<string, number>;
  fallbackPolicyApplied: SingleProviderFallbackPolicy;
  authorized: boolean;
  allowPaperOnly: boolean;
  integrityImpact: "none" | "caution" | "restricted" | "invalid";
  reasons: string[];
}

export const REQUIRED_DUAL_PROVIDERS = ["gemini", "apple"] as const;

function r4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function toUpperDir(d: "long" | "short" | "flat"): ConsensusDirection {
  return d === "long" ? "LONG" : d === "short" ? "SHORT" : "NEUTRAL";
}

function computeLogLoss(preds: number[], actuals: number[]): number | null {
  if (!preds.length) return null;
  let sum = 0;
  for (let i = 0; i < preds.length; i++) {
    const p = Math.max(1e-6, Math.min(1 - 1e-6, preds[i]));
    const y = actuals[i];
    sum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }
  return r4(sum / preds.length);
}

function computeEce(preds: number[], actuals: number[], bins = 5): number | null {
  if (!preds.length) return null;
  let ece = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    const idxs: number[] = [];
    for (let i = 0; i < preds.length; i++) {
      const p = Math.max(0, Math.min(0.9999, preds[i]));
      if (p >= lo && p < hi) idxs.push(i);
    }
    if (!idxs.length) continue;
    const meanP = idxs.reduce((a, i) => a + preds[i], 0) / idxs.length;
    const obs = idxs.reduce((a, i) => a + actuals[i], 0) / idxs.length;
    ece += (idxs.length / preds.length) * Math.abs(meanP - obs);
  }
  return r4(ece);
}

export function makeCalibrationKey(provider: string, modelId?: string | null): string {
  const prov = String(provider || "").trim().toLowerCase();
  const mod = typeof modelId === "string" ? modelId.trim().toLowerCase() : "";
  return mod ? `${prov}::${mod}` : prov;
}

export function makeCalibrationSegmentKey(parts: {
  provider: string;
  modelId?: string | null;
  symbol?: string | null;
  marketType?: string | null;
  horizonMin?: number | null;
  marketRegime?: string | null;
  strategyId?: string | null;
}): string {
  const prov = String(parts.provider || "unknown").trim().toLowerCase() || "unknown";
  const mod = typeof parts.modelId === "string" && parts.modelId.trim() ? parts.modelId.trim().toLowerCase() : "default";
  const sym = typeof parts.symbol === "string" && parts.symbol.trim() ? parts.symbol.trim().toUpperCase() : "ALL";
  const mkt = typeof parts.marketType === "string" && parts.marketType.trim() ? parts.marketType.trim().toLowerCase() : "futures";
  const hz = parts.horizonMin != null && Number.isFinite(parts.horizonMin) ? `${Math.round(parts.horizonMin)}m` : "unknown";
  const reg = typeof parts.marketRegime === "string" && parts.marketRegime.trim() ? parts.marketRegime.trim().toUpperCase() : "UNKNOWN";
  const strat = typeof parts.strategyId === "string" && parts.strategyId.trim() ? parts.strategyId.trim().toLowerCase() : "unassigned";
  return `${prov}|${mod}|${sym}|${mkt}|${hz}|${reg}|${strat}`;
}

/**
 * Look up empirical reliability strictly isolated by (providerId, modelId).
 * Never transfers calibration from one model update or provider to another.
 * Legacy untagged records (`modelId == null`) are matched ONLY when no model-scoped records exist for that provider.
 */
export function lookupProviderReliability(
  reliability: Record<string, ProviderReliabilityStats>,
  provider: string,
  modelId?: string | null
): ProviderReliabilityStats | undefined {
  const prov = String(provider || "").trim().toLowerCase();
  if (!prov) return undefined;
  const mod = typeof modelId === "string" ? modelId.trim().toLowerCase() : "";
  if (mod) {
    const exact = reliability[`${prov}::${mod}`];
    if (exact) return exact;
    const hasModelScopedForProv = Object.keys(reliability).some((k) => k.startsWith(`${prov}::`));
    if (hasModelScopedForProv) return undefined;
    const legacy = reliability[prov];
    if (legacy && legacy.modelId == null) return legacy;
    return undefined;
  }
  return reliability[prov];
}

/**
 * Compute empirical reliability strictly separated by (providerId, modelId) from chronologically
 * ordered historical labelled observations. Never combines Gemini & Ollama calibration and never
 * transfers calibration across model updates.
 */
export function computeProviderReliability(
  observations: ProviderOutcomeObservation[],
  minSampleSize = 20,
  cutoffTs?: number
): Record<string, ProviderReliabilityStats> {
  // Never train or calibrate using future or undated observations relative to the evaluated forecast.
  const normalizeTsMs = (t: number) => (t > 1e12 ? t : t * 1000);
  const eligible =
    cutoffTs != null && Number.isFinite(cutoffTs)
      ? observations.filter((o) => o.ts != null && Number.isFinite(o.ts) && normalizeTsMs(o.ts) <= normalizeTsMs(cutoffTs))
      : observations;
  const sorted = [...eligible].sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
  const byKey = new Map<string, { providerId: string; modelId: string | null; rows: ProviderOutcomeObservation[] }>();
  for (const o of sorted) {
    const prov = typeof o.provider === "string" ? o.provider.trim().toLowerCase() : "";
    if (!prov) continue;
    const rawModel = typeof (o.modelId ?? o.model) === "string" ? String(o.modelId ?? o.model).trim() : "";
    const modelId = rawModel ? rawModel : null;
    const calKey = makeCalibrationKey(prov, modelId);
    let bucket = byKey.get(calKey);
    if (!bucket) {
      bucket = { providerId: prov, modelId, rows: [] };
      byKey.set(calKey, bucket);
    }
    bucket.rows.push(o);
  }

  const out: Record<string, ProviderReliabilityStats> = {};
  for (const [calKey, bucket] of byKey.entries()) {
    const { providerId, modelId, rows } = bucket;
    const totalAttempts = rows.length;
    const respondedRows = rows.filter((r) => r.responded && Number.isFinite(r.predictedPUp));
    const sampleSize = respondedRows.length;
    const coverage = totalAttempts > 0 ? r4(sampleSize / totalAttempts) : 0;

    // Out-of-sample per-regime reliability breakdown (strictly historical rows)
    const regimeGroups = new Map<string, ProviderOutcomeObservation[]>();
    for (const r of respondedRows) {
      const key = (r.marketRegime || "UNKNOWN").toUpperCase();
      const arr = regimeGroups.get(key) || [];
      arr.push(r);
      regimeGroups.set(key, arr);
    }
    const regimeStats: Record<string, ProviderRegimeReliability> = {};
    const regimeMin = Math.max(5, Math.min(minSampleSize, 10));
    for (const [reg, rRows] of regimeGroups.entries()) {
      if (rRows.length < regimeMin) {
        regimeStats[reg] = {
          sampleSize: rRows.length,
          brierScore: null,
          logLoss: null,
          directionAccuracy: null,
        };
      } else {
        const rp = rRows.map((x) => Math.max(0, Math.min(1, x.predictedPUp)));
        const ra = rRows.map((x) => x.actualUp);
        const rBrier = rp.reduce((acc, p, i) => acc + Math.pow(p - ra[i], 2), 0) / rRows.length;
        const rNonTie = rRows.filter((x) => Math.abs(x.predictedPUp - 0.5) >= 1e-6);
        const rDir = rNonTie.filter((x) => (x.predictedPUp > 0.5 ? 1 : 0) === x.actualUp).length;
        regimeStats[reg] = {
          sampleSize: rRows.length,
          brierScore: r4(rBrier),
          logLoss: computeLogLoss(rp, ra),
          directionAccuracy: rNonTie.length > 0 ? r4(rDir / rNonTie.length) : null,
        };
      }
    }

    // Out-of-sample per-horizon reliability breakdown (never mixes different prediction horizons)
    const horizonGroups = new Map<string, ProviderOutcomeObservation[]>();
    for (const r of respondedRows) {
      if (r.horizonMin == null || !Number.isFinite(r.horizonMin)) continue;
      const hKey = `${Math.round(r.horizonMin)}m`;
      const arr = horizonGroups.get(hKey) || [];
      arr.push(r);
      horizonGroups.set(hKey, arr);
    }
    const horizonStats: Record<string, ProviderRegimeReliability> = {};
    for (const [hk, hRows] of horizonGroups.entries()) {
      if (hRows.length < regimeMin) {
        horizonStats[hk] = { sampleSize: hRows.length, brierScore: null, logLoss: null, directionAccuracy: null };
      } else {
        const hp = hRows.map((x) => Math.max(0, Math.min(1, x.predictedPUp)));
        const ha = hRows.map((x) => x.actualUp);
        const hBrier = hp.reduce((acc, p, i) => acc + Math.pow(p - ha[i], 2), 0) / hRows.length;
        const hNonTie = hRows.filter((x) => Math.abs(x.predictedPUp - 0.5) >= 1e-6);
        const hDir = hNonTie.filter((x) => (x.predictedPUp > 0.5 ? 1 : 0) === x.actualUp).length;
        horizonStats[hk] = {
          sampleSize: hRows.length,
          brierScore: r4(hBrier),
          logLoss: computeLogLoss(hp, ha),
          directionAccuracy: hNonTie.length ? r4(hDir / hNonTie.length) : null,
        };
      }
    }

    const buildBreakdown = (keyFn: (r: ProviderOutcomeObservation) => string | null): Record<string, ProviderRegimeReliability> => {
      const groups = new Map<string, ProviderOutcomeObservation[]>();
      for (const r of respondedRows) {
        const k = keyFn(r);
        if (!k) continue;
        const arr = groups.get(k) || [];
        arr.push(r);
        groups.set(k, arr);
      }
      const res: Record<string, ProviderRegimeReliability> = {};
      for (const [k, gRows] of groups.entries()) {
        if (gRows.length < regimeMin) {
          res[k] = { sampleSize: gRows.length, brierScore: null, logLoss: null, directionAccuracy: null };
        } else {
          const gp = gRows.map((x) => Math.max(0, Math.min(1, x.predictedPUp)));
          const ga = gRows.map((x) => x.actualUp);
          const gBrier = gp.reduce((acc, p, i) => acc + Math.pow(p - ga[i], 2), 0) / gRows.length;
          const gNonTie = gRows.filter((x) => Math.abs(x.predictedPUp - 0.5) >= 1e-6);
          const gDir = gNonTie.filter((x) => (x.predictedPUp > 0.5 ? 1 : 0) === x.actualUp).length;
          res[k] = {
            sampleSize: gRows.length,
            brierScore: r4(gBrier),
            logLoss: computeLogLoss(gp, ga),
            directionAccuracy: gNonTie.length ? r4(gDir / gNonTie.length) : null,
          };
        }
      }
      return res;
    };
    const symbolStats = buildBreakdown((r) => (r.symbol ? String(r.symbol).toUpperCase() : null));
    const marketTypeStats = buildBreakdown((r) => (r.marketType ? String(r.marketType).toLowerCase() : null));
    const strategyStats = buildBreakdown((r) => (r.strategyId ? String(r.strategyId) : null));
    const segmentStats = buildBreakdown((r) =>
      makeCalibrationSegmentKey({
        provider: providerId,
        modelId,
        symbol: r.symbol,
        marketType: r.marketType,
        horizonMin: r.horizonMin,
        marketRegime: r.marketRegime,
        strategyId: r.strategyId,
      })
    );

    if (sampleSize < minSampleSize) {
      out[calKey] = {
        provider: calKey,
        providerId,
        modelId,
        calibrationKey: calKey,
        sampleSize,
        totalAttempts,
        coverage,
        directionAccuracy: null,
        brierScore: null,
        logLoss: null,
        calibrationError: null,
        precision: null,
        recall: null,
        falsePositiveRate: null,
        falseNegativeRate: null,
        longSampleSize: respondedRows.filter((r) => r.predictedSide === "long" && r.sideWon != null).length,
        shortSampleSize: respondedRows.filter((r) => r.predictedSide === "short" && r.sideWon != null).length,
        longWinRate: null,
        shortWinRate: null,
        status: "insufficient_evidence",
        calibrated: false,
        calibrationVersion: "uncalibrated",
        regimeStats,
        horizonStats,
        symbolStats,
        marketTypeStats,
        strategyStats,
        segmentStats,
        weight: 1.0,
      };
      continue;
    }

    const preds = respondedRows.map((r) => Math.max(0, Math.min(1, r.predictedPUp)));
    const actuals = respondedRows.map((r) => r.actualUp);
    const brier = preds.reduce((acc, p, i) => acc + Math.pow(p - actuals[i], 2), 0) / sampleSize;
    const logLoss = computeLogLoss(preds, actuals);
    // Symmetric tie handling: exact 0.5 predictions are neither forced UP nor DOWN
    const nonTieRows = respondedRows.filter((r) => Math.abs(r.predictedPUp - 0.5) >= 1e-6);
    const dirHits = nonTieRows.filter((r) => (r.predictedPUp > 0.5 ? 1 : 0) === r.actualUp).length;
    let tp = 0, fp = 0, fn = 0, tn = 0;
    for (const r of nonTieRows) {
      const predUp = r.predictedPUp > 0.5;
      if (predUp && r.actualUp === 1) tp++;
      else if (predUp && r.actualUp === 0) fp++;
      else if (!predUp && r.actualUp === 1) fn++;
      else tn++;
    }
    const longRows = respondedRows.filter((r) => r.predictedSide === "long" && r.sideWon != null);
    const shortRows = respondedRows.filter((r) => r.predictedSide === "short" && r.sideWon != null);

    // Inverse-Brier reliability weight (bounded safely inside [0.25, 2.0])
    const weight = Math.max(0.25, Math.min(2.0, r4(0.25 / Math.max(0.05, brier))));

    out[calKey] = {
      provider: calKey,
      providerId,
      modelId,
      calibrationKey: calKey,
      sampleSize,
      totalAttempts,
      coverage,
      directionAccuracy: nonTieRows.length ? r4(dirHits / nonTieRows.length) : null,
      brierScore: r4(brier),
      logLoss,
      calibrationError: computeEce(preds, actuals),
      precision: tp + fp > 0 ? r4(tp / (tp + fp)) : null,
      recall: tp + fn > 0 ? r4(tp / (tp + fn)) : null,
      falsePositiveRate: fp + tn > 0 ? r4(fp / (fp + tn)) : null,
      falseNegativeRate: fn + tp > 0 ? r4(fn / (fn + tp)) : null,
      longSampleSize: longRows.length,
      shortSampleSize: shortRows.length,
      longWinRate: longRows.length ? r4(longRows.reduce((a, r) => a + (r.sideWon || 0), 0) / longRows.length) : null,
      shortWinRate: shortRows.length ? r4(shortRows.reduce((a, r) => a + (r.sideWon || 0), 0) / shortRows.length) : null,
      status: "sufficient",
      calibrated: true,
      calibrationVersion: modelId ? `emp-brier-v1-${modelId}-n${sampleSize}` : `emp-brier-v1-n${sampleSize}`,
      regimeStats,
      horizonStats,
      symbolStats,
      marketTypeStats,
      strategyStats,
      segmentStats,
      weight,
    };
  }
  return out;
}

function blendProbMap(
  maps: Array<{ probs: Record<string, number>; w: number }>,
  keys: readonly string[]
): Record<string, number> {
  const totalW = maps.reduce((a, m) => a + m.w, 0) || 1;
  const out: Record<string, number> = {};
  let sum = 0;
  for (const k of keys) {
    const val = maps.reduce((a, m) => a + (m.probs[k] ?? 0) * m.w, 0) / totalW;
    out[k] = val;
    sum += val;
  }
  if (sum > 0) {
    for (const k of keys) out[k] = r4(out[k] / sum);
  }
  return out;
}

function blendParsedForecasts(
  forecasts: ValidatedProviderForecast[],
  weights: Record<string, number>
): Record<string, ParsedAnswer> {
  const weighted = forecasts.map((f) => ({ f, w: weights[f.provider] ?? 1 }));
  const totalW = weighted.reduce((a, x) => a + x.w, 0) || 1;
  const out: Record<string, ParsedAnswer> = {};

  const lbs = weighted.filter((x) => x.f.parsed?.long_bracket?.probs);
  if (lbs.length) {
    out.long_bracket = {
      type: "choice",
      probs: blendProbMap(
        lbs.map((x) => ({ probs: x.f.parsed!.long_bracket!.probs!, w: x.w })),
        ["target_first", "stop_first", "neither"]
      ),
    };
  }
  const sbs = weighted.filter((x) => x.f.parsed?.short_bracket?.probs);
  if (sbs.length) {
    out.short_bracket = {
      type: "choice",
      probs: blendProbMap(
        sbs.map((x) => ({ probs: x.f.parsed!.short_bracket!.probs!, w: x.w })),
        ["target_first", "stop_first", "neither"]
      ),
    };
  }
  const rds = weighted.filter((x) => x.f.parsed?.return_distribution?.probs);
  if (rds.length) {
    out.return_distribution = {
      type: "choice",
      probs: blendProbMap(
        rds.map((x) => ({ probs: x.f.parsed!.return_distribution!.probs!, w: x.w })),
        RETURN_BIN_IDS
      ),
    };
  }
  const dirs = weighted.filter((x) => x.f.parsed?.direction?.p != null);
  if (dirs.length) {
    const dw = dirs.reduce((a, x) => a + x.w, 0) || 1;
    out.direction = { type: "noul", p: r4(dirs.reduce((a, x) => a + x.f.parsed!.direction!.p! * x.w, 0) / dw) };
  }
  const bigs = weighted.filter((x) => x.f.parsed?.big_move?.p != null);
  if (bigs.length) {
    const bw = bigs.reduce((a, x) => a + x.w, 0) || 1;
    out.big_move = { type: "noul", p: r4(bigs.reduce((a, x) => a + x.f.parsed!.big_move!.p! * x.w, 0) / bw) };
  }
  const mrs = weighted.filter((x) => x.f.parsed?.mean_reversion?.p != null);
  if (mrs.length) {
    const mw = mrs.reduce((a, x) => a + x.w, 0) || 1;
    out.mean_reversion = { type: "noul", p: r4(mrs.reduce((a, x) => a + x.f.parsed!.mean_reversion!.p! * x.w, 0) / mw) };
  }
  const sqs = weighted.filter((x) => x.f.parsed?.setup_quality?.score != null);
  if (sqs.length) {
    const sw = sqs.reduce((a, x) => a + x.w, 0) || 1;
    out.setup_quality = { type: "score", score: r4(sqs.reduce((a, x) => a + x.f.parsed!.setup_quality!.score! * x.w, 0) / sw) };
  }
  void totalW;
  return out;
}

function deriveOperatingMode(policy: ConsensusPolicy): ConsensusOperatingMode {
  if (policy.operatingMode) return policy.operatingMode;
  if (policy.fallbackPolicy === "require_dual_consensus") return "DUAL_PROVIDER_REQUIRED";
  return "SINGLE_PROVIDER_FALLBACK";
}

function toCanonicalOperatingMode(mode: ConsensusOperatingMode): CanonicalOperatingMode {
  if (mode === "ADAPTIVE_PROVIDER" || mode === "SINGLE_PROVIDER_FALLBACK") return "ADAPTIVE_PROVIDER";
  if (mode === "SINGLE_PROVIDER" || mode === "CONSENSUS_DISABLED") return "SINGLE_PROVIDER";
  return "DUAL_PROVIDER_REQUIRED";
}

function buildProviderSummaries(evaluated: ValidatedProviderForecast[]): ConsensusProviderSummary[] {
  return evaluated.map((e) => ({
    provider: e.provider,
    model: e.model ?? null,
    forecastId: e.forecastId ?? null,
    snapshotId: e.snapshotId ?? null,
    status: e.usable ? "ok" : e.status === "ok" ? "invalid_forecast" : e.status,
    direction: e.directionalPreference,
    evLong: e.evLong,
    evShort: e.evShort,
    pUp: e.pUp,
    holdProb: e.holdProb,
    setupQuality: e.setupQuality,
    latencyMs: e.latencyMs,
    usable: e.usable,
    error: e.error ?? (e.rejectionReasons.length ? e.rejectionReasons.join("; ") : null),
    rejectionReasons: e.rejectionReasons,
    calibrationVersion: e.calibrationVersion || "uncalibrated",
    calibrated: Boolean(e.calibrated),
  }));
}

/**
 * Evaluate independent forecasts from multiple AI providers into a single auditable
 * consensus decision with strict snapshot, freshness, schema, calibration, and fallback checks.
 */
export function evaluateConsensus(
  rawForecasts: ProviderForecastInput[],
  reliability: Record<string, ProviderReliabilityStats>,
  policy: ConsensusPolicy
): ConsensusResult {
  const createdAt = policy.nowMs ?? Date.now();
  const operatingMode = deriveOperatingMode(policy);
  const canonicalMode = toCanonicalOperatingMode(operatingMode);
  const rawRequired = (policy.requiredProviders ?? REQUIRED_DUAL_PROVIDERS).map((p) => p.trim().toLowerCase());
  const requiredProviders =
    canonicalMode === "SINGLE_PROVIDER"
      ? [rawRequired[0] || (rawForecasts[0]?.provider || "gemini").trim().toLowerCase()]
      : rawRequired;
  const requiredSet = new Set(requiredProviders);
  const approvedSet = policy.approvedProviders
    ? new Set(policy.approvedProviders.map((p) => p.trim().toLowerCase()).filter(Boolean))
    : null;
  const maxAdaptivePool = Math.max(2, Math.min(4, approvedSet?.size || requiredProviders.length || 2));
  const minProviders =
    canonicalMode === "SINGLE_PROVIDER"
      ? 1
      : canonicalMode === "DUAL_PROVIDER_REQUIRED"
        ? Math.max(2, requiredProviders.length)
        : Math.max(
            1,
            Math.min(
              maxAdaptivePool,
              policy.minProviders ?? (policy.fallbackPolicy === "require_dual_consensus" ? 2 : 1)
            )
          );
  const requireMetadata = policy.requireProviderMetadata ?? Boolean(policy.expectedSnapshotId);
  const calibrationRequiredForLive =
    policy.requireCalibrationForLive ?? (operatingMode !== "SINGLE_PROVIDER_FALLBACK");

  // Exact provider identity validation (reject missing, unapproved, unexpected, and duplicate identities)
  const providerCounts = new Map<string, number>();
  const providerIdentityErrors: string[] = [];
  if (canonicalMode === "DUAL_PROVIDER_REQUIRED" && requiredSet.size < 2) {
    providerIdentityErrors.push("DUAL_PROVIDER_REQUIRED requires two distinct configured providers");
  }
  for (const rf of rawForecasts) {
    const normalizedId = typeof rf.provider === "string" ? rf.provider.trim().toLowerCase() : "";
    if (!normalizedId) {
      providerIdentityErrors.push("missing provider identity");
      continue;
    }
    if (canonicalMode === "ADAPTIVE_PROVIDER" && approvedSet && !approvedSet.has(normalizedId)) {
      providerIdentityErrors.push(`unapproved provider identity (${normalizedId})`);
    } else if (canonicalMode !== "ADAPTIVE_PROVIDER" && !requiredSet.has(normalizedId)) {
      providerIdentityErrors.push(`unexpected provider identity (${normalizedId})`);
    } else if (canonicalMode === "ADAPTIVE_PROVIDER" && !approvedSet && !requiredSet.has(normalizedId)) {
      providerIdentityErrors.push(`unexpected provider identity (${normalizedId})`);
    }
    providerCounts.set(normalizedId, (providerCounts.get(normalizedId) ?? 0) + 1);
  }
  for (const [prov, count] of providerCounts.entries()) {
    if (count > 1) {
      providerIdentityErrors.push(`duplicate provider identity (${prov} x${count})`);
    }
  }
  if (canonicalMode === "DUAL_PROVIDER_REQUIRED") {
    for (const req of requiredProviders) {
      if (!providerCounts.has(req)) {
        providerIdentityErrors.push(`missing required provider identity (${req})`);
      }
    }
  }
  const duplicateProviders = new Set(
    Array.from(providerCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([prov]) => prov)
  );
  const providerIdentityValid = providerIdentityErrors.length === 0;

  const selectionLog: ProviderSelectionRecord[] = policy.preSelectionLog ? [...policy.preSelectionLog] : [];
  const evaluated: ValidatedProviderForecast[] = rawForecasts.map((rf, idx) => {
    const normProv = typeof rf.provider === "string" ? rf.provider.trim().toLowerCase() : "";
    const rel = normProv ? lookupProviderReliability(reliability, normProv, rf.model) : undefined;
    // Never let an uncalibrated provider self-declare calibration when empirical reliability says otherwise
    const relCalibrated = Boolean(rel && rel.calibrated && rel.status === "sufficient" && rel.sampleSize >= policy.minSampleForWeighting);
    const isCalibrated = relCalibrated;
    const calVersion = relCalibrated ? rel!.calibrationVersion : "uncalibrated";
    const identityRejects: string[] = [];
    if (!normProv) identityRejects.push("missing provider identity");
    else if (canonicalMode === "ADAPTIVE_PROVIDER" && approvedSet && !approvedSet.has(normProv)) {
      identityRejects.push(`unapproved provider identity (${normProv})`);
    } else if (canonicalMode !== "ADAPTIVE_PROVIDER" && !requiredSet.has(normProv)) {
      identityRejects.push(`unexpected provider identity (${normProv})`);
    } else if (canonicalMode === "ADAPTIVE_PROVIDER" && !approvedSet && !requiredSet.has(normProv)) {
      identityRejects.push(`unexpected provider identity (${normProv})`);
    } else if (duplicateProviders.has(normProv)) {
      identityRejects.push(`duplicate provider identity (${normProv})`);
    }

    if (rf.status !== "ok" || !rf.parsed || identityRejects.length > 0) {
      selectionLog.push({
        provider: normProv || "(missing)",
        model: rf.model ?? null,
        role: idx === 0 ? "primary" : "secondary",
        selected: false,
        reason: identityRejects.length > 0 ? identityRejects.join("; ") : rf.error || `provider status=${rf.status}`,
      });
      return {
        ...rf,
        calibrationVersion: calVersion,
        calibrated: isCalibrated,
        validation: null,
        coherence: null,
        evLong: null,
        evShort: null,
        direction: "flat",
        directionalPreference: "NEUTRAL",
        pUp: null,
        holdProb: rf.holdProb ?? null,
        setupQuality: rf.setupQuality ?? null,
        uncertainty: rf.uncertainty ?? null,
        rejectionReasons: identityRejects.length > 0 ? identityRejects : [rf.error || `provider status=${rf.status}`],
        usable: false,
      };
    }

    const rejectionReasons: string[] = [];

    // Required snapshot & market-context metadata validation
    if (requireMetadata) {
      if (!rf.snapshotId || typeof rf.snapshotId !== "string" || !rf.snapshotId.trim()) {
        rejectionReasons.push("missing required snapshotId");
      }
      if (policy.expectedSymbol && (!rf.symbol || typeof rf.symbol !== "string" || !rf.symbol.trim())) {
        rejectionReasons.push("missing required symbol");
      }
      if (policy.expectedTimeframe && (!rf.timeframe || typeof rf.timeframe !== "string" || !rf.timeframe.trim())) {
        rejectionReasons.push("missing required timeframe");
      }
      if (policy.expectedHorizonMin != null && (rf.horizonMin == null || !Number.isFinite(rf.horizonMin))) {
        rejectionReasons.push("missing required horizonMin");
      }
      if (policy.expectedMarketRegime && (!rf.marketRegime || typeof rf.marketRegime !== "string" || !rf.marketRegime.trim())) {
        rejectionReasons.push("missing required marketRegime");
      }
    }

    // Snapshot & market-context identity mismatch checks
    if (policy.expectedSnapshotId && rf.snapshotId && rf.snapshotId !== policy.expectedSnapshotId) {
      rejectionReasons.push(`snapshot mismatch (${rf.snapshotId} !== ${policy.expectedSnapshotId})`);
    }
    if (policy.expectedSymbol && rf.symbol && rf.symbol !== policy.expectedSymbol) {
      rejectionReasons.push(`symbol mismatch (${rf.symbol} !== ${policy.expectedSymbol})`);
    }
    if (policy.expectedTimeframe && rf.timeframe && rf.timeframe !== policy.expectedTimeframe) {
      rejectionReasons.push(`timeframe mismatch (${rf.timeframe} !== ${policy.expectedTimeframe})`);
    }
    if (policy.expectedHorizonMin != null && rf.horizonMin != null && rf.horizonMin !== policy.expectedHorizonMin) {
      rejectionReasons.push(`horizon mismatch (${rf.horizonMin}m !== ${policy.expectedHorizonMin}m)`);
    }
    if (
      policy.expectedMarketRegime &&
      rf.marketRegime &&
      rf.marketRegime.toLowerCase() !== policy.expectedMarketRegime.toLowerCase()
    ) {
      rejectionReasons.push(`regime mismatch (${rf.marketRegime} !== ${policy.expectedMarketRegime})`);
    }

    // Stale / future forecast timestamp validation
    if (requireMetadata && policy.maxForecastAgeS != null && (rf.forecastTs == null || !Number.isFinite(rf.forecastTs))) {
      rejectionReasons.push("missing required forecastTs");
    } else if (rf.forecastTs != null) {
      if (rf.forecastTs > createdAt + 5_000) {
        rejectionReasons.push(`future forecast timestamp (+${Math.round((rf.forecastTs - createdAt) / 1000)}s)`);
      } else if (policy.maxForecastAgeS != null && createdAt - rf.forecastTs > policy.maxForecastAgeS * 1000) {
        rejectionReasons.push(
          `stale forecast (${Math.round((createdAt - rf.forecastTs) / 1000)}s > max ${policy.maxForecastAgeS}s)`
        );
      }
    }

    const validation = validateSevenQuestionForecast(rf.parsed);
    if (!validation.ok) {
      const details = [
        ...validation.missingCore,
        ...validation.invalidValues,
        ...validation.sumErrors,
      ];
      if (details.length) rejectionReasons.push(...details);
      else rejectionReasons.push("forecast schema validation failed");
    }

    const lb = rf.parsed.long_bracket?.probs;
    const sb = rf.parsed.short_bracket?.probs;
    const costsLong = policy.costsLong ?? policy.costs;
    const costsShort = policy.costsShort ?? policy.costs;
    const evLongRaw = lb ? bracketEv(lb, policy.slBp, policy.tpBp, costsLong) : null;
    const evShortRaw = sb ? bracketEv(sb, policy.slBp, policy.tpBp, costsShort) : null;
    const evLong = evLongRaw != null && Number.isFinite(evLongRaw) ? evLongRaw : null;
    const evShort = evShortRaw != null && Number.isFinite(evShortRaw) ? evShortRaw : null;
    if (evLong == null) rejectionReasons.push("missing long expected value");
    if (evShort == null) rejectionReasons.push("missing short expected value");

    const pUp = rf.parsed.direction?.p ?? null;
    const holdProb =
      rf.holdProb ??
      (lb && sb && Number.isFinite(lb.neither) && Number.isFinite(sb.neither)
        ? r4((lb.neither + sb.neither) / 2)
        : null);
    const setupQuality = rf.setupQuality ?? rf.parsed.setup_quality?.score ?? null;
    const uncertainty = rf.uncertainty ?? null;

    const coherence = evaluateForecastCoherence({
      lbUsed: lb,
      sbUsed: sb,
      evLongRaw: evLong,
      evShortRaw: evShort,
      pUpUsed: pUp ?? 0.5,
      pBigRaw: rf.parsed.big_move?.p ?? null,
      returnDistribution: rf.parsed.return_distribution?.probs,
      mirrorAgree: null,
    });
    if (coherence.criticalFlags.length > 0) {
      rejectionReasons.push(...coherence.criticalFlags);
    }

    const direction: "long" | "short" | "flat" =
      evLong != null && evShort != null
        ? Math.abs(evLong - evShort) < 1e-6
          ? "flat"
          : evLong > evShort
            ? "long"
            : "short"
        : pUp != null
          ? pUp > 0.5
            ? "long"
            : pUp < 0.5
              ? "short"
              : "flat"
          : "flat";

    const usable = rejectionReasons.length === 0 && validation.ok && coherence.criticalFlags.length === 0;
    return {
      ...rf,
      calibrationVersion: calVersion,
      calibrated: isCalibrated,
      validation,
      coherence,
      evLong: evLong != null ? r4(evLong) : null,
      evShort: evShort != null ? r4(evShort) : null,
      direction,
      directionalPreference: toUpperDir(direction),
      pUp,
      holdProb,
      setupQuality,
      uncertainty,
      rejectionReasons,
      usable,
    };
  });

  // Cross-provider identity & context consistency checks (snapshot, symbol, timeframe, horizon, regime)
  const usableCandidates = evaluated.filter((e) => e.usable);
  if (usableCandidates.length >= 2) {
    const checkSameField = (
      label: string,
      getter: (e: ValidatedProviderForecast) => string | number | null | undefined
    ) => {
      const vals = usableCandidates
        .map(getter)
        .filter((v): v is string | number => v !== undefined && v !== null && String(v).trim() !== "");
      if (vals.length > 0 && vals.length < usableCandidates.length) {
        for (const e of usableCandidates) {
          e.usable = false;
          e.rejectionReasons.push(`cross-provider ${label} missing on one or more forecasts`);
        }
        return;
      }
      const unique = new Set(vals.map((v) => String(v).toLowerCase()));
      if (unique.size > 1) {
        for (const e of usableCandidates) {
          e.usable = false;
          e.rejectionReasons.push(`cross-provider ${label} mismatch (${Array.from(unique).join(" vs ")})`);
        }
      }
    };
    checkSameField("snapshot", (e) => e.snapshotId);
    checkSameField("symbol", (e) => e.symbol);
    checkSameField("timeframe", (e) => e.timeframe);
    checkSameField("horizon", (e) => e.horizonMin);
    checkSameField("regime", (e) => e.marketRegime);
  }

  const usable = evaluated.filter((e) => e.usable);
  const unavailableOrFailed = evaluated
    .filter((e) => !e.usable)
    .map((e) => ({
      provider: e.provider || "(missing)",
      status: e.status === "ok" ? "invalid_forecast" : e.status,
      error:
        e.error ||
        (e.rejectionReasons.length
          ? e.rejectionReasons.join("; ")
          : e.validation && !e.validation.ok
            ? [...e.validation.missingCore, ...e.validation.invalidValues, ...e.validation.sumErrors].join("; ")
            : e.coherence?.criticalFlags.join("; ") || null),
    }));

  const coherenceComparison: Record<string, number | null> = {};
  const calibrationVersions: Record<string, string> = {};
  for (const e of evaluated) {
    const key = e.provider || "(missing)";
    coherenceComparison[key] = e.coherence ? e.coherence.coherence : null;
    calibrationVersions[key] = e.calibrationVersion || "uncalibrated";
  }

  const primaryProvName = requiredProviders[0] ?? evaluated[0]?.provider?.trim().toLowerCase() ?? null;
  const primaryRec = primaryProvName
    ? evaluated.find((e) => typeof e.provider === "string" && e.provider.trim().toLowerCase() === primaryProvName)
    : evaluated[0];
  const geminiRec = evaluated.find((e) => typeof e.provider === "string" && e.provider.trim().toLowerCase() === "gemini");
  const secondaryProvName =
    canonicalMode === "SINGLE_PROVIDER"
      ? null
      : requiredProviders.find((p) => p !== primaryProvName) ??
        evaluated.find((e) => e.provider.trim().toLowerCase() !== primaryProvName)?.provider.trim().toLowerCase() ??
        null;
  const secondaryRec = secondaryProvName
    ? evaluated.find((e) => typeof e.provider === "string" && e.provider.trim().toLowerCase() === secondaryProvName)
    : undefined;
  const appleRec =
    evaluated.find((e) => typeof e.provider === "string" && e.provider.trim().toLowerCase() === "apple") ??
    secondaryRec;
  const resolvedSnapshotId =
    policy.expectedSnapshotId ?? evaluated.find((e) => e.snapshotId)?.snapshotId ?? null;
  const providerResults = buildProviderSummaries(evaluated);
  for (const e of evaluated) {
    const prov = e.provider.trim().toLowerCase();
    if (!selectionLog.some((s) => s.provider === (prov || "(missing)") && !s.selected)) {
      selectionLog.push({
        provider: prov || "(missing)",
        model: e.model ?? null,
        role: prov === primaryProvName ? "primary" : usable.length === 1 && canonicalMode === "ADAPTIVE_PROVIDER" ? "fallback" : "secondary",
        selected: e.usable,
        reason: e.usable ? "forecast valid and selected" : e.rejectionReasons.join("; ") || "rejected",
      });
    }
  }

  // Case 0: no valid forecast at all
  if (usable.length === 0) {
    const hasProviderFault = evaluated.some(
      (e) => e.status === "error" || e.status === "timeout" || e.status === "unavailable" || e.status === "invalid"
    );
    const hasValidationReject = evaluated.some((e) => e.status === "ok" && e.rejectionReasons.length > 0);
    return {
      mode: "no_valid_forecast",
      operatingMode,
      canonicalMode,
      consensusPerformed: false,
      singleProvider: false,
      status: hasProviderFault || hasValidationReject ? "PROVIDER_FAILURE" : "INSUFFICIENT_DATA",
      direction: "NEUTRAL",
      confidence: null,
      disagreementScore: null,
      primaryProvider: primaryProvName,
      primaryForecastId: primaryRec?.forecastId ?? null,
      geminiForecastId: geminiRec?.forecastId ?? null,
      appleForecastId: appleRec?.forecastId ?? null,
      secondaryProvider: secondaryProvName,
      secondaryForecastId: secondaryRec?.forecastId ?? null,
      snapshotId: resolvedSnapshotId,
      combinedExpectedValue: null,
      combinedEvLong: null,
      combinedEvShort: null,
      calibrated: false,
      calibrationVersions,
      createdAt,
      providersEvaluated: evaluated,
      providerResults,
      usableProviders: [],
      unavailableOrFailed,
      selectionLog,
      fallbackTriggered: false,
      fallbackReason: null,
      directionAgreement: null,
      consensusDirection: "flat",
      probabilityDisagreement: null,
      maxProbDisagreement: policy.maxProbDisagreement,
      evDisagreementR: null,
      evDisagreementLongR: null,
      evDisagreementShortR: null,
      maxEvDisagreementR: policy.maxEvDisagreementR,
      providerIdentityValid,
      providerIdentityErrors,
      calibrationRequiredForLive,
      coherenceComparison,
      blendedParsed: null,
      weightsUsed: {},
      fallbackPolicyApplied: policy.fallbackPolicy,
      authorized: false,
      allowPaperOnly: false,
      integrityImpact: "invalid",
      reasons: providerIdentityErrors.length
        ? ["no valid provider forecast available", ...providerIdentityErrors]
        : unavailableOrFailed.length
          ? ["no valid provider forecast available", ...unavailableOrFailed.map((u) => `${u.provider}: ${u.error || u.status}`)]
          : ["no valid provider forecast available"],
    };
  }

  // Empirical weighting ONLY when ALL usable providers have sufficient historical calibration.
  // Isolated strictly by (providerId, modelId); never transfers calibration across models/providers.
  const allSufficient = usable.every((u) => {
    const st = lookupProviderReliability(reliability, u.provider, u.model);
    return Boolean(st && st.status === "sufficient" && st.calibrated && st.sampleSize >= policy.minSampleForWeighting);
  });
  const weightsUsed: Record<string, number> = {};
  for (const u of usable) {
    const st = lookupProviderReliability(reliability, u.provider, u.model);
    weightsUsed[u.provider] = allSufficient && st ? st.weight : 1.0;
  }

  // Case 1: Single valid forecast (SINGLE_PROVIDER, ADAPTIVE_PROVIDER fallback, or DUAL_PROVIDER_REQUIRED fail-closed)
  if (usable.length === 1) {
    const only = usable[0];
    const reasons: string[] = [];
    let authorized = false;
    let allowPaperOnly = false;
    let integrityImpact: "none" | "caution" | "restricted" | "invalid" = "caution";
    let status: ConsensusStatus =
      canonicalMode === "SINGLE_PROVIDER"
        ? "SINGLE_PROVIDER"
        : canonicalMode === "ADAPTIVE_PROVIDER"
          ? "ADAPTIVE_SINGLE_PROVIDER"
          : "PROVIDER_FAILURE";
    let fallbackTriggered = canonicalMode !== "SINGLE_PROVIDER";
    let fallbackReason: string | null = null;

    if (canonicalMode === "SINGLE_PROVIDER") {
      fallbackTriggered = false;
      reasons.push(`SINGLE_PROVIDER execution using ${only.provider}${only.model ? ` (${only.model})` : ""}; no dual consensus performed`);
      if (policy.isLiveVenue && !policy.allowSingleProviderLive) {
        authorized = false;
        allowPaperOnly = true;
        integrityImpact = "restricted";
        reasons.push("live entry blocked: SINGLE_PROVIDER requires explicit live confirmation");
      } else {
        authorized = true;
        allowPaperOnly = !policy.isLiveVenue;
        integrityImpact = "none";
      }
    } else if (canonicalMode === "DUAL_PROVIDER_REQUIRED" || policy.fallbackPolicy === "require_dual_consensus") {
      status = "PROVIDER_FAILURE";
      authorized = false;
      allowPaperOnly = false;
      integrityImpact = "restricted";
      fallbackReason = `missing/failed second provider (${unavailableOrFailed.map((x) => `${x.provider}=${x.status}`).join(", ") || "none"})`;
      reasons.push(`DUAL_PROVIDER_REQUIRED fail-closed: only 1 valid provider (${only.provider}); ${fallbackReason}`);
    } else {
      // ADAPTIVE_PROVIDER / legacy SINGLE_PROVIDER_FALLBACK
      fallbackReason = `other approved providers unavailable (${unavailableOrFailed.map((x) => `${x.provider}=${x.status}`).join(", ") || "none configured"})`;
      reasons.push(`adaptive single-provider selection (${only.provider}); ${fallbackReason}`);
      if (usable.length < minProviders) {
        status = "INSUFFICIENT_DATA";
        authorized = false;
        allowPaperOnly = policy.fallbackPolicy === "paper_only_single_provider";
        integrityImpact = "restricted";
        reasons.push(`ADAPTIVE_PROVIDER blocked: usable providers (${usable.length}) < configured minProviders (${minProviders})`);
      } else if (policy.fallbackPolicy === "paper_only_single_provider") {
        authorized = !policy.isLiveVenue;
        allowPaperOnly = true;
        integrityImpact = policy.isLiveVenue ? "restricted" : "caution";
        reasons.push(
          policy.isLiveVenue
            ? "live entry blocked: adaptive single-provider is paper-only"
            : "paper entry allowed in adaptive single-provider mode"
        );
      } else if (policy.isLiveVenue && operatingMode !== "SINGLE_PROVIDER_FALLBACK" && !policy.allowSingleProviderLive) {
        authorized = false;
        allowPaperOnly = true;
        integrityImpact = "restricted";
        reasons.push("live entry blocked: adaptive downgrade to single provider requires explicit live confirmation");
      } else {
        authorized = true;
        allowPaperOnly = false;
        integrityImpact = "caution";
        reasons.push("adaptive single-provider authorized (no dual consensus claimed)");
      }
    }

    if (policy.isLiveVenue && calibrationRequiredForLive && !allSufficient) {
      authorized = false;
      if (canonicalMode !== "DUAL_PROVIDER_REQUIRED") {
        allowPaperOnly = true;
      }
      integrityImpact = "restricted";
      reasons.push(`live entry blocked: provider ${only.provider}${only.model ? `/${only.model}` : ""} is uncalibrated (min ${policy.minSampleForWeighting} samples required)`);
    }

    const singleEv = only.direction === "long" ? only.evLong : only.direction === "short" ? only.evShort : null;
    return {
      mode: canonicalMode === "SINGLE_PROVIDER" ? "single_provider" : "single_provider_fallback",
      operatingMode,
      canonicalMode,
      consensusPerformed: false,
      singleProvider: true,
      status,
      direction: authorized ? toUpperDir(only.direction) : "NEUTRAL",
      confidence: allSufficient && only.pUp != null ? r4(Math.max(only.pUp, 1 - only.pUp)) : null,
      disagreementScore: null,
      primaryProvider: primaryProvName,
      primaryForecastId: primaryRec?.forecastId ?? null,
      geminiForecastId: geminiRec?.forecastId ?? null,
      appleForecastId: appleRec?.forecastId ?? null,
      secondaryProvider: secondaryProvName,
      secondaryForecastId: secondaryRec?.forecastId ?? null,
      snapshotId: resolvedSnapshotId,
      combinedExpectedValue: singleEv,
      combinedEvLong: only.evLong,
      combinedEvShort: only.evShort,
      calibrated: allSufficient,
      calibrationVersions,
      createdAt,
      providersEvaluated: evaluated,
      providerResults,
      usableProviders: [only.provider],
      unavailableOrFailed,
      selectionLog,
      fallbackTriggered,
      fallbackReason,
      directionAgreement: null,
      consensusDirection: authorized ? only.direction : "flat",
      probabilityDisagreement: null,
      maxProbDisagreement: policy.maxProbDisagreement,
      evDisagreementR: null,
      evDisagreementLongR: null,
      evDisagreementShortR: null,
      maxEvDisagreementR: policy.maxEvDisagreementR,
      providerIdentityValid,
      providerIdentityErrors,
      calibrationRequiredForLive,
      coherenceComparison,
      blendedParsed: only.parsed,
      weightsUsed,
      fallbackPolicyApplied: policy.fallbackPolicy,
      authorized,
      allowPaperOnly,
      integrityImpact,
      reasons,
    };
  }

  // Case 2: true multi-provider consensus — MUST contain distinct valid forecasts
  const usableIds = usable.map((u) => u.provider.trim().toLowerCase());
  const usableIdSet = new Set(usableIds);
  const missingRequired =
    canonicalMode === "DUAL_PROVIDER_REQUIRED"
      ? requiredProviders.filter((rp) => !usableIdSet.has(rp))
      : [];
  const meetsAdaptiveMin = usable.length >= minProviders && usableIdSet.size >= 2;
  const completenessOk =
    providerIdentityValid &&
    usableIdSet.size >= 2 &&
    (canonicalMode === "ADAPTIVE_PROVIDER"
      ? meetsAdaptiveMin
      : missingRequired.length === 0 && usable.length === requiredProviders.length);

  const rawDirs = usable.map((u) => u.direction);
  const uniqueDirs = new Set(rawDirs);
  const allFlat = uniqueDirs.size === 1 && uniqueDirs.has("flat");
  const hasOpposite = uniqueDirs.has("long") && uniqueDirs.has("short");
  const hasMixedFlat = uniqueDirs.has("flat") && (uniqueDirs.has("long") || uniqueDirs.has("short"));
  const directionAgreement = uniqueDirs.size === 1 && !uniqueDirs.has("flat");

  const pUps = usable.map((u) => u.pUp).filter((v): v is number => v != null && Number.isFinite(v));
  const lbTfs = usable
    .map((u) => u.parsed?.long_bracket?.probs?.target_first)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const sbTfs = usable
    .map((u) => u.parsed?.short_bracket?.probs?.target_first)
    .filter((v): v is number => v != null && Number.isFinite(v));
  const spread = (arr: number[]): number | null =>
    arr.length >= 2 ? r4(Math.max(...arr) - Math.min(...arr)) : null;

  const probSpreads = [spread(pUps), spread(lbTfs), spread(sbTfs)].filter((v): v is number => v != null);
  const probabilityDisagreement = probSpreads.length > 0 ? r4(Math.max(...probSpreads)) : null;

  // Check BOTH long and short EV disagreement explicitly; NEVER interpret missing EV as zero
  const evLongs = usable.map((u) => u.evLong).filter((v): v is number => v != null && Number.isFinite(v));
  const evShorts = usable.map((u) => u.evShort).filter((v): v is number => v != null && Number.isFinite(v));
  const evDisagreementLongR = evLongs.length === usable.length ? spread(evLongs) : null;
  const evDisagreementShortR = evShorts.length === usable.length ? spread(evShorts) : null;
  const missingEv = evDisagreementLongR == null || evDisagreementShortR == null;
  const evDisagreementR = missingEv
    ? null
    : r4(Math.max(evDisagreementLongR, evDisagreementShortR));

  const blendedParsed = blendParsedForecasts(usable, weightsUsed);
  const costsLong = policy.costsLong ?? policy.costs;
  const costsShort = policy.costsShort ?? policy.costs;
  const blendEvL = blendedParsed.long_bracket?.probs
    ? bracketEv(blendedParsed.long_bracket.probs, policy.slBp, policy.tpBp, costsLong)
    : null;
  const blendEvS = blendedParsed.short_bracket?.probs
    ? bracketEv(blendedParsed.short_bracket.probs, policy.slBp, policy.tpBp, costsShort)
    : null;
  const consensusDirection: "long" | "short" | "flat" =
    blendEvL != null && blendEvS != null
      ? Math.abs(blendEvL - blendEvS) < 1e-6
        ? "flat"
        : blendEvL > blendEvS
          ? "long"
          : "short"
      : "flat";
  const combinedExpectedValue =
    consensusDirection === "long" && blendEvL != null
      ? r4(blendEvL)
      : consensusDirection === "short" && blendEvS != null
        ? r4(blendEvS)
        : blendEvL != null && blendEvS != null
          ? r4(Math.max(blendEvL, blendEvS))
          : null;

  const reasons: string[] = [];
  let authorized = true;
  let allowPaperOnly = false;
  let integrityImpact: "none" | "caution" | "restricted" | "invalid" = "none";
  let status: ConsensusStatus = "AGREEMENT";

  if (!completenessOk) {
    status = "PROVIDER_FAILURE";
    authorized = false;
    allowPaperOnly = false;
    integrityImpact = "invalid";
    if (!providerIdentityValid) {
      reasons.push(...providerIdentityErrors);
    }
    if (missingRequired.length > 0) {
      reasons.push(`missing required provider forecast(s): ${missingRequired.join(", ")}`);
    }
  }

  if (allFlat) {
    if (status === "AGREEMENT") status = "AGREEMENT";
    authorized = false;
    allowPaperOnly = false;
    if (integrityImpact === "none") integrityImpact = "none";
    reasons.push("both providers neutral (NEUTRAL consensus — no directional trade)");
  } else if (hasOpposite) {
    if (status !== "PROVIDER_FAILURE") status = "DISAGREEMENT";
    authorized = false;
    if (status !== "PROVIDER_FAILURE") allowPaperOnly = true;
    if (integrityImpact !== "invalid") integrityImpact = "restricted";
    reasons.push(`provider direction disagreement (${usable.map((u) => `${u.provider}=${u.direction}`).join(", ")})`);
  } else if (hasMixedFlat) {
    if (status !== "PROVIDER_FAILURE") status = "PARTIAL_AGREEMENT";
    authorized = false;
    if (status !== "PROVIDER_FAILURE") allowPaperOnly = true;
    if (integrityImpact !== "invalid") integrityImpact = "restricted";
    reasons.push(`partial direction agreement (${usable.map((u) => `${u.provider}=${u.direction}`).join(", ")})`);
  }

  if (probabilityDisagreement == null) {
    if (status === "AGREEMENT") status = "INSUFFICIENT_DATA";
    authorized = false;
    if (status !== "PROVIDER_FAILURE" && !allFlat) allowPaperOnly = true;
    if (integrityImpact !== "invalid" && !allFlat) integrityImpact = "restricted";
    reasons.push("missing probability values required to compute probability disagreement");
  } else if (probabilityDisagreement > policy.maxProbDisagreement) {
    if (status === "AGREEMENT") status = "PARTIAL_AGREEMENT";
    authorized = false;
    if (status !== "PROVIDER_FAILURE" && !allFlat) allowPaperOnly = true;
    if (integrityImpact !== "invalid" && !allFlat) integrityImpact = "restricted";
    reasons.push(`probability disagreement ${probabilityDisagreement.toFixed(4)} > max ${policy.maxProbDisagreement}`);
  }

  // Phase 2.1: EV disagreement is a HARD authorization gate (blocks new entries, sets restricted)
  if (missingEv || evDisagreementR == null) {
    if (status === "AGREEMENT") status = "INSUFFICIENT_DATA";
    authorized = false;
    if (status !== "PROVIDER_FAILURE" && !allFlat) allowPaperOnly = true;
    if (integrityImpact !== "invalid" && !allFlat) integrityImpact = "restricted";
    reasons.push("missing expected value(s) required to compute EV disagreement (never treated as zero)");
  } else if (evDisagreementR > policy.maxEvDisagreementR) {
    if (status === "AGREEMENT") status = "PARTIAL_AGREEMENT";
    authorized = false;
    if (status !== "PROVIDER_FAILURE" && !allFlat) allowPaperOnly = true;
    if (integrityImpact !== "invalid" && !allFlat) integrityImpact = "restricted";
    const sideDetail = `L=${evDisagreementLongR!.toFixed(4)}R, S=${evDisagreementShortR!.toFixed(4)}R`;
    reasons.push(`EV disagreement ${evDisagreementR.toFixed(4)}R (${sideDetail}) > max ${policy.maxEvDisagreementR}R`);
  }

  // Phase 2.1: Calibration authorization policy for live trading
  if (!allSufficient) {
    const uncalList = usable
      .filter((u) => {
        const st = lookupProviderReliability(reliability, u.provider, u.model);
        return !(st && st.status === "sufficient" && st.calibrated && st.sampleSize >= policy.minSampleForWeighting);
      })
      .map((u) => (u.model ? `${u.provider}/${u.model}` : u.provider));
    if (policy.isLiveVenue && calibrationRequiredForLive) {
      authorized = false;
      if (status !== "PROVIDER_FAILURE" && !allFlat) allowPaperOnly = true;
      if (integrityImpact !== "invalid" && !allFlat) integrityImpact = "restricted";
      reasons.push(
        `live entry blocked: insufficient calibration for ${uncalList.join(", ")} (min ${policy.minSampleForWeighting} samples required)`
      );
    } else {
      reasons.push("equal weighting applied (insufficient empirical provider history)");
    }
  }

  const disagreementScore = allFlat
    ? r4(Math.min(1, probabilityDisagreement ?? 0))
    : hasOpposite
      ? r4(Math.max(0.75, Math.min(1, 0.5 + (probabilityDisagreement ?? 0))))
      : hasMixedFlat
        ? r4(Math.max(0.4, Math.min(1, 0.25 + (probabilityDisagreement ?? 0))))
        : probabilityDisagreement == null || evDisagreementR == null
          ? null
          : r4(
              Math.max(
                0,
                Math.min(
                  1,
                  Math.max(
                    probabilityDisagreement,
                    evDisagreementR / Math.max(0.5, policy.maxEvDisagreementR * 2)
                  )
                )
              )
            );

  if (authorized && !reasons.some((r) => r.startsWith("consensus agreed"))) {
    reasons.unshift(
      `consensus agreed on ${consensusDirection.toUpperCase()} (prob diff ${probabilityDisagreement!.toFixed(4)}, EV diff ${evDisagreementR!.toFixed(4)}R)`
    );
  }

  const blendedPUp = blendedParsed.direction?.p;
  // Never expose an averaged uncalibrated probability as a calibrated confidence score
  const calibratedConfidence =
    allSufficient && blendedPUp != null && Number.isFinite(blendedPUp)
      ? r4(Math.max(blendedPUp, 1 - blendedPUp))
      : null;

  // Check provider model independence (warn when two providers report the exact same underlying model)
  const modelCounts = new Map<string, string[]>();
  for (const u of usable) {
    const m = typeof u.model === "string" ? u.model.trim().toLowerCase() : "";
    if (!m || m === "unknown" || m === "override") continue;
    const list = modelCounts.get(m) || [];
    list.push(u.provider);
    modelCounts.set(m, list);
  }
  const sharedModels = Array.from(modelCounts.entries())
    .filter(([, provs]) => provs.length >= 2)
    .map(([m, provs]) => `${m} (${provs.join(", ")})`);
  const providerIndependence = {
    independent: sharedModels.length === 0,
    sharedModels,
    warning:
      sharedModels.length > 0
        ? `shared underlying model across providers reduces independence: ${sharedModels.join("; ")}`
        : null,
  };
  if (providerIndependence.warning) {
    reasons.push(providerIndependence.warning);
  }

  return {
    mode: completenessOk ? "dual_consensus" : "no_valid_forecast",
    operatingMode,
    canonicalMode,
    consensusPerformed: completenessOk,
    singleProvider: false,
    status,
    direction: authorized ? toUpperDir(consensusDirection) : "NEUTRAL",
    confidence: calibratedConfidence,
    disagreementScore,
    primaryProvider: primaryProvName,
    primaryForecastId: primaryRec?.forecastId ?? null,
    geminiForecastId: geminiRec?.forecastId ?? null,
    appleForecastId: appleRec?.forecastId ?? null,
    secondaryProvider: secondaryProvName,
    secondaryForecastId: secondaryRec?.forecastId ?? null,
    snapshotId: resolvedSnapshotId,
    combinedExpectedValue,
    combinedEvLong: blendEvL != null ? r4(blendEvL) : null,
    combinedEvShort: blendEvS != null ? r4(blendEvS) : null,
    calibrated: allSufficient,
    calibrationVersions,
    createdAt,
    providersEvaluated: evaluated,
    providerResults,
    usableProviders: usable.map((u) => u.provider),
    unavailableOrFailed,
    selectionLog,
    fallbackTriggered: false,
    fallbackReason: null,
    directionAgreement: completenessOk ? directionAgreement : false,
    consensusDirection: authorized ? consensusDirection : "flat",
    probabilityDisagreement,
    maxProbDisagreement: policy.maxProbDisagreement,
    evDisagreementR,
    evDisagreementLongR,
    evDisagreementShortR,
    maxEvDisagreementR: policy.maxEvDisagreementR,
    providerIdentityValid,
    providerIdentityErrors,
    providerIndependence,
    calibrationRequiredForLive,
    coherenceComparison,
    blendedParsed: completenessOk ? blendedParsed : null,
    weightsUsed,
    fallbackPolicyApplied: policy.fallbackPolicy,
    authorized,
    allowPaperOnly,
    integrityImpact,
    reasons,
  };
}

export interface IndependentProviderRunnerSpec {
  provider: string;
  model?: string;
  available: boolean;
  unavailableReason?: string | null;
  forecast: (isolatedSnapshot: Record<string, any>, signal: AbortSignal) => Promise<Record<string, ParsedAnswer>>;
}

export interface RunIndependentConsensusOptions {
  snapshotId?: string;
  symbol?: string;
  timeframe?: string;
  horizonMin?: number;
  marketRegime?: string | null;
  dedupeKey?: string;
  dedupeMap?: Map<string, Promise<ProviderForecastInput[]>>;
  onProviderStart?: (provider: string, model: string | undefined, forecastId: string) => void;
  onProviderFinish?: (result: ProviderForecastInput) => void;
}

/**
 * Run enabled providers independently in parallel on identical frozen snapshot clones.
 * Neither provider ever receives the other's forecast. Enforces per-provider timeout
 * with AbortController cancellation and optional duplicate-request deduplication.
 */
export async function runIndependentConsensusForecast(
  snapshot: Record<string, any>,
  providers: IndependentProviderRunnerSpec[],
  timeoutMs = 15_000,
  opts?: RunIndependentConsensusOptions
): Promise<ProviderForecastInput[]> {
  if (opts?.dedupeKey && opts?.dedupeMap) {
    const existing = opts.dedupeMap.get(opts.dedupeKey);
    if (existing) return existing;
  }

  const runPromise = (async (): Promise<ProviderForecastInput[]> => {
    const snapshotId = opts?.snapshotId || (typeof snapshot.snapshot_id === "string" ? snapshot.snapshot_id : undefined);
    const frozenJson = JSON.stringify(snapshot);
    const baseTs = Date.now();

    const settled = await Promise.allSettled(
      providers.map(async (p): Promise<ProviderForecastInput> => {
        const forecastId = `fc-${p.provider}-${snapshotId || baseTs}-${Math.random().toString(36).slice(2, 8)}`;
        if (!p.available) {
          const out: ProviderForecastInput = {
            provider: p.provider,
            model: p.model,
            forecastId,
            snapshotId,
            forecastTs: Date.now(),
            symbol: opts?.symbol,
            timeframe: opts?.timeframe,
            horizonMin: opts?.horizonMin,
            marketRegime: opts?.marketRegime,
            status: "unavailable",
            latencyMs: 0,
            parsed: null,
            error: p.unavailableReason || `${p.provider} unavailable on current runtime`,
          };
          opts?.onProviderFinish?.(out);
          return out;
        }

        const isolated = JSON.parse(frozenJson) as Record<string, any>;
        const controller = new AbortController();
        const t0 = Date.now();
        let timer: ReturnType<typeof setTimeout> | null = null;
        let timedOut = false;

        opts?.onProviderStart?.(p.provider, p.model, forecastId);

        try {
          const forecastPromise = p.forecast(isolated, controller.signal);
          forecastPromise.catch(() => {});
          const parsed = await Promise.race([
            forecastPromise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                timedOut = true;
                controller.abort(new Error(`${p.provider} timeout after ${timeoutMs}ms`));
                reject(new Error(`${p.provider} timeout after ${timeoutMs}ms`));
              }, timeoutMs);
            }),
          ]);
          const out: ProviderForecastInput = {
            provider: p.provider,
            model: p.model,
            forecastId,
            snapshotId,
            forecastTs: Date.now(),
            symbol: opts?.symbol,
            timeframe: opts?.timeframe,
            horizonMin: opts?.horizonMin,
            marketRegime: opts?.marketRegime,
            status: "ok",
            latencyMs: Date.now() - t0,
            parsed,
            error: null,
          };
          opts?.onProviderFinish?.(out);
          return out;
        } catch (err: any) {
          const msg = String(err?.message || err);
          const isTimeout = timedOut || /timeout|abort/i.test(msg);
          const out: ProviderForecastInput = {
            provider: p.provider,
            model: p.model,
            forecastId,
            snapshotId,
            forecastTs: Date.now(),
            symbol: opts?.symbol,
            timeframe: opts?.timeframe,
            horizonMin: opts?.horizonMin,
            marketRegime: opts?.marketRegime,
            status: isTimeout ? "timeout" : "error",
            latencyMs: Date.now() - t0,
            parsed: null,
            error: msg.slice(0, 240),
            aborted: isTimeout,
          };
          opts?.onProviderFinish?.(out);
          return out;
        } finally {
          if (timer) clearTimeout(timer);
        }
      })
    );

    return settled.map((s, idx) =>
      s.status === "fulfilled"
        ? s.value
        : {
            provider: providers[idx].provider,
            model: providers[idx].model,
            snapshotId,
            forecastTs: Date.now(),
            symbol: opts?.symbol,
            timeframe: opts?.timeframe,
            horizonMin: opts?.horizonMin,
            marketRegime: opts?.marketRegime,
            status: "error",
            latencyMs: 0,
            parsed: null,
            error: String((s as PromiseRejectedResult).reason?.message || "unexpected error"),
          }
    );
  })();

  if (opts?.dedupeKey && opts?.dedupeMap) {
    opts.dedupeMap.set(opts.dedupeKey, runPromise);
    runPromise.finally(() => {
      opts.dedupeMap?.delete(opts.dedupeKey!);
    });
  }

  return runPromise;
}
