import crypto from "node:crypto";

export interface ValidationObservation {
  id: number;
  ts: number; // decision timestamp (sec)
  endTs: number; // label resolution timestamp (sec) — must be >= ts
  symbol: string;
  timeframe?: string;
  regime?: string;
  strategyId?: string;
  provider?: string;
  side: "long" | "short" | "flat";
  predictedPUp: number;
  actualUp: 0 | 1;
  basePUp?: number;
  netR: number | null; // realized net R after fees, spread, slippage, funding
  executed: boolean;
}

export interface SplitSummary {
  name: "TRAINING" | "VALIDATION" | "UNTOUCHED_OOS";
  count: number;
  startTs: number | null;
  endTs: number | null;
  purgedBeforeBoundary: number;
  rows: ValidationObservation[];
}

export interface ChronologicalSplitResult {
  version: string;
  datasetHash: string;
  totalRows: number;
  purgeGapSec: number;
  embargoSec: number;
  training: SplitSummary;
  validation: SplitSummary;
  oos: SplitSummary;
  overlapDetected: boolean;
  warning?: string;
}

export interface PerformanceMetrics {
  label: string;
  sampleSize: number;
  status: "SUFFICIENT" | "INSUFFICIENT_EVIDENCE";
  expectancyR: number | null;
  profitFactor: number | null;
  winRate: number | null;
  avgWinR: number | null;
  avgLossR: number | null;
  maxDrawdownR: number | null;
  sharpeRatio: number | null;
  sortinoRatio: number | null;
  annualizationAssumption: string;
  riskFreeRate: number;
  brierScore: number | null;
  ece: number | null;
  logLoss: number | null;
  ci90LowR: number | null;
  ci90HighR: number | null;
}

export interface WalkForwardFoldResult {
  fold: number;
  trainCount: number;
  evalCount: number;
  trainEndTs: number;
  evalStartTs: number;
  learnedWeight: number;
  oosBrierModel: number;
  oosBrierBase: number;
  oosBrierBlended: number;
  skillVsBase: number;
}

export interface MultipleTestingResult {
  nTrials: number;
  baseAlpha: number;
  bonferroniAlpha: number;
  deflatedSharpeApprox: number | null;
  selectionBiasWarning: boolean;
  message: string;
}

export interface EdgeExpirationStatus {
  status: "HEALTHY" | "WARNING" | "EXPIRED" | "INSUFFICIENT_EVIDENCE";
  suspendNewEntries: boolean;
  preserveProtectiveExits: true;
  sampleSize: number;
  rollingExpectancyR: number | null;
  rollingDrawdownR: number | null;
  rollingBrier: number | null;
  rollingEce: number | null;
  reasons: string[];
}

function r4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function hashDataset(rows: ValidationObservation[]): string {
  const h = crypto.createHash("sha256");
  for (const r of rows) {
    h.update(`${r.id}|${r.ts}|${r.endTs}|${r.symbol}|${r.side}|${r.predictedPUp}|${r.actualUp}|${r.netR ?? "null"}\n`);
  }
  return h.digest("hex");
}

/**
 * Chronological 3-way split (TRAINING | VALIDATION | UNTOUCHED_OOS) with strict
 * purging (no label horizon crossing the split boundary) and embargo gap.
 */
export function buildChronologicalSplits(
  observations: ValidationObservation[],
  opts: {
    trainRatio?: number;
    valRatio?: number;
    embargoSec?: number;
    version?: string;
  } = {}
): ChronologicalSplitResult {
  const trainRatio = opts.trainRatio ?? 0.6;
  const valRatio = opts.valRatio ?? 0.2;
  const embargoSec = Math.max(0, opts.embargoSec ?? 300);
  const sorted = [...observations].sort((a, b) => a.ts - b.ts || a.id - b.id);
  const n = sorted.length;
  const datasetHash = hashDataset(sorted);

  if (n === 0) {
    const empty = (name: SplitSummary["name"]): SplitSummary => ({
      name,
      count: 0,
      startTs: null,
      endTs: null,
      purgedBeforeBoundary: 0,
      rows: [],
    });
    return {
      version: opts.version || "split-v1",
      datasetHash,
      totalRows: 0,
      purgeGapSec: 0,
      embargoSec,
      training: empty("TRAINING"),
      validation: empty("VALIDATION"),
      oos: empty("UNTOUCHED_OOS"),
      overlapDetected: false,
    };
  }

  const trainCutoffIdx = Math.max(0, Math.floor(n * trainRatio));
  const valCutoffIdx = Math.max(trainCutoffIdx, Math.floor(n * (trainRatio + valRatio)));

  const trainEndBoundary = sorted[Math.min(n - 1, Math.max(0, trainCutoffIdx - 1))].ts;
  const valStartBoundary = trainEndBoundary + embargoSec;

  const valEndBoundary = sorted[Math.min(n - 1, Math.max(0, valCutoffIdx - 1))].ts;
  const oosStartBoundary = valEndBoundary + embargoSec;

  const trainingRows: ValidationObservation[] = [];
  const valRows: ValidationObservation[] = [];
  const oosRows: ValidationObservation[] = [];
  let purgedTrain = 0;
  let purgedVal = 0;

  for (const r of sorted) {
    if (r.ts <= trainEndBoundary) {
      // Purge if label resolution overlaps validation start!
      if (r.endTs > valStartBoundary) {
        purgedTrain++;
        continue;
      }
      trainingRows.push(r);
    } else if (r.ts > valStartBoundary && r.ts <= valEndBoundary) {
      if (r.endTs > oosStartBoundary) {
        purgedVal++;
        continue;
      }
      valRows.push(r);
    } else if (r.ts > oosStartBoundary) {
      oosRows.push(r);
    } else {
      // Inside embargo gap -> dropped intentionally
    }
  }

  const maxTrainEnd = trainingRows.length ? Math.max(...trainingRows.map((r) => r.endTs)) : -Infinity;
  const minValStart = valRows.length ? Math.min(...valRows.map((r) => r.ts)) : Infinity;
  const maxValEnd = valRows.length ? Math.max(...valRows.map((r) => r.endTs)) : -Infinity;
  const minOosStart = oosRows.length ? Math.min(...oosRows.map((r) => r.ts)) : Infinity;
  const overlapDetected = maxTrainEnd > minValStart || maxValEnd > minOosStart;

  const summarize = (name: SplitSummary["name"], rows: ValidationObservation[], purged: number): SplitSummary => ({
    name,
    count: rows.length,
    startTs: rows.length ? rows[0].ts : null,
    endTs: rows.length ? rows[rows.length - 1].ts : null,
    purgedBeforeBoundary: purged,
    rows,
  });

  const warning =
    valRows.length === 0 && n >= 3 && embargoSec > 0
      ? `Embargo (${embargoSec}s) spans the entire validation window; validation split is empty`
      : undefined;

  return {
    version: opts.version || "split-v1",
    datasetHash,
    totalRows: n,
    purgeGapSec: embargoSec,
    embargoSec,
    training: summarize("TRAINING", trainingRows, purgedTrain),
    validation: summarize("VALIDATION", valRows, purgedVal),
    oos: summarize("UNTOUCHED_OOS", oosRows, 0),
    overlapDetected,
    ...(warning ? { warning } : {}),
  };
}

/**
 * Strictly past-only expanding walk-forward calibration fitting.
 * Each fold fits weight w ∈ [0, 1] using ONLY rows where endTs < foldStartTs.
 */
export function walkForwardCalibrate(
  observations: ValidationObservation[],
  folds = 4,
  minTrainRows = 10
): WalkForwardFoldResult[] {
  const sorted = [...observations].sort((a, b) => a.ts - b.ts || a.id - b.id);
  const n = sorted.length;
  if (n < minTrainRows + folds) return [];
  const remaining = n - minTrainRows;
  const step = Math.max(1, Math.floor(remaining / folds));
  const out: WalkForwardFoldResult[] = [];

  for (let f = 0; f < folds; f++) {
    const evalStartIdx = minTrainRows + f * step;
    const evalEndIdx = f === folds - 1 ? n : Math.min(n, evalStartIdx + step);
    const evalRows = sorted.slice(evalStartIdx, evalEndIdx);
    if (!evalRows.length) continue;
    const evalStartTs = evalRows[0].ts;

    // Strictly past-only & purged: endTs MUST be strictly before evalStartTs!
    const trainRows = sorted.slice(0, evalStartIdx).filter((r) => r.endTs < evalStartTs);
    if (trainRows.length < Math.min(5, minTrainRows)) continue;

    let bestW = 0.5;
    let bestLoss = Infinity;
    for (let w = 0; w <= 1.0001; w += 0.05) {
      let loss = 0;
      for (const r of trainRows) {
        const b = r.basePUp ?? 0.5;
        const p = w * r.predictedPUp + (1 - w) * b;
        loss += Math.pow(p - r.actualUp, 2);
      }
      if (loss < bestLoss) {
        bestLoss = loss;
        bestW = Math.round(w * 20) / 20;
      }
    }

    const avgBrier = (rows: ValidationObservation[], fn: (r: ValidationObservation) => number) =>
      rows.reduce((acc, r) => acc + Math.pow(fn(r) - r.actualUp, 2), 0) / rows.length;

    const bm = avgBrier(evalRows, (r) => r.predictedPUp);
    const bb = avgBrier(evalRows, (r) => r.basePUp ?? 0.5);
    const bw = avgBrier(evalRows, (r) => bestW * r.predictedPUp + (1 - bestW) * (r.basePUp ?? 0.5));
    out.push({
      fold: f + 1,
      trainCount: trainRows.length,
      evalCount: evalRows.length,
      trainEndTs: Math.max(...trainRows.map((r) => r.endTs)),
      evalStartTs,
      learnedWeight: bestW,
      oosBrierModel: r4(bm),
      oosBrierBase: r4(bb),
      oosBrierBlended: r4(bw),
      skillVsBase: bb > 0 ? r4(1 - bw / bb) : 0,
    });
  }
  return out;
}

function computeEce(preds: number[], actuals: number[], bins = 5): number | null {
  if (!preds.length) return null;
  let ece = 0;
  for (let b = 0; b < bins; b++) {
    const lo = b / bins;
    const hi = (b + 1) / bins;
    let count = 0;
    let sumP = 0;
    let sumY = 0;
    for (let i = 0; i < preds.length; i++) {
      const p = Math.max(0, Math.min(0.9999, preds[i]));
      if (p >= lo && p < hi) {
        count++;
        sumP += preds[i];
        sumY += actuals[i];
      }
    }
    if (count > 0) ece += (count / preds.length) * Math.abs(sumP / count - sumY / count);
  }
  return r4(ece);
}

function blockBootstrapCi90(values: number[], blockSize = 3, samples = 300): [number | null, number | null] {
  const n = values.length;
  if (n < 10) return [null, null];
  const bs = Math.max(1, Math.min(blockSize, Math.floor(n / 2)));
  const means: number[] = [];
  let seed = 4242 + n * 31;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let s = 0; s < samples; s++) {
    let sum = 0;
    let count = 0;
    while (count < n) {
      const start = Math.floor(rand() * n);
      for (let j = 0; j < bs && count < n; j++) {
        sum += values[(start + j) % n];
        count++;
      }
    }
    means.push(sum / n);
  }
  means.sort((a, b) => a - b);
  return [r4(means[Math.floor(means.length * 0.05)]), r4(means[Math.floor(means.length * 0.95)])];
}

export function computePerformanceMetrics(
  label: string,
  rows: ValidationObservation[],
  opts: { minSamples?: number; tradesPerYear?: number; riskFreeRate?: number } = {}
): PerformanceMetrics {
  const minSamples = opts.minSamples ?? 25;
  const tradesPerYear = opts.tradesPerYear ?? 252;
  const riskFreeRate = opts.riskFreeRate ?? 0;
  const annualizationAssumption = `sqrt(${tradesPerYear}) trades/year, rf=${riskFreeRate}`;

  const probPairs = rows.filter(
    (r) =>
      typeof r.predictedPUp === "number" &&
      Number.isFinite(r.predictedPUp) &&
      r.predictedPUp >= 0 &&
      r.predictedPUp <= 1 &&
      typeof r.actualUp === "number" &&
      (r.actualUp === 0 || r.actualUp === 1)
  );
  const preds = probPairs.map((r) => r.predictedPUp);
  const actuals = probPairs.map((r) => r.actualUp);
  const tradeRs = rows
    .filter((r) => r.executed && r.netR != null && Number.isFinite(r.netR))
    .map((r) => r.netR as number);

  const brier = preds.length
    ? r4(preds.reduce((acc, p, i) => acc + Math.pow(p - actuals[i], 2), 0) / preds.length)
    : null;
  const ece = computeEce(preds, actuals);
  const logLoss = preds.length
    ? r4(
        -preds.reduce((acc, rawP, i) => {
          const p = Math.max(1e-6, Math.min(1 - 1e-6, rawP));
          return acc + (actuals[i] * Math.log(p) + (1 - actuals[i]) * Math.log(1 - p));
        }, 0) / preds.length
      )
    : null;

  if (tradeRs.length < minSamples) {
    return {
      label,
      sampleSize: tradeRs.length,
      status: "INSUFFICIENT_EVIDENCE",
      expectancyR: null,
      profitFactor: null,
      winRate: null,
      avgWinR: null,
      avgLossR: null,
      maxDrawdownR: null,
      sharpeRatio: null,
      sortinoRatio: null,
      annualizationAssumption,
      riskFreeRate,
      brierScore: brier,
      ece,
      logLoss,
      ci90LowR: null,
      ci90HighR: null,
    };
  }

  const wins = tradeRs.filter((r) => r > 0);
  const losses = tradeRs.filter((r) => r < 0);
  const sumW = wins.reduce((a, b) => a + b, 0);
  const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
  const mean = tradeRs.reduce((a, b) => a + b, 0) / tradeRs.length;
  const variance = tradeRs.reduce((a, r) => a + Math.pow(r - mean, 2), 0) / Math.max(1, tradeRs.length - 1);
  const std = Math.sqrt(variance);
  const downVar = tradeRs.reduce((a, r) => a + Math.pow(Math.min(0, r - riskFreeRate), 2), 0) / tradeRs.length;
  const downStd = Math.sqrt(downVar);

  let eq = 0;
  let peak = 0;
  let maxDd = 0;
  for (const r of tradeRs) {
    eq += r;
    if (eq > peak) peak = eq;
    const dd = peak - eq;
    if (dd > maxDd) maxDd = dd;
  }

  const [ciLo, ciHi] = blockBootstrapCi90(tradeRs);

  return {
    label,
    sampleSize: tradeRs.length,
    status: "SUFFICIENT",
    expectancyR: r4(mean),
    profitFactor: sumL > 0 ? r4(sumW / sumL) : sumW > 0 ? null : 0,
    winRate: r4(wins.length / tradeRs.length),
    avgWinR: wins.length ? r4(sumW / wins.length) : 0,
    avgLossR: losses.length ? r4(-sumL / losses.length) : 0,
    maxDrawdownR: r4(maxDd),
    sharpeRatio: std > 0 ? r4(((mean - riskFreeRate) / std) * Math.sqrt(tradesPerYear)) : null,
    sortinoRatio: downStd > 0 ? r4(((mean - riskFreeRate) / downStd) * Math.sqrt(tradesPerYear)) : null,
    annualizationAssumption,
    riskFreeRate,
    brierScore: brier,
    ece,
    logLoss,
    ci90LowR: ciLo,
    ci90HighR: ciHi,
  };
}

export function applyMultipleTestingControls(
  sharpeRatio: number | null,
  sampleSize: number,
  nTrials: number,
  baseAlpha = 0.05,
  annualizationPeriods = 252
): MultipleTestingResult {
  const trials = Math.max(1, Math.floor(nTrials));
  const bonferroniAlpha = r4(baseAlpha / trials);
  if (sharpeRatio == null || sampleSize < 10) {
    return {
      nTrials: trials,
      baseAlpha,
      bonferroniAlpha,
      deflatedSharpeApprox: null,
      selectionBiasWarning: trials > 1,
      message: trials > 1 ? `Multiple testing across ${trials} trials; insufficient sample for deflated Sharpe` : "Single trial",
    };
  }
  // Bailey & López de Prado approximate expected max Sharpe penalty under null:
  // sqrt(2 * ln(nTrials) * (annualizationPeriods / sampleSize))
  const ann = Number.isFinite(annualizationPeriods) && annualizationPeriods > 0 ? annualizationPeriods : 252;
  const penalty = trials > 1 ? Math.sqrt((2 * Math.log(trials)) * (ann / Math.max(1, sampleSize))) : 0;
  const deflated = r4(sharpeRatio - penalty);
  const warning = trials > 1 && deflated <= 0;
  return {
    nTrials: trials,
    baseAlpha,
    bonferroniAlpha,
    deflatedSharpeApprox: deflated,
    selectionBiasWarning: warning,
    message: warning
      ? `Selection bias warning: deflated Sharpe ${deflated} <= 0 across ${trials} trials (Bonferroni alpha=${bonferroniAlpha})`
      : `Adjusted for ${trials} trial(s) (Bonferroni alpha=${bonferroniAlpha})`,
  };
}

/**
 * Phase 4 Edge-Expiration Controller.
 * Continuously monitors OOS rolling performance and suspends NEW entries
 * while ALWAYS preserving protective exits when edge has degraded/expired.
 */
export function evaluateEdgeExpiration(
  oosRows: ValidationObservation[],
  opts: {
    minSamples?: number;
    maxDrawdownR?: number;
    minExpectancyR?: number;
    maxBrier?: number;
    maxEce?: number;
  } = {}
): EdgeExpirationStatus {
  const minSamples = opts.minSamples ?? 20;
  const maxDrawdownR = opts.maxDrawdownR ?? 8.0;
  const minExpectancyR = opts.minExpectancyR ?? -0.05;
  const maxBrier = opts.maxBrier ?? 0.28;
  const maxEce = opts.maxEce ?? 0.12;

  const orderedOos = [...oosRows].sort((a, b) => a.ts - b.ts);
  const metrics = computePerformanceMetrics("OOS", orderedOos, { minSamples });
  if (metrics.status === "INSUFFICIENT_EVIDENCE") {
    return {
      status: "INSUFFICIENT_EVIDENCE",
      suspendNewEntries: false,
      preserveProtectiveExits: true,
      sampleSize: metrics.sampleSize,
      rollingExpectancyR: null,
      rollingDrawdownR: null,
      rollingBrier: metrics.brierScore,
      rollingEce: metrics.ece,
      reasons: [`insufficient OOS samples (${metrics.sampleSize} < ${minSamples})`],
    };
  }

  const reasons: string[] = [];
  let expired = false;
  let warning = false;

  if (metrics.expectancyR != null && metrics.expectancyR < minExpectancyR) {
    expired = true;
    reasons.push(`rolling OOS expectancy ${metrics.expectancyR}R < floor ${minExpectancyR}R`);
  } else if (metrics.expectancyR != null && metrics.expectancyR < 0) {
    warning = true;
    reasons.push(`rolling OOS expectancy negative (${metrics.expectancyR}R)`);
  }

  if (metrics.maxDrawdownR != null && metrics.maxDrawdownR > maxDrawdownR) {
    expired = true;
    reasons.push(`rolling OOS drawdown ${metrics.maxDrawdownR}R > max ${maxDrawdownR}R`);
  }
  if (metrics.brierScore != null && metrics.brierScore > maxBrier) {
    expired = true;
    reasons.push(`rolling Brier ${metrics.brierScore} > max ${maxBrier}`);
  }
  if (metrics.ece != null && metrics.ece > maxEce) {
    warning = true;
    reasons.push(`rolling ECE ${metrics.ece} > warn ${maxEce}`);
  }

  const status: EdgeExpirationStatus["status"] = expired ? "EXPIRED" : warning ? "WARNING" : "HEALTHY";
  return {
    status,
    suspendNewEntries: expired,
    preserveProtectiveExits: true,
    sampleSize: metrics.sampleSize,
    rollingExpectancyR: metrics.expectancyR,
    rollingDrawdownR: metrics.maxDrawdownR,
    rollingBrier: metrics.brierScore,
    rollingEce: metrics.ece,
    reasons: reasons.length ? reasons : ["OOS edge within configured bounds"],
  };
}

export function buildSegmentedValidationReport(
  observations: ValidationObservation[],
  opts: { nTrials?: number; minSamples?: number; embargoSec?: number } = {}
) {
  const splits = buildChronologicalSplits(observations, { embargoSec: opts.embargoSec });
  const walkForward = walkForwardCalibrate(observations);
  const oosRows = splits.oos.rows;
  const portfolio = computePerformanceMetrics("PORTFOLIO_OOS", oosRows, { minSamples: opts.minSamples });
  const longMetrics = computePerformanceMetrics("LONG_OOS", oosRows.filter((r) => r.side === "long"), { minSamples: opts.minSamples });
  const shortMetrics = computePerformanceMetrics("SHORT_OOS", oosRows.filter((r) => r.side === "short"), { minSamples: opts.minSamples });
  const multipleTesting = applyMultipleTestingControls(portfolio.sharpeRatio, portfolio.sampleSize, opts.nTrials ?? 1);
  const edgeStatus = evaluateEdgeExpiration(oosRows, { minSamples: opts.minSamples });

  return {
    version: splits.version,
    datasetHash: splits.datasetHash,
    overlapDetected: splits.overlapDetected,
    splitCounts: {
      training: splits.training.count,
      validation: splits.validation.count,
      oos: splits.oos.count,
      purgedTraining: splits.training.purgedBeforeBoundary,
      purgedValidation: splits.validation.purgedBeforeBoundary,
    },
    walkForward,
    portfolio,
    long: longMetrics,
    short: shortMetrics,
    multipleTesting,
    edgeStatus,
  };
}
