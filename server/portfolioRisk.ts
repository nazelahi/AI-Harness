import type { Settings } from "./config.ts";
import type { Bar, MarketStore } from "./store.ts";

export interface SymbolExposure {
  symbol: string;
  side: "long" | "short";
  notional_usdt: number;
  risk_usd: number;
  btc_beta: number;
  horizon_vol_pct: number;
  btc_delta_usdt: number;
}

export interface CorrelationMatrixResult {
  symbols: string[];
  timeframe: string;
  lookback_bars: number;
  sample_bars: number;
  sufficient_history: boolean;
  matrix: number[][];
  horizon_vol_pct: Record<string, number>;
  btc_beta: Record<string, number>;
}

export interface PortfolioRiskSnapshot {
  ts: number;
  equity_usdt: number;
  positions_count: number;
  undiversified_risk_usd: number;
  diversified_risk_usd: number;
  diversified_risk_pct: number;
  diversification_ratio: number;
  var_95_usd: number;
  expected_shortfall_95_usd: number;
  gross_notional_usdt: number;
  net_notional_usdt: number;
  gross_btc_beta_usd: number;
  net_btc_beta_usd: number;
  max_pairwise_corr_active: number | null;
  concentration_hhi: number;
  exposures: SymbolExposure[];
  correlation_matrix: CorrelationMatrixResult;
}

export interface PreTradeRiskCandidate {
  symbol: string;
  side: "long" | "short";
  notional_usdt: number;
  risk_usd: number;
}

export interface PreTradeRiskEvaluation {
  allowed: boolean;
  reason: string | null;
  corr_scale: number;
  max_pairwise_corr_with_same_side: number | null;
  max_pairwise_corr_symbol: string | null;
  projected_diversified_risk_usd: number;
  projected_diversified_risk_pct: number;
  projected_var_95_usd: number;
  sufficient_history: boolean;
  snapshot_before: PortfolioRiskSnapshot;
}

function round(v: number, d = 4): number {
  if (!Number.isFinite(v)) return 0;
  const s = Math.pow(10, d);
  return Math.round(v * s) / s;
}

function computeAlignedReturns(
  store: MarketStore,
  symbols: string[],
  preferredTf: string,
  lookbackBars: number
): {
  tf: string;
  sampleBars: number;
  returnsBySymbol: Map<string, number[]>;
  sufficient: boolean;
} {
  const uniq = [...new Set(symbols.map((s) => s.toUpperCase()).filter(Boolean))];
  const candidateTfs = [...new Set([preferredTf, "5", "15", "60"])];

  let chosenTf = preferredTf;
  let alignedTs: number[] = [];
  let mapsBySym = new Map<string, Map<number, number>>();

  for (const tf of candidateTfs) {
    const symMaps = new Map<string, Map<number, number>>();
    let commonTs: number[] | null = null;

    for (const sym of uniq) {
      const bars: Bar[] = store.get(sym).closedBars(tf).slice(-(lookbackBars + 1));
      const m = new Map<number, number>();
      for (const b of bars) {
        if (b.c > 0 && Number.isFinite(b.t)) m.set(b.t, b.c);
      }
      symMaps.set(sym, m);
      if (m.size < 8) {
        commonTs = [];
        break;
      }
      if (commonTs === null) {
        commonTs = [...m.keys()].sort((a, b) => a - b);
      } else {
        commonTs = commonTs.filter((t) => m.has(t));
      }
    }

    if (commonTs && commonTs.length >= 10) {
      chosenTf = tf;
      alignedTs = commonTs;
      mapsBySym = symMaps;
      break;
    }
  }

  const returnsBySymbol = new Map<string, number[]>();
  const expectedStepMs = Math.max(60_000, (Number(chosenTf) || 5) * 60_000);
  const maxStepMs = expectedStepMs * 1.5;
  if (alignedTs.length >= 3) {
    for (const sym of uniq) {
      const m = mapsBySym.get(sym);
      if (!m) continue;
      const rets: number[] = [];
      for (let i = 1; i < alignedTs.length; i++) {
        if (alignedTs[i] - alignedTs[i - 1] > maxStepMs) continue;
        const c0 = m.get(alignedTs[i - 1])!;
        const c1 = m.get(alignedTs[i])!;
        if (c0 > 0 && c1 > 0) rets.push(Math.log(c1 / c0));
      }
      returnsBySymbol.set(sym, rets);
    }
  }

  const sampleBars = alignedTs.length > 0 ? alignedTs.length - 1 : 0;
  return {
    tf: chosenTf,
    sampleBars,
    returnsBySymbol,
    sufficient: sampleBars >= 15,
  };
}

function pearsonCorr(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 5) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    num += da * db;
    va += da * da;
    vb += db * db;
  }
  const denom = Math.sqrt(va * vb);
  if (denom <= 1e-12) return 0;
  return Math.max(-1, Math.min(1, num / denom));
}

function covariance(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 5) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += (a[i] - ma) * (b[i] - mb);
  }
  return sum / Math.max(1, n - 1);
}

function stdDev(a: number[]): number {
  if (a.length < 3) return 0;
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  const variance = a.reduce((acc, x) => acc + (x - mean) * (x - mean), 0) / Math.max(1, a.length - 1);
  return Math.sqrt(Math.max(0, variance));
}

export function computeCorrelationMatrix(
  store: MarketStore,
  symbols: string[],
  tf = "5",
  lookbackBars = 96,
  horizonBars = 24
): CorrelationMatrixResult {
  const uniq = [...new Set(symbols.map((s) => s.toUpperCase()).filter(Boolean))];
  const allWithBtc = uniq.includes("BTCUSDT") ? uniq : [...uniq, "BTCUSDT"];
  const { tf: usedTf, sampleBars, returnsBySymbol, sufficient } = computeAlignedReturns(
    store,
    allWithBtc,
    tf,
    lookbackBars
  );

  // If BTCUSDT isn't tracked or lacked overlap, re-align just the requested symbols for the matrix
  let matrixUsedTf = usedTf;
  let matrixReturns = returnsBySymbol;
  let matrixSampleBars = sampleBars;
  let matrixSufficient = sufficient;
  if (!sufficient && uniq.length > 0 && allWithBtc.length !== uniq.length) {
    const fallback = computeAlignedReturns(store, uniq, tf, lookbackBars);
    if (fallback.sampleBars > sampleBars) {
      matrixUsedTf = fallback.tf;
      matrixReturns = fallback.returnsBySymbol;
      matrixSampleBars = fallback.sampleBars;
      matrixSufficient = fallback.sufficient;
    }
  }

  const tfToMin = (t: string): number => {
    const raw = String(t || "").trim().toLowerCase();
    if (raw === "d" || raw === "1d") return 1440;
    if (raw.endsWith("h")) return (Number(raw.slice(0, -1)) || 1) * 60;
    if (raw.endsWith("m")) return Number(raw.slice(0, -1)) || 1;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 5;
  };
  const effectiveHorizonBars = Math.max(1, (horizonBars * tfToMin(tf)) / tfToMin(matrixUsedTf));

  const n = uniq.length;
  const matrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const horizonVolPct: Record<string, number> = {};
  const btcBeta: Record<string, number> = {};

  const btcAligned = matrixReturns.get("BTCUSDT");
  const btcAlignedVar = btcAligned && btcAligned.length >= 10 ? covariance(btcAligned, btcAligned) : 0;

  const scaleH = Math.sqrt(effectiveHorizonBars);
  for (let i = 0; i < n; i++) {
    const sym = uniq[i];
    const ri = matrixReturns.get(sym);
    const fallbackBars = !ri || ri.length < 10 ? store.get(sym).closedBars(matrixUsedTf).slice(-(lookbackBars + 1)) : null;
    const retsForVol =
      ri && ri.length >= 5
        ? ri
        : fallbackBars && fallbackBars.length >= 6
          ? fallbackBars.slice(1).map((b, idx) => (fallbackBars[idx].c > 0 && b.c > 0 ? Math.log(b.c / fallbackBars[idx].c) : 0))
          : [];

    const barStd = stdDev(retsForVol);
    horizonVolPct[sym] = retsForVol.length >= 5 ? round(barStd * scaleH * 100, 3) : 1.5;

    if (sym === "BTCUSDT") {
      btcBeta[sym] = 1;
    } else if (ri && btcAligned && btcAligned.length >= 15 && btcAlignedVar > 1e-12 && ri.length >= 15) {
      btcBeta[sym] = round(Math.max(-2, Math.min(3.5, covariance(ri, btcAligned) / btcAlignedVar)), 3);
    } else {
      const pair = computeAlignedReturns(store, [sym, "BTCUSDT"], matrixUsedTf, lookbackBars);
      const rSym = pair.returnsBySymbol.get(sym);
      const rBtc = pair.returnsBySymbol.get("BTCUSDT");
      const pairVar = rBtc && rBtc.length >= 15 ? covariance(rBtc, rBtc) : 0;
      if (rSym && rBtc && rSym.length >= 15 && pairVar > 1e-12) {
        btcBeta[sym] = round(Math.max(-2, Math.min(3.5, covariance(rSym, rBtc) / pairVar)), 3);
      } else {
        btcBeta[sym] = 0.85;
      }
    }

    matrix[i][i] = 1;
    for (let j = i + 1; j < n; j++) {
      const rj = matrixReturns.get(uniq[j]);
      const c =
        matrixSufficient && ri && rj
          ? round(pearsonCorr(ri, rj), 3)
          : sym === uniq[j]
            ? 1
            : 0.55; // prior moderate crypto correlation when insufficient bar history
      matrix[i][j] = c;
      matrix[j][i] = c;
    }
  }

  return {
    symbols: uniq,
    timeframe: matrixUsedTf,
    lookback_bars: lookbackBars,
    sample_bars: matrixSampleBars,
    sufficient_history: matrixSufficient,
    matrix,
    horizon_vol_pct: horizonVolPct,
    btc_beta: btcBeta,
  };
}

function computeQuadraticRisk(signedVec: number[], symbols: string[], corr: CorrelationMatrixResult): number {
  const idx = new Map<string, number>();
  corr.symbols.forEach((s, i) => idx.set(s, i));

  let total = 0;
  for (let i = 0; i < symbols.length; i++) {
    for (let j = 0; j < symbols.length; j++) {
      const ii = idx.get(symbols[i]);
      const jj = idx.get(symbols[j]);
      const cij = ii != null && jj != null ? corr.matrix[ii][jj] : symbols[i] === symbols[j] ? 1 : 0.55;
      total += signedVec[i] * signedVec[j] * cij;
    }
  }
  return Math.sqrt(Math.max(0, total));
}

export function evaluatePortfolioRisk(
  openTrades: Array<{ symbol: string; side: "long" | "short"; notional: number; risk_usd: number }>,
  livePositions: Array<{ symbol: string; side: "long" | "short"; size: number; mark_price?: number; entry_price?: number; stop_loss?: number | null }>,
  store: MarketStore,
  s: Settings,
  equityUsdt: number
): PortfolioRiskSnapshot {
  const activeMap = new Map<string, { symbol: string; side: "long" | "short"; notional: number; risk_usd: number }>();

  for (const t of openTrades) {
    const k = `${t.symbol.toUpperCase()}:${t.side}`;
    const prev = activeMap.get(k);
    if (prev) {
      prev.notional += Math.max(0, Number(t.notional) || 0);
      prev.risk_usd += Math.max(0, Number(t.risk_usd) || 0);
    } else {
      activeMap.set(k, {
        symbol: t.symbol.toUpperCase(),
        side: t.side,
        notional: Math.max(0, Number(t.notional) || 0),
        risk_usd: Math.max(0, Number(t.risk_usd) || 0),
      });
    }
  }

  // Merge any live exchange positions missing from local activeMap (or larger than locally tracked size)
  for (const p of livePositions || []) {
    if (!p || !(p.size > 0)) continue;
    const k = `${p.symbol.toUpperCase()}:${p.side}`;
    const px = Number(p.mark_price || p.entry_price || 0);
    const liveNotional = Number.isFinite(px) && px > 0 && Number.isFinite(p.size) ? Math.max(0, p.size * px) : 0;
    const slPx = Number(p.stop_loss || 0);
    const minFrac = Math.max(10, s.min_sl_bp || 40) / 10000;
    const riskFrac =
      Number.isFinite(slPx) && slPx > 0 && Number.isFinite(px) && px > 0
        ? Math.max(minFrac, Math.min(0.5, Math.abs(px - slPx) / px))
        : Math.max(10, s.max_sl_bp || s.min_sl_bp || 100) / 10000;
    const existing = activeMap.get(k);
    if (!existing) {
      activeMap.set(k, {
        symbol: p.symbol.toUpperCase(),
        side: p.side,
        notional: liveNotional,
        risk_usd: liveNotional * riskFrac,
      });
    } else if (liveNotional > existing.notional * 1.02) {
      const excessNotional = liveNotional - existing.notional;
      existing.notional = liveNotional;
      existing.risk_usd += excessNotional * riskFrac;
    }
  }

  const active = [...activeMap.values()];
  const trackedSyms = [...new Set([...s.symbols, ...active.map((a) => a.symbol)])];
  const lookback = Math.max(24, Number(s.corr_lookback_bars || 96));
  const corr = computeCorrelationMatrix(store, trackedSyms, s.decision_tf || "5", lookback, s.horizon_bars || 24);

  const symList = active.map((a) => a.symbol);
  const signedRisk = active.map((a) => (a.side === "long" ? 1 : -1) * a.risk_usd);
  const signedNotionalVol = active.map((a) => {
    const hVol = (corr.horizon_vol_pct[a.symbol] ?? 1.5) / 100;
    return (a.side === "long" ? 1 : -1) * a.notional * hVol;
  });

  const undiversified = active.reduce((acc, a) => acc + a.risk_usd, 0);
  const diversified = computeQuadraticRisk(signedRisk, symList, corr);
  const portHorizonSigmaUsd = computeQuadraticRisk(signedNotionalVol, symList, corr);
  const var95 = 1.64485 * portHorizonSigmaUsd;
  const es95 = 2.0627 * portHorizonSigmaUsd;

  let grossNotional = 0;
  let netNotional = 0;
  let grossBtcBeta = 0;
  let netBtcBeta = 0;
  const exposures: SymbolExposure[] = active.map((a) => {
    const beta = corr.btc_beta[a.symbol] ?? 0.85;
    const hVol = corr.horizon_vol_pct[a.symbol] ?? 1.5;
    const sign = a.side === "long" ? 1 : -1;
    const btcDelta = sign * a.notional * beta;
    grossNotional += a.notional;
    netNotional += sign * a.notional;
    grossBtcBeta += a.notional * Math.abs(beta);
    netBtcBeta += btcDelta;
    return {
      symbol: a.symbol,
      side: a.side,
      notional_usdt: round(a.notional, 2),
      risk_usd: round(a.risk_usd, 2),
      btc_beta: beta,
      horizon_vol_pct: hVol,
      btc_delta_usdt: round(btcDelta, 2),
    };
  });

  let maxPairCorr: number | null = null;
  if (active.length >= 2) {
    const idx = new Map<string, number>();
    corr.symbols.forEach((sym, i) => idx.set(sym, i));
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        const ii = idx.get(active[i].symbol);
        const jj = idx.get(active[j].symbol);
        if (ii == null || jj == null) continue;
        const c = corr.matrix[ii][jj] * (active[i].side === active[j].side ? 1 : -1);
        if (maxPairCorr == null || c > maxPairCorr) maxPairCorr = round(c, 3);
      }
    }
  }

  let hhi = 0;
  if (grossNotional > 0) {
    for (const a of active) {
      const share = a.notional / grossNotional;
      hhi += share * share;
    }
  }

  const eq = Math.max(0, Number(equityUsdt) || 0);
  const divPct = eq > 0 ? (diversified / eq) * 100 : 0;
  const divRatio = diversified > 0 ? undiversified / diversified : 1;

  return {
    ts: Date.now() / 1000,
    equity_usdt: round(eq, 2),
    positions_count: active.length,
    undiversified_risk_usd: round(undiversified, 2),
    diversified_risk_usd: round(diversified, 2),
    diversified_risk_pct: round(divPct, 3),
    diversification_ratio: round(divRatio, 3),
    var_95_usd: round(var95, 2),
    expected_shortfall_95_usd: round(es95, 2),
    gross_notional_usdt: round(grossNotional, 2),
    net_notional_usdt: round(netNotional, 2),
    gross_btc_beta_usd: round(grossBtcBeta, 2),
    net_btc_beta_usd: round(netBtcBeta, 2),
    max_pairwise_corr_active: maxPairCorr,
    concentration_hhi: round(hhi, 3),
    exposures,
    correlation_matrix: corr,
  };
}

export function evaluatePreTradePortfolioRisk(
  candidate: PreTradeRiskCandidate,
  openTrades: Array<{ symbol: string; side: "long" | "short"; notional: number; risk_usd: number }>,
  livePositions: Array<{ symbol: string; side: "long" | "short"; size: number; mark_price?: number; entry_price?: number }>,
  store: MarketStore,
  s: Settings,
  equityUsdt: number
): PreTradeRiskEvaluation {
  const before = evaluatePortfolioRisk(openTrades, livePositions, store, s, equityUsdt);
  const corr = before.correlation_matrix;
  const candSym = candidate.symbol.toUpperCase();

  const idx = new Map<string, number>();
  corr.symbols.forEach((sym, i) => idx.set(sym, i));
  const candIdx = idx.get(candSym);

  // Pairwise signed correlation against active positions
  let maxSignedCorr: number | null = null;
  let maxCorrSym: string | null = null;
  let marginalRiskWeight = 0;

  for (const exp of before.exposures) {
    const expIdx = idx.get(exp.symbol);
    const rawCorr =
      candIdx != null && expIdx != null
        ? corr.matrix[candIdx][expIdx]
        : exp.symbol === candSym
          ? 1
          : 0.55;
    const sameSide = exp.side === candidate.side ? 1 : -1;
    const signedCorr = rawCorr * sameSide;
    if (maxSignedCorr == null || signedCorr > maxSignedCorr) {
      maxSignedCorr = round(signedCorr, 3);
      maxCorrSym = exp.symbol;
    }
    if (signedCorr > 0) {
      marginalRiskWeight += signedCorr;
    }
  }

  // Empirical correlation size scalar: penalizes positively correlated stacking cleanly
  // while leaving hedges (negative signed correlation) or solo trades at 1.0.
  const corrScale =
    before.exposures.length === 0
      ? 1.0
      : marginalRiskWeight <= 0
        ? 1.0
        : round(1 / (1 + marginalRiskWeight * 0.35), 4);

  const projectedTrades = [
    ...before.exposures.map((e) => ({
      symbol: e.symbol,
      side: e.side,
      notional: e.notional_usdt,
      risk_usd: e.risk_usd,
    })),
    {
      symbol: candSym,
      side: candidate.side,
      notional: Math.max(0, candidate.notional_usdt * corrScale),
      risk_usd: Math.max(0, candidate.risk_usd * corrScale),
    },
  ];

  const projSyms = projectedTrades.map((t) => t.symbol);
  const projSignedRisk = projectedTrades.map((t) => (t.side === "long" ? 1 : -1) * t.risk_usd);
  const projSignedVol = projectedTrades.map((t) => {
    const hVol = (corr.horizon_vol_pct[t.symbol] ?? 1.5) / 100;
    return (t.side === "long" ? 1 : -1) * t.notional * hVol;
  });

  const projDivRisk = computeQuadraticRisk(projSignedRisk, projSyms, corr);
  const projSigma = computeQuadraticRisk(projSignedVol, projSyms, corr);
  const projVar95 = 1.64485 * projSigma;
  const eq = Math.max(0, Number(equityUsdt) || 0);
  const projDivPct = eq > 0 ? (projDivRisk / eq) * 100 : 0;

  let allowed = true;
  let reason: string | null = null;

  const maxPairCap = Number(s.max_pairwise_corr ?? 0.92);
  if (
    corr.sufficient_history &&
    maxPairCap > 0 &&
    maxPairCap < 1 &&
    maxSignedCorr != null &&
    maxSignedCorr > maxPairCap &&
    before.exposures.length > 0
  ) {
    allowed = false;
    reason = `pairwise correlation ${maxSignedCorr.toFixed(2)} with ${maxCorrSym} exceeds ${maxPairCap.toFixed(2)}`;
  }

  const maxCorrRiskPct = Number(s.max_portfolio_corr_risk_pct ?? 0);
  if (allowed && maxCorrRiskPct > 0 && eq > 0 && projDivPct > maxCorrRiskPct) {
    allowed = false;
    reason = `correlated portfolio stop risk ${projDivPct.toFixed(2)}% > cap ${maxCorrRiskPct.toFixed(2)}%`;
  }

  return {
    allowed,
    reason,
    corr_scale: corrScale,
    max_pairwise_corr_with_same_side: maxSignedCorr,
    max_pairwise_corr_symbol: maxCorrSym,
    projected_diversified_risk_usd: round(projDivRisk, 2),
    projected_diversified_risk_pct: round(projDivPct, 3),
    projected_var_95_usd: round(projVar95, 2),
    sufficient_history: corr.sufficient_history,
    snapshot_before: before,
  };
}
