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

export interface ProviderForecastInput {
  provider: string;
  model?: string;
  status: "ok" | "timeout" | "error" | "unavailable" | "invalid";
  latencyMs: number;
  parsed: Record<string, ParsedAnswer> | null;
  error?: string | null;
}

export interface ValidatedProviderForecast extends ProviderForecastInput {
  validation: ForecastValidationResult | null;
  coherence: ForecastCoherenceResult | null;
  evLong: number | null;
  evShort: number | null;
  direction: "long" | "short" | "flat";
  pUp: number | null;
  usable: boolean;
}

export interface ProviderOutcomeObservation {
  provider: string;
  predictedPUp: number;
  actualUp: 0 | 1;
  predictedSide: "long" | "short" | "flat";
  sideWon?: 0 | 1;
  responded: boolean;
}

export interface ProviderReliabilityStats {
  provider: string;
  sampleSize: number;
  totalAttempts: number;
  coverage: number;
  directionAccuracy: number | null;
  brierScore: number | null;
  calibrationError: number | null;
  longSampleSize: number;
  shortSampleSize: number;
  longWinRate: number | null;
  shortWinRate: number | null;
  status: "sufficient" | "insufficient_evidence";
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
}

export interface ConsensusResult {
  mode: "dual_consensus" | "single_provider_fallback" | "no_valid_forecast";
  providersEvaluated: ValidatedProviderForecast[];
  usableProviders: string[];
  unavailableOrFailed: Array<{ provider: string; status: string; error: string | null }>;
  directionAgreement: boolean | null;
  consensusDirection: "long" | "short" | "flat";
  probabilityDisagreement: number | null;
  evDisagreementR: number | null;
  coherenceComparison: Record<string, number | null>;
  blendedParsed: Record<string, ParsedAnswer> | null;
  weightsUsed: Record<string, number>;
  fallbackPolicyApplied: SingleProviderFallbackPolicy;
  authorized: boolean;
  allowPaperOnly: boolean;
  integrityImpact: "none" | "caution" | "restricted" | "invalid";
  reasons: string[];
}

function r4(v: number): number {
  return Math.round(v * 10000) / 10000;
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

/**
 * Compute per-provider empirical reliability from historical labelled observations.
 * Explicitly reports `insufficient_evidence` until sampleSize >= minSampleSize.
 */
export function computeProviderReliability(
  observations: ProviderOutcomeObservation[],
  minSampleSize = 20
): Record<string, ProviderReliabilityStats> {
  const byProv = new Map<string, ProviderOutcomeObservation[]>();
  for (const o of observations) {
    const list = byProv.get(o.provider) || [];
    list.push(o);
    byProv.set(o.provider, list);
  }

  const out: Record<string, ProviderReliabilityStats> = {};
  for (const [provider, rows] of byProv.entries()) {
    const totalAttempts = rows.length;
    const respondedRows = rows.filter((r) => r.responded && Number.isFinite(r.predictedPUp));
    const sampleSize = respondedRows.length;
    const coverage = totalAttempts > 0 ? r4(sampleSize / totalAttempts) : 0;

    if (sampleSize < minSampleSize) {
      out[provider] = {
        provider,
        sampleSize,
        totalAttempts,
        coverage,
        directionAccuracy: null,
        brierScore: null,
        calibrationError: null,
        longSampleSize: respondedRows.filter((r) => r.predictedSide === "long" && r.sideWon != null).length,
        shortSampleSize: respondedRows.filter((r) => r.predictedSide === "short" && r.sideWon != null).length,
        longWinRate: null,
        shortWinRate: null,
        status: "insufficient_evidence",
        weight: 1.0,
      };
      continue;
    }

    const preds = respondedRows.map((r) => r.predictedPUp);
    const actuals = respondedRows.map((r) => r.actualUp);
    const brier = preds.reduce((acc, p, i) => acc + Math.pow(p - actuals[i], 2), 0) / sampleSize;
    const dirHits = respondedRows.filter((r) => (r.predictedPUp >= 0.5 ? 1 : 0) === r.actualUp).length;
    const longRows = respondedRows.filter((r) => r.predictedSide === "long" && r.sideWon != null);
    const shortRows = respondedRows.filter((r) => r.predictedSide === "short" && r.sideWon != null);

    // Inverse-Brier reliability weight (bounded safely inside [0.25, 2.0])
    const weight = Math.max(0.25, Math.min(2.0, r4(0.25 / Math.max(0.05, brier))));

    out[provider] = {
      provider,
      sampleSize,
      totalAttempts,
      coverage,
      directionAccuracy: r4(dirHits / sampleSize),
      brierScore: r4(brier),
      calibrationError: computeEce(preds, actuals),
      longSampleSize: longRows.length,
      shortSampleSize: shortRows.length,
      longWinRate: longRows.length ? r4(longRows.reduce((a, r) => a + (r.sideWon || 0), 0) / longRows.length) : null,
      shortWinRate: shortRows.length ? r4(shortRows.reduce((a, r) => a + (r.sideWon || 0), 0) / shortRows.length) : null,
      status: "sufficient",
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

/**
 * Evaluate independent forecasts from multiple AI providers into a single auditable
 * consensus decision with explicit fallback policy enforcement.
 */
export function evaluateConsensus(
  rawForecasts: ProviderForecastInput[],
  reliability: Record<string, ProviderReliabilityStats>,
  policy: ConsensusPolicy
): ConsensusResult {
  const evaluated: ValidatedProviderForecast[] = rawForecasts.map((rf) => {
    if (rf.status !== "ok" || !rf.parsed) {
      return {
        ...rf,
        validation: null,
        coherence: null,
        evLong: null,
        evShort: null,
        direction: "flat",
        pUp: null,
        usable: false,
      };
    }
    const validation = validateSevenQuestionForecast(rf.parsed);
    const lb = rf.parsed.long_bracket?.probs;
    const sb = rf.parsed.short_bracket?.probs;
    const evLong = lb ? bracketEv(lb, policy.slBp, policy.tpBp, policy.costs) : null;
    const evShort = sb ? bracketEv(sb, policy.slBp, policy.tpBp, policy.costs) : null;
    const pUp = rf.parsed.direction?.p ?? null;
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
    const direction: "long" | "short" | "flat" =
      evLong != null && evShort != null
        ? evLong > evShort
          ? "long"
          : evShort > evLong
            ? "short"
            : "flat"
        : pUp != null
          ? pUp > 0.5
            ? "long"
            : pUp < 0.5
              ? "short"
              : "flat"
          : "flat";
    return {
      ...rf,
      validation,
      coherence,
      evLong: evLong != null ? r4(evLong) : null,
      evShort: evShort != null ? r4(evShort) : null,
      direction,
      pUp,
      usable: validation.ok && coherence.criticalFlags.length === 0,
    };
  });

  const usable = evaluated.filter((e) => e.usable);
  const unavailableOrFailed = evaluated
    .filter((e) => !e.usable)
    .map((e) => ({
      provider: e.provider,
      status: e.status === "ok" ? "invalid_forecast" : e.status,
      error:
        e.error ||
        (e.validation && !e.validation.ok
          ? [...e.validation.missingCore, ...e.validation.invalidValues, ...e.validation.sumErrors].join("; ")
          : e.coherence?.criticalFlags.join("; ") || null),
    }));

  const coherenceComparison: Record<string, number | null> = {};
  for (const e of evaluated) {
    coherenceComparison[e.provider] = e.coherence ? e.coherence.coherence : null;
  }

  // Case 0: no valid forecast at all
  if (usable.length === 0) {
    return {
      mode: "no_valid_forecast",
      providersEvaluated: evaluated,
      usableProviders: [],
      unavailableOrFailed,
      directionAgreement: null,
      consensusDirection: "flat",
      probabilityDisagreement: null,
      evDisagreementR: null,
      coherenceComparison,
      blendedParsed: null,
      weightsUsed: {},
      fallbackPolicyApplied: policy.fallbackPolicy,
      authorized: false,
      allowPaperOnly: false,
      integrityImpact: "invalid",
      reasons: ["no valid provider forecast available"],
    };
  }

  // Compute weights: empirical only when ALL usable providers have sufficient evidence; otherwise equal weight
  const allSufficient = usable.every((u) => {
    const st = reliability[u.provider];
    return st && st.status === "sufficient" && st.sampleSize >= policy.minSampleForWeighting;
  });
  const weightsUsed: Record<string, number> = {};
  for (const u of usable) {
    weightsUsed[u.provider] = allSufficient ? reliability[u.provider].weight : 1.0;
  }

  // Case 1: single valid provider fallback
  if (usable.length === 1) {
    const only = usable[0];
    const reasons: string[] = [
      `single-provider fallback (${only.provider}); other providers: ${unavailableOrFailed.map((x) => `${x.provider}=${x.status}`).join(", ") || "none"}`,
    ];
    let authorized = false;
    let allowPaperOnly = false;
    let integrityImpact: "none" | "caution" | "restricted" | "invalid" = "caution";

    if (policy.fallbackPolicy === "require_dual_consensus") {
      authorized = false;
      allowPaperOnly = false;
      integrityImpact = "restricted";
      reasons.push("fallback blocked by require_dual_consensus policy");
    } else if (policy.fallbackPolicy === "paper_only_single_provider") {
      authorized = !policy.isLiveVenue;
      allowPaperOnly = true;
      integrityImpact = policy.isLiveVenue ? "restricted" : "caution";
      reasons.push(policy.isLiveVenue ? "live entry blocked: single provider is paper-only" : "paper experiment allowed with single provider");
    } else {
      authorized = true;
      allowPaperOnly = false;
      integrityImpact = "caution";
    }

    return {
      mode: "single_provider_fallback",
      providersEvaluated: evaluated,
      usableProviders: [only.provider],
      unavailableOrFailed,
      directionAgreement: null,
      consensusDirection: only.direction,
      probabilityDisagreement: null,
      evDisagreementR: null,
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

  // Case 2: true multi-provider consensus (2+ independent validated forecasts)
  const directions = new Set(usable.map((u) => u.direction));
  const directionAgreement = directions.size === 1 && !directions.has("flat");

  const pUps = usable.map((u) => u.pUp).filter((v): v is number => v != null);
  const lbTfs = usable.map((u) => u.parsed?.long_bracket?.probs?.target_first).filter((v): v is number => v != null);
  const sbTfs = usable.map((u) => u.parsed?.short_bracket?.probs?.target_first).filter((v): v is number => v != null);
  const spread = (arr: number[]) => (arr.length >= 2 ? Math.max(...arr) - Math.min(...arr) : 0);
  const probabilityDisagreement = r4(Math.max(spread(pUps), spread(lbTfs), spread(sbTfs)));

  const evLongs = usable.map((u) => u.evLong).filter((v): v is number => v != null);
  const evShorts = usable.map((u) => u.evShort).filter((v): v is number => v != null);
  const evDisagreementR = r4(Math.max(spread(evLongs), spread(evShorts)));

  const blendedParsed = blendParsedForecasts(usable, weightsUsed);
  const blendEvL = blendedParsed.long_bracket?.probs
    ? bracketEv(blendedParsed.long_bracket.probs, policy.slBp, policy.tpBp, policy.costs)
    : null;
  const blendEvS = blendedParsed.short_bracket?.probs
    ? bracketEv(blendedParsed.short_bracket.probs, policy.slBp, policy.tpBp, policy.costs)
    : null;
  const consensusDirection: "long" | "short" | "flat" =
    blendEvL != null && blendEvS != null
      ? blendEvL > blendEvS
        ? "long"
        : blendEvS > blendEvL
          ? "short"
          : "flat"
      : "flat";

  const reasons: string[] = [];
  let authorized = true;
  let allowPaperOnly = false;
  let integrityImpact: "none" | "caution" | "restricted" | "invalid" = "none";

  if (!directionAgreement) {
    authorized = false;
    allowPaperOnly = true;
    integrityImpact = "restricted";
    reasons.push(`provider direction disagreement (${usable.map((u) => `${u.provider}=${u.direction}`).join(", ")})`);
  }
  if (probabilityDisagreement > policy.maxProbDisagreement) {
    authorized = false;
    allowPaperOnly = true;
    integrityImpact = "restricted";
    reasons.push(`probability disagreement ${probabilityDisagreement.toFixed(3)} > max ${policy.maxProbDisagreement}`);
  }
  if (evDisagreementR > policy.maxEvDisagreementR) {
    if (integrityImpact === "none") integrityImpact = "caution";
    reasons.push(`EV disagreement ${evDisagreementR.toFixed(3)}R > max ${policy.maxEvDisagreementR}R`);
  }
  if (!allSufficient) {
    reasons.push("equal weighting applied (insufficient empirical provider history)");
  }
  if (authorized && reasons.length === 0) {
    reasons.push(`consensus agreed on ${consensusDirection.toUpperCase()} (prob diff ${probabilityDisagreement.toFixed(3)}, EV diff ${evDisagreementR.toFixed(3)}R)`);
  }

  return {
    mode: "dual_consensus",
    providersEvaluated: evaluated,
    usableProviders: usable.map((u) => u.provider),
    unavailableOrFailed,
    directionAgreement,
    consensusDirection: authorized ? consensusDirection : "flat",
    probabilityDisagreement,
    evDisagreementR,
    coherenceComparison,
    blendedParsed,
    weightsUsed,
    fallbackPolicyApplied: policy.fallbackPolicy,
    authorized,
    allowPaperOnly,
    integrityImpact,
    reasons,
  };
}

/**
 * Run enabled providers independently in parallel on identical frozen snapshot clones.
 * Neither provider ever receives the other's forecast.
 */
export async function runIndependentConsensusForecast(
  snapshot: Record<string, any>,
  providers: Array<{
    provider: string;
    model?: string;
    available: boolean;
    forecast: (isolatedSnapshot: Record<string, any>) => Promise<Record<string, ParsedAnswer>>;
  }>,
  timeoutMs = 15_000
): Promise<ProviderForecastInput[]> {
  const frozenJson = JSON.stringify(snapshot);
  const settled = await Promise.allSettled(
    providers.map(async (p): Promise<ProviderForecastInput> => {
      if (!p.available) {
        return {
          provider: p.provider,
          model: p.model,
          status: "unavailable",
          latencyMs: 0,
          parsed: null,
          error: `${p.provider} unavailable on current runtime`,
        };
      }
      const isolated = JSON.parse(frozenJson) as Record<string, any>;
      const t0 = Date.now();
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const parsed = await Promise.race([
          p.forecast(isolated),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${p.provider} timeout after ${timeoutMs}ms`)), timeoutMs);
          }),
        ]);
        return {
          provider: p.provider,
          model: p.model,
          status: "ok",
          latencyMs: Date.now() - t0,
          parsed,
          error: null,
        };
      } catch (err: any) {
        const msg = String(err?.message || err);
        return {
          provider: p.provider,
          model: p.model,
          status: /timeout/i.test(msg) ? "timeout" : "error",
          latencyMs: Date.now() - t0,
          parsed: null,
          error: msg.slice(0, 240),
        };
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
          status: "error",
          latencyMs: 0,
          parsed: null,
          error: String((s as PromiseRejectedResult).reason?.message || "unexpected error"),
        }
  );
}
