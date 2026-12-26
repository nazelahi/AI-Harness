import type { Settings } from "./config.ts";
import { detectMarketRegime } from "./regime.ts";
import type { Bar, MarketStore, SymbolState } from "./store.ts";

export const TF_LABEL: Record<string, string> = {
  "1": "1m",
  "5": "5m",
  "15": "15m",
  "60": "1h",
  "240": "4h",
};

export const BRACKET_IDS = ["target_first", "stop_first", "neither"];
export const RETURN_BIN_IDS = ["huge_down", "big_down", "small_down", "flat", "small_up", "big_up", "huge_up"];
export const REGIME_IDS = [
  "trend_up/normal_vol",
  "trend_down/normal_vol",
  "trend_up/high_vol",
  "trend_down/high_vol",
  "range/low_vol",
  "range/normal_vol",
  "squeeze/low_vol",
  "chop_turbulent/extreme_vol",
];

export function normalizeProbs<T extends string>(raw: Record<string, number>, keys: readonly T[]): Record<T, number> {
  const out = {} as Record<T, number>;
  let sum = 0;
  for (const k of keys) {
    const v = Number(raw?.[k]);
    const clean = Number.isFinite(v) && v > 0 ? v : 0;
    out[k] = clean;
    sum += clean;
  }
  if (sum <= 0) {
    const u = Math.round((1 / keys.length) * 10000) / 10000;
    for (const k of keys) out[k] = u;
    return out;
  }
  for (const k of keys) {
    out[k] = Math.round((out[k] / sum) * 10000) / 10000;
  }
  return out;
}

export function ema(values: number[], period: number): number | null {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < period || period <= 0) return null;
  const k = 2 / (period + 1);
  let e = clean.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < clean.length; i++) {
    e = clean[i] * k + e * (1 - k);
  }
  return Number.isFinite(e) ? e : null;
}

export function rsi(closes: number[], period = 14): number | null {
  if (period <= 0 || closes.length < period + 1) return null;
  let start = 0;
  for (let i = closes.length - 1; i >= 0; i--) {
    if (!Number.isFinite(closes[i]) || closes[i] <= 0) {
      start = i + 1;
      break;
    }
  }
  const clean = closes.slice(start);
  if (clean.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = clean[i] - clean[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < clean.length; i++) {
    const d = clean[i] - clean[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export function atr(highs: number[], lows: number[], closes: number[], period = 14): number | null {
  if (closes.length < period + 1 || highs.length !== closes.length || lows.length !== closes.length || period <= 0) return null;
  const trs: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (!Number.isFinite(highs[i]) || !Number.isFinite(lows[i]) || !Number.isFinite(closes[i - 1])) continue;
    const tr = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
    if (Number.isFinite(tr) && tr >= 0) trs.push(tr);
  }
  if (trs.length < period) return null;
  let a = trs.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < trs.length; i++) {
    a = (a * (period - 1) + trs[i]) / period;
  }
  return Number.isFinite(a) ? a : null;
}

export function adx(highs: number[], lows: number[], closes: number[], period = 14): { adx: number; diDiff: number } | null {
  if (closes.length < period * 2 + 1 || highs.length !== closes.length || lows.length !== closes.length || period <= 0) return null;
  const trs: number[] = [];
  const plusDm: number[] = [];
  const minusDm: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (
      !Number.isFinite(highs[i]) ||
      !Number.isFinite(highs[i - 1]) ||
      !Number.isFinite(lows[i]) ||
      !Number.isFinite(lows[i - 1]) ||
      !Number.isFinite(closes[i - 1])
    ) {
      continue;
    }
    const upMove = highs[i] - highs[i - 1];
    const dnMove = lows[i - 1] - lows[i];
    plusDm.push(upMove > dnMove && upMove > 0 ? upMove : 0);
    minusDm.push(dnMove > upMove && dnMove > 0 ? dnMove : 0);
    trs.push(Math.max(highs[i] - lows[i], Math.abs(highs[i] - closes[i - 1]), Math.abs(lows[i] - closes[i - 1])));
  }
  if (trs.length < period * 2) return null;
  let trSum = trs.slice(0, period).reduce((a, b) => a + b, 0);
  let pSum = plusDm.slice(0, period).reduce((a, b) => a + b, 0);
  let mSum = minusDm.slice(0, period).reduce((a, b) => a + b, 0);
  const dxs: number[] = [];
  let lastDiDiff = 0;
  for (let i = period; i < trs.length; i++) {
    trSum = trSum - trSum / period + trs[i];
    pSum = pSum - pSum / period + plusDm[i];
    mSum = mSum - mSum / period + minusDm[i];
    if (trSum > 0) {
      const pdi = (100 * pSum) / trSum;
      const mdi = (100 * mSum) / trSum;
      lastDiDiff = pdi - mdi;
      const denom = pdi + mdi;
      dxs.push(denom > 0 ? (100 * Math.abs(pdi - mdi)) / denom : 0);
    }
  }
  if (dxs.length < period) return null;
  let val = dxs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxs.length; i++) {
    val = (val * (period - 1) + dxs[i]) / period;
  }
  return { adx: val, diDiff: lastDiDiff };
}

export function rangePosition(highs: number[], lows: number[], price: number, lookback: number): number | null {
  if (!highs.length || !lows.length || !Number.isFinite(price)) return null;
  const hs = highs.slice(-lookback).filter((v) => Number.isFinite(v));
  const ls = lows.slice(-lookback).filter((v) => Number.isFinite(v));
  if (!hs.length || !ls.length) return null;
  const h = Math.max(...hs);
  const l = Math.min(...ls);
  if (h <= l) return 0.5;
  return (price - l) / (h - l);
}

export function garchHorizonBp(closes: number[], horizonBars: number): number | null {
  if (closes.length < 30) return null;
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      rets.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  if (rets.length < 25) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const centered = rets.map((r) => r - mean);
  const v0 = centered.reduce((a, b) => a + b * b, 0) / centered.length;
  const alpha = 0.08;
  const beta = 0.88;
  const omega = (1 - alpha - beta) * v0;
  let v = v0;
  for (const r of centered.slice(-120)) {
    v = omega + alpha * r * r + beta * v;
  }
  const sigmaBar = Math.sqrt(Math.max(v, 1e-12));
  return sigmaBar * Math.sqrt(Math.max(1, horizonBars)) * 10000;
}

export function tfBlock(bars: Bar[]) {
  if (bars.length < 25) return null;
  const closes = bars.map((b) => b.c);
  const highs = bars.map((b) => b.h);
  const lows = bars.map((b) => b.l);
  const vols = bars.map((b) => b.v);
  const price = closes[closes.length - 1];
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const e200 = ema(closes, 200);
  const r = rsi(closes, 14);
  const a = atr(highs, lows, closes, 14);
  const d = adx(highs, lows, closes, 14);
  const ret12 = closes.length >= 13 && closes[closes.length - 13] > 0 ? (price / closes[closes.length - 13] - 1) * 100 : null;
  const chg5 = closes.length >= 6 && closes[closes.length - 6] > 0 ? (price / closes[closes.length - 6] - 1) * 100 : null;
  const chg20 = closes.length >= 21 && closes[closes.length - 21] > 0 ? (price / closes[closes.length - 21] - 1) * 100 : null;
  const bbWin = closes.slice(-20);
  const bbMean = bbWin.reduce((acc, v) => acc + v, 0) / bbWin.length;
  const bbStd = Math.sqrt(bbWin.reduce((acc, v) => acc + (v - bbMean) ** 2, 0) / bbWin.length);
  const bbPos = bbStd > 0 ? (price - (bbMean - 2 * bbStd)) / (4 * bbStd) : 0.5;
  const bbWidthPct = bbMean > 0 ? ((4 * bbStd) / bbMean) * 100 : null;
  const v20 = vols.length >= 20 ? vols.slice(-20).reduce((acc, v) => acc + v, 0) / 20 : null;
  const volRatio = v20 && v20 > 0 ? vols[vols.length - 1] / v20 : null;

  // MACD (12, 26, 9) — strictly causal on closed candles
  let macdLine: number | null = null;
  let macdSignal: number | null = null;
  let macdHist: number | null = null;
  if (closes.length >= 35) {
    const k12 = 2 / 13;
    const k26 = 2 / 27;
    let e12 = closes.slice(0, 12).reduce((acc, v) => acc + v, 0) / 12;
    let e26 = closes.slice(0, 26).reduce((acc, v) => acc + v, 0) / 26;
    const macdSeries: number[] = [];
    for (let i = 12; i < 26; i++) e12 = closes[i] * k12 + e12 * (1 - k12);
    macdSeries.push(e12 - e26);
    for (let i = 26; i < closes.length; i++) {
      e12 = closes[i] * k12 + e12 * (1 - k12);
      e26 = closes[i] * k26 + e26 * (1 - k26);
      macdSeries.push(e12 - e26);
    }
    const sigVal = ema(macdSeries, 9);
    const lastMacd = macdSeries[macdSeries.length - 1];
    if (sigVal != null && Number.isFinite(lastMacd)) {
      macdLine = price > 0 ? Math.round(((lastMacd / price) * 100) * 10000) / 10000 : null;
      macdSignal = price > 0 ? Math.round(((sigVal / price) * 100) * 10000) / 10000 : null;
      macdHist = price > 0 ? Math.round((((lastMacd - sigVal) / price) * 100) * 10000) / 10000 : null;
    }
  }

  // Rate of change (10 bars)
  const roc10 = closes.length >= 11 && closes[closes.length - 11] > 0
    ? (price / closes[closes.length - 11] - 1) * 100
    : null;

  // Higher-high / lower-low market structure & S/R distances (causal 20-bar split into prior 10 vs recent 10)
  let structure: "hh_hl" | "lh_ll" | "range" | "mixed" = "mixed";
  let distSwingHighPct: number | null = null;
  let distSwingLowPct: number | null = null;
  if (highs.length >= 20 && lows.length >= 20) {
    const prevHigh = Math.max(...highs.slice(-20, -10));
    const recHigh = Math.max(...highs.slice(-10));
    const prevLow = Math.min(...lows.slice(-20, -10));
    const recLow = Math.min(...lows.slice(-10));
    if (recHigh > prevHigh && recLow > prevLow) structure = "hh_hl";
    else if (recHigh < prevHigh && recLow < prevLow) structure = "lh_ll";
    else if (recHigh <= prevHigh && recLow >= prevLow) structure = "range";
    const h20 = Math.max(prevHigh, recHigh);
    const l20 = Math.min(prevLow, recLow);
    if (price > 0) {
      distSwingHighPct = h20 > 0 ? Math.round(((h20 / price - 1) * 100) * 1000) / 1000 : null;
      distSwingLowPct = l20 > 0 ? Math.round(((price / l20 - 1) * 100) * 1000) / 1000 : null;
    }
  }

  // Volatility expansion / contraction ratio (ATR7 / ATR21)
  const atr7 = atr(highs, lows, closes, 7);
  const atr21 = atr(highs, lows, closes, 21);
  const volExpansionRatio = atr7 != null && atr21 != null && atr21 > 0
    ? Math.round((atr7 / atr21) * 1000) / 1000
    : null;

  // Trend exhaustion score [0..1] combining extreme RSI and stretched EMA20 distance
  let exhaustionScore: number | null = null;
  if (r != null && e20 != null && e20 > 0 && a != null && a > 0) {
    const rsiStretch = Math.max(0, Math.abs(r - 50) - 18) / 32;
    const zDist = Math.abs(price - e20) / (2.5 * a);
    exhaustionScore = Math.round(Math.max(0, Math.min(1, 0.55 * rsiStretch + 0.45 * Math.min(1, zDist))) * 1000) / 1000;
  }

  return {
    close: price,
    return_last_12_bars_pct: ret12 != null ? Math.round(ret12 * 1000) / 1000 : null,
    roc_10_pct: roc10 != null ? Math.round(roc10 * 1000) / 1000 : null,
    price_vs_ema20_pct: e20 ? Math.round(((price / e20 - 1) * 100) * 1000) / 1000 : null,
    price_vs_ema50_pct: e50 ? Math.round(((price / e50 - 1) * 100) * 1000) / 1000 : null,
    price_vs_ema200_pct: e200 ? Math.round(((price / e200 - 1) * 100) * 1000) / 1000 : null,
    ema20_dist_pct: e20 ? Math.round(((price / e20 - 1) * 100) * 1000) / 1000 : null,
    ema50_dist_pct: e50 ? Math.round(((price / e50 - 1) * 100) * 1000) / 1000 : null,
    rsi14: r != null ? Math.round(r * 10) / 10 : null,
    atr14_pct: a && price ? Math.round(((a / price) * 100) * 1000) / 1000 : null,
    adx14: d ? Math.round(d.adx * 10) / 10 : null,
    di_plus_minus_di: d ? Math.round(d.diDiff * 10) / 10 : null,
    macd_pct: macdLine,
    macd_signal_pct: macdSignal,
    macd_hist_pct: macdHist,
    macd_hist: macdHist,
    bollinger_position_0_to_1: Math.round(bbPos * 1000) / 1000,
    bollinger_width_pct: bbWidthPct != null ? Math.round(bbWidthPct * 1000) / 1000 : null,
    vol_expansion_ratio: volExpansionRatio,
    structure,
    dist_to_swing_high_pct: distSwingHighPct,
    dist_to_swing_low_pct: distSwingLowPct,
    trend_exhaustion_score: exhaustionScore,
    volume_vs_20bar_avg: volRatio != null ? Math.round(volRatio * 100) / 100 : null,
    chg_5_bars_pct: chg5 != null ? Math.round(chg5 * 1000) / 1000 : null,
    chg_20_bars_pct: chg20 != null ? Math.round(chg20 * 1000) / 1000 : null,
  };
}

export function returnBinEdgesPct(slBp: number): number[] {
  const s = slBp / 100;
  return [-1.5 * s, -0.75 * s, -0.15 * s, 0.15 * s, 0.75 * s, 1.5 * s].map((v) => Math.round(v * 1000) / 1000);
}

export function binMidpointsR(slBp: number, tpBp: number): number[] {
  const safeSl = Number.isFinite(slBp) && slBp > 0 ? slBp : 1;
  const safeTp = Number.isFinite(tpBp) && tpBp >= 0 ? tpBp : 0;
  const edges = returnBinEdgesPct(safeSl).map((e) => e / (safeSl / 100));
  const step = Math.max(0.4, (safeTp / safeSl) * 0.5);
  return [
    edges[0] - step,
    (edges[0] + edges[1]) / 2,
    (edges[1] + edges[2]) / 2,
    (edges[2] + edges[3]) / 2,
    (edges[3] + edges[4]) / 2,
    (edges[4] + edges[5]) / 2,
    edges[5] + step,
  ];
}

export type BaseRateBucket = "high_vol" | "trend_up" | "trend_down" | "range";

export function regimeToBaseRateBucket(regimeDetail: { trend_state?: string | null; vol_state?: string | null; regime?: string | null } | null | undefined): BaseRateBucket | null {
  if (!regimeDetail) return null;
  const vol = String(regimeDetail.vol_state || "").toLowerCase();
  const trend = String(regimeDetail.trend_state || "").toLowerCase();
  const reg = String(regimeDetail.regime || "").toLowerCase();
  if (vol.includes("high") || vol.includes("extreme") || reg.includes("high_vol")) return "high_vol";
  if (trend.includes("up") || reg.includes("uptrend") || reg === "trend_up") return "trend_up";
  if (trend.includes("down") || reg.includes("downtrend") || reg === "trend_down") return "trend_down";
  if (reg.includes("range") || trend.includes("flat") || trend.includes("neutral") || trend.includes("range")) return "range";
  return null;
}

export interface BaseRatesOptions {
  regimeBucket?: BaseRateBucket | null;
  minConditionedWindows?: number;
  shrinkK?: number;
}

export function baseRates(bars: Bar[], horizon: number, slBp: number, tpBp: number, opts?: BaseRatesOptions) {
  if (bars.length < horizon + 20) return null;
  const sl = slBp / 10000;
  const tp = tpBp / 10000;
  const edges = returnBinEdgesPct(slBp);
  const longCounts = [0, 0, 0]; // target, stop, neither
  const shortCounts = [0, 0, 0];
  const binCounts = new Array(7).fill(0);
  let upCount = 0;
  let bigCount = 0;

  const targetBucket = opts?.regimeBucket ?? null;
  const condLongCounts = [0, 0, 0];
  const condShortCounts = [0, 0, 0];
  const condBinCounts = new Array(7).fill(0);
  let condUpCount = 0;
  let condBigCount = 0;
  let condWindows = 0;

  const startIdx = Math.max(0, bars.length - horizon - 288);

  // Compute causal bar-range volatility series for bucket classification
  const barRanges: number[] = new Array(bars.length).fill(0);
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    barRanges[i] = b.c > 0 ? Math.max(0, (b.h - b.l) / b.c) : 0;
  }
  const avgRange20 = (idx: number): number => {
    const from = Math.max(0, idx - 19);
    let sum = 0;
    let cnt = 0;
    for (let k = from; k <= idx; k++) {
      sum += barRanges[k];
      cnt++;
    }
    return cnt > 0 ? sum / cnt : 0;
  };
  let medianRange = 0;
  if (targetBucket) {
    const sampleRanges: number[] = [];
    for (let i = startIdx; i < bars.length - horizon; i++) {
      sampleRanges.push(avgRange20(i));
    }
    sampleRanges.sort((a, b) => a - b);
    medianRange = sampleRanges.length ? sampleRanges[Math.floor(sampleRanges.length / 2)] : 0;
  }

  let windows = 0;
  for (let i = startIdx; i < bars.length - horizon; i++) {
    const entry = bars[i].c;
    if (!Number.isFinite(entry) || entry <= 0) continue;
    windows++;
    let lOutcome = 2;
    let sOutcome = 2;
    let big = false;
    for (let j = i + 1; j <= i + horizon; j++) {
      const b = bars[j];
      if (Math.abs(b.h / entry - 1) >= sl || Math.abs(b.l / entry - 1) >= sl) big = true;
      if (lOutcome === 2) {
        const hitSl = b.l <= entry * (1 - sl);
        const hitTp = b.h >= entry * (1 + tp);
        if (hitSl && hitTp) lOutcome = 1;
        else if (hitSl) lOutcome = 1;
        else if (hitTp) lOutcome = 0;
      }
      if (sOutcome === 2) {
        const hitSl = b.h >= entry * (1 + sl);
        const hitTp = b.l <= entry * (1 - tp);
        if (hitSl && hitTp) sOutcome = 1;
        else if (hitSl) sOutcome = 1;
        else if (hitTp) sOutcome = 0;
      }
    }
    longCounts[lOutcome]++;
    shortCounts[sOutcome]++;
    if (big) bigCount++;
    const endPx = bars[i + horizon].c;
    const retPct = (endPx / entry - 1) * 100;
    if (endPx > entry) upCount++;
    let bin = 6;
    for (let k = 0; k < edges.length; k++) {
      if (retPct < edges[k]) {
        bin = k;
        break;
      }
    }
    binCounts[bin]++;

    if (targetBucket) {
      const r20 = avgRange20(i);
      const prev12 = i >= 12 ? bars[i - 12].c : bars[0].c;
      const ret12 = prev12 > 0 ? entry / prev12 - 1 : 0;
      let bucket: BaseRateBucket;
      if (medianRange > 0 && r20 > 1.35 * medianRange) bucket = "high_vol";
      else if (ret12 >= 0.8 * sl) bucket = "trend_up";
      else if (ret12 <= -0.8 * sl) bucket = "trend_down";
      else bucket = "range";
      if (bucket === targetBucket) {
        condWindows++;
        condLongCounts[lOutcome]++;
        condShortCounts[sOutcome]++;
        if (big) condBigCount++;
        if (endPx > entry) condUpCount++;
        condBinCounts[bin]++;
      }
    }
  }
  if (!windows) return null;
  const deltas: number[] = [];
  for (let i = 1; i < Math.min(bars.length, 30); i++) {
    const dt = bars[i].t - bars[i - 1].t;
    if (dt > 0) deltas.push(dt);
  }
  deltas.sort((a, b) => a - b);
  const tfMs = deltas.length ? deltas[Math.floor(deltas.length / 2)] : 300_000;
  const lookbackHours = Math.round(((windows + horizon) * tfMs) / 3600_000 * 10) / 10;
  const r3 = (x: number, denom = windows) => Math.round((x / denom) * 1000) / 1000;

  const overall = {
    long_bracket: { target_first: r3(longCounts[0]), stop_first: r3(longCounts[1]), neither: r3(longCounts[2]) },
    short_bracket: { target_first: r3(shortCounts[0]), stop_first: r3(shortCounts[1]), neither: r3(shortCounts[2]) },
    direction_up: r3(upCount),
    big_move: r3(bigCount),
    return_distribution: Object.fromEntries(RETURN_BIN_IDS.map((id, idx) => [id, r3(binCounts[idx])])),
  };

  const minCond = opts?.minConditionedWindows ?? 12;
  const shrinkK = opts?.shrinkK ?? 25;
  const useCond = Boolean(targetBucket && condWindows >= minCond);
  const condWeight = useCond ? condWindows / (condWindows + shrinkK) : 0;
  const blend = (cVal: number, oVal: number) => Math.round((condWeight * cVal + (1 - condWeight) * oVal) * 1000) / 1000;

  if (!useCond) {
    return {
      lookback_hours: lookbackHours,
      windows,
      ...overall,
      conditioned_bucket: targetBucket,
      conditioned_windows: condWindows,
      conditioned_weight: 0,
    };
  }

  return {
    lookback_hours: lookbackHours,
    windows,
    long_bracket: {
      target_first: blend(condLongCounts[0] / condWindows, longCounts[0] / windows),
      stop_first: blend(condLongCounts[1] / condWindows, longCounts[1] / windows),
      neither: blend(condLongCounts[2] / condWindows, longCounts[2] / windows),
    },
    short_bracket: {
      target_first: blend(condShortCounts[0] / condWindows, shortCounts[0] / windows),
      stop_first: blend(condShortCounts[1] / condWindows, shortCounts[1] / windows),
      neither: blend(condShortCounts[2] / condWindows, shortCounts[2] / windows),
    },
    direction_up: blend(condUpCount / condWindows, upCount / windows),
    big_move: blend(condBigCount / condWindows, bigCount / windows),
    return_distribution: Object.fromEntries(
      RETURN_BIN_IDS.map((id, idx) => [id, blend(condBinCounts[idx] / condWindows, binCounts[idx] / windows)])
    ),
    conditioned_bucket: targetBucket,
    conditioned_windows: condWindows,
    conditioned_weight: Math.round(condWeight * 1000) / 1000,
    unconditioned: overall,
  };
}

export interface CostModelOptions {
  /** Override market type ("futures" | "spot"). Defaults to s.market_type. */
  marketType?: "futures" | "spot";
  /** Override entry mode ("maker" | "taker"). Defaults to s.entry_mode. */
  entryMode?: "maker" | "taker";
  /** Override target exit mode ("market" | "limit_maker"). Defaults to s.target_exit_mode ("market" matches TakeProfitMarket). */
  targetExitMode?: "market" | "limit_maker";
  /** Live bid/ask spread in bps (full spread). When provided, half-spread crossing is applied to market legs only. */
  liveSpreadBp?: number | null;
  /** Expected holding horizon in minutes (used for Futures funding accrual estimate). */
  horizonMin?: number;
  /** Signed expected funding rate (bp per 8h). Positive = longs pay shorts. */
  fundingRateBpPer8h?: number;
  /** Trade side ("long" | "short") for signed funding attribution; omitted uses conservative abs rate. */
  side?: "long" | "short";
  /** Probability [0..1] that a maker entry falls back to market/taker execution (defaults 0 when omitted). */
  makerFallbackProb?: number;
  /** Expected partial fill ratio [0..1] for limit orders (1 = full maker fill; <1 applies taker leg to remainder). */
  partialFillRatio?: number;
  /** Additional execution-cost uncertainty buffer in bp (defaults 0 when omitted). */
  costUncertaintyBp?: number;
}

export interface CostBreakdown {
  market_type: "futures" | "spot";
  entry_mode: "maker" | "taker";
  target_exit_mode: "market" | "limit_maker";
  stop_exit_mode: "market";
  time_exit_mode: "market";
  entry_fee_bp: number;
  entry_slip_bp: number;
  entry_spread_bp: number;
  target_fee_bp: number;
  target_slip_bp: number;
  target_spread_bp: number;
  stop_fee_bp: number;
  stop_slip_bp: number;
  stop_spread_bp: number;
  time_fee_bp: number;
  time_slip_bp: number;
  time_spread_bp: number;
  funding_cost_bp: number;
  maker_fallback_prob: number;
  partial_fill_ratio: number;
  cost_uncertainty_bp: number;
  horizon_min: number;
  cost_realism: boolean;
}

export function computeSpreadCrossingBp(bid1: number, ask1: number, mode: "maker" | "taker" | "market"): number {
  if (mode === "maker") return 0;
  if (!Number.isFinite(bid1) || !Number.isFinite(ask1) || bid1 <= 0 || ask1 <= 0 || ask1 < bid1) return 0;
  const mid = (bid1 + ask1) / 2;
  if (mid <= 0) return 0;
  const halfSpreadBp = (((ask1 - bid1) / mid) * 10000) / 2;
  return Math.round(halfSpreadBp * 1000) / 1000;
}

export function computeCosts(s: Settings, opts: CostModelOptions = {}) {
  // Fees are always charged: a zero-cost EV is always too optimistic.
  // CTB_COST_REALISM=0 drops slippage/spread allowances (estimates), never exchange fees.
  const slip = Boolean(s.cost_realism);
  const marketType: "futures" | "spot" = opts.marketType ?? (s.market_type === "spot" ? "spot" : "futures");
  const entryMode: "maker" | "taker" = opts.entryMode ?? (s.entry_mode === "maker" ? "maker" : "taker");
  // Actual Binance protective TP in placeProtectiveOrders is TakeProfitMarket -> market execution semantics!
  const targetExitMode: "market" | "limit_maker" =
    opts.targetExitMode ?? (s.target_exit_mode === "limit_maker" ? "limit_maker" : "market");

  const makerFeeBp = marketType === "spot" ? (s.spot_maker_fee_bp ?? 10) : s.maker_fee_bp;
  const takerFeeBp = marketType === "spot" ? (s.spot_taker_fee_bp ?? 10) : s.taker_fee_bp;

  const halfSpreadBp =
    slip
      ? opts.liveSpreadBp != null && Number.isFinite(opts.liveSpreadBp) && opts.liveSpreadBp > 0
        ? opts.liveSpreadBp / 2
        : Math.max(0, Number(s.spread_crossing_bp || 0))
      : 0;

  // Entry leg — supports partial-fill & maker-to-market fallback blending when explicitly specified
  const makerFallbackProb = Math.max(0, Math.min(1, Number(opts.makerFallbackProb ?? 0) || 0));
  const partialFillRatio =
    opts.partialFillRatio != null && Number.isFinite(opts.partialFillRatio)
      ? Math.max(0, Math.min(1, opts.partialFillRatio))
      : 1;
  const costUncertaintyBp = Math.max(0, Number(opts.costUncertaintyBp ?? 0) || 0);
  const takerShare = entryMode === "maker" ? Math.max(makerFallbackProb, 1 - partialFillRatio) : 1;
  const makerShare = 1 - takerShare;

  const entryFeeBp = makerShare * makerFeeBp + takerShare * takerFeeBp;
  const entrySlipBp = takerShare * (slip ? Math.max(0, s.slippage_bp) : 0);
  const entrySpreadBp = takerShare * halfSpreadBp;
  const entryCost = entryFeeBp + entrySlipBp + entrySpreadBp;

  // Target exit leg — TakeProfitMarket uses taker fee + slippage + half-spread!
  const targetIsMaker = targetExitMode === "limit_maker";
  const targetTakerShare = targetIsMaker ? makerFallbackProb : 1;
  const targetMakerShare = 1 - targetTakerShare;
  const targetFeeBp = targetMakerShare * makerFeeBp + targetTakerShare * takerFeeBp;
  const targetSlipBp = targetTakerShare * (slip ? Math.max(0, s.target_slip_bp != null ? s.target_slip_bp : s.slippage_bp) : 0);
  const targetSpreadBp = targetTakerShare * halfSpreadBp;
  const targetExit = targetFeeBp + targetSlipBp + targetSpreadBp;

  // Stop exit leg — StopMarket (always market semantics)
  const stopFeeBp = takerFeeBp;
  const stopSlipBp = slip ? Math.max(0, s.stop_slip_bp) : 0;
  const stopSpreadBp = halfSpreadBp;
  const stopExit = stopFeeBp + stopSlipBp + stopSpreadBp;

  // Time exit leg — market reduce-only exit
  const timeFeeBp = takerFeeBp;
  const timeSlipBp = slip ? Math.max(0, s.time_exit_slip_bp) : 0;
  const timeSpreadBp = halfSpreadBp;
  const timeExit = timeFeeBp + timeSlipBp + timeSpreadBp;

  // Futures funding cost accrued over expected holding horizon (8h = 480m intervals)
  const horizonMin =
    opts.horizonMin != null && Number.isFinite(opts.horizonMin) && opts.horizonMin > 0
      ? opts.horizonMin
      : Math.max(1, (s.horizon_bars || 1) * (s.decision_tf_minutes || 5));
  const rawFundRate =
    opts.fundingRateBpPer8h != null && Number.isFinite(opts.fundingRateBpPer8h)
      ? opts.fundingRateBpPer8h
      : Number(s.futures_funding_rate_bp || 0);
  const signedFundRate =
    marketType === "futures"
      ? opts.side === "long"
        ? Math.max(0, rawFundRate)
        : opts.side === "short"
          ? Math.max(0, -rawFundRate)
          : Math.abs(rawFundRate)
      : 0;
  const fundingCostBp = marketType === "futures" ? signedFundRate * (horizonMin / 480) : 0;

  const r2 = (v: number) => Math.round(v * 100) / 100;
  const breakdown: CostBreakdown = {
    market_type: marketType,
    entry_mode: entryMode,
    target_exit_mode: targetExitMode,
    stop_exit_mode: "market",
    time_exit_mode: "market",
    entry_fee_bp: r2(entryFeeBp),
    entry_slip_bp: r2(entrySlipBp),
    entry_spread_bp: r2(entrySpreadBp),
    target_fee_bp: r2(targetFeeBp),
    target_slip_bp: r2(targetSlipBp),
    target_spread_bp: r2(targetSpreadBp),
    stop_fee_bp: r2(stopFeeBp),
    stop_slip_bp: r2(stopSlipBp),
    stop_spread_bp: r2(stopSpreadBp),
    time_fee_bp: r2(timeFeeBp),
    time_slip_bp: r2(timeSlipBp),
    time_spread_bp: r2(timeSpreadBp),
    funding_cost_bp: r2(fundingCostBp),
    maker_fallback_prob: r2(makerFallbackProb),
    partial_fill_ratio: r2(partialFillRatio),
    cost_uncertainty_bp: r2(costUncertaintyBp),
    horizon_min: r2(horizonMin),
    cost_realism: slip,
  };

  return {
    entry_bp: r2(entryCost),
    target_bp: r2(entryCost + targetExit + fundingCostBp + costUncertaintyBp),
    stop_bp: r2(entryCost + stopExit + fundingCostBp + costUncertaintyBp),
    neither_bp: r2(entryCost + timeExit + fundingCostBp + costUncertaintyBp),
    round_trip_bp: r2(entryCost + stopExit + fundingCostBp + costUncertaintyBp),
    funding_bp: r2(fundingCostBp),
    uncertainty_bp: r2(costUncertaintyBp),
    breakdown,
  };
}

export function bracketGeometry(st: SymbolState, s: Settings) {
  const decBars = st.closedBars(s.decision_tf);
  const atrBars = st.closedBars(s.atr_tf);
  const tfMin = s.decision_tf_minutes;
  const bid1 = st.bids?.[0]?.[0] || Number(st.ticker?.bid1Price || 0);
  const ask1 = st.asks?.[0]?.[0] || Number(st.ticker?.ask1Price || 0);
  const hasBbo = bid1 > 0 && ask1 > 0 && ask1 >= bid1;
  const mid = hasBbo ? (bid1 + ask1) / 2 : Number(st.ticker?.lastPrice || 0);
  const liveSpreadBp = hasBbo && mid > 0 ? ((ask1 - bid1) / mid) * 10000 : undefined;
  const rawFundRate = Number(st.ticker?.fundingRate);
  const fundingRateBpPer8h = Number.isFinite(rawFundRate) ? rawFundRate * 10000 : undefined;
  const costOpts = { liveSpreadBp, fundingRateBpPer8h };
  let costs = computeCosts(s, costOpts);
  let horizonBars = s.horizon_bars;
  let slBp = s.min_sl_bp;
  let tpBp = slBp * (s.tp_atr / Math.max(0.1, s.sl_atr));
  let sigmaBp: number | null = null;
  let atrPct: number | null = null;
  let extended = false;

  if (atrBars.length >= 20) {
    const a = atr(
      atrBars.map((b) => b.h),
      atrBars.map((b) => b.l),
      atrBars.map((b) => b.c)
    );
    if (a && atrBars[atrBars.length - 1].c > 0) {
      atrPct = (a / atrBars[atrBars.length - 1].c) * 100;
    }
  }

  if (s.bracket_mode === "vol") {
    const closes = decBars.map((b) => b.c);
    const computeMinSl = (c: ReturnType<typeof computeCosts>) => {
      const minStopCost = s.max_cost_r > 0 ? c.stop_bp / s.max_cost_r : s.min_sl_bp_vol;
      return Math.max(s.min_sl_bp_vol, minStopCost);
    };
    let minSl = computeMinSl(costs);
    const maxHorizon = Math.max(s.horizon_bars, Math.round(s.horizon_bars * s.max_horizon_mult));
    let hb = s.horizon_bars;
    let sig = garchHorizonBp(closes, hb);
    if (sig != null && s.auto_horizon) {
      while (sig != null && sig * s.sl_sigma < minSl && hb < maxHorizon) {
        hb = Math.min(maxHorizon, Math.ceil(hb * 1.35));
        sig = garchHorizonBp(closes, hb);
        costs = computeCosts(s, { ...costOpts, horizonMin: hb * tfMin });
        minSl = computeMinSl(costs);
        extended = true;
      }
    }
    horizonBars = hb;
    sigmaBp = sig;
    const rawSl = sig != null ? sig * s.sl_sigma : (atrPct != null ? atrPct * 100 * s.sl_atr : s.min_sl_bp);
    slBp = Math.min(Math.max(rawSl, minSl), s.max_sl_bp);
    tpBp = slBp * s.reward_risk;
  } else {
    const rawSl = atrPct != null ? atrPct * 100 * s.sl_atr : s.min_sl_bp;
    slBp = Math.min(Math.max(rawSl, s.min_sl_bp), s.max_sl_bp);
    tpBp = slBp * (s.tp_atr / Math.max(0.1, s.sl_atr));
  }

  const costs_long = computeCosts(s, { ...costOpts, horizonMin: horizonBars * tfMin, side: "long" });
  const costs_short = computeCosts(s, { ...costOpts, horizonMin: horizonBars * tfMin, side: "short" });

  return {
    mode: s.bracket_mode,
    sl_bp: Math.round(slBp * 10) / 10,
    tp_bp: Math.round(tpBp * 10) / 10,
    horizon_bars: horizonBars,
    horizon_min: horizonBars * tfMin,
    sigma_bp: sigmaBp != null ? Math.round(sigmaBp * 10) / 10 : null,
    atr_pct: atrPct != null ? Math.round(atrPct * 1000) / 1000 : null,
    extended,
    costs,
    costs_long,
    costs_short,
  };
}

export function buildQuestions(slBp: number, tpBp: number, horizonMin: number) {
  const sl = (slBp / 100).toFixed(2);
  const tp = (tpBp / 100).toFixed(2);
  const edges = returnBinEdgesPct(slBp);
  const lo = ["-infinity", ...edges.map((e) => e.toFixed(2))];
  const hi = [...edges.map((e) => e.toFixed(2)), "+infinity"];
  const anchor =
    "Anchor on historical_base_rates: move away from them only insofar as specific evidence in the state justifies; if the evidence is mixed or weak, stay close to them.";

  const returnCriteria: Record<string, string> = {};
  for (let i = 0; i < 7; i++) {
    returnCriteria[RETURN_BIN_IDS[i]] = `Price change from last_price to the price ${horizonMin} minutes later is in [${lo[i]}%, ${hi[i]}%).`;
  }

  return {
    long_bracket: {
      type: "choice",
      instructions: `A LONG is opened at last_price now, with a stop ${sl}% below entry and a target ${tp}% above entry (see trade_plan). Using all the evidence in the state, which is touched first within the next ${horizonMin} minutes? ${anchor} (key: long_bracket)`,
      criteria: {
        target_first: `Price rises ${tp}% above entry before it falls ${sl}% below entry, within ${horizonMin} minutes.`,
        stop_first: `Price falls ${sl}% below entry before it rises ${tp}% above entry, within ${horizonMin} minutes.`,
        neither: `Price stays between -${sl}% and +${tp}% of entry for the full ${horizonMin} minutes.`,
      },
    },
    short_bracket: {
      type: "choice",
      instructions: `A SHORT is opened at last_price now, with a stop ${sl}% above entry and a target ${tp}% below entry (see trade_plan). Using all the evidence in the state, which is touched first within the next ${horizonMin} minutes? ${anchor} (key: short_bracket)`,
      criteria: {
        target_first: `Price falls ${tp}% below entry before it rises ${sl}% above entry, within ${horizonMin} minutes.`,
        stop_first: `Price rises ${sl}% above entry before it falls ${tp}% below entry, within ${horizonMin} minutes.`,
        neither: `Price stays between -${tp}% and +${sl}% of entry for the full ${horizonMin} minutes.`,
      },
    },
    return_distribution: {
      type: "choice",
      instructions: `Forecast the price change of the instrument over the next ${horizonMin} minutes, measured from last_price. Probabilities across the intervals represent a predictive distribution, not a trade choice. ${anchor} (key: return_distribution)`,
      criteria: returnCriteria,
    },
    direction: {
      type: "noul",
      instructions: `Will the price ${horizonMin} minutes from now be higher than last_price? ${anchor} (key: price_higher_at_horizon)`,
      criteria: {
        true: `The price ${horizonMin} minutes from now is above last_price.`,
        false: `The price ${horizonMin} minutes from now is at or below last_price.`,
      },
    },
    big_move: {
      type: "noul",
      instructions: `Within the next ${horizonMin} minutes, will price at any point move at least ${sl}% away from last_price in either direction (up or down)? ${anchor} (key: moved_at_least_one_stop_either_way)`,
      criteria: {
        true: `At some point within ${horizonMin} minutes price is at least ${sl}% above or at least ${sl}% below last_price.`,
        false: `Price stays within ${sl}% of last_price in both directions for the full ${horizonMin} minutes.`,
      },
    },
    mean_reversion: {
      type: "noul",
      instructions: `Is price stretched far enough from its short-term averages that, within the next ${horizonMin} minutes, a move back toward the 1h EMA20 is more likely than continuation away from it?`,
      criteria: {
        true: "Price is stretched and a reversion toward the 1h EMA20 is more likely than continuation.",
        false: "Continuation away from the 1h EMA20, or no meaningful stretch.",
      },
    },
    setup_quality: {
      type: "score",
      instructions: `Independent of direction, how clear and tradeable is the current setup for a position held up to ${horizonMin} minutes, given the trend structure across timeframes, order flow, positioning, and costs in trade_plan?`,
      criteria: [
        "No edge: evidence is contradictory or the move is noise relative to costs.",
        "Weak: a slight lean that most traders would not act on.",
        "Moderate: a clear lean with some conflicting signals.",
        "Strong: most timeframes, flow and positioning agree on a direction.",
        "Exceptional: near-unanimous agreement across trend, flow, positioning and context.",
      ],
    },
  };
}

export function buildLiveState(st: SymbolState, store: MarketStore, s: Settings, recentNews: any[] = []) {
  const decBars = st.closedBars(s.decision_tf);
  const price = Number(st.ticker.lastPrice) || decBars[decBars.length - 1]?.c || 0;
  const brk = bracketGeometry(st, s);
  const tfs = s.decision_tf === "1" ? ["1", "5", "15", "60", "240"] : ["5", "15", "60", "240"];
  const trend: Record<string, any> = {};
  for (const tf of tfs) {
    const blk = tfBlock(st.closedBars(tf));
    if (blk) trend[TF_LABEL[tf] || tf] = blk;
  }

  const h1 = st.closedBars("60").slice(-24);
  const rp24 = h1.length
    ? rangePosition(
        h1.map((b) => b.h),
        h1.map((b) => b.l),
        price,
        h1.length
      )
    : null;

  const regimeDetail = detectMarketRegime(st, s, { spreadBp: (() => {
    const b1 = st.bids[0]?.[0] || Number(st.ticker.bid1Price || 0);
    const a1 = st.asks[0]?.[0] || Number(st.ticker.ask1Price || 0);
    const ok = b1 > 0 && a1 > 0 && a1 >= b1;
    const m = ok ? (b1 + a1) / 2 : price;
    return ok && m > 0 ? Math.round(((a1 - b1) / m) * 10000 * 100) / 100 : null;
  })() });
  const regime = regimeDetail.regime;
  const base = baseRates(decBars, brk.horizon_bars, brk.sl_bp, brk.tp_bp, {
    regimeBucket: regimeToBaseRateBucket(regimeDetail),
  });
  const flow5 = st.flowWindow(5);
  const flow15 = st.flowWindow(15);
  const flow60 = st.flowWindow(60);

  const bid1 = st.bids[0]?.[0] || Number(st.ticker.bid1Price || 0);
  const ask1 = st.asks[0]?.[0] || Number(st.ticker.ask1Price || 0);
  const hasBbo = bid1 > 0 && ask1 > 0 && ask1 >= bid1;
  const mid = hasBbo ? (bid1 + ask1) / 2 : price;
  const spreadBp = hasBbo && mid > 0 ? Math.round(((ask1 - bid1) / mid) * 10000 * 100) / 100 : null;
  const bid10 = st.bids.length && mid > 0 ? st.bids.filter(([p]) => mid - p <= mid * 0.001).reduce((a, [p, q]) => a + p * q, 0) : 0;
  const ask10 = st.asks.length && mid > 0 ? st.asks.filter(([p]) => p - mid <= mid * 0.001).reduce((a, [p, q]) => a + p * q, 0) : 0;
  const depth10Usd = st.bids.length && st.asks.length ? Math.round(Math.min(bid10, ask10)) : 0;
  const freshness = st.freshnessSummary();

  const lsLatest = st.ls_ratio[st.ls_ratio.length - 1];
  const lsPrev1h = st.ls_ratio.length >= 13 ? st.ls_ratio[st.ls_ratio.length - 13] : st.ls_ratio[0];
  const lsChg1h = lsLatest && lsPrev1h ? Math.round((lsLatest[1] - lsPrev1h[1]) * 10000) / 10000 : null;
  const oiLatest = st.oi_history[st.oi_history.length - 1];
  const oiPrev1h = st.oi_history.length >= 13 ? st.oi_history[st.oi_history.length - 13] : st.oi_history[0];
  const oiPrev4h = st.oi_history.length >= 49 ? st.oi_history[st.oi_history.length - 49] : st.oi_history[0];
  const oiChg1hPct =
    oiLatest && oiPrev1h && oiPrev1h[1] > 0 ? Math.round(((oiLatest[1] / oiPrev1h[1] - 1) * 100) * 100) / 100 : null;
  const oiChg4hPct =
    oiLatest && oiPrev4h && oiPrev4h[1] > 0 ? Math.round(((oiLatest[1] / oiPrev4h[1] - 1) * 100) * 100) / 100 : null;

  const markPx = Number(st.ticker.markPrice) || price;
  const indexPx = Number(st.ticker.indexPrice) || price;
  const markMinusIndexBp = indexPx > 0 ? Math.round(((markPx / indexPx - 1) * 10000) * 100) / 100 : null;

  const formatFlow = (fw: ReturnType<SymbolState["flowWindow"]>) => {
    const total = fw.buy_usd + fw.sell_usd;
    return {
      ...fw,
      net_taker_flow_usd: fw.cvd_usd,
      taker_buy_share: total > 0 ? Math.round((fw.buy_usd / total) * 10000) / 10000 : 0.5,
    };
  };
  const oldestTradeTs = st.flowCoverageStartTs();
  const streamCoverageMin = oldestTradeTs ? Math.round(((Date.now() - oldestTradeTs) / 60_000) * 10) / 10 : 0;

  const liq15 = st.liqWindow(15);
  const liq60 = st.liqWindow(60);

  const btcBars5 = store.state.BTCUSDT?.closedBars("5") || [];
  const btcNow = btcBars5.length ? btcBars5[btcBars5.length - 1].c : null;
  const btc1h = btcBars5.length >= 13 ? btcBars5[btcBars5.length - 13].c : null;
  const btc4h = btcBars5.length >= 49 ? btcBars5[btcBars5.length - 49].c : null;

  const hourUtc = new Date().getUTCHours();
  const session = sessionOf(hourUtc);
  const events = detectEvents(st, brk, flow15, oiChg1hPct);

  // Aggregate real large-trade prints from the last 15m (never fabricated)
  const ltCutoffMs = Date.now() - 15 * 60_000;
  let ltBuyUsd = 0;
  let ltSellUsd = 0;
  let ltCount = 0;
  for (const lt of st.large_trades || []) {
    if (lt[0] < ltCutoffMs) continue;
    ltCount++;
    if (lt[1] === "Buy") ltBuyUsd += Number(lt[4] || 0);
    else ltSellUsd += Number(lt[4] || 0);
  }
  const liquidityDeterioration =
    spreadBp != null && s.max_spread_bp > 0
      ? Math.round((spreadBp / s.max_spread_bp) * 1000) / 1000
      : null;

  const isSpot = s.market_type === "spot";
  const state: Record<string, any> = {
    instrument: isSpot ? `${st.symbol} spot pair` : `${st.symbol} USDT-margined perpetual swap`,
    market_type: isSpot ? "spot" : "futures",
    candles_finalized: true,
    as_of_utc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    decision_timeframe: TF_LABEL[s.decision_tf] || s.decision_tf,
    last_price: price,
    range_position_24h_0_to_1: rp24 != null ? Math.round(rp24 * 100) / 100 : null,
    trend_by_timeframe: trend,
    order_flow: {
      last_5m: formatFlow(flow5),
      last_15m: formatFlow(flow15),
      last_60m: formatFlow(flow60),
      stream_coverage_minutes: streamCoverageMin,
      large_trade_activity_15m: {
        available: (st.large_trades?.length ?? 0) > 0,
        buy_usd: Math.round(ltBuyUsd),
        sell_usd: Math.round(ltSellUsd),
        net_usd: Math.round(ltBuyUsd - ltSellUsd),
        count: ltCount,
      },
    },
    order_book: {
      available: st.bids.length > 0 && st.asks.length > 0,
      spread_bp: spreadBp,
      bid_depth_within_10bp_usd: Math.round(bid10),
      ask_depth_within_10bp_usd: Math.round(ask10),
      depth_10bp_usd: depth10Usd,
      liquidity_deterioration_ratio: liquidityDeterioration,
      imbalance_top5:
        st.bids.length && st.asks.length
          ? Math.round(
              ((sumNotional(st.bids.slice(0, 5)) - sumNotional(st.asks.slice(0, 5))) /
                Math.max(1, sumNotional(st.bids.slice(0, 5)) + sumNotional(st.asks.slice(0, 5)))) *
                1000
            ) / 1000
          : null,
    },
    derivatives: {
      funding_rate_bp: st.ticker.fundingRate != null ? Math.round(Number(st.ticker.fundingRate) * 10000 * 100) / 100 : null,
      mark_minus_index_bp: markMinusIndexBp,
      open_interest_change_1h_pct: oiChg1hPct,
      open_interest_change_4h_pct: oiChg4hPct,
      oi_change_1h_pct: oiChg1hPct,
      accounts_long_share: lsLatest ? Math.round(lsLatest[1] * 1000) / 1000 : null,
      accounts_long_share_change_1h: lsChg1h,
      long_liquidations_15m_usd: liq15.long_liq_usd,
      short_liquidations_15m_usd: liq15.short_liq_usd,
      long_liquidations_60m_usd: liq60.long_liq_usd,
      short_liquidations_60m_usd: liq60.short_liq_usd,
      liquidations_15m: liq15,
      freshness,
    },
    cross_market: {
      btc_return_1h_pct: btcNow && btc1h ? Math.round(((btcNow / btc1h - 1) * 100) * 100) / 100 : undefined,
      btc_return_4h_pct: btcNow && btc4h ? Math.round(((btcNow / btc4h - 1) * 100) * 100) / 100 : undefined,
    },
    market_regime: {
      regime,
      trend_state: regimeDetail.trend_state,
      vol_state: regimeDetail.vol_state,
      confidence: regimeDetail.confidence,
      efficiency_ratio: regimeDetail.efficiency_ratio,
      vol_percentile: regimeDetail.vol_percentile,
      compression_ratio: regimeDetail.compression_ratio,
      micro_stress_score: regimeDetail.micro_stress_score,
      summary: regimeDetail.summary,
      session,
      events,
    },
    macro_context: {
      fear_greed: store.context.fear_greed,
      macro: store.context.macro,
    },
    historical_base_rates: base
      ? {
          what_this_is:
            base.conditioned_weight && base.conditioned_bucket
              ? `Regime-conditioned base rates (${base.conditioned_bucket}, ${base.conditioned_windows} matched windows, weight ${base.conditioned_weight}) shrunk toward overall ${base.lookback_hours}h baseline (${base.windows} windows).`
              : `How often each outcome actually happened for this exact bracket and horizon over ${base.lookback_hours}h (${base.windows} windows).`,
          long_bracket: base.long_bracket,
          short_bracket: base.short_bracket,
          direction_up: base.direction_up,
          big_move: base.big_move,
          return_distribution: base.return_distribution,
          ...(base.conditioned_bucket ? { conditioned_bucket: base.conditioned_bucket, conditioned_windows: base.conditioned_windows, conditioned_weight: base.conditioned_weight } : {}),
        }
      : null,
    trade_plan: {
      entry: s.entry_mode === "maker" ? "post-only limit at best bid/ask" : "capped IOC taker order",
      long_stop_pct_below_entry: Math.round((brk.sl_bp / 100) * 1000) / 1000,
      long_target_pct_above_entry: Math.round((brk.tp_bp / 100) * 1000) / 1000,
      short_stop_pct_above_entry: Math.round((brk.sl_bp / 100) * 1000) / 1000,
      short_target_pct_below_entry: Math.round((brk.tp_bp / 100) * 1000) / 1000,
      max_holding_minutes: brk.horizon_min,
      round_trip_cost_pct: Math.round((brk.costs.round_trip_bp / 100) * 1000) / 1000,
    },
    ...(recentNews.length
      ? {
          news_context: recentNews.slice(0, 5).map((nf) => ({
            source: nf.source,
            title: nf.title,
            impact: nf.impact,
            sentiment: nf.sentiment,
            summary: nf.summary,
            affected: nf.affected_symbols,
            age_min: nf.published_ts ? Math.max(0, Math.round((Date.now() / 1000 - nf.published_ts) / 60)) : null,
          })),
        }
      : {}),
  };

  return {
    ts: Date.now() / 1000,
    state,
    meta: {
      symbol: st.symbol,
      price,
      sl_bp: brk.sl_bp,
      tp_bp: brk.tp_bp,
      cost_bp: brk.costs.round_trip_bp,
      horizon_bars: brk.horizon_bars,
      horizon_min: brk.horizon_min,
      sigma_bp: brk.sigma_bp,
      atr_pct: brk.atr_pct,
      bracket: {
        ...brk,
        sigma_horizon_bp: brk.sigma_bp,
        cost_floor_bound: brk.extended,
      },
      costs: {
        ...brk.costs,
        time_bp: brk.costs.neither_bp,
        entry_mode: s.entry_mode,
      },
      costs_long: {
        ...brk.costs_long,
        time_bp: brk.costs_long.neither_bp,
        entry_mode: s.entry_mode,
      },
      costs_short: {
        ...brk.costs_short,
        time_bp: brk.costs_short.neither_bp,
        entry_mode: s.entry_mode,
      },
      base_rates: base,
      regime,
      regime_detail: regimeDetail,
      session,
      hour_utc: hourUtc,
      events,
      depth10_usd: depth10Usd,
      flow_score: flow15.imbalance,
      freshness,
    },
  };
}

function sumNotional(levels: [number, number][]): number {
  return levels.reduce((a, [p, q]) => a + p * q, 0);
}

export function sessionOf(hourUtc: number): string {
  if (hourUtc < 7) return "asia";
  if (hourUtc < 13) return "europe";
  if (hourUtc < 20) return "us";
  return "late_us";
}

function detectEvents(st: SymbolState, brk: any, flow15: any, oiChg1h: number | null): string[] {
  const ev: string[] = [];
  if (Math.abs(flow15.imbalance) >= 0.25) ev.push("flow_imbalance");
  if (st.liqWindow(15).total_usd >= 100_000) ev.push("liq_spike");
  if (oiChg1h != null && Math.abs(oiChg1h) >= 2.0) ev.push("oi_surge");
  if (brk.extended) ev.push("vol_compression");
  return ev.length ? ev : ["none"];
}

export function bracketEv(probs: Record<string, number>, slBp: number, tpBp: number, costs: ReturnType<typeof computeCosts>): number {
  const norm = normalizeProbs(probs, BRACKET_IDS as readonly ("target_first" | "stop_first" | "neither")[]);
  const safeSl = Math.max(1, slBp);
  const rr = tpBp / safeSl;
  const pT = norm.target_first;
  const pS = norm.stop_first;
  const pN = norm.neither;
  const gross = pT * rr - pS * 1.0;
  const expectedCostBp = pT * costs.target_bp + pS * costs.stop_bp + pN * costs.neither_bp;
  return gross - expectedCostBp / safeSl;
}

export interface ReturnDistributionRisk {
  expected_r: number;
  cvar_tail_r: number;
  adverse_tail_prob: number;
  favorable_tail_prob: number;
  skew_penalty_r: number;
  implied_p_up: number;
}

export function evaluateReturnDistributionRisk(
  probs: Record<string, number>,
  slBp: number,
  tpBp: number,
  side: "long" | "short"
): ReturnDistributionRisk {
  const norm = normalizeProbs(probs, RETURN_BIN_IDS as readonly string[]);
  const mids = binMidpointsR(slBp, tpBp);
  const pVec = RETURN_BIN_IDS.map((id) => norm[id] ?? 0);
  const signedMids = side === "long" ? mids : mids.slice().reverse().map((m) => -m);
  const signedProbs = side === "long" ? pVec : pVec.slice().reverse();

  const expectedR = pVec.reduce((acc, p, i) => acc + p * mids[i], 0);
  const impliedPUp = (norm.small_up ?? 0) + (norm.big_up ?? 0) + (norm.huge_up ?? 0);

  // Expected return across the worst 15% probability mass (CVaR in R)
  const tailBudget = 0.15;
  let remaining = tailBudget;
  let tailSum = 0;
  for (let i = 0; i < signedProbs.length && remaining > 0; i++) {
    const take = Math.min(remaining, signedProbs[i]);
    if (take > 0) {
      tailSum += take * signedMids[i];
      remaining -= take;
    }
  }
  const cvarTailR = tailBudget > remaining ? tailSum / (tailBudget - remaining) : 0;

  // Tail asymmetry: extreme adverse bin (>=1.5R against) vs extreme favorable bin
  const adverseTailProb = signedProbs[0] ?? 0;
  const favorableTailProb = signedProbs[signedProbs.length - 1] ?? 0;
  let skewPenaltyR = 0;
  if (adverseTailProb > 0.15 && adverseTailProb > 1.8 * Math.max(0.01, favorableTailProb)) {
    skewPenaltyR = Math.min(0.15, Math.max(0, (adverseTailProb - 0.15) * 0.75));
  }

  const r4 = (x: number) => Math.round(x * 10000) / 10000;
  return {
    expected_r: r4(expectedR),
    cvar_tail_r: r4(cvarTailR),
    adverse_tail_prob: r4(adverseTailProb),
    favorable_tail_prob: r4(favorableTailProb),
    skew_penalty_r: r4(skewPenaltyR),
    implied_p_up: r4(impliedPUp),
  };
}
