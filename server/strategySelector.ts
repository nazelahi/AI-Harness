import type { RegimeDetectionResult } from "./regime.ts";
import {
  STRATEGY_DEFINITION_MAP,
  type CanonicalStrategyRegime,
  type StrategyDefinition,
  type StrategyEvaluationInput,
  type StrategyEvaluationResult,
  type StrategyFamily,
} from "./strategyDefinitions.ts";
import {
  StrategyRegistry,
  type StrategyLifecycleState,
  type StrategyRecord,
} from "./strategyRegistry.ts";

export interface StrategySelectionCandidate {
  strategyId: string;
  strategyVersion: string;
  strategyName: string;
  family: StrategyFamily | "UNKNOWN";
  lifecycleState: StrategyLifecycleState;
  eligible: boolean;
  suitable: boolean;
  score: number | null;
  expectedValueR: number | null;
  setupQuality: number | null;
  directionalPreference: StrategyEvaluationResult["directionalPreference"];
  healthStatus: string;
  sampleSize: number;
  oosExpectancyR: number | null;
  missingData: string[];
  reasons: string[];
}

export interface StrategySelectionResult {
  selectedStrategyId: string | null;
  selectedStrategyVersion: string | null;
  selectedStrategyName: string | null;
  selectedStrategyFamily: StrategyFamily | "UNKNOWN" | null;
  selectedConfigVersion: string | null;
  selectedLifecycleState: StrategyLifecycleState | null;
  selectedDirectionalPreference: StrategyEvaluationResult["directionalPreference"] | null;
  selectedScore: number | null;
  selectedExpectedValueR: number | null;
  selectedRiskScale: number | null;
  selectionStatus:
    | "SELECTED"
    | "NO_ELIGIBLE_STRATEGY"
    | "NO_COMPETITIVE_EDGE"
    | "BLOCKED";
  marketRegime: CanonicalStrategyRegime;
  rawRegime: string | null;
  registeredCount: number;
  eligibleCount: number;
  candidates: StrategySelectionCandidate[];
  reasons: string[];
  evaluatedAt: number;
}

export interface StrategySelectionRequest {
  symbol: string;
  marketType: string;
  timeframe: string;
  regime: RegimeDetectionResult | string | null;
  marketState: Record<string, any> | null;
  evLongR?: number | null;
  evShortR?: number | null;
  setupQuality?: number | null;
  pUp?: number | null;
  /** Execution mode being evaluated. Defaults to "live" (strictest lifecycle rules). */
  executionMode?: "live" | "testnet" | "paper";
  /** Explicit opt-in policy required before DEGRADED strategies may open new entries. */
  allowDegradedEntries?: boolean;
  /** Maximum age (seconds) before ticker/book/derivatives data is considered stale. */
  maxDataAgeS?: number;
  /** Optional override list of registry records (useful for deterministic replay/unit tests). */
  records?: StrategyRecord[];
  /** Optional override definitions map (useful for deterministic unit tests). */
  definitions?: Map<string, StrategyDefinition>;
  /** Optional operational block (e.g., reconciliation halt or integrity block). */
  operationalBlockReason?: string | null;
  /** Optional minimum absolute score gap / quality bar to accept a winning candidate. */
  minSelectionScore?: number;
  /** Optional evaluation timestamp in unix ms for deterministic testing. */
  nowMs?: number;
  /** Optional pinned strategy ID (still strictly gated by eligibility!). */
  pinnedStrategyId?: string | null;
  /** Optional minimum sample bars required for a known regime classification. */
  minRegimeBars?: number;
  /** Optional minimum validated sample size required for non-paper execution when enforced. */
  requireValidationEvidence?: boolean;
  /** Optional proposed trade direction to enforce strategy direction compatibility during selection. */
  proposedDirection?: "long" | "short" | null;
}

export type StrategyDirectionalPreference = StrategyEvaluationResult["directionalPreference"];

export interface DirectionCompatibilityResult {
  compatible: boolean;
  strategyDirection: StrategyDirectionalPreference | null;
  proposedDirection: "long" | "short" | null;
  reason: string;
}

/**
 * Single-source-of-truth direction compatibility check between a strategy's
 * directionalPreference and a proposed trade direction.
 * Contract:
 * - LONG authorizes only long entries.
 * - SHORT authorizes only short entries.
 * - BOTH authorizes either long or short entries.
 * - NONE, NEUTRAL, missing, or unknown never authorize directional entries.
 */
export function checkStrategyDirectionCompatibility(
  strategyDirection: string | null | undefined,
  proposedDirection: "long" | "short" | "flat" | null | undefined
): DirectionCompatibilityResult {
  const rawStrat = typeof strategyDirection === "string" ? strategyDirection.trim().toUpperCase() : "";
  const stratDir: StrategyDirectionalPreference | null =
    rawStrat === "LONG" ||
    rawStrat === "SHORT" ||
    rawStrat === "BOTH" ||
    rawStrat === "NEUTRAL" ||
    rawStrat === "NONE"
      ? rawStrat
      : null;
  const rawProp = typeof proposedDirection === "string" ? proposedDirection.trim().toLowerCase() : "";
  const propDir: "long" | "short" | null = rawProp === "long" || rawProp === "short" ? rawProp : null;

  if (!propDir) {
    return {
      compatible: false,
      strategyDirection: stratDir,
      proposedDirection: null,
      reason: "no directional trade proposal to validate against strategy preference",
    };
  }
  if (!stratDir) {
    return {
      compatible: false,
      strategyDirection: null,
      proposedDirection: propDir,
      reason: `missing or unrecognized strategy directionalPreference (${strategyDirection ?? "null"})`,
    };
  }
  if (stratDir === "NONE" || stratDir === "NEUTRAL") {
    return {
      compatible: false,
      strategyDirection: stratDir,
      proposedDirection: propDir,
      reason: `strategy directionalPreference ${stratDir} cannot authorize directional ${propDir.toUpperCase()} entry`,
    };
  }
  if (stratDir === "BOTH") {
    return {
      compatible: true,
      strategyDirection: stratDir,
      proposedDirection: propDir,
      reason: `strategy directionalPreference BOTH compatible with ${propDir.toUpperCase()} entry`,
    };
  }
  if (
    (stratDir === "LONG" && propDir === "long") ||
    (stratDir === "SHORT" && propDir === "short")
  ) {
    return {
      compatible: true,
      strategyDirection: stratDir,
      proposedDirection: propDir,
      reason: `strategy directionalPreference ${stratDir} matches proposed ${propDir.toUpperCase()} direction`,
    };
  }
  return {
    compatible: false,
    strategyDirection: stratDir,
    proposedDirection: propDir,
    reason: `strategy direction mismatch: strategy favors ${stratDir}, proposed entry is ${propDir.toUpperCase()}`,
  };
}

/**
 * Deterministic config version resolver shared between selection and execution revalidation.
 */
export function resolveStrategyConfigVersion(rec: StrategyRecord): string {
  const raw = rec.config_json?.config_version;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  return rec.version;
}

/**
 * Documented deterministic ranking weights.
 * Rationale:
 * - Regime suitability & feature setup quality reflect current-bar structural alignment.
 * - Validated expectancy (after fees/slippage) rewards realized OOS edge without overfitting tiny samples.
 * - Forecast expected value (when provided by the calibrated EV model) is kept separate from setup quality
 *   and never invented by strategy definitions.
 * - Health & data quality prevent degraded or incomplete feeds from outranking healthy candidates.
 * None of these weights can override an eligibility failure.
 */
export const RANKING_WEIGHTS = {
  regimeFit: 0.3,
  setupQuality: 0.25,
  validatedExpectancy: 0.2,
  forecastEv: 0.15,
  sampleReliability: 0.05,
  validationRecency: 0.05,
} as const;

const MIN_RELIABLE_SAMPLES = 20;
const RECENCY_HALF_LIFE_S = 14 * 24 * 3600; // 14 days

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function normalizeMarketName(market: string): string {
  const m = String(market || "").trim().toLowerCase();
  if (m === "binance" || m === "binance-testnet" || m === "binance-futures" || m === "perp" || m === "perpetual") {
    return "futures";
  }
  if (m === "binance-spot" || m === "spot") {
    return "spot";
  }
  return m;
}

function normalizeTimeframe(tf: string): string {
  const raw = String(tf || "").trim().toLowerCase();
  if (raw === "1m") return "1";
  if (raw === "5m") return "5";
  if (raw === "15m") return "15";
  if (raw === "1h" || raw === "60m") return "60";
  if (raw === "4h" || raw === "240m") return "240";
  return raw;
}

/**
 * Map existing `detectMarketRegime()` output into canonical strategy regime categories.
 * Returns UNKNOWN when evidence or historical bars are insufficient — never guesses.
 */
export function classifyStrategyRegime(
  regime: RegimeDetectionResult | string | null | undefined,
  minBars = 25
): { canonical: CanonicalStrategyRegime; raw: string | null; reason: string } {
  if (!regime) {
    return { canonical: "UNKNOWN", raw: null, reason: "no regime snapshot available" };
  }
  if (typeof regime === "string") {
    const clean = regime.trim().toLowerCase();
    if (!clean || clean === "unknown") {
      return { canonical: "UNKNOWN", raw: clean || null, reason: "regime explicitly UNKNOWN" };
    }
    if (clean.includes("trend_up")) {
      return {
        canonical: clean.includes("high_vol") || clean.includes("extreme_vol") ? "STRONG_UPTREND" : "WEAK_UPTREND",
        raw: clean,
        reason: `mapped from ${clean}`,
      };
    }
    if (clean.includes("trend_down")) {
      return {
        canonical: clean.includes("high_vol") || clean.includes("extreme_vol") ? "STRONG_DOWNTREND" : "WEAK_DOWNTREND",
        raw: clean,
        reason: `mapped from ${clean}`,
      };
    }
    if (clean.includes("squeeze") || clean.includes("breakout")) {
      return { canonical: "BREAKOUT", raw: clean, reason: `mapped from breakout/compression regime ${clean}` };
    }
    if (clean.includes("reversal")) {
      return { canonical: "REVERSAL", raw: clean, reason: `mapped from reversal regime ${clean}` };
    }
    if (clean.includes("chop_turbulent") || clean.includes("extreme_vol") || clean.includes("high_vol")) {
      return { canonical: "HIGH_VOLATILITY", raw: clean, reason: `mapped from elevated volatility regime ${clean}` };
    }
    if (clean.includes("range/low_vol") || clean.includes("low_vol")) {
      return { canonical: "LOW_VOLATILITY", raw: clean, reason: `mapped from low-volatility regime ${clean}` };
    }
    if (clean.includes("range")) {
      return { canonical: "RANGE_BOUND", raw: clean, reason: `mapped from range regime ${clean}` };
    }
    return { canonical: "UNKNOWN", raw: clean, reason: `unrecognized regime label ${clean}` };
  }

  const sampleBars = Number(regime.components?.sample_bars ?? 0);
  if (!Number.isFinite(sampleBars) || sampleBars < minBars) {
    return {
      canonical: "UNKNOWN",
      raw: regime.regime || null,
      reason: `insufficient historical bars (${sampleBars}/${minBars}) for reliable regime classification`,
    };
  }
  const trendState = regime.trend_state;
  const volState = regime.vol_state;
  const absTrend = Math.abs(Number(regime.trend_score ?? 0));
  const er = Number(regime.efficiency_ratio ?? 0);
  const comp = Number(regime.compression_ratio ?? 1);

  if (trendState === "breakout") {
    return { canonical: "BREAKOUT", raw: regime.regime, reason: `breakout expansion (${regime.regime})` };
  }
  if (trendState === "reversal") {
    return { canonical: "REVERSAL", raw: regime.regime, reason: `exhaustion reversal (${regime.regime})` };
  }
  if (trendState === "squeeze" && comp < 0.78) {
    return { canonical: "BREAKOUT", raw: regime.regime, reason: `compression squeeze (${comp.toFixed(2)}x)` };
  }
  if (trendState === "chop_turbulent" || volState === "extreme_vol") {
    return { canonical: "HIGH_VOLATILITY", raw: regime.regime, reason: `elevated turbulence/volatility (${regime.regime})` };
  }
  if (trendState === "trend_up") {
    const strong = absTrend >= 0.45 && er >= 0.3;
    return {
      canonical: strong ? "STRONG_UPTREND" : "WEAK_UPTREND",
      raw: regime.regime,
      reason: `trend_up (score=${absTrend.toFixed(2)}, ER=${er.toFixed(2)})`,
    };
  }
  if (trendState === "trend_down") {
    const strong = absTrend >= 0.45 && er >= 0.3;
    return {
      canonical: strong ? "STRONG_DOWNTREND" : "WEAK_DOWNTREND",
      raw: regime.regime,
      reason: `trend_down (score=${absTrend.toFixed(2)}, ER=${er.toFixed(2)})`,
    };
  }
  if (volState === "high_vol") {
    return { canonical: "HIGH_VOLATILITY", raw: regime.regime, reason: `high volatility (${regime.regime})` };
  }
  if (volState === "low_vol") {
    return { canonical: "LOW_VOLATILITY", raw: regime.regime, reason: `low volatility (${regime.regime})` };
  }
  if (trendState === "range") {
    return { canonical: "RANGE_BOUND", raw: regime.regime, reason: `range bound (ER=${er.toFixed(2)})` };
  }
  return { canonical: "UNKNOWN", raw: regime.regime || null, reason: `ambiguous regime state (${regime.regime})` };
}

function lifecyclePermitsMode(
  state: StrategyLifecycleState,
  mode: "live" | "testnet" | "paper",
  allowDegradedEntries: boolean
): { ok: boolean; reason: string } {
  if (state === "SUSPENDED" || state === "RETIRED") {
    return { ok: false, reason: `lifecycle state ${state} never permits new entries` };
  }
  if (state === "ACTIVE") {
    return { ok: true, reason: "ACTIVE lifecycle permits normal entries" };
  }
  if (state === "DEGRADED") {
    if (allowDegradedEntries) {
      return { ok: true, reason: "DEGRADED permitted by explicit approved policy" };
    }
    return { ok: false, reason: "DEGRADED strategy blocked from opening new positions" };
  }
  if (mode === "paper") {
    if (state === "PAPER_VALIDATED" || state === "TESTNET_VALIDATED" || state === "APPROVED") {
      return { ok: true, reason: `${state} permitted in paper mode` };
    }
    return { ok: false, reason: `${state} is not validated for automated paper entries` };
  }
  if (mode === "testnet") {
    if (state === "TESTNET_VALIDATED" || state === "APPROVED") {
      return { ok: true, reason: `${state} permitted in testnet validation mode` };
    }
    return { ok: false, reason: `${state} cannot enter testnet mode without TESTNET_VALIDATED/APPROVED lifecycle` };
  }
  // mode === "live": strictly ACTIVE only!
  return {
    ok: false,
    reason: `lifecycle state ${state} cannot open live positions (only ACTIVE strategies permitted)`,
  };
}

function isConfigValid(rec: StrategyRecord): { ok: boolean; reason?: string } {
  if (!rec.strategy_id || !rec.strategy_id.trim()) {
    return { ok: false, reason: "missing strategy_id" };
  }
  if (!rec.version || !rec.version.trim()) {
    return { ok: false, reason: "missing strategy version" };
  }
  if (!rec.config_json || typeof rec.config_json !== "object" || Array.isArray(rec.config_json)) {
    return { ok: false, reason: "invalid config_json object" };
  }
  const rpScale = rec.risk_profile?.risk_scale;
  if (rpScale != null && (!Number.isFinite(Number(rpScale)) || Number(rpScale) <= 0 || Number(rpScale) > 2)) {
    return { ok: false, reason: `invalid risk_profile.risk_scale ${String(rpScale)}` };
  }
  const cfgScale = rec.config_json?.risk_scale;
  if (cfgScale != null && (!Number.isFinite(Number(cfgScale)) || Number(cfgScale) <= 0 || Number(cfgScale) > 2)) {
    return { ok: false, reason: `invalid config_json.risk_scale ${String(cfgScale)}` };
  }
  const minEdge = rec.config_json?.min_edge_r;
  if (minEdge != null && (!Number.isFinite(Number(minEdge)) || Number(minEdge) < 0 || Number(minEdge) > 5)) {
    return { ok: false, reason: `invalid min_edge_r ${String(minEdge)}` };
  }
  return { ok: true };
}

function extractEvaluationInput(
  req: StrategySelectionRequest,
  canonicalRegime: CanonicalStrategyRegime,
  rawRegime: string | null,
  config: Record<string, any>
): StrategyEvaluationInput {
  const tfMap: Record<string, string> = { "1": "1m", "5": "5m", "15": "15m", "60": "1h", "240": "4h" };
  const htfMap: Record<string, string> = { "1": "15m", "5": "1h", "15": "1h", "60": "4h", "240": "4h" };
  const normTf = normalizeTimeframe(req.timeframe);
  const trendMap = req.marketState?.trend_by_timeframe || {};
  const decTfFeat = trendMap[tfMap[normTf] || normTf] || null;
  const htfFeat = trendMap[htfMap[normTf] || "1h"] || null;
  const regDetail =
    typeof req.regime === "object" && req.regime
      ? {
          trend_state: req.regime.trend_state,
          vol_state: req.regime.vol_state,
          confidence: req.regime.confidence,
          trend_score: req.regime.trend_score,
          efficiency_ratio: req.regime.efficiency_ratio,
          vol_percentile: req.regime.vol_percentile,
          garch_vol_ratio: req.regime.garch_vol_ratio,
          compression_ratio: req.regime.compression_ratio,
          micro_stress_score: req.regime.micro_stress_score,
          sample_bars: req.regime.components?.sample_bars ?? null,
        }
      : req.marketState?.market_regime || null;

  return {
    symbol: req.symbol.toUpperCase(),
    marketType: normalizeMarketName(req.marketType),
    timeframe: normTf,
    canonicalRegime,
    rawRegime,
    regimeDetail: regDetail,
    marketState: req.marketState,
    decisionTfFeatures: decTfFeat,
    higherTfFeatures: htfFeat,
    orderFlow15m: req.marketState?.order_flow?.last_15m || null,
    orderBook: req.marketState?.order_book || null,
    derivatives: req.marketState?.derivatives || null,
    events: Array.isArray(req.marketState?.market_regime?.events)
      ? req.marketState!.market_regime.events.map(String)
      : [],
    evLongR: req.evLongR ?? null,
    evShortR: req.evShortR ?? null,
    setupQuality: req.setupQuality ?? null,
    pUp: req.pUp ?? null,
    config,
  };
}

function checkDataFreshness(
  marketState: Record<string, any> | null,
  maxDataAgeS: number
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const fresh = marketState?.derivatives?.freshness;
  if (!fresh) return { ok: true, reasons };
  if (typeof fresh.ticker_age_s === "number") {
    if (!Number.isFinite(fresh.ticker_age_s) || fresh.ticker_age_s > maxDataAgeS) {
      reasons.push(`stale ticker data (${fresh.ticker_age_s}s > ${maxDataAgeS}s)`);
    }
  }
  if (typeof fresh.book_age_s === "number") {
    if (!Number.isFinite(fresh.book_age_s) || fresh.book_age_s > maxDataAgeS) {
      reasons.push(`stale order-book data (${fresh.book_age_s}s > ${maxDataAgeS}s)`);
    }
  }
  return { ok: reasons.length === 0, reasons };
}

function healthStatusOf(rec: StrategyRecord): string {
  if (rec.lifecycle_state === "SUSPENDED") return "SUSPENDED";
  if (rec.lifecycle_state === "RETIRED") return "RETIRED";
  if (rec.lifecycle_state === "DEGRADED") return "DEGRADED";
  return rec.performance_summary?.health_status || "NOMINAL";
}

function computeCandidateScore(
  rec: StrategyRecord,
  def: StrategyDefinition,
  evalRes: StrategyEvaluationResult,
  canonicalRegime: CanonicalStrategyRegime,
  nowSec: number
): { score: number; components: Record<string, number> } {
  const regimeFit =
    canonicalRegime !== "UNKNOWN" && def.supportedRegimes.includes(canonicalRegime) ? 1.0 : 0.0;
  const setupQ = evalRes.setupQuality != null ? clamp01(evalRes.setupQuality) : 0.5;

  const rawTrades = Number(rec.performance_summary?.total_trades ?? 0);
  const nTrades = Number.isFinite(rawTrades) && rawTrades > 0 ? rawTrades : 0;
  const rawExpR = rec.performance_summary?.expectancy_r;
  const hasRealExp = nTrades >= MIN_RELIABLE_SAMPLES && typeof rawExpR === "number" && Number.isFinite(rawExpR);
  // Neutral 0.5 when sample size is insufficient so unvalidated backtests or zero-trade records never masquerade as proven edge
  const validatedExp = hasRealExp ? clamp01(0.5 + Number(rawExpR) / 1.0) : 0.5;

  const forecastEv =
    evalRes.expectedValueR != null && Number.isFinite(evalRes.expectedValueR)
      ? clamp01(0.5 + evalRes.expectedValueR / 1.0)
      : 0.5;

  const sampleRel = clamp01(nTrades / MIN_RELIABLE_SAMPLES);

  const lastValTs = rec.validation_history.length
    ? Number(rec.validation_history[rec.validation_history.length - 1]?.ts ?? 0)
    : 0;
  const recency =
    lastValTs > 0 && nowSec >= lastValTs
      ? Math.exp(-(nowSec - lastValTs) / RECENCY_HALF_LIFE_S)
      : 0.25;

  const score =
    RANKING_WEIGHTS.regimeFit * regimeFit +
    RANKING_WEIGHTS.setupQuality * setupQ +
    RANKING_WEIGHTS.validatedExpectancy * validatedExp +
    RANKING_WEIGHTS.forecastEv * forecastEv +
    RANKING_WEIGHTS.sampleReliability * sampleRel +
    RANKING_WEIGHTS.validationRecency * recency;

  return {
    score: round4(score),
    components: {
      regimeFit: round4(regimeFit),
      setupQuality: round4(setupQ),
      validatedExpectancy: round4(validatedExp),
      forecastEv: round4(forecastEv),
      sampleReliability: round4(sampleRel),
      validationRecency: round4(recency),
    },
  };
}

export class StrategySelector {
  readonly registry: StrategyRegistry;

  constructor(registry = new StrategyRegistry()) {
    this.registry = registry;
  }

  select(req: StrategySelectionRequest): StrategySelectionResult {
    const evaluatedAt = req.nowMs ?? Date.now();
    const nowSec = evaluatedAt / 1000;
    const executionMode = req.executionMode || "live";
    const allowDegradedEntries = Boolean(req.allowDegradedEntries);
    const maxDataAgeS = req.maxDataAgeS ?? 120;
    const minSelectionScore = req.minSelectionScore ?? 0.35;
    const minRegimeBars = req.minRegimeBars ?? 25;
    const normSym = String(req.symbol || "").trim().toUpperCase();
    const normMarket = normalizeMarketName(req.marketType);
    const normTf = normalizeTimeframe(req.timeframe);
    const defs = req.definitions || STRATEGY_DEFINITION_MAP;
    const records = req.records ?? this.registry.list();
    const regimeInfo = classifyStrategyRegime(req.regime, minRegimeBars);

    if (req.operationalBlockReason) {
      return {
        selectedStrategyId: null,
        selectedStrategyVersion: null,
        selectedStrategyName: null,
        selectedStrategyFamily: null,
        selectedConfigVersion: null,
        selectedLifecycleState: null,
        selectedDirectionalPreference: null,
        selectedScore: null,
        selectedExpectedValueR: null,
        selectedRiskScale: null,
        selectionStatus: "BLOCKED",
        marketRegime: regimeInfo.canonical,
        rawRegime: regimeInfo.raw,
        registeredCount: records.length,
        eligibleCount: 0,
        candidates: [],
        reasons: [`operational block: ${req.operationalBlockReason}`],
        evaluatedAt,
      };
    }

    const freshnessCheck = checkDataFreshness(req.marketState, maxDataAgeS);
    const scopedRecords = req.pinnedStrategyId?.trim()
      ? records.filter((r) => r.strategy_id === req.pinnedStrategyId!.trim())
      : records;

    if (req.pinnedStrategyId?.trim() && scopedRecords.length === 0) {
      return {
        selectedStrategyId: null,
        selectedStrategyVersion: null,
        selectedStrategyName: null,
        selectedStrategyFamily: null,
        selectedConfigVersion: null,
        selectedLifecycleState: null,
        selectedDirectionalPreference: null,
        selectedScore: null,
        selectedExpectedValueR: null,
        selectedRiskScale: null,
        selectionStatus: "NO_ELIGIBLE_STRATEGY",
        marketRegime: regimeInfo.canonical,
        rawRegime: regimeInfo.raw,
        registeredCount: records.length,
        eligibleCount: 0,
        candidates: [],
        reasons: [`pinned strategy ${req.pinnedStrategyId.trim()} not found in registry`],
        evaluatedAt,
      };
    }

    const candidates: StrategySelectionCandidate[] = [];
    const scoredEligible: Array<{
      rec: StrategyRecord;
      def: StrategyDefinition;
      evalRes: StrategyEvaluationResult;
      candidate: StrategySelectionCandidate;
    }> = [];

    for (const rec of scopedRecords) {
      const def = defs.get(rec.strategy_id);
      const reasons: string[] = [];
      const hStatus = healthStatusOf(rec);
      const rawTrades = Number(rec.performance_summary?.total_trades ?? 0);
      const nTrades = Number.isFinite(rawTrades) && rawTrades > 0 ? rawTrades : 0;
      const oosExpR =
        nTrades > 0 && typeof rec.performance_summary?.expectancy_r === "number" && Number.isFinite(rec.performance_summary.expectancy_r)
          ? Number(rec.performance_summary.expectancy_r)
          : null;

      // 1. Definition availability
      if (!def) {
        candidates.push({
          strategyId: rec.strategy_id,
          strategyVersion: rec.version,
          strategyName: rec.name,
          family: "UNKNOWN",
          lifecycleState: rec.lifecycle_state,
          eligible: false,
          suitable: false,
          score: null,
          expectedValueR: null,
          setupQuality: null,
          directionalPreference: "NONE",
          healthStatus: hStatus,
          sampleSize: nTrades,
          oosExpectancyR: oosExpR,
          missingData: [],
          reasons: ["no executable StrategyDefinition registered for this strategy_id"],
        });
        continue;
      }

      // 2. Lifecycle gate
      const lifeGate = lifecyclePermitsMode(rec.lifecycle_state, executionMode, allowDegradedEntries);
      if (!lifeGate.ok) reasons.push(lifeGate.reason);

      // 3. Config integrity gate
      const cfgGate = isConfigValid(rec);
      if (!cfgGate.ok) reasons.push(`invalid config: ${cfgGate.reason}`);

      // 4. Symbol support gate
      const recSyms = Array.isArray(rec.symbols) ? rec.symbols.map((s) => String(s).toUpperCase()).filter(Boolean) : [];
      const defSyms = def.supportedSymbols.map((s) => s.toUpperCase()).filter(Boolean);
      const allowedSyms = recSyms.length > 0 ? recSyms : defSyms;
      if (allowedSyms.length > 0 && !allowedSyms.includes(normSym)) {
        reasons.push(`symbol ${normSym} not supported (allowed: ${allowedSyms.join(", ")})`);
      }

      // 5. Market type support gate
      const recMarkets = Array.isArray(rec.markets) ? rec.markets.map(normalizeMarketName).filter(Boolean) : [];
      const defMarkets = def.supportedMarkets.map(normalizeMarketName).filter(Boolean);
      const allowedMarkets = recMarkets.length > 0 ? recMarkets : defMarkets;
      if (allowedMarkets.length > 0 && !allowedMarkets.includes(normMarket)) {
        reasons.push(`market ${normMarket} not supported (allowed: ${allowedMarkets.join(", ")})`);
      }

      // 6. Timeframe support gate
      const recTfs = Array.isArray(rec.timeframes) ? rec.timeframes.map(normalizeTimeframe).filter(Boolean) : [];
      const defTfs = def.supportedTimeframes.map(normalizeTimeframe).filter(Boolean);
      const allowedTfs = recTfs.length > 0 ? recTfs : defTfs;
      if (allowedTfs.length > 0 && !allowedTfs.includes(normTf)) {
        reasons.push(`timeframe ${normTf}m not supported (allowed: ${allowedTfs.join(", ")}m)`);
      }

      // 7. Data freshness gate
      if (!freshnessCheck.ok) {
        reasons.push(...freshnessCheck.reasons);
      }

      // 8. Validation evidence gate when explicitly required
      if (req.requireValidationEvidence && executionMode !== "paper" && rec.validation_history.length === 0) {
        reasons.push("missing validation evidence history for execution mode");
      }

      // 9. Strategy feature & regime evaluation
      const evalInput = extractEvaluationInput(req, regimeInfo.canonical, regimeInfo.raw, rec.config_json || {});
      const evalRes = def.evaluate(evalInput);
      if (evalRes.missingData.length > 0) {
        reasons.push(`missing required data: ${evalRes.missingData.join(", ")}`);
      }
      if (!evalRes.suitable) {
        reasons.push(...(evalRes.rejectionReasons.length ? evalRes.rejectionReasons : ["setup not suitable"]));
      }
      if (req.proposedDirection) {
        const dirCompat = checkStrategyDirectionCompatibility(evalRes.directionalPreference, req.proposedDirection);
        if (!dirCompat.compatible) {
          reasons.push(dirCompat.reason);
        }
      }

      const eligible = reasons.length === 0 && evalRes.suitable && evalRes.missingData.length === 0;
      if (!eligible) {
        candidates.push({
          strategyId: rec.strategy_id,
          strategyVersion: rec.version,
          strategyName: rec.name,
          family: def.family,
          lifecycleState: rec.lifecycle_state,
          eligible: false,
          suitable: evalRes.suitable,
          score: null,
          expectedValueR: evalRes.expectedValueR,
          setupQuality: evalRes.setupQuality,
          directionalPreference: evalRes.directionalPreference,
          healthStatus: hStatus,
          sampleSize: nTrades,
          oosExpectancyR: oosExpR,
          missingData: evalRes.missingData,
          reasons,
        });
        continue;
      }

      const scored = computeCandidateScore(rec, def, evalRes, regimeInfo.canonical, nowSec);
      const cand: StrategySelectionCandidate = {
        strategyId: rec.strategy_id,
        strategyVersion: rec.version,
        strategyName: rec.name,
        family: def.family,
        lifecycleState: rec.lifecycle_state,
        eligible: true,
        suitable: true,
        score: scored.score,
        expectedValueR: evalRes.expectedValueR,
        setupQuality: evalRes.setupQuality,
        directionalPreference: evalRes.directionalPreference,
        healthStatus: hStatus,
        sampleSize: nTrades,
        oosExpectancyR: oosExpR,
        missingData: [],
        reasons: [`eligible in ${regimeInfo.canonical} · setup=${evalRes.setupQuality?.toFixed(2) ?? "n/a"} · dir=${evalRes.directionalPreference}`],
      };
      candidates.push(cand);
      scoredEligible.push({ rec, def, evalRes, candidate: cand });
    }

    // Deterministic sorting: eligible first, higher score first, higher validated sample count, then strategyId ASC
    candidates.sort((a, b) => {
      if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
      const sa = a.score ?? -Infinity;
      const sb = b.score ?? -Infinity;
      if (sa !== sb) return sb - sa;
      if (a.sampleSize !== b.sampleSize) return b.sampleSize - a.sampleSize;
      return a.strategyId.localeCompare(b.strategyId);
    });

    if (scoredEligible.length === 0) {
      return {
        selectedStrategyId: null,
        selectedStrategyVersion: null,
        selectedStrategyName: null,
        selectedStrategyFamily: null,
        selectedConfigVersion: null,
        selectedLifecycleState: null,
        selectedDirectionalPreference: null,
        selectedScore: null,
        selectedExpectedValueR: null,
        selectedRiskScale: null,
        selectionStatus: "NO_ELIGIBLE_STRATEGY",
        marketRegime: regimeInfo.canonical,
        rawRegime: regimeInfo.raw,
        registeredCount: records.length,
        eligibleCount: 0,
        candidates,
        reasons: [
          regimeInfo.canonical === "UNKNOWN"
            ? `NO_ELIGIBLE_STRATEGY: ${regimeInfo.reason}`
            : `NO_ELIGIBLE_STRATEGY: none of ${scopedRecords.length} strategies qualified in ${regimeInfo.canonical}`,
        ],
        evaluatedAt,
      };
    }

    scoredEligible.sort((a, b) => {
      const sa = a.candidate.score ?? -Infinity;
      const sb = b.candidate.score ?? -Infinity;
      if (sa !== sb) return sb - sa;
      if (a.candidate.sampleSize !== b.candidate.sampleSize) {
        return b.candidate.sampleSize - a.candidate.sampleSize;
      }
      return a.rec.strategy_id.localeCompare(b.rec.strategy_id);
    });

    const winner = scoredEligible[0];
    const winnerScore = winner.candidate.score ?? 0;

    if (!Number.isFinite(winnerScore) || winnerScore < minSelectionScore) {
      return {
        selectedStrategyId: null,
        selectedStrategyVersion: null,
        selectedStrategyName: null,
        selectedStrategyFamily: null,
        selectedConfigVersion: null,
        selectedLifecycleState: null,
        selectedDirectionalPreference: null,
        selectedScore: winnerScore,
        selectedExpectedValueR: winner.candidate.expectedValueR,
        selectedRiskScale: null,
        selectionStatus: "NO_COMPETITIVE_EDGE",
        marketRegime: regimeInfo.canonical,
        rawRegime: regimeInfo.raw,
        registeredCount: records.length,
        eligibleCount: scoredEligible.length,
        candidates,
        reasons: [
          `NO_COMPETITIVE_EDGE: best candidate ${winner.rec.strategy_id} scored ${winnerScore.toFixed(3)} < minimum ${minSelectionScore.toFixed(3)}`,
        ],
        evaluatedAt,
      };
    }

    const rawScale = Number(winner.rec.risk_profile?.risk_scale ?? winner.rec.config_json?.risk_scale ?? 1.0);
    const healthMult = winner.rec.lifecycle_state === "DEGRADED" ? 0.5 : 1.0;
    const riskScale = Math.round(Math.max(0.1, Math.min(1.5, rawScale * healthMult)) * 1000) / 1000;
    const configVersion = resolveStrategyConfigVersion(winner.rec);

    return {
      selectedStrategyId: winner.rec.strategy_id,
      selectedStrategyVersion: winner.rec.version,
      selectedStrategyName: winner.rec.name,
      selectedStrategyFamily: winner.def.family,
      selectedConfigVersion: configVersion,
      selectedLifecycleState: winner.rec.lifecycle_state,
      selectedDirectionalPreference: winner.candidate.directionalPreference,
      selectedScore: winnerScore,
      selectedExpectedValueR: winner.candidate.expectedValueR,
      selectedRiskScale: riskScale,
      selectionStatus: "SELECTED",
      marketRegime: regimeInfo.canonical,
      rawRegime: regimeInfo.raw,
      registeredCount: records.length,
      eligibleCount: scoredEligible.length,
      candidates,
      reasons: [
        `SELECTED ${winner.rec.name} (${winner.rec.version}) for ${regimeInfo.canonical} · score=${winnerScore.toFixed(3)} · dir=${winner.candidate.directionalPreference}`,
        ...winner.candidate.reasons,
      ],
      evaluatedAt,
    };
  }
}
