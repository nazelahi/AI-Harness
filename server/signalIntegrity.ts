import { RETURN_BIN_IDS } from "./quant.ts";
import type { ParsedAnswer } from "./modelClient.ts";

export type IntegrityState = "VALID" | "CAUTION" | "RESTRICTED" | "INVALID";

export const CORE_FORECAST_DIMENSIONS = ["long_bracket", "short_bracket", "direction"] as const;
export const ALL_SEVEN_DIMENSIONS = [
  "long_bracket",
  "short_bracket",
  "return_distribution",
  "direction",
  "big_move",
  "mean_reversion",
  "setup_quality",
] as const;

export interface ForecastValidationConfig {
  probSumTolerance?: number;
  requireAllSevenDimensions?: boolean;
  cautionCoherenceThreshold?: number;
  restrictedCoherenceThreshold?: number;
  invalidCoherenceThreshold?: number;
  cautionEvMultiplier?: number;
  maxProviderDisagreement?: number;
}

export interface ForecastValidationResult {
  ok: boolean;
  missingCore: string[];
  missingOptional: string[];
  invalidValues: string[];
  sumErrors: string[];
  warnings: string[];
}

export interface ForecastCoherenceInput {
  lbUsed?: Record<string, number>;
  sbUsed?: Record<string, number>;
  evLongRaw: number | null;
  evShortRaw: number | null;
  pUpUsed: number;
  pBigRaw: number | null;
  returnDistribution?: Record<string, number>;
  mirrorAgree: boolean | null;
  providerDisagreement?: number | null;
  maxProviderDisagreement?: number;
}

export interface ForecastCoherenceResult {
  coherence: number;
  flags: string[];
  criticalFlags: string[];
  warnings: string[];
}

export interface IntegrityDecision {
  state: IntegrityState;
  coherence: number;
  flags: string[];
  criticalFlags: string[];
  warnings: string[];
  reasons: string[];
  evMarginMultiplier: number;
  allowLiveNormal: boolean;
  allowLiveExperimental: boolean;
  allowPaperExperimental: boolean;
  missingDimensions: string[];
}

export interface ExplorationAuthInput {
  explorationMode: boolean;
  explorationLiveAuthorized: boolean;
  isLiveVenue: boolean;
  integrityState: IntegrityState;
  bestEv: number | null;
  evLong: number | null;
  evShort: number | null;
  minLeanR: number;
  safetyReasons: string[];
  alphaReasonsCount: number;
  exploreRiskPct: number;
  normalRiskPct: number;
}

export interface ExplorationAuthResult {
  authorized: boolean;
  mode: "none" | "paper_experimental" | "live_experimental";
  riskPct: number;
  reason: string;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function checkProbMap(
  name: string,
  probs: Record<string, number> | undefined,
  requiredKeys: readonly string[],
  tol: number,
  invalidValues: string[],
  sumErrors: string[]
): void {
  if (!probs || typeof probs !== "object") return;
  let sum = 0;
  let allPresent = true;
  for (const k of requiredKeys) {
    const v = probs[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
      invalidValues.push(`${name}.${k}=${String(v)}`);
      allPresent = false;
    } else {
      sum += v;
    }
  }
  if (allPresent && Math.abs(sum - 1) > tol) {
    sumErrors.push(`${name}_sum=${sum.toFixed(4)} (expected 1.0 ± ${tol})`);
  }
}

export function validateSevenQuestionForecast(
  parsed: Record<string, ParsedAnswer> | null | undefined,
  cfg: ForecastValidationConfig = {}
): ForecastValidationResult {
  const tol = cfg.probSumTolerance ?? 0.03;
  const missingCore: string[] = [];
  const missingOptional: string[] = [];
  const invalidValues: string[] = [];
  const sumErrors: string[] = [];
  const warnings: string[] = [];

  if (!parsed || typeof parsed !== "object") {
    return {
      ok: false,
      missingCore: [...CORE_FORECAST_DIMENSIONS],
      missingOptional: ALL_SEVEN_DIMENSIONS.filter((d) => !(CORE_FORECAST_DIMENSIONS as readonly string[]).includes(d)),
      invalidValues: ["forecast_missing"],
      sumErrors: [],
      warnings: [],
    };
  }

  // Core bracket + direction checks
  if (!parsed.long_bracket?.probs) missingCore.push("long_bracket");
  else checkProbMap("long_bracket", parsed.long_bracket.probs, ["target_first", "stop_first", "neither"], tol, invalidValues, sumErrors);

  if (!parsed.short_bracket?.probs) missingCore.push("short_bracket");
  else checkProbMap("short_bracket", parsed.short_bracket.probs, ["target_first", "stop_first", "neither"], tol, invalidValues, sumErrors);

  const dirP = parsed.direction?.p;
  if (dirP == null) {
    missingCore.push("direction");
  } else if (typeof dirP !== "number" || !Number.isFinite(dirP) || dirP < 0 || dirP > 1) {
    invalidValues.push(`direction.p=${String(dirP)}`);
  }

  // Remaining 7-question dimensions
  if (!parsed.return_distribution?.probs) {
    missingOptional.push("return_distribution");
  } else {
    checkProbMap("return_distribution", parsed.return_distribution.probs, RETURN_BIN_IDS, tol, invalidValues, sumErrors);
  }

  if (parsed.big_move?.p == null) {
    missingOptional.push("big_move");
  } else if (
    typeof parsed.big_move.p !== "number" ||
    !Number.isFinite(parsed.big_move.p) ||
    parsed.big_move.p < 0 ||
    parsed.big_move.p > 1
  ) {
    invalidValues.push(`big_move.p=${String(parsed.big_move.p)}`);
  }

  if (parsed.mean_reversion?.p == null && parsed.mean_reversion?.score == null && !parsed.mean_reversion?.probs) {
    missingOptional.push("mean_reversion");
  } else if (parsed.mean_reversion?.p != null) {
    const mp = parsed.mean_reversion.p;
    if (typeof mp !== "number" || !Number.isFinite(mp) || mp < 0 || mp > 1) {
      invalidValues.push(`mean_reversion.p=${String(mp)}`);
    }
  } else if (parsed.mean_reversion?.score != null) {
    const ms = parsed.mean_reversion.score;
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0 || ms > 4) {
      invalidValues.push(`mean_reversion.score=${String(ms)}`);
    }
  }

  if (parsed.setup_quality?.score == null) {
    missingOptional.push("setup_quality");
  } else if (
    typeof parsed.setup_quality.score !== "number" ||
    !Number.isFinite(parsed.setup_quality.score) ||
    parsed.setup_quality.score < 0 ||
    parsed.setup_quality.score > 4
  ) {
    invalidValues.push(`setup_quality.score=${String(parsed.setup_quality.score)}`);
  }

  if (missingOptional.length > 0) {
    warnings.push(`missing optional dimensions: ${missingOptional.join(", ")}`);
  }

  const ok =
    missingCore.length === 0 &&
    (!cfg.requireAllSevenDimensions || missingOptional.length === 0) &&
    invalidValues.length === 0 &&
    sumErrors.length === 0;
  return { ok, missingCore, missingOptional, invalidValues, sumErrors, warnings };
}

export function evaluateForecastCoherence(input: ForecastCoherenceInput): ForecastCoherenceResult {
  const { lbUsed, sbUsed, evLongRaw, evShortRaw, pUpUsed, pBigRaw, returnDistribution, mirrorAgree } = input;
  const maxDisagree = input.maxProviderDisagreement ?? 0.25;
  const flags: string[] = [];
  const criticalFlags: string[] = [];
  const warnings: string[] = [];
  let coherence = 1.0;

  if (lbUsed && sbUsed && lbUsed.target_first > 0.5 && sbUsed.target_first > 0.5) {
    coherence -= 0.25;
    flags.push("mutual_target_first");
    warnings.push("both LONG and SHORT report >50% target-first probability");
    if (lbUsed.target_first > 0.6 && sbUsed.target_first > 0.6) {
      criticalFlags.push("contradictory_long_short");
      flags.push("contradictory_long_short");
    }
    if (lbUsed.target_first + sbUsed.target_first > 1.25) {
      criticalFlags.push("impossible_probability_combo");
      flags.push("impossible_probability_combo");
    }
  }

  if (evLongRaw != null && evShortRaw != null && evLongRaw > 0 && evShortRaw > 0) {
    coherence -= 0.15;
    flags.push("dual_positive_raw_ev");
    warnings.push("both LONG and SHORT raw EV are positive");
  }

  if (lbUsed && sbUsed && pBigRaw != null && pBigRaw + 0.12 < Math.max(lbUsed.stop_first, sbUsed.stop_first)) {
    coherence -= 0.2;
    flags.push("big_move_below_stop_prob");
    warnings.push("P(big_move) is materially lower than bracket stop-first probability");
  }

  if (lbUsed && sbUsed) {
    const netLongBias = lbUsed.target_first - lbUsed.stop_first;
    const netShortBias = sbUsed.target_first - sbUsed.stop_first;
    if ((pUpUsed >= 0.6 && netShortBias > netLongBias + 0.12) || (pUpUsed <= 0.4 && netLongBias > netShortBias + 0.12)) {
      coherence -= 0.2;
      flags.push("direction_bracket_conflict");
      warnings.push("direction probability conflicts with bracket target-minus-stop bias");
    }
  }

  if (returnDistribution) {
    const downMass =
      (returnDistribution["huge_down"] ?? 0) +
      (returnDistribution["big_down"] ?? 0) +
      (returnDistribution["small_down"] ?? 0);
    const upMass =
      (returnDistribution["small_up"] ?? 0) +
      (returnDistribution["big_up"] ?? 0) +
      (returnDistribution["huge_up"] ?? 0);
    if ((pUpUsed >= 0.7 && downMass > upMass + 0.35) || (pUpUsed <= 0.3 && upMass > downMass + 0.35)) {
      coherence -= 0.2;
      flags.push("return_distribution_conflict");
      warnings.push("return distribution mass strongly opposes direction probability");
    }
  }

  if (mirrorAgree === false) {
    coherence -= 0.15;
    flags.push("mirror_disagreement");
    warnings.push("mirrored state forecast disagrees with original direction");
  }

  if (input.providerDisagreement != null && Number.isFinite(input.providerDisagreement) && input.providerDisagreement > maxDisagree) {
    coherence -= 0.25;
    flags.push("excessive_provider_disagreement");
    criticalFlags.push("excessive_provider_disagreement");
    warnings.push(`provider disagreement ${input.providerDisagreement.toFixed(3)} > ${maxDisagree}`);
  }

  return {
    coherence: Math.max(0, round2(coherence)),
    flags,
    criticalFlags,
    warnings,
  };
}

export function classifyIntegrityState(
  validation: ForecastValidationResult,
  coherence: ForecastCoherenceResult,
  cfg: ForecastValidationConfig = {}
): IntegrityDecision {
  const invalidThresh = cfg.invalidCoherenceThreshold ?? 0.45;
  const restrictedThresh = cfg.restrictedCoherenceThreshold ?? 0.65;
  const cautionThresh = cfg.cautionCoherenceThreshold ?? 0.85;
  const cautionEvMult = Math.max(1, cfg.cautionEvMultiplier ?? 1.25);

  const reasons: string[] = [];
  const warnings = [...validation.warnings, ...coherence.warnings];
  const missingDimensions = [...validation.missingCore, ...validation.missingOptional];

  // INVALID: hard rejection — never authorize any entry (live or experimental)
  if (!validation.ok) {
    if (validation.missingCore.length) reasons.push(`missing core forecast dimensions: ${validation.missingCore.join(", ")}`);
    if (cfg.requireAllSevenDimensions && validation.missingOptional.length) {
      reasons.push(`incomplete 7-question forecast (${validation.missingOptional.join(", ")})`);
    }
    if (validation.invalidValues.length) reasons.push(`invalid probability values: ${validation.invalidValues.join(", ")}`);
    if (validation.sumErrors.length) reasons.push(`probability sum errors: ${validation.sumErrors.join(", ")}`);
    return {
      state: "INVALID",
      coherence: coherence.coherence,
      flags: coherence.flags,
      criticalFlags: coherence.criticalFlags,
      warnings,
      reasons,
      evMarginMultiplier: Infinity,
      allowLiveNormal: false,
      allowLiveExperimental: false,
      allowPaperExperimental: false,
      missingDimensions,
    };
  }

  const hasImpossible =
    coherence.criticalFlags.includes("impossible_probability_combo") ||
    coherence.criticalFlags.includes("contradictory_long_short");

  if (hasImpossible || coherence.coherence < invalidThresh) {
    if (hasImpossible) reasons.push(`impossible/contradictory forecast (${coherence.criticalFlags.join(", ")})`);
    if (coherence.coherence < invalidThresh) reasons.push(`coherence ${coherence.coherence} < invalid threshold ${invalidThresh}`);
    return {
      state: "INVALID",
      coherence: coherence.coherence,
      flags: coherence.flags,
      criticalFlags: coherence.criticalFlags,
      warnings,
      reasons,
      evMarginMultiplier: Infinity,
      allowLiveNormal: false,
      allowLiveExperimental: false,
      allowPaperExperimental: false,
      missingDimensions,
    };
  }

  // RESTRICTED: no normal live entry; paper experiments only
  const missingRequiredAll7 = Boolean(cfg.requireAllSevenDimensions) && validation.missingOptional.length > 0;
  const hasRestrictedFlag =
    coherence.flags.includes("mutual_target_first") ||
    coherence.criticalFlags.includes("excessive_provider_disagreement");

  if (hasRestrictedFlag || missingRequiredAll7 || coherence.coherence < restrictedThresh) {
    if (hasRestrictedFlag) reasons.push(`restricted coherence flag (${coherence.flags.join(", ")})`);
    if (missingRequiredAll7) reasons.push(`incomplete 7-question forecast (${validation.missingOptional.join(", ")})`);
    if (coherence.coherence < restrictedThresh) reasons.push(`coherence ${coherence.coherence} < restricted threshold ${restrictedThresh}`);
    return {
      state: "RESTRICTED",
      coherence: coherence.coherence,
      flags: coherence.flags,
      criticalFlags: coherence.criticalFlags,
      warnings,
      reasons,
      evMarginMultiplier: cautionEvMult * 1.5,
      allowLiveNormal: false,
      allowLiveExperimental: false,
      allowPaperExperimental: true,
      missingDimensions,
    };
  }

  // CAUTION: stricter qualification & stronger EV margin
  if (coherence.flags.length > 0 || coherence.coherence < cautionThresh || validation.missingOptional.length > 0) {
    if (coherence.flags.length > 0) reasons.push(`coherence caution (${coherence.flags.join(", ")})`);
    else if (coherence.coherence < cautionThresh) reasons.push(`coherence ${coherence.coherence} < ${cautionThresh}`);
    if (validation.missingOptional.length > 0) reasons.push(`optional dimensions missing: ${validation.missingOptional.join(", ")}`);
    return {
      state: "CAUTION",
      coherence: coherence.coherence,
      flags: coherence.flags,
      criticalFlags: coherence.criticalFlags,
      warnings,
      reasons,
      evMarginMultiplier: cautionEvMult,
      allowLiveNormal: true,
      allowLiveExperimental: true,
      allowPaperExperimental: true,
      missingDimensions,
    };
  }

  return {
    state: "VALID",
    coherence: coherence.coherence,
    flags: [],
    criticalFlags: [],
    warnings: [],
    reasons: [],
    evMarginMultiplier: 1.0,
    allowLiveNormal: true,
    allowLiveExperimental: true,
    allowPaperExperimental: true,
    missingDimensions: [],
  };
}

/**
 * Phase 2.5: Safe exploration authorization.
 * - Defaults to paper trading unless explorationLiveAuthorized is explicitly true.
 * - Negative or zero net EV can NEVER authorize live exploration.
 * - INVALID / RESTRICTED forecasts can NEVER authorize live exploration.
 * - Always uses separate experimental risk budget (exploreRiskPct).
 */
export function authorizeExploration(input: ExplorationAuthInput): ExplorationAuthResult {
  if (!input.explorationMode) {
    return { authorized: false, mode: "none", riskPct: input.normalRiskPct, reason: "exploration disabled" };
  }
  if (input.safetyReasons.length > 0) {
    return {
      authorized: false,
      mode: "none",
      riskPct: 0,
      reason: `exploration blocked by safety gates: ${input.safetyReasons.join("; ")}`,
    };
  }
  if (input.integrityState === "INVALID") {
    return {
      authorized: false,
      mode: "none",
      riskPct: 0,
      reason: "exploration cannot override INVALID forecast integrity state",
    };
  }
  if (
    input.evLong == null ||
    input.evShort == null ||
    !Number.isFinite(input.evLong) ||
    !Number.isFinite(input.evShort) ||
    !Number.isFinite(input.minLeanR) ||
    Math.abs(input.evLong - input.evShort) < input.minLeanR
  ) {
    return {
      authorized: false,
      mode: "none",
      riskPct: 0,
      reason: `exploration lean below min ${input.minLeanR}R`,
    };
  }

  const lean = Math.abs(input.evLong - input.evShort);
  if (!Number.isFinite(input.exploreRiskPct) || !Number.isFinite(input.normalRiskPct) || input.normalRiskPct <= 0 || input.exploreRiskPct <= 0) {
    return {
      authorized: false,
      mode: "none",
      riskPct: 0,
      reason: "invalid exploration or normal risk percentage",
    };
  }
  const expRisk = Math.min(input.normalRiskPct, Math.max(0.01, Math.min(input.exploreRiskPct, input.normalRiskPct)));

  // On live venues, enforce strict positive EV, explicit live experimental opt-in, and non-RESTRICTED integrity
  if (input.isLiveVenue) {
    if (!input.explorationLiveAuthorized) {
      return {
        authorized: false,
        mode: "none",
        riskPct: 0,
        reason: "exploration defaults to paper; live experimental authorization is not enabled",
      };
    }
    if (input.integrityState === "RESTRICTED") {
      return {
        authorized: false,
        mode: "none",
        riskPct: 0,
        reason: "live exploration blocked on RESTRICTED forecast integrity state",
      };
    }
    if (input.bestEv == null || !Number.isFinite(input.bestEv) || input.bestEv <= 0) {
      return {
        authorized: false,
        mode: "none",
        riskPct: 0,
        reason: `negative/zero net EV (${input.bestEv != null && Number.isFinite(input.bestEv) ? input.bestEv.toFixed(3) : String(input.bestEv ?? "null")}R) cannot authorize live exploration`,
      };
    }
    return {
      authorized: true,
      mode: "live_experimental",
      riskPct: expRisk,
      reason: `live experimental lean ${lean.toFixed(2)}R (net EV +${input.bestEv.toFixed(2)}R, budget ${expRisk}%, bypassed ${input.alphaReasonsCount} alpha filters)`,
    };
  }

  // Non-live / paper venue: still block INVALID, allow labeled paper experiment
  return {
    authorized: true,
    mode: "paper_experimental",
    riskPct: expRisk,
    reason: `paper experimental lean ${lean.toFixed(2)}R (state=${input.integrityState}, budget ${expRisk}%, bypassed ${input.alphaReasonsCount} alpha filters)`,
  };
}
