export type StrategyFamily =
  | "TREND_FOLLOWING"
  | "MEAN_REVERSION"
  | "BREAKOUT"
  | "ORDER_FLOW"
  | "DEFENSIVE";

export type CanonicalStrategyRegime =
  | "STRONG_UPTREND"
  | "WEAK_UPTREND"
  | "STRONG_DOWNTREND"
  | "WEAK_DOWNTREND"
  | "RANGE_BOUND"
  | "HIGH_VOLATILITY"
  | "LOW_VOLATILITY"
  | "BREAKOUT"
  | "REVERSAL"
  | "UNKNOWN";

export interface StrategyFeatureBlock {
  close?: number | null;
  return_last_12_bars_pct?: number | null;
  price_vs_ema20_pct?: number | null;
  price_vs_ema50_pct?: number | null;
  price_vs_ema200_pct?: number | null;
  ema20_dist_pct?: number | null;
  ema50_dist_pct?: number | null;
  rsi14?: number | null;
  atr14_pct?: number | null;
  adx14?: number | null;
  di_plus_minus_di?: number | null;
  bollinger_position_0_to_1?: number | null;
  volume_vs_20bar_avg?: number | null;
  chg_5_bars_pct?: number | null;
  chg_20_bars_pct?: number | null;
}

export interface StrategyEvaluationInput {
  symbol: string;
  marketType: string;
  timeframe: string;
  canonicalRegime: CanonicalStrategyRegime;
  rawRegime: string | null;
  regimeDetail: {
    trend_state?: string | null;
    vol_state?: string | null;
    confidence?: number | null;
    trend_score?: number | null;
    efficiency_ratio?: number | null;
    vol_percentile?: number | null;
    garch_vol_ratio?: number | null;
    compression_ratio?: number | null;
    micro_stress_score?: number | null;
    sample_bars?: number | null;
  } | null;
  marketState: Record<string, any> | null;
  decisionTfFeatures: StrategyFeatureBlock | null;
  higherTfFeatures: StrategyFeatureBlock | null;
  orderFlow15m: {
    buy_usd?: number | null;
    sell_usd?: number | null;
    cvd_usd?: number | null;
    imbalance?: number | null;
    trades?: number | null;
    taker_buy_share?: number | null;
  } | null;
  orderBook: {
    available?: boolean;
    spread_bp?: number | null;
    depth_10bp_usd?: number | null;
    imbalance_top5?: number | null;
  } | null;
  derivatives: {
    funding_rate_bp?: number | null;
    open_interest_change_1h_pct?: number | null;
    open_interest_change_4h_pct?: number | null;
    freshness?: {
      ticker_age_s?: number | null;
      book_age_s?: number | null;
      derivs_age_s?: number | null;
      derivs_fresh?: boolean;
    };
  } | null;
  events: string[];
  /** Optional forecast-provided EV estimates (never invented by strategy definitions). */
  evLongR?: number | null;
  evShortR?: number | null;
  setupQuality?: number | null;
  pUp?: number | null;
  config?: Record<string, any>;
}

export interface StrategyEvaluationResult {
  strategyId: string;
  version: string;
  name: string;
  family: StrategyFamily;
  directionalPreference: "LONG" | "SHORT" | "BOTH" | "NEUTRAL" | "NONE";
  suitable: boolean;
  /** Heuristic setup suitability score in [0, 1] computed strictly from present features. */
  setupQuality: number | null;
  /** Always pass-through from validated forecast/EV model; never fabricated. */
  expectedValueR: number | null;
  /** Pass-through calibrated probability if present; never fabricated. */
  confidence: number | null;
  invalidatingConditions: string[];
  rejectionReasons: string[];
  missingData: string[];
  evidence: Record<string, number | string | boolean | null>;
}

export interface StrategyDefinition {
  id: string;
  version: string;
  name: string;
  family: StrategyFamily;
  supportedMarkets: string[];
  supportedSymbols: string[]; // empty = all supported symbols
  supportedTimeframes: string[];
  supportedRegimes: CanonicalStrategyRegime[];
  requiredFeatures: string[];
  evaluate(input: StrategyEvaluationInput): StrategyEvaluationResult;
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function isSpotMarket(marketType: string): boolean {
  const m = String(marketType || "").trim().toLowerCase();
  return m === "spot" || m === "binance-spot";
}

function forecastEvForDirection(
  dir: "LONG" | "SHORT" | "BOTH" | "NEUTRAL" | "NONE",
  evLongR?: number | null,
  evShortR?: number | null
): number | null {
  if (dir === "LONG" && isFiniteNum(evLongR)) return round3(evLongR);
  if (dir === "SHORT" && isFiniteNum(evShortR)) return round3(evShortR);
  return null;
}

function directionalProbForDirection(
  dir: "LONG" | "SHORT" | "BOTH" | "NEUTRAL" | "NONE",
  pUp?: number | null
): number | null {
  if (!isFiniteNum(pUp)) return null;
  if (dir === "LONG") return round3(clamp01(pUp));
  if (dir === "SHORT") return round3(clamp01(1 - pUp));
  return null;
}

export function resolveFeaturePath(input: StrategyEvaluationInput, featurePath: string): unknown {
  switch (featurePath) {
    case "decision_tf.ema20_dist_pct":
      return input.decisionTfFeatures?.ema20_dist_pct;
    case "decision_tf.ema50_dist_pct":
      return input.decisionTfFeatures?.ema50_dist_pct;
    case "decision_tf.adx14":
      return input.decisionTfFeatures?.adx14;
    case "decision_tf.di_plus_minus_di":
      return input.decisionTfFeatures?.di_plus_minus_di;
    case "decision_tf.rsi14":
      return input.decisionTfFeatures?.rsi14;
    case "decision_tf.bollinger_position_0_to_1":
      return input.decisionTfFeatures?.bollinger_position_0_to_1;
    case "decision_tf.return_last_12_bars_pct":
      return input.decisionTfFeatures?.return_last_12_bars_pct;
    case "decision_tf.volume_vs_20bar_avg":
      return input.decisionTfFeatures?.volume_vs_20bar_avg;
    case "decision_tf.atr14_pct":
      return input.decisionTfFeatures?.atr14_pct;
    case "higher_tf.ema20_dist_pct":
      return input.higherTfFeatures?.ema20_dist_pct;
    case "higher_tf.adx14":
      return input.higherTfFeatures?.adx14;
    case "regime.efficiency_ratio":
      return input.regimeDetail?.efficiency_ratio;
    case "regime.compression_ratio":
      return input.regimeDetail?.compression_ratio;
    case "regime.vol_percentile":
      return input.regimeDetail?.vol_percentile;
    case "regime.micro_stress_score":
      return input.regimeDetail?.micro_stress_score;
    case "order_flow.last_15m.imbalance":
      return input.orderFlow15m?.imbalance;
    case "order_flow.last_15m.cvd_usd":
      return input.orderFlow15m?.cvd_usd;
    case "order_flow.last_15m.buy_usd":
      return input.orderFlow15m?.buy_usd;
    case "order_flow.last_15m.sell_usd":
      return input.orderFlow15m?.sell_usd;
    case "order_book.imbalance_top5":
      return input.orderBook?.imbalance_top5;
    case "order_book.spread_bp":
      return input.orderBook?.spread_bp;
    case "order_book.depth_10bp_usd":
      return input.orderBook?.depth_10bp_usd;
    case "derivatives.open_interest_change_1h_pct":
      return input.derivatives?.open_interest_change_1h_pct;
    case "derivatives.funding_rate_bp":
      return input.derivatives?.funding_rate_bp;
    case "market_state.range_position_24h_0_to_1":
      return input.marketState?.range_position_24h_0_to_1;
    default:
      return undefined;
  }
}

function collectMissing(input: StrategyEvaluationInput, required: string[]): string[] {
  const missing: string[] = [];
  for (const path of required) {
    const val = resolveFeaturePath(input, path);
    if (val === undefined || val === null || (typeof val === "number" && !Number.isFinite(val))) {
      missing.push(path);
    }
  }
  return missing;
}

/**
 * A. Trend Following Strategy
 * Uses EMA alignment, ADX14/DI spread, 12-bar momentum, higher-TF agreement, and Kaufman ER.
 */
export const TREND_MOMENTUM_STRATEGY: StrategyDefinition = {
  id: "trend-momentum-v1",
  version: "1.0.0",
  name: "Trend Momentum",
  family: "TREND_FOLLOWING",
  supportedMarkets: ["binance-futures", "futures", "binance-spot", "spot"],
  supportedSymbols: [],
  supportedTimeframes: ["1", "5", "15", "60"],
  supportedRegimes: ["STRONG_UPTREND", "WEAK_UPTREND", "STRONG_DOWNTREND", "WEAK_DOWNTREND", "BREAKOUT"],
  requiredFeatures: [
    "decision_tf.ema20_dist_pct",
    "decision_tf.adx14",
    "decision_tf.di_plus_minus_di",
    "decision_tf.return_last_12_bars_pct",
  ],
  evaluate(input): StrategyEvaluationResult {
    const missingData = collectMissing(input, this.requiredFeatures);
    const invalidatingConditions: string[] = [];
    const rejectionReasons: string[] = [];

    if (missingData.length > 0) {
      const evidence: Record<string, number | string | boolean | null> = {};
      return {
        strategyId: this.id,
        version: this.version,
        name: this.name,
        family: this.family,
        directionalPreference: "NONE",
        suitable: false,
        setupQuality: null,
        expectedValueR: null,
        confidence: null,
        invalidatingConditions,
        rejectionReasons: [`missing required features: ${missingData.join(", ")}`],
        missingData,
        evidence,
      };
    }

    const ema20 = input.decisionTfFeatures!.ema20_dist_pct!;
    const adx = input.decisionTfFeatures!.adx14!;
    const diDiff = input.decisionTfFeatures!.di_plus_minus_di!;
    const mom12 = input.decisionTfFeatures!.return_last_12_bars_pct!;
    const htfEma20 = isFiniteNum(input.higherTfFeatures?.ema20_dist_pct) ? input.higherTfFeatures!.ema20_dist_pct! : null;
    const er = isFiniteNum(input.regimeDetail?.efficiency_ratio) ? input.regimeDetail!.efficiency_ratio! : null;

    if (input.canonicalRegime === "UNKNOWN") {
      rejectionReasons.push("market regime is UNKNOWN");
    } else if (!this.supportedRegimes.includes(input.canonicalRegime)) {
      rejectionReasons.push(`regime ${input.canonicalRegime} unsuitable for trend following`);
    }

    const minAdx = isFiniteNum(input.config?.min_adx) ? Number(input.config!.min_adx) : 18;
    if (adx < minAdx) {
      invalidatingConditions.push(`ADX ${adx.toFixed(1)} below trend threshold ${minAdx}`);
    }

    const bullVotes = (ema20 > 0 ? 1 : 0) + (diDiff > 0 ? 1 : 0) + (mom12 > 0 ? 1 : 0);
    const bearVotes = (ema20 < 0 ? 1 : 0) + (diDiff < 0 ? 1 : 0) + (mom12 < 0 ? 1 : 0);

    let directionalPreference: StrategyEvaluationResult["directionalPreference"] = "NONE";
    if (bullVotes === 3) directionalPreference = "LONG";
    else if (bearVotes === 3) directionalPreference = "SHORT";
    else if (bullVotes === 2 && mom12 > 0 && ema20 > 0) directionalPreference = "LONG";
    else if (bearVotes === 2 && mom12 < 0 && ema20 < 0) directionalPreference = "SHORT";
    else invalidatingConditions.push("EMA/DI/momentum signals conflict");

    const htfAgrees =
      htfEma20 == null ||
      (directionalPreference === "LONG" && htfEma20 >= 0) ||
      (directionalPreference === "SHORT" && htfEma20 <= 0);
    if (!htfAgrees) {
      invalidatingConditions.push(`higher-TF EMA20 (${htfEma20!.toFixed(2)}%) opposes ${directionalPreference}`);
    }

    if (er != null && er < 0.2) {
      invalidatingConditions.push(`low trend efficiency ratio (${er.toFixed(2)})`);
    }
    if (isSpotMarket(input.marketType) && directionalPreference === "SHORT") {
      invalidatingConditions.push("spot market cannot open SHORT directional positions");
    }

    const adxScore = clamp01((adx - 14) / 26);
    const alignScore = directionalPreference === "NONE" ? 0 : (bullVotes === 3 || bearVotes === 3 ? 1 : 0.65);
    const htfScore = htfEma20 == null ? 0.5 : htfAgrees ? 1 : 0.15;
    const erScore = er == null ? 0.5 : clamp01(er / 0.6);
    const setupQuality = round3(clamp01(0.32 * alignScore + 0.26 * adxScore + 0.24 * htfScore + 0.18 * erScore));

    const suitable = rejectionReasons.length === 0 && invalidatingConditions.length === 0 && directionalPreference !== "NONE";
    if (!suitable && rejectionReasons.length === 0 && invalidatingConditions.length > 0) {
      rejectionReasons.push(...invalidatingConditions);
    }

    return {
      strategyId: this.id,
      version: this.version,
      name: this.name,
      family: this.family,
      directionalPreference,
      suitable,
      setupQuality,
      expectedValueR: forecastEvForDirection(directionalPreference, input.evLongR, input.evShortR),
      confidence: directionalProbForDirection(directionalPreference, input.pUp),
      invalidatingConditions,
      rejectionReasons,
      missingData,
      evidence: {
        ema20_dist_pct: ema20 ?? null,
        adx14: adx ?? null,
        di_plus_minus_di: diDiff ?? null,
        return_last_12_bars_pct: mom12 ?? null,
        higher_tf_ema20_dist_pct: htfEma20 ?? null,
        efficiency_ratio: er ?? null,
        htf_agrees: htfAgrees,
      },
    };
  },
};

/**
 * B. Mean Reversion Strategy
 * Uses Bollinger Band position, RSI14, distance from EMA20 mean, and range/volatility conditions.
 * Explicitly rejects strong directional trends.
 */
export const MEAN_REVERSION_STRATEGY: StrategyDefinition = {
  id: "mean-reversion-v1",
  version: "1.0.0",
  name: "Range Mean Reversion",
  family: "MEAN_REVERSION",
  supportedMarkets: ["binance-futures", "futures", "binance-spot", "spot"],
  supportedSymbols: [],
  supportedTimeframes: ["5", "15", "60"],
  supportedRegimes: ["RANGE_BOUND", "LOW_VOLATILITY", "WEAK_UPTREND", "WEAK_DOWNTREND", "REVERSAL"],
  requiredFeatures: [
    "decision_tf.bollinger_position_0_to_1",
    "decision_tf.rsi14",
    "decision_tf.ema20_dist_pct",
    "decision_tf.adx14",
  ],
  evaluate(input): StrategyEvaluationResult {
    const missingData = collectMissing(input, this.requiredFeatures);
    const invalidatingConditions: string[] = [];
    const rejectionReasons: string[] = [];

    if (missingData.length > 0) {
      const evidence: Record<string, number | string | boolean | null> = {};
      return {
        strategyId: this.id,
        version: this.version,
        name: this.name,
        family: this.family,
        directionalPreference: "NONE",
        suitable: false,
        setupQuality: null,
        expectedValueR: null,
        confidence: null,
        invalidatingConditions,
        rejectionReasons: [`missing required features: ${missingData.join(", ")}`],
        missingData,
        evidence,
      };
    }

    const bbPos = input.decisionTfFeatures!.bollinger_position_0_to_1!;
    const rsi = input.decisionTfFeatures!.rsi14!;
    const ema20 = input.decisionTfFeatures!.ema20_dist_pct!;
    const adx = input.decisionTfFeatures!.adx14!;
    const maxAdx = isFiniteNum(input.config?.max_adx) ? Number(input.config!.max_adx) : 28;

    if (input.canonicalRegime === "UNKNOWN") {
      rejectionReasons.push("market regime is UNKNOWN");
    } else if (
      input.canonicalRegime === "STRONG_UPTREND" ||
      input.canonicalRegime === "STRONG_DOWNTREND" ||
      input.canonicalRegime === "BREAKOUT"
    ) {
      rejectionReasons.push(`mean reversion blocked in strong directional/breakout regime ${input.canonicalRegime}`);
    } else if (!this.supportedRegimes.includes(input.canonicalRegime)) {
      rejectionReasons.push(`regime ${input.canonicalRegime} unsuitable for mean reversion`);
    }

    if (adx > maxAdx) {
      invalidatingConditions.push(`ADX ${adx.toFixed(1)} exceeds range limit ${maxAdx}`);
    }

    let directionalPreference: StrategyEvaluationResult["directionalPreference"] = "NONE";
    const stretchedLow = bbPos <= 0.22 && rsi <= 38 && ema20 < 0;
    const stretchedHigh = bbPos >= 0.78 && rsi >= 62 && ema20 > 0;
    if (stretchedLow) directionalPreference = "LONG";
    else if (stretchedHigh) directionalPreference = "SHORT";
    else invalidatingConditions.push(`no stretched reversion setup (BB=${bbPos.toFixed(2)}, RSI=${rsi.toFixed(1)})`);
    if (isSpotMarket(input.marketType) && directionalPreference === "SHORT") {
      invalidatingConditions.push("spot market cannot open SHORT directional positions");
    }

    const stretchScore =
      directionalPreference === "LONG"
        ? clamp01(((0.25 - bbPos) / 0.25) * 0.5 + ((40 - rsi) / 25) * 0.5)
        : directionalPreference === "SHORT"
          ? clamp01(((bbPos - 0.75) / 0.25) * 0.5 + ((rsi - 60) / 25) * 0.5)
          : 0.1;
    const rangeScore = clamp01((maxAdx - adx) / maxAdx);
    const setupQuality = round3(clamp01(0.6 * stretchScore + 0.4 * rangeScore));

    const suitable = rejectionReasons.length === 0 && invalidatingConditions.length === 0 && directionalPreference !== "NONE";
    if (!suitable && rejectionReasons.length === 0 && invalidatingConditions.length > 0) {
      rejectionReasons.push(...invalidatingConditions);
    }

    return {
      strategyId: this.id,
      version: this.version,
      name: this.name,
      family: this.family,
      directionalPreference,
      suitable,
      setupQuality,
      expectedValueR: forecastEvForDirection(directionalPreference, input.evLongR, input.evShortR),
      confidence: directionalProbForDirection(directionalPreference, input.pUp),
      invalidatingConditions,
      rejectionReasons,
      missingData,
      evidence: {
        bollinger_position_0_to_1: bbPos ?? null,
        rsi14: rsi ?? null,
        ema20_dist_pct: ema20 ?? null,
        adx14: adx ?? null,
      },
    };
  },
};

/**
 * C. Volatility Expansion Breakout Strategy
 * Uses compression ratio, volume confirmation, range boundary position, and momentum confirmation.
 */
export const VOL_BREAKOUT_STRATEGY: StrategyDefinition = {
  id: "vol-breakout-v1",
  version: "1.0.0",
  name: "Volatility Expansion Breakout",
  family: "BREAKOUT",
  supportedMarkets: ["binance-futures", "futures", "binance-spot", "spot"],
  supportedSymbols: [],
  supportedTimeframes: ["5", "15", "60"],
  supportedRegimes: ["BREAKOUT", "HIGH_VOLATILITY", "STRONG_UPTREND", "STRONG_DOWNTREND"],
  requiredFeatures: [
    "decision_tf.volume_vs_20bar_avg",
    "decision_tf.return_last_12_bars_pct",
    "regime.compression_ratio",
    "market_state.range_position_24h_0_to_1",
  ],
  evaluate(input): StrategyEvaluationResult {
    const missingData = collectMissing(input, this.requiredFeatures);
    const invalidatingConditions: string[] = [];
    const rejectionReasons: string[] = [];

    if (missingData.length > 0) {
      const evidence: Record<string, number | string | boolean | null> = {};
      return {
        strategyId: this.id,
        version: this.version,
        name: this.name,
        family: this.family,
        directionalPreference: "NONE",
        suitable: false,
        setupQuality: null,
        expectedValueR: null,
        confidence: null,
        invalidatingConditions,
        rejectionReasons: [`missing required features: ${missingData.join(", ")}`],
        missingData,
        evidence,
      };
    }

    const volRatio = input.decisionTfFeatures!.volume_vs_20bar_avg!;
    const mom12 = input.decisionTfFeatures!.return_last_12_bars_pct!;
    const compression = input.regimeDetail!.compression_ratio!;
    const rangePos = Number(input.marketState!.range_position_24h_0_to_1);
    const minVolRatio = isFiniteNum(input.config?.min_vol_ratio) ? Number(input.config!.min_vol_ratio) : 1.15;

    if (input.canonicalRegime === "UNKNOWN") {
      rejectionReasons.push("market regime is UNKNOWN");
    } else if (!this.supportedRegimes.includes(input.canonicalRegime)) {
      rejectionReasons.push(`regime ${input.canonicalRegime} unsuitable for breakout strategy`);
    }

    if (volRatio < minVolRatio) {
      invalidatingConditions.push(`volume ratio ${volRatio.toFixed(2)}x below breakout confirmation ${minVolRatio}x`);
    }

    let directionalPreference: StrategyEvaluationResult["directionalPreference"] = "NONE";
    if (rangePos >= 0.8 && mom12 > 0) directionalPreference = "LONG";
    else if (rangePos <= 0.2 && mom12 < 0) directionalPreference = "SHORT";
    else invalidatingConditions.push(`price not pressing range boundary with momentum (pos=${rangePos.toFixed(2)}, mom=${mom12.toFixed(2)}%)`);
    if (isSpotMarket(input.marketType) && directionalPreference === "SHORT") {
      invalidatingConditions.push("spot market cannot open SHORT directional positions");
    }

    const volScore = clamp01((volRatio - 0.8) / 1.5);
    const boundaryScore = directionalPreference === "LONG" ? clamp01((rangePos - 0.65) / 0.35) : directionalPreference === "SHORT" ? clamp01((0.35 - rangePos) / 0.35) : 0;
    const compScore = compression <= 0.85 ? clamp01((1.0 - compression) / 0.45) : clamp01((compression - 0.85) / 0.6);
    const setupQuality = round3(clamp01(0.4 * volScore + 0.35 * boundaryScore + 0.25 * compScore));

    const suitable = rejectionReasons.length === 0 && invalidatingConditions.length === 0 && directionalPreference !== "NONE";
    if (!suitable && rejectionReasons.length === 0 && invalidatingConditions.length > 0) {
      rejectionReasons.push(...invalidatingConditions);
    }

    return {
      strategyId: this.id,
      version: this.version,
      name: this.name,
      family: this.family,
      directionalPreference,
      suitable,
      setupQuality,
      expectedValueR: forecastEvForDirection(directionalPreference, input.evLongR, input.evShortR),
      confidence: directionalProbForDirection(directionalPreference, input.pUp),
      invalidatingConditions,
      rejectionReasons,
      missingData,
      evidence: {
        volume_vs_20bar_avg: volRatio ?? null,
        return_last_12_bars_pct: mom12 ?? null,
        compression_ratio: compression ?? null,
        range_position_24h: rangePos ?? null,
      },
    };
  },
};

/**
 * D. Order-Flow Imbalance Strategy
 * Strictly requires real order-flow, order-book, OI, and funding features.
 * If any required feature is missing or stale, marks ineligible — never fabricates data.
 */
export const ORDER_FLOW_STRATEGY: StrategyDefinition = {
  id: "order-flow-imbalance-v1",
  version: "1.0.0",
  name: "Order-Flow Imbalance",
  family: "ORDER_FLOW",
  supportedMarkets: ["binance-futures", "futures"],
  supportedSymbols: [],
  supportedTimeframes: ["1", "5", "15"],
  supportedRegimes: [
    "STRONG_UPTREND",
    "WEAK_UPTREND",
    "STRONG_DOWNTREND",
    "WEAK_DOWNTREND",
    "BREAKOUT",
    "REVERSAL",
    "RANGE_BOUND",
  ],
  requiredFeatures: [
    "order_flow.last_15m.imbalance",
    "order_flow.last_15m.cvd_usd",
    "order_book.imbalance_top5",
    "order_book.spread_bp",
    "order_book.depth_10bp_usd",
    "derivatives.open_interest_change_1h_pct",
    "derivatives.funding_rate_bp",
  ],
  evaluate(input): StrategyEvaluationResult {
    const missingData = collectMissing(input, this.requiredFeatures);
    const invalidatingConditions: string[] = [];
    const rejectionReasons: string[] = [];

    if (input.orderBook?.available === false) {
      missingData.push("order_book.available");
    }
    if (input.derivatives?.freshness?.derivs_fresh === false) {
      rejectionReasons.push("derivatives feed is stale");
    }

    if (missingData.length > 0) {
      const evidence: Record<string, number | string | boolean | null> = {};
      return {
        strategyId: this.id,
        version: this.version,
        name: this.name,
        family: this.family,
        directionalPreference: "NONE",
        suitable: false,
        setupQuality: null,
        expectedValueR: null,
        confidence: null,
        invalidatingConditions,
        rejectionReasons: [...rejectionReasons, `missing required order-flow features: ${missingData.join(", ")}`],
        missingData,
        evidence,
      };
    }

    const flowImb = input.orderFlow15m!.imbalance!;
    const cvd = input.orderFlow15m!.cvd_usd!;
    const obImb = input.orderBook!.imbalance_top5!;
    const spreadBp = input.orderBook!.spread_bp!;
    const depth10 = input.orderBook!.depth_10bp_usd!;
    const oi1h = input.derivatives!.open_interest_change_1h_pct!;
    const fundingBp = input.derivatives!.funding_rate_bp!;
    const tradesCount = isFiniteNum(input.orderFlow15m?.trades) ? input.orderFlow15m!.trades! : null;

    if (tradesCount !== null && tradesCount <= 0) {
      rejectionReasons.push("no live trade prints in 15m order-flow window");
    }
    if (input.canonicalRegime === "UNKNOWN") {
      rejectionReasons.push("market regime is UNKNOWN");
    } else if (!this.supportedRegimes.includes(input.canonicalRegime)) {
      rejectionReasons.push(`regime ${input.canonicalRegime} unsuitable for order-flow strategy`);
    }

    if (spreadBp > 12) {
      invalidatingConditions.push(`spread ${spreadBp.toFixed(1)}bp too wide for order-flow entry`);
    }
    if (depth10 <= 0) {
      invalidatingConditions.push("order-book depth within 10bp unavailable/zero");
    }

    let directionalPreference: StrategyEvaluationResult["directionalPreference"] = "NONE";
    if (flowImb >= 0.18 && obImb >= 0.1 && cvd > 0) directionalPreference = "LONG";
    else if (flowImb <= -0.18 && obImb <= -0.1 && cvd < 0) directionalPreference = "SHORT";
    else invalidatingConditions.push(`insufficient flow/book/CVD alignment (flow=${flowImb.toFixed(2)}, book=${obImb.toFixed(2)}, cvd=${cvd.toFixed(0)})`);

    const flowScore = clamp01(Math.abs(flowImb) / 0.5);
    const bookScore = clamp01(Math.abs(obImb) / 0.45);
    const oiScore = clamp01(Math.abs(oi1h) / 3.0);
    const setupQuality = round3(clamp01(0.45 * flowScore + 0.35 * bookScore + 0.2 * oiScore));

    const suitable = rejectionReasons.length === 0 && invalidatingConditions.length === 0 && directionalPreference !== "NONE";
    if (!suitable && rejectionReasons.length === 0 && invalidatingConditions.length > 0) {
      rejectionReasons.push(...invalidatingConditions);
    }

    return {
      strategyId: this.id,
      version: this.version,
      name: this.name,
      family: this.family,
      directionalPreference,
      suitable,
      setupQuality,
      expectedValueR: forecastEvForDirection(directionalPreference, input.evLongR, input.evShortR),
      confidence: directionalProbForDirection(directionalPreference, input.pUp),
      invalidatingConditions,
      rejectionReasons,
      missingData,
      evidence: {
        flow_imbalance_15m: flowImb ?? null,
        cvd_usd_15m: cvd ?? null,
        book_imbalance_top5: obImb ?? null,
        spread_bp: spreadBp ?? null,
        depth_10bp_usd: depth10 ?? null,
        oi_change_1h_pct: oi1h ?? null,
        funding_rate_bp: fundingBp ?? null,
      },
    };
  },
};

/**
 * Defensive regime guard definition (matches existing defensive-carry-v1 registry record).
 */
export const DEFENSIVE_GUARD_STRATEGY: StrategyDefinition = {
  id: "defensive-carry-v1",
  version: "1.0.0",
  name: "Defensive Regime Guard",
  family: "DEFENSIVE",
  supportedMarkets: ["binance-futures", "futures"],
  supportedSymbols: [],
  supportedTimeframes: ["5", "15", "60"],
  supportedRegimes: ["HIGH_VOLATILITY"],
  requiredFeatures: ["regime.micro_stress_score", "regime.vol_percentile"],
  evaluate(input): StrategyEvaluationResult {
    const missingData = collectMissing(input, this.requiredFeatures);
    const rejectionReasons: string[] = [];
    const invalidatingConditions: string[] = [];
    if (missingData.length > 0) {
      const evidence: Record<string, number | string | boolean | null> = {};
      return {
        strategyId: this.id,
        version: this.version,
        name: this.name,
        family: this.family,
        directionalPreference: "NONE",
        suitable: false,
        setupQuality: null,
        expectedValueR: null,
        confidence: null,
        invalidatingConditions,
        rejectionReasons: [`missing required features: ${missingData.join(", ")}`],
        missingData,
        evidence,
      };
    }

    const stress = input.regimeDetail!.micro_stress_score!;
    const volP = input.regimeDetail!.vol_percentile!;
    if (input.canonicalRegime !== "HIGH_VOLATILITY") {
      rejectionReasons.push(`defensive guard applies only in HIGH_VOLATILITY (got ${input.canonicalRegime})`);
    }
    const flowImb = isFiniteNum(input.orderFlow15m?.imbalance) ? input.orderFlow15m!.imbalance! : null;
    // Defensive guard monitors volatility/stress only — never invents a directional entry edge.
    const directionalPreference: StrategyEvaluationResult["directionalPreference"] = "NONE";
    const setupQuality = round3(clamp01(0.5 * stress + 0.5 * volP));
    if (stress >= 0.9) {
      invalidatingConditions.push(`microstructure stress ${stress.toFixed(2)} above safe defensive ceiling 0.90`);
      rejectionReasons.push(...invalidatingConditions);
    }
    rejectionReasons.push("defensive guard is non-directional (NONE) and cannot authorize directional entries");
    const suitable = false;

    return {
      strategyId: this.id,
      version: this.version,
      name: this.name,
      family: this.family,
      directionalPreference,
      suitable,
      setupQuality,
      expectedValueR: forecastEvForDirection(directionalPreference, input.evLongR, input.evShortR),
      confidence: directionalProbForDirection(directionalPreference, input.pUp),
      invalidatingConditions,
      rejectionReasons,
      missingData,
      evidence: {
        micro_stress_score: stress ?? null,
        vol_percentile: volP ?? null,
        flow_imbalance_15m: flowImb ?? null,
      },
    };
  },
};

export const BUILTIN_STRATEGY_DEFINITIONS: ReadonlyArray<StrategyDefinition> = [
  TREND_MOMENTUM_STRATEGY,
  MEAN_REVERSION_STRATEGY,
  VOL_BREAKOUT_STRATEGY,
  ORDER_FLOW_STRATEGY,
  DEFENSIVE_GUARD_STRATEGY,
];

export const STRATEGY_DEFINITION_MAP = new Map<string, StrategyDefinition>(
  BUILTIN_STRATEGY_DEFINITIONS.map((d) => [d.id, d])
);
