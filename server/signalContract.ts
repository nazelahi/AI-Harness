/**
 * Phase 4 — Standardized Signal Contract, Quality Gates, Lifecycle Management,
 * Multiclass Calibration, and Signal Quality Monitoring.
 *
 * Design principles:
 * - A forecast is NOT an executable signal.
 * - A strategy selection is NOT an executable signal.
 * - High confidence / composite score can NEVER override a failed hard safety gate.
 * - Never fabricate missing probabilities, order-flow, or performance evidence.
 * - All calibration metrics preserve strict chronological out-of-sample ordering.
 */

export type SignalDecisionAction =
  | "BUY"
  | "SELL"
  | "HOLD"
  | "REDUCE"
  | "EXIT"
  | "REVERSE"
  | "FLAT";

export type SignalLifecycleState =
  | "GENERATED"
  | "VALIDATING"
  | "APPROVED"
  | "REJECTED"
  | "EXECUTION_PENDING"
  | "EXECUTED"
  | "EXPIRED"
  | "INVALIDATED"
  | "CANCELLED";

export type SignalValidationStatus = "VALID" | "CAUTION" | "RESTRICTED" | "INVALID";

export type SignalAuthorizationStatus =
  | "AUTHORIZED_LIVE"
  | "AUTHORIZED_TESTNET"
  | "AUTHORIZED_PAPER"
  | "REJECTED"
  | "NO_TRADE";

export interface QualityGateResult {
  gate: string;
  passed: boolean;
  hard: boolean;
  value: number | string | boolean | null;
  threshold: number | string | boolean | null;
  reason: string;
}

export type MarketDataStatus =
  | "VALID"
  | "REQUIRED_UNAVAILABLE"
  | "OPTIONAL_UNAVAILABLE"
  | "STALE_DATA"
  | "INVALID_DATA";

export interface MarketDataComponentReport {
  component: string;
  status: MarketDataStatus;
  required: boolean;
  ok: boolean;
  value?: number | string | boolean | null;
  threshold?: number | string | boolean | null;
  reason: string;
}

export interface MarketDataIntegrityReport {
  overallStatus: MarketDataStatus;
  dataIntegrityOk: boolean;
  snapshotFresh: boolean;
  liquidityOk: boolean;
  reasons: string[];
  warnings: string[];
  components: Record<string, MarketDataComponentReport>;
}

export interface CalibrationComponentMetadata {
  directionCalibrated: boolean;
  bracketCalibrated: boolean;
  returnDistributionCalibrated: boolean;
  multiclassCalibrated: boolean;
  providerCalibrated: boolean;
  rawReturnDistributionUsed: boolean;
  probabilitiesCalibrated: boolean;
  calibrationSource: string;
  rawConfidence: number | null;
}

export interface SignalRiskMetadata {
  slBp: number;
  tpBp: number;
  rewardRiskRatio: number;
  requiredEdgeR: number;
  rawEvLongR: number | null;
  rawEvShortR: number | null;
  adjEvLongR: number | null;
  adjEvShortR: number | null;
  costEntryBp: number | null;
  costTargetBp: number | null;
  costStopBp: number | null;
  costTimeBp: number | null;
  fundingCostBp: number | null;
  spreadBp: number | null;
  depth10Usd: number | null;
  tailSkewPenaltyR: number | null;
  riskScale: number | null;
  costUncertaintyBp: number | null;
}

export interface SignalContract {
  signalId: string;
  decisionId: number | null;
  symbol: string;
  marketType: "futures" | "spot";
  direction: SignalDecisionAction;
  proposedSide: "long" | "short" | "flat";
  forecastTimestamp: number; // unix ms
  snapshotId: string;
  snapshotTimestamp?: number; // unix ms when originating market snapshot was captured
  expiresAt: number; // unix ms
  strategyId: string | null;
  strategyVersion: string | null;
  providerIdentities: string[];
  modelIdentities: string[];
  forecastHorizon: number; // minutes
  targetReturnDef: string;
  marketRegime: string;
  probabilityUp: number;
  probabilityDown: number;
  probabilityNeutral: number;
  expectedReturn: number | null; // R-multiple from return_distribution
  expectedValue: number | null; // net cost-adjusted R-multiple for chosen side
  uncertainty: number | null; // 0..1 normalized predictive entropy / disagreement
  confidence: number | null; // calibrated confidence or null if uncalibrated
  volatilityEstimate: number | null; // horizon sigma in bp
  invalidationConditions: string[];
  supportingFeatures: string[];
  opposingFeatures: string[];
  riskMetadata: SignalRiskMetadata;
  forecastValidationStatus: SignalValidationStatus;
  authorizationStatus: SignalAuthorizationStatus;
  lifecycleState: SignalLifecycleState;
  qualityGates: QualityGateResult[];
  rejectionReasons: string[];
  calibrated: boolean;
  calibrationMetadata?: CalibrationComponentMetadata | null;
  marketDataIntegrity?: MarketDataIntegrityReport | null;
  consensusStatus: string | null;
  consensusPerformed: boolean;
  providerConfigHash?: string | null;
}

export interface SignalInvalidationInput {
  signal: Pick<
    SignalContract,
    | "snapshotId"
    | "expiresAt"
    | "strategyId"
    | "strategyVersion"
    | "marketRegime"
    | "proposedSide"
    | "expectedValue"
    | "riskMetadata"
    | "providerConfigHash"
    | "lifecycleState"
  >;
  currentSnapshotId?: string;
  currentStrategyId?: string | null;
  currentStrategyVersion?: string | null;
  currentMarketRegime?: string | null;
  currentNetEvR?: number | null;
  currentDirection?: "long" | "short" | "flat" | null;
  currentProviderConfigHash?: string | null;
  snapshotAgeMs?: number | null;
  maxSnapshotAgeMs?: number | null;
  riskConditionChanged?: boolean;
  nowMs?: number;
}

export interface SignalInvalidationResult {
  invalid: boolean;
  targetState: "EXPIRED" | "INVALIDATED" | null;
  reasons: string[];
}

const VALID_DIRECTIONS = new Set<SignalDecisionAction>(["BUY", "SELL", "HOLD", "REDUCE", "EXIT", "REVERSE", "FLAT"]);
const VALID_LIFECYCLE_STATES = new Set<SignalLifecycleState>([
  "GENERATED",
  "VALIDATING",
  "APPROVED",
  "REJECTED",
  "EXECUTION_PENDING",
  "EXECUTED",
  "EXPIRED",
  "INVALIDATED",
  "CANCELLED",
]);
const VALID_AUTH_STATUSES = new Set<SignalAuthorizationStatus>([
  "AUTHORIZED_LIVE",
  "AUTHORIZED_TESTNET",
  "AUTHORIZED_PAPER",
  "REJECTED",
  "NO_TRADE",
]);
const VALID_VAL_STATUSES = new Set<SignalValidationStatus>(["VALID", "CAUTION", "RESTRICTED", "INVALID"]);

export function computeProviderConfigHash(params: {
  consensusMode?: string | null;
  primaryProvider?: string | null;
  primaryModel?: string | null;
  secondaryProvider?: string | null;
  secondaryModel?: string | null;
  approvedProviders?: string[] | null;
  minProviders?: number | null;
  requireCalibrationForLive?: boolean | null;
}): string {
  const normApproved = Array.isArray(params.approvedProviders)
    ? [...params.approvedProviders].map((p) => String(p || "").trim().toLowerCase()).filter(Boolean).sort().join(",")
    : "";
  return [
    `mode=${String(params.consensusMode || "").trim().toUpperCase()}`,
    `p=${String(params.primaryProvider || "").trim().toLowerCase()}:${String(params.primaryModel || "").trim()}`,
    `s=${String(params.secondaryProvider || "").trim().toLowerCase()}:${String(params.secondaryModel || "").trim()}`,
    `min=${Number(params.minProviders ?? 1)}`,
    `app=${normApproved}`,
    `calLive=${Boolean(params.requireCalibrationForLive)}`,
  ].join("|");
}

export function validateSignalContract(sig: Partial<SignalContract> | null | undefined): {
  ok: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!sig || typeof sig !== "object") {
    return { ok: false, errors: ["signal contract is null/missing"] };
  }
  if (!sig.signalId || typeof sig.signalId !== "string") errors.push("missing signalId");
  if (!sig.symbol || typeof sig.symbol !== "string") errors.push("missing symbol");
  if (sig.marketType !== "futures" && sig.marketType !== "spot") errors.push("invalid marketType");
  if (!sig.direction || !VALID_DIRECTIONS.has(sig.direction)) errors.push(`invalid direction (${String(sig.direction)})`);
  if (sig.proposedSide !== "long" && sig.proposedSide !== "short" && sig.proposedSide !== "flat") {
    errors.push(`invalid proposedSide (${String(sig.proposedSide)})`);
  }
  if (sig.direction === "BUY" && sig.proposedSide !== "long") {
    errors.push(`direction BUY conflicts with proposedSide ${String(sig.proposedSide)}`);
  } else if (sig.direction === "SELL" && sig.proposedSide !== "short") {
    errors.push(`direction SELL conflicts with proposedSide ${String(sig.proposedSide)}`);
  } else if (sig.direction === "FLAT" && sig.proposedSide !== "flat") {
    errors.push(`direction FLAT conflicts with proposedSide ${String(sig.proposedSide)}`);
  }
  if (!sig.snapshotId || typeof sig.snapshotId !== "string") errors.push("missing snapshotId");
  if (
    sig.snapshotTimestamp !== undefined &&
    (typeof sig.snapshotTimestamp !== "number" || !Number.isFinite(sig.snapshotTimestamp) || sig.snapshotTimestamp <= 0)
  ) {
    errors.push("invalid snapshotTimestamp");
  }
  if (typeof sig.forecastTimestamp !== "number" || !Number.isFinite(sig.forecastTimestamp) || sig.forecastTimestamp <= 0) {
    errors.push("invalid forecastTimestamp");
  }
  if (typeof sig.forecastHorizon !== "number" || !Number.isFinite(sig.forecastHorizon) || sig.forecastHorizon <= 0) {
    errors.push("invalid forecastHorizon");
  }
  if (typeof sig.expiresAt !== "number" || !Number.isFinite(sig.expiresAt) || sig.expiresAt < (sig.forecastTimestamp ?? 0)) {
    errors.push("invalid expiresAt");
  }
  if (!sig.forecastValidationStatus || !VALID_VAL_STATUSES.has(sig.forecastValidationStatus)) {
    errors.push(`invalid forecastValidationStatus (${String(sig.forecastValidationStatus)})`);
  }
  if (!sig.authorizationStatus || !VALID_AUTH_STATUSES.has(sig.authorizationStatus)) {
    errors.push(`invalid authorizationStatus (${String(sig.authorizationStatus)})`);
  }
  if (!sig.lifecycleState || !VALID_LIFECYCLE_STATES.has(sig.lifecycleState)) {
    errors.push(`invalid lifecycleState (${String(sig.lifecycleState)})`);
  }
  const pU = sig.probabilityUp;
  const pD = sig.probabilityDown;
  const pN = sig.probabilityNeutral;
  if (
    typeof pU !== "number" || !Number.isFinite(pU) || pU < 0 || pU > 1 ||
    typeof pD !== "number" || !Number.isFinite(pD) || pD < 0 || pD > 1 ||
    typeof pN !== "number" || !Number.isFinite(pN) || pN < 0 || pN > 1
  ) {
    errors.push("invalid probabilityUp/Down/Neutral bounds");
  } else if (Math.abs(pU + pD + pN - 1) > 0.03) {
    errors.push(`probability simplex sum ${(pU + pD + pN).toFixed(4)} != 1.0`);
  }
  if (sig.confidence != null && (typeof sig.confidence !== "number" || !Number.isFinite(sig.confidence) || sig.confidence < 0 || sig.confidence > 1)) {
    errors.push("invalid confidence bound");
  }
  if (sig.calibrated === false && sig.confidence != null) {
    errors.push("uncalibrated signal must not present non-null calibrated confidence");
  }
  if (sig.calibrationMetadata) {
    const cm = sig.calibrationMetadata;
    if (cm.rawReturnDistributionUsed && !cm.returnDistributionCalibrated && cm.probabilitiesCalibrated) {
      errors.push("calibration metadata falsely marks raw return_distribution probabilities as calibrated");
    }
  }
  if (sig.uncertainty != null && (typeof sig.uncertainty !== "number" || !Number.isFinite(sig.uncertainty) || sig.uncertainty < 0 || sig.uncertainty > 1)) {
    errors.push("invalid uncertainty bound");
  }
  if (!Array.isArray(sig.providerIdentities)) errors.push("missing providerIdentities array");
  if (!Array.isArray(sig.modelIdentities)) errors.push("missing modelIdentities array");
  if (!Array.isArray(sig.rejectionReasons)) errors.push("missing rejectionReasons array");
  if (!Array.isArray(sig.invalidationConditions)) errors.push("missing invalidationConditions array");
  if (!Array.isArray(sig.supportingFeatures)) errors.push("missing supportingFeatures array");
  if (!Array.isArray(sig.opposingFeatures)) errors.push("missing opposingFeatures array");

  const isExecutableLifecycle =
    sig.lifecycleState === "APPROVED" ||
    sig.lifecycleState === "EXECUTION_PENDING" ||
    sig.lifecycleState === "EXECUTED";
  if (isExecutableLifecycle) {
    if (sig.authorizationStatus === "REJECTED" || sig.authorizationStatus === "NO_TRADE") {
      errors.push(`lifecycleState ${sig.lifecycleState} incompatible with authorizationStatus ${sig.authorizationStatus}`);
    }
    if (Array.isArray(sig.qualityGates) && sig.qualityGates.some((g) => g.hard && !g.passed)) {
      errors.push(`lifecycleState ${sig.lifecycleState} has failed hard quality gate(s)`);
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Compute normalized Shannon entropy across UP/DOWN/NEUTRAL probabilities in [0, 1].
 * 0 = deterministic certainty, 1 = uniform uncertainty.
 */
export function computePredictiveEntropy(pUp: number, pDown: number, pNeutral: number): number {
  const vals = [pUp, pDown, pNeutral].map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const sum = vals.reduce((a, b) => a + b, 0);
  if (sum <= 0) return 1;
  let h = 0;
  for (const raw of vals) {
    const p = raw / sum;
    if (p > 1e-12) h -= p * Math.log(p);
  }
  const maxH = Math.log(3);
  return Math.round(Math.max(0, Math.min(1, h / maxH)) * 10000) / 10000;
}

/**
 * Derive normalized (UP, DOWN, NEUTRAL) probabilities symmetrically from directional
 * and bracket probabilities without silently biasing toward LONG or conflating
 * raw return-distribution probabilities with calibrated probabilities.
 */
export function deriveThreeClassProbabilities(params: {
  pUp: number;
  longBracket?: Record<string, number> | null;
  shortBracket?: Record<string, number> | null;
  returnDistribution?: Record<string, number> | null;
  directionCalibrated?: boolean;
  bracketCalibrated?: boolean;
  returnDistributionCalibrated?: boolean;
}): {
  probabilityUp: number;
  probabilityDown: number;
  probabilityNeutral: number;
  probabilitySource: "return_distribution" | "bracket_direction";
  probabilitiesCalibrated: boolean;
  rawProbabilitiesUsed: boolean;
} {
  const r4 = (v: number) => Math.round(v * 10000) / 10000;
  if (params.returnDistribution) {
    const rd = params.returnDistribution;
    const up = Math.max(0, rd.small_up ?? 0) + Math.max(0, rd.big_up ?? 0) + Math.max(0, rd.huge_up ?? 0);
    const dn = Math.max(0, rd.small_down ?? 0) + Math.max(0, rd.big_down ?? 0) + Math.max(0, rd.huge_down ?? 0);
    const neu = Math.max(0, rd.flat ?? 0);
    const sum = up + dn + neu;
    if (sum > 0 && Number.isFinite(sum)) {
      const nUp = r4(up / sum);
      const nDn = r4(dn / sum);
      const nNeu = r4(Math.max(0, 1 - nUp - nDn));
      const cal = Boolean(params.returnDistributionCalibrated);
      return {
        probabilityUp: nUp,
        probabilityDown: nDn,
        probabilityNeutral: nNeu,
        probabilitySource: "return_distribution",
        probabilitiesCalibrated: cal,
        rawProbabilitiesUsed: !cal,
      };
    }
  }
  const lb = params.longBracket;
  const sb = params.shortBracket;
  const hasBrackets = Boolean(lb && sb && Number.isFinite(lb.neither) && Number.isFinite(sb.neither));
  const pN = hasBrackets ? Math.max(0, Math.min(0.95, (lb!.neither + sb!.neither) / 2)) : 0;
  const cleanUp = Math.max(0, Math.min(1, Number.isFinite(params.pUp) ? params.pUp : 0.5));
  const rem = 1 - pN;
  const nUp = r4(cleanUp * rem);
  const nDn = r4((1 - cleanUp) * rem);
  const nNeu = r4(Math.max(0, 1 - nUp - nDn));
  const cal = Boolean(params.directionCalibrated && (!hasBrackets || params.bracketCalibrated));
  return {
    probabilityUp: nUp,
    probabilityDown: nDn,
    probabilityNeutral: nNeu,
    probabilitySource: "bracket_direction",
    probabilitiesCalibrated: cal,
    rawProbabilitiesUsed: !cal,
  };
}

/**
 * Evaluate structured market-data integrity and distinguish:
 * - VALID
 * - REQUIRED_UNAVAILABLE
 * - OPTIONAL_UNAVAILABLE
 * - STALE_DATA
 * - INVALID_DATA
 */
export function evaluateMarketDataIntegrity(params: {
  price: number | null | undefined;
  tickerAgeS: number | null | undefined;
  maxTickerAgeS: number;
  requireTickerTimestamp?: boolean;
  candlesFinalized: boolean | null | undefined;
  decisionBarsCount: number;
  minDecisionBars?: number;
  candlesMonotonic?: boolean;
  candleGapsCount?: number;
  requiredTimeframesPresent?: boolean;
  indicatorsValid: boolean;
  orderBookRequired: boolean;
  bookAvailable: boolean;
  bookAgeS?: number | null;
  maxBookAgeS?: number;
  requireBookTimestamp?: boolean;
  spreadBp?: number | null;
  maxSpreadBp?: number | null;
  depth10Usd?: number | null;
  minRequiredDepthUsd?: number | null;
  marketType?: "futures" | "spot";
  derivativesAvailable?: boolean;
  derivativesFresh?: boolean;
}): MarketDataIntegrityReport {
  const minBars = params.minDecisionBars ?? 20;
  const reasons: string[] = [];
  const warnings: string[] = [];
  const components: Record<string, MarketDataComponentReport> = {};

  // 1. Price & Ticker Freshness
  const pxValid = typeof params.price === "number" && Number.isFinite(params.price) && params.price > 0;
  const ageVal = params.tickerAgeS;
  const tickerMissingTs = Boolean(params.requireTickerTimestamp) && (ageVal == null || !Number.isFinite(ageVal));
  const tickerStale = ageVal != null && Number.isFinite(ageVal) && ageVal > params.maxTickerAgeS;
  let tickerStatus: MarketDataStatus = "VALID";
  let tickerReason = "ticker price valid and fresh";
  if (!pxValid) {
    tickerStatus = "INVALID_DATA";
    tickerReason = `invalid market price (${String(params.price)})`;
    reasons.push(tickerReason);
  } else if (tickerMissingTs) {
    tickerStatus = "REQUIRED_UNAVAILABLE";
    tickerReason = "required ticker timestamp missing";
    reasons.push(tickerReason);
  } else if (tickerStale) {
    tickerStatus = "STALE_DATA";
    tickerReason = `stale market ticker (${ageVal}s > ${params.maxTickerAgeS}s)`;
    reasons.push(tickerReason);
  }
  components.priceTicker = {
    component: "price_ticker",
    status: tickerStatus,
    required: true,
    ok: tickerStatus === "VALID",
    value: ageVal ?? params.price ?? null,
    threshold: params.maxTickerAgeS,
    reason: tickerReason,
  };

  // 2. Closed Candle Availability & Timeframe Completeness
  const finalized = params.candlesFinalized !== false;
  const monotonic = params.candlesMonotonic !== false;
  const tfPresent = params.requiredTimeframesPresent !== false;
  let candleStatus: MarketDataStatus = "VALID";
  let candleReason = `closed candles verified (${params.decisionBarsCount} bars)`;
  if (!finalized || !monotonic) {
    candleStatus = "INVALID_DATA";
    candleReason = !finalized ? "unfinalized candles in snapshot" : "non-monotonic candle timestamps";
    reasons.push(candleReason);
  } else if (!tfPresent || params.decisionBarsCount < minBars) {
    candleStatus = "REQUIRED_UNAVAILABLE";
    candleReason = !tfPresent
      ? "required decision timeframe missing"
      : `insufficient closed candles (${params.decisionBarsCount} < ${minBars})`;
    reasons.push(candleReason);
  } else if ((params.candleGapsCount ?? 0) > 2) {
    warnings.push(`candle gaps detected (${params.candleGapsCount})`);
  }
  components.closedCandles = {
    component: "closed_candles",
    status: candleStatus,
    required: true,
    ok: candleStatus === "VALID",
    value: params.decisionBarsCount,
    threshold: minBars,
    reason: candleReason,
  };

  // 3. Indicator Completeness & Finite Check
  const indStatus: MarketDataStatus = params.indicatorsValid ? "VALID" : "INVALID_DATA";
  const indReason = params.indicatorsValid ? "core quantitative indicators valid" : "missing or non-finite required indicators";
  if (!params.indicatorsValid) reasons.push(indReason);
  components.indicators = {
    component: "indicators",
    status: indStatus,
    required: true,
    ok: params.indicatorsValid,
    value: params.indicatorsValid,
    threshold: true,
    reason: indReason,
  };

  // 4. Order-Book Availability, Freshness, Spread & Depth
  const maxBookAge = params.maxBookAgeS ?? params.maxTickerAgeS;
  let bookStatus: MarketDataStatus = "VALID";
  let bookReason = "order book spread and depth within limits";
  if (!params.bookAvailable) {
    if (params.orderBookRequired) {
      bookStatus = "REQUIRED_UNAVAILABLE";
      bookReason = "required order book unavailable";
      reasons.push(bookReason);
    } else {
      bookStatus = "OPTIONAL_UNAVAILABLE";
      bookReason = "optional order book unavailable";
      warnings.push(bookReason);
    }
  } else if (
    (params.requireBookTimestamp && (params.bookAgeS == null || !Number.isFinite(params.bookAgeS))) ||
    (params.bookAgeS != null && Number.isFinite(params.bookAgeS) && params.bookAgeS > maxBookAge)
  ) {
    bookStatus = "STALE_DATA";
    bookReason =
      params.bookAgeS == null
        ? "order book timestamp missing"
        : `stale order book (${params.bookAgeS}s > ${maxBookAge}s)`;
    reasons.push(bookReason);
  } else if (params.spreadBp == null || !Number.isFinite(params.spreadBp) || params.spreadBp < 0) {
    bookStatus = "INVALID_DATA";
    bookReason = `invalid order book spread (${String(params.spreadBp)})`;
    reasons.push(bookReason);
  } else if (params.maxSpreadBp != null && params.spreadBp > params.maxSpreadBp) {
    bookStatus = "INVALID_DATA";
    bookReason = `spread ${params.spreadBp}bp > max ${params.maxSpreadBp}bp`;
    reasons.push(bookReason);
  } else if (
    params.minRequiredDepthUsd != null &&
    params.minRequiredDepthUsd > 0 &&
    (params.depth10Usd == null || !Number.isFinite(params.depth10Usd) || params.depth10Usd < params.minRequiredDepthUsd)
  ) {
    bookStatus = "INVALID_DATA";
    bookReason = `order book depth $${params.depth10Usd ?? 0} < required $${Math.round(params.minRequiredDepthUsd)}`;
    reasons.push(bookReason);
  }
  components.orderBook = {
    component: "order_book",
    status: bookStatus,
    required: params.orderBookRequired,
    ok: bookStatus === "VALID" || bookStatus === "OPTIONAL_UNAVAILABLE",
    value: params.spreadBp ?? params.depth10Usd ?? null,
    threshold: params.maxSpreadBp ?? params.minRequiredDepthUsd ?? null,
    reason: bookReason,
  };

  // 5. Derivatives / Order Flow (optional on Spot OHLCV)
  const isSpot = params.marketType === "spot";
  let derivStatus: MarketDataStatus = "VALID";
  let derivReason = "derivatives/flow snapshot available";
  if (!params.derivativesAvailable) {
    derivStatus = "OPTIONAL_UNAVAILABLE";
    derivReason = isSpot ? "spot market: derivatives optional/unavailable" : "optional derivatives metrics unavailable";
  } else if (params.derivativesFresh === false) {
    derivStatus = "STALE_DATA";
    derivReason = "derivatives snapshot stale";
    warnings.push(derivReason);
  }
  components.derivatives = {
    component: "derivatives",
    status: derivStatus,
    required: false,
    ok: true,
    value: Boolean(params.derivativesAvailable),
    threshold: !isSpot,
    reason: derivReason,
  };

  const dataIntegrityOk =
    components.closedCandles.ok &&
    components.indicators.ok &&
    pxValid &&
    (!params.orderBookRequired || bookStatus !== "REQUIRED_UNAVAILABLE");
  const snapshotFresh =
    components.priceTicker.status === "VALID" &&
    bookStatus !== "STALE_DATA";
  const liquidityOk = components.orderBook.ok;

  let overallStatus: MarketDataStatus = "VALID";
  const statuses = [tickerStatus, candleStatus, indStatus, bookStatus, derivStatus];
  if (statuses.includes("INVALID_DATA")) overallStatus = "INVALID_DATA";
  else if (statuses.includes("STALE_DATA")) overallStatus = "STALE_DATA";
  else if (statuses.includes("REQUIRED_UNAVAILABLE")) overallStatus = "REQUIRED_UNAVAILABLE";
  else if (statuses.includes("OPTIONAL_UNAVAILABLE")) overallStatus = "OPTIONAL_UNAVAILABLE";

  return {
    overallStatus,
    dataIntegrityOk,
    snapshotFresh,
    liquidityOk,
    reasons,
    warnings,
    components,
  };
}

/**
 * Evaluate transparent, auditable dynamic signal quality gates.
 * Hard gates CANNOT be overridden by any composite score or confidence level.
 * Mandatory safety gates CANNOT be bypassed even in paper exploration.
 */
export function evaluateSignalQualityGates(params: {
  dataIntegrityOk: boolean;
  snapshotFresh: boolean;
  tickerAgeS?: number | null;
  maxDataAgeS?: number | null;
  liquidityOk: boolean;
  spreadBp?: number | null;
  maxSpreadBp?: number | null;
  depth10Usd?: number | null;
  forecastValid: boolean;
  integrityState: SignalValidationStatus;
  calibrated: boolean;
  calibrationRequired: boolean;
  consensusOk: boolean;
  consensusStatus: string | null;
  strategyEligible: boolean;
  strategyReason?: string | null;
  netEvR: number | null;
  requiredEdgeR: number;
  rewardRiskRatio: number;
  minRewardRisk?: number;
  regimeCompatible: boolean;
  marketRegime: string;
  executionFeasible: boolean;
  executionReason?: string | null;
  isPaperExploration?: boolean;
  marketDataReport?: MarketDataIntegrityReport | null;
}): {
  allHardPassed: boolean;
  mandatoryHardPassed: boolean;
  gates: QualityGateResult[];
  failedHardReasons: string[];
  failedMandatoryReasons: string[];
  failedSoftReasons: string[];
} {
  const md = params.marketDataReport;
  const effDataOk = md ? md.dataIntegrityOk : params.dataIntegrityOk;
  const effFreshOk = md ? md.snapshotFresh : params.snapshotFresh;
  const effLiqOk = md ? md.liquidityOk : params.liquidityOk;
  const paperExp = Boolean(params.isPaperExploration);

  const dataFailReason =
    md && !effDataOk
      ? md.components.closedCandles?.ok === false
        ? md.components.closedCandles.reason
        : md.components.indicators?.ok === false
          ? md.components.indicators.reason
          : md.reasons[0] || "incomplete or invalid market data"
      : "incomplete or invalid market data";

  const freshFailReason =
    md && !effFreshOk
      ? md.components.priceTicker?.ok === false
        ? md.components.priceTicker.reason
        : md.components.orderBook?.status === "STALE_DATA"
          ? md.components.orderBook.reason
          : `stale market data (${params.tickerAgeS ?? "n/a"}s > ${params.maxDataAgeS ?? "n/a"}s)`
      : `stale market data (${params.tickerAgeS ?? "n/a"}s > ${params.maxDataAgeS ?? "n/a"}s)`;

  const liqFailReason =
    md && !effLiqOk && md.components.orderBook?.reason
      ? md.components.orderBook.reason
      : "market liquidity insufficient or spread too wide";

  const forecastGateOk = paperExp
    ? params.forecastValid && params.integrityState !== "INVALID"
    : params.forecastValid && params.integrityState !== "INVALID" && params.integrityState !== "RESTRICTED";

  const netEvPassed = params.netEvR != null && Number.isFinite(params.netEvR) && params.netEvR >= params.requiredEdgeR;

  const gates: QualityGateResult[] = [
    {
      gate: "data_integrity",
      passed: effDataOk,
      hard: true,
      value: md ? md.overallStatus : effDataOk,
      threshold: "VALID",
      reason: effDataOk ? "market data integrity passed" : dataFailReason,
    },
    {
      gate: "snapshot_freshness",
      passed: effFreshOk,
      hard: true,
      value: params.tickerAgeS ?? null,
      threshold: params.maxDataAgeS ?? null,
      reason: effFreshOk ? "market snapshot is fresh" : freshFailReason,
    },
    {
      gate: "market_liquidity",
      passed: effLiqOk,
      hard: true,
      value: md?.components.orderBook?.status ?? params.spreadBp ?? params.depth10Usd ?? null,
      threshold: params.maxSpreadBp ?? "AVAILABLE",
      reason: effLiqOk ? "spread and depth meet liquidity requirements" : liqFailReason,
    },
    {
      gate: "forecast_validity",
      passed: forecastGateOk,
      hard: true,
      value: params.integrityState,
      threshold: paperExp ? "VALID|CAUTION|RESTRICTED" : "VALID|CAUTION",
      reason: forecastGateOk
        ? `forecast integrity ${params.integrityState}`
        : `forecast validation/integrity blocked (${params.integrityState})`,
    },
    {
      gate: "probability_calibration",
      passed: !params.calibrationRequired || params.calibrated,
      hard: params.calibrationRequired,
      value: params.calibrated,
      threshold: params.calibrationRequired,
      reason:
        !params.calibrationRequired || params.calibrated
          ? params.calibrated
            ? "provider calibration verified"
            : "calibration not required in current mode"
          : "forecast not calibrated for live authorization",
    },
    {
      gate: "consensus_quality",
      passed: params.consensusOk,
      hard: true,
      value: params.consensusStatus,
      threshold: "SINGLE_PROVIDER|AGREEMENT",
      reason: params.consensusOk
        ? params.consensusStatus === "SINGLE_PROVIDER"
          ? "single-provider Gemini forecast validated (dual consensus disabled)"
          : `provider forecast gate passed (${params.consensusStatus ?? "n/a"})`
        : params.consensusStatus === "SINGLE_PROVIDER"
          ? "single-provider Gemini forecast failed validation"
          : `provider forecast failure (${params.consensusStatus ?? "n/a"})`,
    },
    {
      gate: "strategy_eligibility",
      passed: params.strategyEligible,
      hard: true,
      value: params.strategyEligible,
      threshold: true,
      reason: params.strategyEligible
        ? "strategy eligible and direction-compatible"
        : params.strategyReason || "no eligible strategy for current context",
    },
    {
      gate: "net_expected_value",
      passed: netEvPassed,
      hard: !paperExp,
      value: params.netEvR != null ? Math.round(params.netEvR * 1000) / 1000 : null,
      threshold: Number.isFinite(params.requiredEdgeR) ? Math.round(params.requiredEdgeR * 1000) / 1000 : null,
      reason: netEvPassed
        ? `net EV ${params.netEvR!.toFixed(3)}R >= ${params.requiredEdgeR.toFixed(3)}R`
        : `insufficient net expected value (${params.netEvR != null ? params.netEvR.toFixed(3) : "n/a"}R < ${params.requiredEdgeR.toFixed(3)}R)`,
    },
    {
      gate: "risk_reward",
      passed: Number.isFinite(params.rewardRiskRatio) && params.rewardRiskRatio >= (params.minRewardRisk ?? 0.75),
      hard: false,
      value: Number.isFinite(params.rewardRiskRatio) ? Math.round(params.rewardRiskRatio * 100) / 100 : null,
      threshold: params.minRewardRisk ?? 0.75,
      reason:
        params.rewardRiskRatio >= (params.minRewardRisk ?? 0.75)
          ? `reward/risk ${params.rewardRiskRatio.toFixed(2)} acceptable`
          : `reward/risk ${params.rewardRiskRatio.toFixed(2)} below preferred ${params.minRewardRisk ?? 0.75}`,
    },
    {
      gate: "regime_suitability",
      passed: params.regimeCompatible,
      hard: true,
      value: params.marketRegime,
      threshold: "COMPATIBLE",
      reason: params.regimeCompatible
        ? `strategy compatible with regime ${params.marketRegime}`
        : `strategy incompatible with current regime ${params.marketRegime}`,
    },
    {
      gate: "execution_feasibility",
      passed: params.executionFeasible,
      hard: true,
      value: params.executionFeasible,
      threshold: true,
      reason: params.executionFeasible
        ? "execution constraints satisfied"
        : params.executionReason || "execution blocked by safety/venue rule",
    },
  ];

  const mandatoryGateNames = new Set([
    "data_integrity",
    "snapshot_freshness",
    "market_liquidity",
    "forecast_validity",
    "probability_calibration",
    "consensus_quality",
    "strategy_eligibility",
    "regime_suitability",
    "execution_feasibility",
  ]);
  const failedHardReasons = gates.filter((g) => g.hard && !g.passed).map((g) => g.reason);
  const failedMandatoryReasons = gates.filter((g) => mandatoryGateNames.has(g.gate) && g.hard && !g.passed).map((g) => g.reason);
  const failedSoftReasons = gates.filter((g) => !g.hard && !g.passed).map((g) => g.reason);
  return {
    allHardPassed: failedHardReasons.length === 0,
    mandatoryHardPassed: failedMandatoryReasons.length === 0,
    gates,
    failedHardReasons,
    failedMandatoryReasons,
    failedSoftReasons,
  };
}

/**
 * Extract deterministic, direction-aware supporting and opposing features from real market state.
 * Never fabricates missing indicators.
 */
export function extractFeatureEvidence(
  state: Record<string, any> | null | undefined,
  proposedSide: "long" | "short" | "flat",
  decisionTfLabel: string
): { supportingFeatures: string[]; opposingFeatures: string[]; invalidationConditions: string[] } {
  const supporting: string[] = [];
  const opposing: string[] = [];
  const invalidations: string[] = [];
  if (!state || typeof state !== "object") {
    return { supportingFeatures: supporting, opposingFeatures: opposing, invalidationConditions: invalidations };
  }

  const tf = state.trend_by_timeframe?.[decisionTfLabel] || state.trend_by_timeframe?.["1h"] || null;
  const flow15 = state.order_flow?.last_15m || null;
  const book = state.order_book || null;
  const reg = state.market_regime || null;

  const pushDir = (bullish: boolean, label: string) => {
    if (proposedSide === "long") {
      (bullish ? supporting : opposing).push(label);
    } else if (proposedSide === "short") {
      (bullish ? opposing : supporting).push(label);
    } else {
      supporting.push(label);
    }
  };

  if (tf) {
    if (typeof tf.ema20_dist_pct === "number" && Math.abs(tf.ema20_dist_pct) > 0.05) {
      pushDir(tf.ema20_dist_pct > 0, `${decisionTfLabel} price ${tf.ema20_dist_pct > 0 ? "above" : "below"} EMA20 (${tf.ema20_dist_pct.toFixed(2)}%)`);
    }
    if (typeof tf.macd_hist === "number" && Math.abs(tf.macd_hist) > 1e-8) {
      pushDir(tf.macd_hist > 0, `${decisionTfLabel} MACD histogram ${tf.macd_hist > 0 ? "positive" : "negative"}`);
    }
    if (typeof tf.di_plus_minus_di === "number" && Math.abs(tf.di_plus_minus_di) >= 3) {
      pushDir(tf.di_plus_minus_di > 0, `${decisionTfLabel} DI spread ${tf.di_plus_minus_di > 0 ? "+" : ""}${tf.di_plus_minus_di.toFixed(1)}`);
    }
    if (tf.structure === "hh_hl") pushDir(true, `${decisionTfLabel} structure HH/HL`);
    else if (tf.structure === "lh_ll") pushDir(false, `${decisionTfLabel} structure LH/LL`);
    if (typeof tf.rsi14 === "number") {
      if (tf.rsi14 >= 72) pushDir(false, `${decisionTfLabel} RSI overbought (${tf.rsi14.toFixed(1)})`);
      else if (tf.rsi14 <= 28) pushDir(true, `${decisionTfLabel} RSI oversold (${tf.rsi14.toFixed(1)})`);
    }
  }
  if (flow15 && typeof flow15.imbalance === "number" && flow15.trades > 0 && Math.abs(flow15.imbalance) >= 0.08) {
    pushDir(flow15.imbalance > 0, `15m taker flow imbalance ${(flow15.imbalance * 100).toFixed(1)}%`);
  }
  if (book?.available && typeof book.imbalance_top5 === "number" && Math.abs(book.imbalance_top5) >= 0.08) {
    pushDir(book.imbalance_top5 > 0, `Top-5 book imbalance ${(book.imbalance_top5 * 100).toFixed(1)}%`);
  }
  if (reg?.regime && reg.regime !== "unknown") {
    invalidations.push(`Market regime shifts materially away from ${reg.regime}`);
  }
  if (proposedSide === "long") {
    invalidations.push("Price breaches bracket stop below entry before target");
    invalidations.push("Net expected value drops below required edge margin");
  } else if (proposedSide === "short") {
    invalidations.push("Price breaches bracket stop above entry before target");
    invalidations.push("Net expected value drops below required edge margin");
  }
  invalidations.push("Forecast horizon expires or market snapshot becomes stale");
  return {
    supportingFeatures: supporting.slice(0, 8),
    opposingFeatures: opposing.slice(0, 8),
    invalidationConditions: invalidations.slice(0, 6),
  };
}

/**
 * Stale-signal & context-change invalidation check.
 * Protective exits / risk reductions are NEVER blocked by this function.
 */
export function shouldInvalidateSignal(input: SignalInvalidationInput): SignalInvalidationResult {
  const nowMs = input.nowMs ?? Date.now();
  const sig = input.signal;
  const reasons: string[] = [];

  if (nowMs >= sig.expiresAt) {
    return { invalid: true, targetState: "EXPIRED", reasons: ["forecast horizon/TTL expired"] };
  }
  if (
    input.maxSnapshotAgeMs != null &&
    input.snapshotAgeMs != null &&
    input.snapshotAgeMs > input.maxSnapshotAgeMs
  ) {
    reasons.push(`market snapshot stale (${Math.round(input.snapshotAgeMs / 1000)}s > ${Math.round(input.maxSnapshotAgeMs / 1000)}s)`);
  }
  if (input.currentSnapshotId && input.currentSnapshotId !== sig.snapshotId) {
    reasons.push(`snapshot changed (${sig.snapshotId} -> ${input.currentSnapshotId})`);
  }
  if (input.currentStrategyId !== undefined && input.currentStrategyId !== sig.strategyId) {
    reasons.push(`strategy changed (${sig.strategyId ?? "none"} -> ${input.currentStrategyId ?? "none"})`);
  }
  if (input.currentStrategyVersion !== undefined && input.currentStrategyVersion !== sig.strategyVersion) {
    reasons.push(`strategy_version changed (${sig.strategyVersion ?? "none"} -> ${input.currentStrategyVersion ?? "none"})`);
  }
  if (
    input.currentProviderConfigHash &&
    sig.providerConfigHash &&
    input.currentProviderConfigHash !== sig.providerConfigHash
  ) {
    reasons.push("provider configuration changed materially");
  }
  if (
    input.currentMarketRegime &&
    sig.marketRegime &&
    input.currentMarketRegime.toLowerCase() !== sig.marketRegime.toLowerCase()
  ) {
    reasons.push(`market regime changed (${sig.marketRegime} -> ${input.currentMarketRegime})`);
  }
  if (
    input.currentNetEvR != null &&
    Number.isFinite(input.currentNetEvR) &&
    input.currentNetEvR < sig.riskMetadata.requiredEdgeR
  ) {
    reasons.push(`net EV dropped below threshold (${input.currentNetEvR.toFixed(3)}R < ${sig.riskMetadata.requiredEdgeR.toFixed(3)}R)`);
  }
  if (
    input.currentDirection &&
    sig.proposedSide !== "flat" &&
    input.currentDirection !== sig.proposedSide
  ) {
    reasons.push(`direction invalidated (${sig.proposedSide} -> ${input.currentDirection})`);
  }
  if (input.riskConditionChanged) {
    reasons.push("risk condition changed");
  }
  return {
    invalid: reasons.length > 0,
    targetState: reasons.length > 0 ? "INVALIDATED" : null,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Phase 4.2: Strict Venue Authorization & Execution Parity Verification
// ---------------------------------------------------------------------------

export function resolveExpectedAuthorizationForVenue(
  venue: string | null | undefined
): SignalAuthorizationStatus | null {
  const norm = typeof venue === "string" ? venue.trim().toLowerCase() : "";
  if (norm === "binance") return "AUTHORIZED_LIVE";
  if (norm === "binance-testnet") return "AUTHORIZED_TESTNET";
  if (norm === "paper") return "AUTHORIZED_PAPER";
  return null;
}

export interface ExecutionAuthorizationVerificationInput {
  signal: Partial<SignalContract> | null | undefined;
  venue: string | null | undefined;
  symbol: string;
  marketType: "futures" | "spot" | string;
  action: "long" | "short" | "flat" | string;
  persistedSignal?: {
    signal_id?: string;
    lifecycle_state?: string | null;
    authorization_status?: string | null;
    snapshot_id?: string | null;
    symbol?: string | null;
    market_type?: string | null;
    proposed_side?: string | null;
  } | null;
  requirePersistedRecord?: boolean;
  forExchangeOrder?: boolean;
  allowExecutionPending?: boolean;
}

export interface ExecutionAuthorizationVerificationResult {
  authorized: boolean;
  targetLifecycle: "REJECTED" | "EXPIRED" | "INVALIDATED" | "CANCELLED";
  reasons: string[];
}

export function verifyExecutionAuthorization(
  input: ExecutionAuthorizationVerificationInput
): ExecutionAuthorizationVerificationResult {
  const sig = input.signal;
  if (!sig || typeof sig !== "object") {
    return {
      authorized: false,
      targetLifecycle: "REJECTED",
      reasons: ["missing required SignalContract payload"],
    };
  }

  const reasons: string[] = [];
  let targetLifecycle: "REJECTED" | "EXPIRED" | "INVALIDATED" | "CANCELLED" = "REJECTED";

  const val = validateSignalContract(sig);
  if (!val.ok) {
    reasons.push(`invalid SignalContract: ${val.errors.join("; ")}`);
  }
  if (typeof sig.expiresAt === "number" && Number.isFinite(sig.expiresAt) && Date.now() >= sig.expiresAt) {
    targetLifecycle = "EXPIRED";
    reasons.push("SignalContract expired");
  }

  if (!Array.isArray(sig.qualityGates) || sig.qualityGates.length === 0) {
    reasons.push("missing SignalContract qualityGates");
  } else {
    const failedHard = sig.qualityGates.filter((g) => g.hard && !g.passed).map((g) => g.reason);
    if (failedHard.length > 0) {
      reasons.push(`SignalContract failed hard gate: ${failedHard.join("; ")}`);
    }
  }

  const normVenue = typeof input.venue === "string" ? input.venue.trim().toLowerCase() : "";
  const expectedAuth = resolveExpectedAuthorizationForVenue(normVenue);
  const forExchange = input.forExchangeOrder !== false;

  if (!expectedAuth) {
    reasons.push(`unknown or missing execution venue (${String(input.venue || "missing")})`);
  } else if (forExchange && (sig.authorizationStatus === "AUTHORIZED_PAPER" || normVenue === "paper")) {
    reasons.push("AUTHORIZED_PAPER signals cannot submit private exchange orders");
  } else if (sig.authorizationStatus !== expectedAuth) {
    reasons.push(
      `venue "${normVenue}" requires ${expectedAuth} signal (got ${String(sig.authorizationStatus || "missing")})`
    );
  }

  if (sig.symbol !== input.symbol) {
    reasons.push(`SignalContract symbol mismatch (${String(sig.symbol)} vs ${input.symbol})`);
  }
  if (sig.marketType !== input.marketType) {
    reasons.push(`SignalContract marketType mismatch (${String(sig.marketType)} vs ${input.marketType})`);
  }

  const expectedDir = input.action === "long" ? "BUY" : input.action === "short" ? "SELL" : "FLAT";
  if (input.action !== "long" && input.action !== "short") {
    reasons.push(`action "${input.action}" is not an executable entry direction`);
  } else if (sig.direction !== expectedDir || sig.proposedSide !== input.action) {
    reasons.push(
      `SignalContract direction mismatch (${String(sig.direction)}/${String(sig.proposedSide)} vs ${input.action})`
    );
  }

  const allowedLifecycles = input.allowExecutionPending
    ? new Set<string>(["APPROVED", "EXECUTION_PENDING"])
    : new Set<string>(["APPROVED"]);

  const memLifecycle = String(sig.lifecycleState || "");
  if (!allowedLifecycles.has(memLifecycle)) {
    if (memLifecycle === "EXPIRED") targetLifecycle = "EXPIRED";
    else if (memLifecycle === "INVALIDATED") targetLifecycle = "INVALIDATED";
    else if (memLifecycle === "CANCELLED") targetLifecycle = "CANCELLED";
    reasons.push(
      `signal lifecycleState is ${memLifecycle || "missing"} (requires ${
        input.allowExecutionPending ? "APPROVED or EXECUTION_PENDING" : "APPROVED"
      })`
    );
  }

  const persisted = input.persistedSignal;
  if (input.requirePersistedRecord && !persisted) {
    reasons.push(`persisted SignalContract ${String(sig.signalId || "")} missing from database`);
  } else if (persisted) {
    const dbLifecycle = String(persisted.lifecycle_state || "");
    if (!allowedLifecycles.has(dbLifecycle)) {
      if (dbLifecycle === "EXPIRED") targetLifecycle = "EXPIRED";
      else if (dbLifecycle === "INVALIDATED") targetLifecycle = "INVALIDATED";
      else if (dbLifecycle === "CANCELLED") targetLifecycle = "CANCELLED";
      reasons.push(`persisted signal ${String(sig.signalId)} lifecycle is ${dbLifecycle} (cannot execute)`);
    }
    if (persisted.authorization_status && persisted.authorization_status !== sig.authorizationStatus) {
      reasons.push(
        `persisted signal authorization mismatch (${persisted.authorization_status} vs ${String(sig.authorizationStatus)})`
      );
    }
    if (persisted.snapshot_id && persisted.snapshot_id !== sig.snapshotId) {
      reasons.push(`persisted signal snapshotId mismatch (${persisted.snapshot_id} vs ${String(sig.snapshotId)})`);
    }
    if (persisted.symbol && persisted.symbol !== sig.symbol) {
      reasons.push(`persisted signal symbol mismatch (${persisted.symbol} vs ${String(sig.symbol)})`);
    }
    if (persisted.market_type && persisted.market_type !== sig.marketType) {
      reasons.push(`persisted signal marketType mismatch (${persisted.market_type} vs ${String(sig.marketType)})`);
    }
    if (persisted.proposed_side && persisted.proposed_side !== sig.proposedSide) {
      reasons.push(`persisted signal side mismatch (${persisted.proposed_side} vs ${String(sig.proposedSide)})`);
    }
  }

  return {
    authorized: reasons.length === 0,
    targetLifecycle,
    reasons,
  };
}

// ---------------------------------------------------------------------------
// Multiclass Calibration (UP / DOWN / NEUTRAL) with Chronological Isolation
// ---------------------------------------------------------------------------

export interface MulticlassCalibrationSample {
  ts: number; // forecast timestamp (ms or sec)
  endTs: number; // outcome resolution timestamp (must be <= cutoffTs)
  probabilityUp: number;
  probabilityDown: number;
  probabilityNeutral: number;
  actualClass: "UP" | "DOWN" | "NEUTRAL";
  provider?: string;
  model?: string;
  symbol?: string;
  marketType?: string;
  strategyId?: string;
  marketRegime?: string;
  horizonMin?: number;
}

export interface ReliabilityBin {
  binLow: number;
  binHigh: number;
  count: number;
  meanPredictedProb: number;
  observedFrequency: number;
  gap: number;
}

export interface MulticlassCalibrationReport {
  sampleSize: number;
  status: "SUFFICIENT" | "INSUFFICIENT_EVIDENCE" | "EXPIRED";
  brierScore: number | null;
  logLoss: number | null;
  ece: number | null;
  directionalAccuracy: number | null;
  coverage: number | null;
  upPrecision: number | null;
  upRecall: number | null;
  downPrecision: number | null;
  downRecall: number | null;
  falsePositiveRate: number | null;
  falseNegativeRate: number | null;
  reliabilityBins: ReliabilityBin[];
  lastOutcomeTs: number | null;
  stale: boolean;
}

const normMs = (t: number) => (t > 1e12 ? t : t * 1000);
const r4 = (v: number) => Math.round(v * 10000) / 10000;

export function computeMulticlassCalibration(
  samples: MulticlassCalibrationSample[],
  opts: {
    minSampleSize?: number;
    cutoffTs?: number;
    maxAgeMs?: number;
    nowMs?: number;
    bins?: number;
  } = {}
): MulticlassCalibrationReport {
  const minSample = opts.minSampleSize ?? 20;
  const binCount = Math.max(3, Math.min(10, opts.bins ?? 5));
  const cutoffMs = opts.cutoffTs != null ? normMs(opts.cutoffTs) : null;
  const nowMs = opts.nowMs ?? Date.now();
  const maxAgeMs = opts.maxAgeMs ?? 30 * 24 * 3600_000; // 30 days default expiry

  // Strictly past-only: never fit/evaluate with outcomes resolved after cutoffTs
  const valid = samples
    .filter((s) => {
      if (
        !Number.isFinite(s.probabilityUp) ||
        !Number.isFinite(s.probabilityDown) ||
        !Number.isFinite(s.probabilityNeutral)
      ) {
        return false;
      }
      const tsMs = normMs(Number(s.ts));
      const endMs = normMs(Number(s.endTs));
      if (!Number.isFinite(tsMs) || !Number.isFinite(endMs)) return false;
      if (cutoffMs != null && endMs > cutoffMs) return false;
      return true;
    })
    .sort((a, b) => normMs(Number(a.ts)) - normMs(Number(b.ts)));

  const n = valid.length;
  let lastOutcomeTs: number | null = null;
  for (const s of valid) {
    const endMs = normMs(s.endTs);
    if (lastOutcomeTs == null || endMs > lastOutcomeTs) lastOutcomeTs = endMs;
  }
  const stale = lastOutcomeTs != null ? nowMs - lastOutcomeTs > maxAgeMs : false;

  if (n === 0) {
    return {
      sampleSize: 0,
      status: "INSUFFICIENT_EVIDENCE",
      brierScore: null,
      logLoss: null,
      ece: null,
      directionalAccuracy: null,
      coverage: 0,
      upPrecision: null,
      upRecall: null,
      downPrecision: null,
      downRecall: null,
      falsePositiveRate: null,
      falseNegativeRate: null,
      reliabilityBins: [],
      lastOutcomeTs: null,
      stale: false,
    };
  }

  let brierSum = 0;
  let logLossSum = 0;
  let dirCorrect = 0;
  let nonNeutralPreds = 0;

  let upTp = 0, upFp = 0, upFn = 0, upTn = 0;
  let dnTp = 0, dnFp = 0, dnFn = 0;

  const topConfs: Array<{ conf: number; hit: 0 | 1 }> = [];

  for (const s of valid) {
    const rawSum = Math.max(1e-9, s.probabilityUp + s.probabilityDown + s.probabilityNeutral);
    const pU = Math.max(0, s.probabilityUp / rawSum);
    const pD = Math.max(0, s.probabilityDown / rawSum);
    const pN = Math.max(0, s.probabilityNeutral / rawSum);
    const yU = s.actualClass === "UP" ? 1 : 0;
    const yD = s.actualClass === "DOWN" ? 1 : 0;
    const yN = s.actualClass === "NEUTRAL" ? 1 : 0;

    // Multiclass Brier score (sum of squared errors across 3 classes)
    brierSum += (pU - yU) ** 2 + (pD - yD) ** 2 + (pN - yN) ** 2;
    const trueP = s.actualClass === "UP" ? pU : s.actualClass === "DOWN" ? pD : pN;
    logLossSum += -Math.log(Math.max(1e-6, Math.min(1 - 1e-6, trueP)));

    // Argmax predicted class (symmetric tie handling -> NEUTRAL)
    let pred: "UP" | "DOWN" | "NEUTRAL" = "NEUTRAL";
    if (Math.abs(pU - pD) < 1e-6 && Math.max(pU, pD) >= pN) pred = "NEUTRAL";
    else if (pU > pD && pU > pN) pred = "UP";
    else if (pD > pU && pD > pN) pred = "DOWN";

    if (pred !== "NEUTRAL") nonNeutralPreds++;
    const hit: 0 | 1 = pred === s.actualClass ? 1 : 0;
    if (hit) dirCorrect++;

    const conf = pred === "UP" ? pU : pred === "DOWN" ? pD : pN;
    topConfs.push({ conf, hit });

    if (pred === "UP" && s.actualClass === "UP") upTp++;
    else if (pred === "UP" && s.actualClass !== "UP") upFp++;
    else if (pred !== "UP" && s.actualClass === "UP") upFn++;
    else upTn++;

    if (pred === "DOWN" && s.actualClass === "DOWN") dnTp++;
    else if (pred === "DOWN" && s.actualClass !== "DOWN") dnFp++;
    else if (pred !== "DOWN" && s.actualClass === "DOWN") dnFn++;
  }

  const reliabilityBins: ReliabilityBin[] = [];
  let ece = 0;
  for (let b = 0; b < binCount; b++) {
    const lo = b / binCount;
    const hi = (b + 1) / binCount;
    const bucket = topConfs.filter((x) => {
      const c = Math.max(0, Math.min(0.9999, x.conf));
      return c >= lo && c < hi;
    });
    if (!bucket.length) continue;
    const meanP = bucket.reduce((a, x) => a + x.conf, 0) / bucket.length;
    const obs = bucket.reduce((a, x) => a + x.hit, 0) / bucket.length;
    const gap = Math.abs(meanP - obs);
    ece += (bucket.length / n) * gap;
    reliabilityBins.push({
      binLow: r4(lo),
      binHigh: r4(hi),
      count: bucket.length,
      meanPredictedProb: r4(meanP),
      observedFrequency: r4(obs),
      gap: r4(gap),
    });
  }

  const safeDiv = (num: number, den: number) => (den > 0 ? r4(num / den) : null);

  return {
    sampleSize: n,
    status: n < minSample ? "INSUFFICIENT_EVIDENCE" : stale ? "EXPIRED" : "SUFFICIENT",
    brierScore: n >= minSample ? r4(brierSum / n) : null,
    logLoss: n >= minSample ? r4(logLossSum / n) : null,
    ece: n >= minSample ? r4(ece) : null,
    directionalAccuracy: n >= minSample ? r4(dirCorrect / n) : null,
    coverage: r4(nonNeutralPreds / n),
    upPrecision: safeDiv(upTp, upTp + upFp),
    upRecall: safeDiv(upTp, upTp + upFn),
    downPrecision: safeDiv(dnTp, dnTp + dnFp),
    downRecall: safeDiv(dnTp, dnTp + dnFn),
    falsePositiveRate: safeDiv(upFp, upFp + upTn),
    falseNegativeRate: safeDiv(upFn, upTp + upFn),
    reliabilityBins,
    lastOutcomeTs,
    stale,
  };
}

export interface ThreeClassForecastOutcomeEval {
  actualClass: "UP" | "DOWN" | "NEUTRAL" | null;
  predictedClass: "UP" | "DOWN" | "NEUTRAL";
  forecastCorrect: boolean | null;
  directionalCorrect: boolean | null;
  brierError: number | null;
  logLoss: number | null;
  realizedReturnPct: number | null;
}

/**
 * Evaluate realized forecast accuracy strictly separate from trade profitability/PnL.
 */
export function evaluateThreeClassForecastOutcome(params: {
  entryPrice: number;
  exitPrice: number | null;
  slBp?: number | null;
  probabilityUp?: number | null;
  probabilityDown?: number | null;
  probabilityNeutral?: number | null;
  proposedSide?: "long" | "short" | "flat";
  horizonLabelReturnPct?: number | null;
  horizonLabelDirectionUp?: number | boolean | null;
}): ThreeClassForecastOutcomeEval {
  const pU = typeof params.probabilityUp === "number" && Number.isFinite(params.probabilityUp) ? Math.max(0, params.probabilityUp) : 0.5;
  const pD = typeof params.probabilityDown === "number" && Number.isFinite(params.probabilityDown) ? Math.max(0, params.probabilityDown) : Math.max(0, 1 - pU);
  const pN = typeof params.probabilityNeutral === "number" && Number.isFinite(params.probabilityNeutral) ? Math.max(0, params.probabilityNeutral) : 0;
  const pSum = Math.max(1e-9, pU + pD + pN);
  const nU = pU / pSum;
  const nD = pD / pSum;
  const nN = pN / pSum;

  let predictedClass: "UP" | "DOWN" | "NEUTRAL" = "NEUTRAL";
  if (Math.abs(nU - nD) < 1e-6 && Math.max(nU, nD) >= nN) predictedClass = "NEUTRAL";
  else if (nU > nD && nU > nN) predictedClass = "UP";
  else if (nD > nU && nD > nN) predictedClass = "DOWN";

  let realizedRetPct: number | null =
    typeof params.horizonLabelReturnPct === "number" && Number.isFinite(params.horizonLabelReturnPct)
      ? params.horizonLabelReturnPct
      : null;
  if (realizedRetPct == null && params.entryPrice > 0 && params.exitPrice != null && Number.isFinite(params.exitPrice)) {
    realizedRetPct = ((params.exitPrice - params.entryPrice) / params.entryPrice) * 100;
  }

  let actualClass: "UP" | "DOWN" | "NEUTRAL" | null = null;
  const neutralBandPct =
    params.horizonLabelReturnPct != null
      ? Math.max(0.02, ((params.slBp || 40) / 100) * 0.15)
      : 0.005;
  if (realizedRetPct != null) {
    if (Math.abs(realizedRetPct) <= neutralBandPct && params.horizonLabelDirectionUp == null) {
      actualClass = "NEUTRAL";
    } else if (realizedRetPct > 0) {
      actualClass = "UP";
    } else if (realizedRetPct < 0) {
      actualClass = "DOWN";
    } else {
      actualClass = "NEUTRAL";
    }
  } else if (params.horizonLabelDirectionUp === 1 || params.horizonLabelDirectionUp === true) {
    actualClass = "UP";
  } else if (params.horizonLabelDirectionUp === 0 || params.horizonLabelDirectionUp === false) {
    actualClass = "DOWN";
  }

  if (!actualClass) {
    return {
      actualClass: null,
      predictedClass,
      forecastCorrect: null,
      directionalCorrect: null,
      brierError: null,
      logLoss: null,
      realizedReturnPct: null,
    };
  }

  const yU = actualClass === "UP" ? 1 : 0;
  const yD = actualClass === "DOWN" ? 1 : 0;
  const yN = actualClass === "NEUTRAL" ? 1 : 0;
  const brierError = r4((nU - yU) ** 2 + (nD - yD) ** 2 + (nN - yN) ** 2);
  const trueP = actualClass === "UP" ? nU : actualClass === "DOWN" ? nD : nN;
  const logLoss = r4(-Math.log(Math.max(1e-6, Math.min(1 - 1e-6, trueP))));

  const directionalCorrect =
    params.proposedSide === "long"
      ? actualClass === "UP"
      : params.proposedSide === "short"
        ? actualClass === "DOWN"
        : predictedClass === actualClass;

  return {
    actualClass,
    predictedClass,
    forecastCorrect: predictedClass === actualClass,
    directionalCorrect,
    brierError,
    logLoss,
    realizedReturnPct: realizedRetPct != null ? r4(realizedRetPct) : null,
  };
}

// ---------------------------------------------------------------------------
// Signal Quality Monitoring (Drift, Imbalance, Degradation Alerts)
// ---------------------------------------------------------------------------

export interface SignalQualityAlert {
  code: string;
  severity: "INFO" | "WARNING" | "CRITICAL";
  message: string;
  value: number | null;
  threshold: number | null;
  action: "MONITOR" | "RESTRICT_ENTRIES" | "SUSPEND_STRATEGY" | "SUSPEND_PROVIDER" | "REFRESH_CALIBRATION";
}

export interface SignalQualitySummary {
  status: "HEALTHY" | "WARNING" | "DEGRADED" | "INSUFFICIENT_EVIDENCE";
  sampleSize: number;
  approvalRate: number | null;
  rejectionRate: number | null;
  longCount: number;
  shortCount: number;
  flatCount: number;
  directionalImbalanceRatio: number | null;
  topRejectionReasons: Array<{ reason: string; count: number }>;
  staleRate: number | null;
  avgLatencyMs: number | null;
  alerts: SignalQualityAlert[];
  preserveProtectiveExits: true;
  evaluatedAt: number;
}

export function evaluateSignalQualityMonitoring(params: {
  signals: Array<{
    direction: SignalDecisionAction;
    proposedSide: "long" | "short" | "flat";
    lifecycleState: SignalLifecycleState;
    rejectionReasons: string[];
    forecastValidationStatus: SignalValidationStatus;
  }>;
  brierScore?: number | null;
  ece?: number | null;
  maxBrier?: number;
  maxEce?: number;
  maxDirectionalImbalance?: number;
  avgSlippageBp?: number | null;
  maxSlippageBp?: number;
  nowMs?: number;
}): SignalQualitySummary {
  const evaluatedAt = params.nowMs ?? Date.now();
  const list = params.signals || [];
  const n = list.length;
  const alerts: SignalQualityAlert[] = [];

  if (n === 0) {
    return {
      status: "INSUFFICIENT_EVIDENCE",
      sampleSize: 0,
      approvalRate: null,
      rejectionRate: null,
      longCount: 0,
      shortCount: 0,
      flatCount: 0,
      directionalImbalanceRatio: null,
      topRejectionReasons: [],
      staleRate: null,
      avgLatencyMs: null,
      alerts: [],
      preserveProtectiveExits: true,
      evaluatedAt,
    };
  }

  let longCount = 0;
  let shortCount = 0;
  let flatCount = 0;
  let approvedCount = 0;
  let rejectedCount = 0;
  let staleCount = 0;
  let dataFailCount = 0;
  const reasonCounts = new Map<string, number>();

  for (const s of list) {
    if (s.proposedSide === "long") longCount++;
    else if (s.proposedSide === "short") shortCount++;
    else flatCount++;
    if (s.lifecycleState === "APPROVED" || s.lifecycleState === "EXECUTION_PENDING" || s.lifecycleState === "EXECUTED") {
      approvedCount++;
    } else if (s.lifecycleState === "REJECTED" || s.lifecycleState === "INVALIDATED" || s.lifecycleState === "EXPIRED") {
      rejectedCount++;
    }
    if (s.lifecycleState === "EXPIRED") staleCount++;
    for (const r of s.rejectionReasons || []) {
      const key = String(r).slice(0, 120);
      reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
      if (/stale|data integrity|snapshot/i.test(key)) dataFailCount++;
    }
  }

  const dirTotal = longCount + shortCount;
  const imbalance = dirTotal >= 10 ? r4(Math.abs(longCount - shortCount) / dirTotal) : null;
  const maxImb = params.maxDirectionalImbalance ?? 0.65;
  if (imbalance != null && imbalance > maxImb) {
    alerts.push({
      code: "DIRECTIONAL_IMBALANCE",
      severity: "WARNING",
      message: `Directional proposal imbalance ${(imbalance * 100).toFixed(1)}% (L=${longCount}, S=${shortCount}) exceeds ${Math.round(maxImb * 100)}%`,
      value: imbalance,
      threshold: maxImb,
      action: "MONITOR",
    });
  }

  const maxBrier = params.maxBrier ?? 0.55;
  if (params.brierScore != null && params.brierScore > maxBrier) {
    alerts.push({
      code: "CALIBRATION_DRIFT_BRIER",
      severity: "CRITICAL",
      message: `Multiclass Brier score ${params.brierScore.toFixed(4)} exceeds threshold ${maxBrier}`,
      value: params.brierScore,
      threshold: maxBrier,
      action: "REFRESH_CALIBRATION",
    });
  }

  const maxEce = params.maxEce ?? 0.12;
  if (params.ece != null && params.ece > maxEce) {
    alerts.push({
      code: "CALIBRATION_DRIFT_ECE",
      severity: "WARNING",
      message: `Expected calibration error ${params.ece.toFixed(4)} exceeds threshold ${maxEce}`,
      value: params.ece,
      threshold: maxEce,
      action: "REFRESH_CALIBRATION",
    });
  }

  const maxSlip = params.maxSlippageBp ?? 12;
  if (params.avgSlippageBp != null && params.avgSlippageBp > maxSlip) {
    alerts.push({
      code: "SLIPPAGE_DETERIORATION",
      severity: "WARNING",
      message: `Realized average slippage ${params.avgSlippageBp.toFixed(2)}bp exceeds threshold ${maxSlip}bp`,
      value: params.avgSlippageBp,
      threshold: maxSlip,
      action: "RESTRICT_ENTRIES",
    });
  }

  if (n >= 10 && dataFailCount / n > 0.25) {
    alerts.push({
      code: "DATA_QUALITY_DEGRADATION",
      severity: "CRITICAL",
      message: `High data/staleness rejection share (${Math.round((dataFailCount / n) * 100)}%)`,
      value: r4(dataFailCount / n),
      threshold: 0.25,
      action: "RESTRICT_ENTRIES",
    });
  }

  const topRejectionReasons = Array.from(reasonCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([reason, count]) => ({ reason, count }));

  const hasCritical = alerts.some((a) => a.severity === "CRITICAL");
  const hasWarn = alerts.some((a) => a.severity === "WARNING");

  return {
    status: hasCritical ? "DEGRADED" : hasWarn ? "WARNING" : "HEALTHY",
    sampleSize: n,
    approvalRate: r4(approvedCount / n),
    rejectionRate: r4(rejectedCount / n),
    longCount,
    shortCount,
    flatCount,
    directionalImbalanceRatio: imbalance,
    topRejectionReasons,
    staleRate: r4(staleCount / n),
    avgLatencyMs: null,
    alerts,
    preserveProtectiveExits: true,
    evaluatedAt,
  };
}
