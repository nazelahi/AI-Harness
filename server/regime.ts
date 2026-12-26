import type { Settings } from "./config.ts";
import { atr, garchHorizonBp, tfBlock } from "./quant.ts";
import type { Bar, SymbolState } from "./store.ts";

export type RegimeTrendState =
  | "trend_up"
  | "trend_down"
  | "breakout"
  | "reversal"
  | "range"
  | "squeeze"
  | "chop_turbulent";

export type RegimeVolState =
  | "low_vol"
  | "normal_vol"
  | "high_vol"
  | "extreme_vol";

export interface RegimeDetectionResult {
  regime: string;
  trend_state: RegimeTrendState;
  vol_state: RegimeVolState;
  confidence: number;
  trend_score: number;
  efficiency_ratio: number;
  vol_percentile: number;
  garch_vol_ratio: number;
  compression_ratio: number;
  micro_stress_score: number;
  summary: string;
  components: {
    dec_adx14: number | null;
    h1_adx14: number | null;
    dec_ema20_dist_pct: number | null;
    h1_ema20_dist_pct: number | null;
    h1_ema50_dist_pct: number | null;
    spread_bp: number | null;
    oi_change_1h_pct: number | null;
    liq_60m_usd: number | null;
    sample_bars: number;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round(v: number, digits = 3): number {
  const s = Math.pow(10, digits);
  return Math.round(v * s) / s;
}

/**
 * Kaufman Efficiency Ratio over the trailing `window` bars:
 * |Close[t] - Close[t-N]| / Sum(|Close[i] - Close[i-1]|).
 * Near 1.0 = clean directional move; near 0.0 = mean-reverting chop.
 */
export function kaufmanEfficiencyRatio(closes: number[], window = 20): number {
  if (closes.length < Math.max(5, window + 1)) return 0.35;
  const slice = closes.slice(-window - 1);
  const net = Math.abs(slice[slice.length - 1] - slice[0]);
  let path = 0;
  for (let i = 1; i < slice.length; i++) {
    path += Math.abs(slice[i] - slice[i - 1]);
  }
  if (path <= 0) return 0;
  return clamp(net / path, 0, 1);
}

/**
 * Rolling realized log-return volatility percentile (empirical CDF rank in [0, 1])
 * plus GARCH conditional-to-unconditional vol ratio.
 */
export function realizedVolatilityProfile(closes: number[], horizonBars = 24): {
  volPercentile: number;
  garchRatio: number;
} {
  if (closes.length < 35) return { volPercentile: 0.5, garchRatio: 1.0 };

  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i - 1] > 0 && closes[i] > 0) {
      rets.push(Math.log(closes[i] / closes[i - 1]));
    }
  }
  if (rets.length < 30) return { volPercentile: 0.5, garchRatio: 1.0 };

  const win = 16;
  const rollingStds: number[] = [];
  for (let i = win; i <= rets.length; i++) {
    const seg = rets.slice(i - win, i);
    const mean = seg.reduce((a, b) => a + b, 0) / win;
    const varSum = seg.reduce((a, b) => a + (b - mean) * (b - mean), 0) / win;
    rollingStds.push(Math.sqrt(Math.max(1e-12, varSum)));
  }

  const currentStd = rollingStds[rollingStds.length - 1];
  let below = 0;
  for (const s of rollingStds) {
    if (s <= currentStd) below++;
  }
  const volPercentile = rollingStds.length > 0 ? below / rollingStds.length : 0.5;

  const meanAll = rets.reduce((a, b) => a + b, 0) / rets.length;
  const uncondStd = Math.sqrt(
    Math.max(1e-12, rets.reduce((a, b) => a + (b - meanAll) * (b - meanAll), 0) / rets.length)
  );
  const garchBp = garchHorizonBp(closes, Math.max(1, horizonBars));
  const uncondBp = uncondStd * Math.sqrt(Math.max(1, horizonBars)) * 10000;
  const garchRatio = garchBp != null && uncondBp > 0 ? clamp(garchBp / uncondBp, 0.25, 4.0) : 1.0;

  return {
    volPercentile: clamp(volPercentile, 0, 1),
    garchRatio,
  };
}

/**
 * Short ATR / Baseline ATR ratio (< 0.72 signals volatility squeeze/compression).
 */
export function atrCompressionRatio(bars: Bar[]): number {
  if (bars.length < 36) return 1.0;
  const highs = bars.map((b) => b.h);
  const lows = bars.map((b) => b.l);
  const closes = bars.map((b) => b.c);
  const shortAtr = atr(highs, lows, closes, 7);
  const longAtr = atr(highs, lows, closes, 28);
  if (!shortAtr || !longAtr || longAtr <= 0) return 1.0;
  return clamp(shortAtr / longAtr, 0.2, 3.0);
}

/**
 * Multi-factor market regime classifier combining:
 * - Multi-timeframe trend alignment & ADX14 / DI spread
 * - Kaufman Efficiency Ratio (trend cleanliness vs chop)
 * - Empirical rolling volatility percentile & GARCH(1,1) conditional vol spike ratio
 * - ATR(7)/ATR(28) squeeze compression detection
 * - Orderbook spread/liquidity & derivatives (OI 1h delta, liquidations) stress score
 */
export function detectMarketRegime(
  st: SymbolState,
  s: Settings,
  opts: { spreadBp?: number | null } = {}
): RegimeDetectionResult {
  const decBars = st.closedBars(s.decision_tf);
  const h1Bars = st.closedBars("60");
  const h4Bars = st.closedBars("240");

  const decTrend = tfBlock(decBars);
  const h1Trend = tfBlock(h1Bars);
  const h4Trend = tfBlock(h4Bars);

  const closes = decBars.map((b) => b.c);
  const er = kaufmanEfficiencyRatio(closes, 20);
  const { volPercentile, garchRatio } = realizedVolatilityProfile(closes, s.horizon_bars || 24);
  const compression = atrCompressionRatio(decBars);

  const decEma20 = decTrend?.ema20_dist_pct ?? null;
  const h1Ema20 = h1Trend?.ema20_dist_pct ?? null;
  const h1Ema50 = h1Trend?.ema50_dist_pct ?? null;
  const h4Ema20 = h4Trend?.ema20_dist_pct ?? null;
  const decAdx = decTrend?.adx14 ?? null;
  const h1Adx = h1Trend?.adx14 ?? null;

  // Compute microstructure / derivatives stress score [0..1]
  let spreadBp = opts.spreadBp ?? null;
  if (spreadBp == null && Array.isArray(st.bids) && st.bids.length && Array.isArray(st.asks) && st.asks.length) {
    const bb = Number(st.bids[0][0]);
    const ba = Number(st.asks[0][0]);
    if (Number.isFinite(bb) && Number.isFinite(ba) && bb > 0 && ba > 0 && ba >= bb) {
      const mid = (bb + ba) / 2;
      if (mid > 0) spreadBp = ((ba - bb) / mid) * 10000;
    }
  }
  const spreadStress = spreadBp != null && s.max_spread_bp > 0 ? clamp(spreadBp / (s.max_spread_bp * 1.5), 0, 1) : 0;

  let oi1hPct: number | null = null;
  const oiHist = Array.isArray(st.oi_history) ? st.oi_history : [];
  if (oiHist.length >= 2) {
    const latest = oiHist[oiHist.length - 1];
    const latestTs = Number(latest[0]);
    const latestVal = Number(latest[1]);
    const targetTs = latestTs - 3_600_000;
    const prev = oiHist.find((r) => Number(r[0]) >= targetTs) || oiHist[0];
    const prevVal = Number(prev[1]);
    if (prevVal > 0 && Number.isFinite(latestVal)) oi1hPct = ((latestVal - prevVal) / prevVal) * 100;
  }
  const oiStress = oi1hPct != null ? clamp(Math.abs(oi1hPct) / 12, 0, 1) : 0;

  const nowMs = Date.now();
  const cutoff60Ms = nowMs - 3_600_000;
  let liq60 = 0;
  const liqs = Array.isArray(st.liquidations) ? st.liquidations : [];
  for (const l of liqs) {
    const tsMs = Number(l[0]);
    const notional = Number(l[2] || 0);
    if (Number.isFinite(tsMs) && tsMs >= cutoff60Ms && tsMs <= nowMs + 120_000 && Number.isFinite(notional) && notional > 0) {
      liq60 += notional;
    }
  }
  const turn24 = Number(st.ticker?.turnover24h || 0);
  const liqStress = turn24 > 0 ? clamp((liq60 / turn24) * 200, 0, 1) : clamp(liq60 / 5_000_000, 0, 1);

  const microStress = clamp(0.45 * spreadStress + 0.3 * liqStress + 0.25 * oiStress, 0, 1);

  // Classify volatility state
  let volState: RegimeVolState = "normal_vol";
  if (volPercentile >= 0.92 || garchRatio >= 1.75 || microStress >= 0.72) {
    volState = "extreme_vol";
  } else if (volPercentile >= 0.72 || garchRatio >= 1.32) {
    volState = "high_vol";
  } else if (volPercentile <= 0.28 && garchRatio <= 0.92) {
    volState = "low_vol";
  }

  // Signed composite trend score [-1..+1] across available timeframes
  let emaWeightedSum = 0;
  let emaWeightTotal = 0;
  if (decEma20 != null) {
    emaWeightedSum += clamp(decEma20 / 0.8, -1, 1) * 1.0;
    emaWeightTotal += 1.0;
  }
  if (h1Ema20 != null) {
    emaWeightedSum += clamp(h1Ema20 / 1.2, -1, 1) * 1.2;
    emaWeightTotal += 1.2;
  }
  if (h1Ema50 != null) {
    emaWeightedSum += clamp(h1Ema50 / 2.0, -1, 1) * 0.9;
    emaWeightTotal += 0.9;
  }
  if (h4Ema20 != null) {
    emaWeightedSum += clamp(h4Ema20 / 2.5, -1, 1) * 0.8;
    emaWeightTotal += 0.8;
  }
  const emaScore = emaWeightTotal > 0 ? emaWeightedSum / emaWeightTotal : 0;

  const adxBoost = h1Adx != null ? clamp((h1Adx - 16) / 20, 0, 1) : decAdx != null ? clamp((decAdx - 16) / 20, 0, 1) : 0.3;
  const diDir = decTrend?.di_plus_minus_di != null ? clamp(decTrend.di_plus_minus_di / 25, -1, 1) : emaScore;
  const rawTrend = clamp(0.65 * emaScore + 0.35 * diDir, -1, 1);

  // Classify trend state (causal closed-bar metrics only — includes dedicated breakout & reversal)
  const volExpand = compression >= 1.05 && (decTrend?.volume_vs_20bar_avg ?? 0) >= 1.25;
  const cleanStructure = decTrend?.structure === "hh_hl" || decTrend?.structure === "lh_ll";
  const exhaust = Math.max(decTrend?.trend_exhaustion_score ?? 0, h1Trend?.trend_exhaustion_score ?? 0);
  const macdFlipAgainstHtf =
    h1Ema20 != null &&
    Math.abs(h1Ema20) >= 0.45 &&
    decTrend?.macd_hist != null &&
    Math.abs(decTrend.macd_hist) > 0 &&
    Math.sign(decTrend.macd_hist) !== Math.sign(h1Ema20);
  const rocFlipAgainstHtf =
    h1Ema20 != null &&
    decTrend?.roc_10_pct != null &&
    Math.abs(decTrend.roc_10_pct) >= 0.25 &&
    Math.sign(decTrend.roc_10_pct) !== Math.sign(h1Ema20);

  let trendState: RegimeTrendState = "range";
  if (microStress >= 0.72 || (volState === "extreme_vol" && er < 0.14)) {
    trendState = "chop_turbulent";
  } else if (compression < 0.72 && volPercentile < 0.36 && Math.abs(rawTrend) < 0.35) {
    trendState = "squeeze";
  } else if (exhaust >= 0.55 && macdFlipAgainstHtf && rocFlipAgainstHtf && er >= 0.14 && microStress < 0.65) {
    trendState = "reversal";
  } else if (volExpand && cleanStructure && Math.abs(rawTrend) >= 0.42 && er >= 0.32) {
    trendState = "breakout";
  } else if (volState === "extreme_vol" && er < 0.26) {
    trendState = "chop_turbulent";
  } else {
    const directionalStrength = Math.abs(rawTrend) * (0.45 + 0.35 * er + 0.2 * adxBoost);
    const sameSign =
      (decEma20 == null || h1Ema20 == null || Math.sign(decEma20) === Math.sign(h1Ema20)) &&
      Math.abs(decEma20 ?? 0) > 0.08;
    if (directionalStrength >= 0.28 || (sameSign && Math.abs(rawTrend) >= 0.32 && er >= 0.22)) {
      trendState = rawTrend >= 0 ? "trend_up" : "trend_down";
    } else if (volState === "high_vol" && er < 0.18) {
      trendState = "chop_turbulent";
    } else {
      trendState = "range";
    }
  }

  // Canonical regime string (`trend_up/normal_vol`, `breakout/high_vol`, `reversal/normal_vol`, etc.)
  const regime = `${trendState}/${volState}`;

  // Classification confidence based on factor agreement & sample sufficiency
  const sampleFactor = clamp(decBars.length / 80, 0.35, 1);
  const clarity =
    trendState === "trend_up" || trendState === "trend_down"
      ? clamp(0.45 + 0.35 * er + 0.2 * Math.abs(rawTrend), 0.3, 0.98)
      : trendState === "breakout"
        ? clamp(0.55 + 0.25 * er + 0.2 * Math.min(1, (compression - 1) * 1.5), 0.45, 0.96)
        : trendState === "reversal"
          ? clamp(0.5 + 0.3 * exhaust + 0.2 * er, 0.4, 0.94)
          : trendState === "squeeze"
            ? clamp(0.55 + (0.75 - compression) * 0.6, 0.4, 0.95)
            : trendState === "chop_turbulent"
              ? clamp(0.5 + 0.3 * microStress + 0.2 * (1 - er), 0.4, 0.96)
              : clamp(0.5 + 0.3 * (1 - Math.abs(rawTrend)) + 0.2 * (1 - er), 0.35, 0.9);
  const confidence = round(clamp(clarity * sampleFactor, 0.25, 0.99), 3);

  const summaryParts = [
    trendState.replace("_", " "),
    volState.replace("_", " "),
    `ER ${round(er, 2)}`,
    `volP ${Math.round(volPercentile * 100)}th`,
  ];
  if (compression < 0.75) summaryParts.push(`comp ${round(compression, 2)}x`);
  if (microStress >= 0.4) summaryParts.push(`stress ${Math.round(microStress * 100)}%`);

  return {
    regime,
    trend_state: trendState,
    vol_state: volState,
    confidence,
    trend_score: round(rawTrend, 3),
    efficiency_ratio: round(er, 3),
    vol_percentile: round(volPercentile, 3),
    garch_vol_ratio: round(garchRatio, 3),
    compression_ratio: round(compression, 3),
    micro_stress_score: round(microStress, 3),
    summary: summaryParts.join(" · "),
    components: {
      dec_adx14: decAdx,
      h1_adx14: h1Adx,
      dec_ema20_dist_pct: decEma20,
      h1_ema20_dist_pct: h1Ema20,
      h1_ema50_dist_pct: h1Ema50,
      spread_bp: spreadBp != null ? round(spreadBp, 2) : null,
      oi_change_1h_pct: oi1hPct != null ? round(oi1hPct, 2) : null,
      liq_60m_usd: Math.round(liq60),
      sample_bars: decBars.length,
    },
  };
}
