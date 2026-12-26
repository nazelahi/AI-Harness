import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { type ModelSpec, type Settings } from "./config.ts";
import { appleIntelligenceAvailable, appleIntelligenceGenerate, appleIntelligenceStatus } from "./appleIntelligence.ts";
import { BRACKET_IDS, RETURN_BIN_IDS } from "./quant.ts";
import { secureProviderFetch } from "./providerSecurity.ts";
import {
  callAppleBridgeForecast,
  callOpenAiCompatibleForecast,
  extractFirstJsonObject,
  validateProviderHttpUrl,
} from "./secondaryProvider.ts";
import { redactSecrets } from "./secrets.ts";

function toFiniteStrict(raw: unknown): number {
  if (raw === null || raw === undefined || typeof raw === "boolean") return NaN;
  if (typeof raw === "string" && raw.trim() === "") return NaN;
  return Number(raw);
}

export class RateBudget {
  perHour: number;
  private hits: number[] = [];

  constructor(perHour: number) {
    this.perHour = perHour;
  }

  private prune(now = Date.now() / 1000) {
    const cutoff = now - 3600;
    while (this.hits.length && this.hits[0] < cutoff) this.hits.shift();
  }

  used(): number {
    this.prune();
    return this.hits.length;
  }

  canTake(): boolean {
    return this.used() < this.perHour;
  }

  take(): boolean {
    if (!this.canTake()) return false;
    this.hits.push(Date.now() / 1000);
    return true;
  }
}

export interface ParsedAnswer {
  type: "choice" | "noul" | "score";
  probs?: Record<string, number>;
  p?: number;
  score?: number;
}

export function questionIdsFromIssues(issues: string[], required: string[] = []): string[] {
  const ids = new Set<string>();
  for (const issue of issues || []) {
    const s = String(issue).trim();
    if (!s) continue;
    let id = s;
    const missingMatch = s.match(/^missing\s+(.+)$/i);
    if (missingMatch) id = missingMatch[1].trim();
    else if (s.includes(":")) id = s.split(":")[0].trim();
    if (!id) continue;
    const baseId = id.includes(".") ? id.split(".")[0].trim() : id;
    if (required.length === 0 || required.includes(baseId)) ids.add(baseId);
  }
  return [...ids];
}

export const extractQuestionIds = questionIdsFromIssues;
export const extractQuestionIdsFromIssues = questionIdsFromIssues;
export const missingQuestionIds = questionIdsFromIssues;

export interface SystemOneResult {
  raw: any;
  latencyMs: number;
  attempts: number;
  requestedProvider: string;
  actualProvider: string;
  actualModel: string;
  fallbackOccurred: boolean;
  fallbackReason: string | null;
  responseStatus: "success" | "error" | "fallback";
  usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
}

export function parseSystemOneResponse(raw: any, questions: Record<string, any>, strict = true): { parsed: Record<string, ParsedAnswer>; issues: string[] } {
  const answers = raw?.answers || raw?.results || raw || {};
  const parsed: Record<string, ParsedAnswer> = {};
  const issues: string[] = [];

  for (const [qid, q] of Object.entries<any>(questions)) {
    const a = answers[qid];
    if (!a || typeof a !== "object") {
      issues.push(`missing ${qid}`);
      if (strict) continue;
      continue;
    }
    if (q.type === "choice") {
      const ids = qid === "return_distribution" ? RETURN_BIN_IDS : BRACKET_IDS;
      const src = a.probs || a.probabilities || a;
      const probs: Record<string, number> = {};
      let sum = 0;
      let valid = true;
      for (const id of ids) {
        const v = toFiniteStrict(src[id]);
        if (!Number.isFinite(v) || v < 0 || v > 1) {
          issues.push(`${qid}.${id}: non-finite or out-of-range probability ${String(src[id])}`);
          valid = false;
        }
        probs[id] = Number.isFinite(v) ? v : 0;
        sum += probs[id];
      }
      if (Math.abs(sum - 1.0) > 0.01) {
        issues.push(`${qid}: probability sum ${sum} does not equal 1.0 (tolerance 0.01)`);
        valid = false;
      }
      if (strict && !valid) {
        continue;
      }
      if (sum <= 0) {
        issues.push(`${qid}: zero probability sum`);
        continue;
      }
      for (const id of ids) probs[id] = Math.round((probs[id] / sum) * 10000) / 10000;
      parsed[qid] = { type: "choice", probs };
    } else if (q.type === "noul") {
      const rawP = a.p ?? a.prob ?? a.probability ?? a.probs?.true ?? a.true;
      let p = toFiniteStrict(rawP);
      if (!Number.isFinite(p) || p < 0 || p > 1) {
        issues.push(`${qid}: invalid probability ${String(rawP)}`);
        if (strict) continue;
        p = Math.max(0, Math.min(1, Number.isFinite(p) ? p : 0.5));
      }
      parsed[qid] = { type: "noul", p: Math.round(p * 10000) / 10000 };
    } else if (q.type === "score") {
      const rawScore = a.score ?? a.value ?? a.expected;
      let score = toFiniteStrict(rawScore);
      if (!Number.isFinite(score) && Array.isArray(a.probs)) {
        const nums = a.probs.map((v: unknown) => toFiniteStrict(v));
        const sum = nums.reduce((acc: number, v: number) => acc + v, 0);
        if (nums.length > 0 && nums.every((n: number) => Number.isFinite(n) && n >= 0) && Math.abs(sum - 1) <= 0.05) {
          score = nums.reduce((acc: number, v: number, idx: number) => acc + v * idx, 0);
        }
      }
      if (!Number.isFinite(score) || score < 0 || score > 4) {
        issues.push(`${qid}: invalid score ${String(rawScore)}`);
        if (strict) continue;
        score = Math.max(0, Math.min(4, Number.isFinite(score) ? score : 2));
      }
      parsed[qid] = { type: "score", score: Math.round(score * 1000) / 1000 };
    }
  }
  return { parsed, issues };
}

const neg = (v: number): number => (v === 0 ? 0 : -v);
const flipSentiment = (v: unknown): unknown => {
  if (v === "bullish") return "bearish";
  if (v === "bearish") return "bullish";
  return v;
};

export function mirrorState(state: Record<string, any>): Record<string, any> {
  const clone = JSON.parse(JSON.stringify(state));
  if (typeof clone.range_position_24h_0_to_1 === "number") {
    clone.range_position_24h_0_to_1 = Math.round((1 - clone.range_position_24h_0_to_1) * 100) / 100;
  }
  if (clone.trend_by_timeframe) {
    for (const blk of Object.values<any>(clone.trend_by_timeframe)) {
      if (typeof blk.return_last_12_bars_pct === "number") blk.return_last_12_bars_pct = neg(blk.return_last_12_bars_pct);
      if (typeof blk.price_vs_ema20_pct === "number") blk.price_vs_ema20_pct = neg(blk.price_vs_ema20_pct);
      if (typeof blk.price_vs_ema50_pct === "number") blk.price_vs_ema50_pct = neg(blk.price_vs_ema50_pct);
      if (typeof blk.price_vs_ema200_pct === "number") blk.price_vs_ema200_pct = neg(blk.price_vs_ema200_pct);
      if (typeof blk.bollinger_position_0_to_1 === "number") blk.bollinger_position_0_to_1 = Math.round((1 - blk.bollinger_position_0_to_1) * 1000) / 1000;
      if (typeof blk.ema20_dist_pct === "number") blk.ema20_dist_pct = neg(blk.ema20_dist_pct);
      if (typeof blk.ema50_dist_pct === "number") blk.ema50_dist_pct = neg(blk.ema50_dist_pct);
      if (typeof blk.rsi14 === "number") blk.rsi14 = Math.round((100 - blk.rsi14) * 10) / 10;
      if (typeof blk.di_plus_minus_di === "number") blk.di_plus_minus_di = neg(blk.di_plus_minus_di);
      if (typeof blk.chg_5_bars_pct === "number") blk.chg_5_bars_pct = neg(blk.chg_5_bars_pct);
      if (typeof blk.chg_20_bars_pct === "number") blk.chg_20_bars_pct = neg(blk.chg_20_bars_pct);
      if (typeof blk.roc_10_pct === "number") blk.roc_10_pct = neg(blk.roc_10_pct);
      if (typeof blk.macd_pct === "number") blk.macd_pct = neg(blk.macd_pct);
      if (typeof blk.macd_signal_pct === "number") blk.macd_signal_pct = neg(blk.macd_signal_pct);
      if (typeof blk.macd_hist_pct === "number") blk.macd_hist_pct = neg(blk.macd_hist_pct);
      if (typeof blk.macd_hist === "number") blk.macd_hist = neg(blk.macd_hist);
      if (blk.structure === "hh_hl") blk.structure = "lh_ll";
      else if (blk.structure === "lh_ll") blk.structure = "hh_hl";
      if (blk.dist_to_swing_high_pct !== undefined || blk.dist_to_swing_low_pct !== undefined) {
        const sh = blk.dist_to_swing_high_pct;
        blk.dist_to_swing_high_pct = blk.dist_to_swing_low_pct;
        blk.dist_to_swing_low_pct = sh;
      }
    }
  }
  if (clone.order_flow) {
    for (const fw of Object.values<any>(clone.order_flow)) {
      if (!fw || typeof fw !== "object") continue;
      if (typeof fw.imbalance === "number") fw.imbalance = neg(fw.imbalance);
      if (typeof fw.cvd_usd === "number") fw.cvd_usd = neg(fw.cvd_usd);
      if (typeof fw.net_taker_flow_usd === "number") fw.net_taker_flow_usd = neg(fw.net_taker_flow_usd);
      if (typeof fw.net_usd === "number") fw.net_usd = neg(fw.net_usd);
      if (typeof fw.taker_buy_share === "number") fw.taker_buy_share = Math.round((1 - fw.taker_buy_share) * 10000) / 10000;
      if (fw.buy_usd !== undefined || fw.sell_usd !== undefined) {
        const buy = fw.buy_usd;
        fw.buy_usd = fw.sell_usd;
        fw.sell_usd = buy;
      }
    }
  }
  if (clone.order_book && typeof clone.order_book === "object") {
    if (typeof clone.order_book.imbalance_top5 === "number") {
      clone.order_book.imbalance_top5 = neg(clone.order_book.imbalance_top5);
    }
    if (clone.order_book.bid_depth_within_10bp_usd !== undefined || clone.order_book.ask_depth_within_10bp_usd !== undefined) {
      const bidDepth = clone.order_book.bid_depth_within_10bp_usd;
      clone.order_book.bid_depth_within_10bp_usd = clone.order_book.ask_depth_within_10bp_usd;
      clone.order_book.ask_depth_within_10bp_usd = bidDepth;
    }
  }
  if (clone.derivatives) {
    if (typeof clone.derivatives.funding_rate_bp === "number") {
      clone.derivatives.funding_rate_bp = neg(clone.derivatives.funding_rate_bp);
    }
    if (typeof clone.derivatives.mark_minus_index_bp === "number") {
      clone.derivatives.mark_minus_index_bp = neg(clone.derivatives.mark_minus_index_bp);
    }
    if (typeof clone.derivatives.accounts_long_share === "number") {
      clone.derivatives.accounts_long_share = Math.round((1 - clone.derivatives.accounts_long_share) * 1000) / 1000;
    }
    if (typeof clone.derivatives.accounts_long_share_change_1h === "number") {
      clone.derivatives.accounts_long_share_change_1h = neg(clone.derivatives.accounts_long_share_change_1h);
    }
    const l15 = clone.derivatives.long_liquidations_15m_usd;
    clone.derivatives.long_liquidations_15m_usd = clone.derivatives.short_liquidations_15m_usd;
    clone.derivatives.short_liquidations_15m_usd = l15;
    const l60 = clone.derivatives.long_liquidations_60m_usd;
    clone.derivatives.long_liquidations_60m_usd = clone.derivatives.short_liquidations_60m_usd;
    clone.derivatives.short_liquidations_60m_usd = l60;
    if (clone.derivatives.liquidations_15m && typeof clone.derivatives.liquidations_15m === "object") {
      const ll = clone.derivatives.liquidations_15m.long_liq_usd;
      clone.derivatives.liquidations_15m.long_liq_usd = clone.derivatives.liquidations_15m.short_liq_usd;
      clone.derivatives.liquidations_15m.short_liq_usd = ll;
    }
  }
  if (clone.cross_market && typeof clone.cross_market === "object") {
    if (typeof clone.cross_market.btc_return_1h_pct === "number") clone.cross_market.btc_return_1h_pct = neg(clone.cross_market.btc_return_1h_pct);
    if (typeof clone.cross_market.btc_return_4h_pct === "number") clone.cross_market.btc_return_4h_pct = neg(clone.cross_market.btc_return_4h_pct);
  }
  if (clone.market_regime && typeof clone.market_regime === "object") {
    if (typeof clone.market_regime.regime === "string") {
      if (clone.market_regime.regime.startsWith("trend_up")) {
        clone.market_regime.regime = clone.market_regime.regime.replace(/^trend_up/, "trend_down");
      } else if (clone.market_regime.regime.startsWith("trend_down")) {
        clone.market_regime.regime = clone.market_regime.regime.replace(/^trend_down/, "trend_up");
      }
    }
    if (clone.market_regime.trend_state === "trend_up") {
      clone.market_regime.trend_state = "trend_down";
    } else if (clone.market_regime.trend_state === "trend_down") {
      clone.market_regime.trend_state = "trend_up";
    }
    if (typeof clone.market_regime.trend_score === "number") {
      clone.market_regime.trend_score = neg(clone.market_regime.trend_score);
    }
    if (typeof clone.market_regime.summary === "string") {
      if (/trend up/i.test(clone.market_regime.summary)) {
        clone.market_regime.summary = clone.market_regime.summary.replace(/trend up/gi, "trend down");
      } else if (/trend down/i.test(clone.market_regime.summary)) {
        clone.market_regime.summary = clone.market_regime.summary.replace(/trend down/gi, "trend up");
      }
    }
  }
  if (clone.historical_base_rates) {
    const b = clone.historical_base_rates;
    const lb = b.long_bracket;
    b.long_bracket = b.short_bracket;
    b.short_bracket = lb;
    if (typeof b.direction_up === "number") b.direction_up = Math.round((1 - b.direction_up) * 1000) / 1000;
    if (b.return_distribution) {
      const rd = b.return_distribution;
      b.return_distribution = {
        huge_down: rd.huge_up,
        big_down: rd.big_up,
        small_down: rd.small_up,
        flat: rd.flat,
        small_up: rd.small_down,
        big_up: rd.big_down,
        huge_up: rd.huge_down,
      };
    }
  }
  if (Array.isArray(clone.news_context)) {
    clone.news_context = clone.news_context.map((nf: any) => ({
      ...nf,
      sentiment: flipSentiment(nf?.sentiment),
      ...(Array.isArray(nf?.affected)
        ? {
            affected: nf.affected.map((a: any) => ({
              ...a,
              direction: flipSentiment(a?.direction),
            })),
          }
        : {}),
      ...(Array.isArray(nf?.affected_symbols)
        ? {
            affected_symbols: nf.affected_symbols.map((a: any) => ({
              ...a,
              direction: flipSentiment(a?.direction),
            })),
          }
        : {}),
    }));
  }
  return clone;
}

export function symmetrizeParsed(orig: Record<string, ParsedAnswer>, mir: Record<string, ParsedAnswer>): Record<string, ParsedAnswer> {
  const out: Record<string, ParsedAnswer> = {};
  const avg = (a: number, b: number) => Math.round(((a + b) / 2) * 10000) / 10000;

  if (orig.long_bracket?.probs && mir.short_bracket?.probs) {
    const a = orig.long_bracket.probs;
    const b = mir.short_bracket.probs;
    out.long_bracket = {
      type: "choice",
      probs: {
        target_first: avg(a.target_first, b.target_first),
        stop_first: avg(a.stop_first, b.stop_first),
        neither: avg(a.neither, b.neither),
      },
    };
  } else if (orig.long_bracket) {
    out.long_bracket = orig.long_bracket;
  }

  if (orig.short_bracket?.probs && mir.long_bracket?.probs) {
    const a = orig.short_bracket.probs;
    const b = mir.long_bracket.probs;
    out.short_bracket = {
      type: "choice",
      probs: {
        target_first: avg(a.target_first, b.target_first),
        stop_first: avg(a.stop_first, b.stop_first),
        neither: avg(a.neither, b.neither),
      },
    };
  } else if (orig.short_bracket) {
    out.short_bracket = orig.short_bracket;
  }

  if (orig.return_distribution?.probs && mir.return_distribution?.probs) {
    const a = orig.return_distribution.probs;
    const b = mir.return_distribution.probs;
    const probs: Record<string, number> = {};
    for (let i = 0; i < RETURN_BIN_IDS.length; i++) {
      const id = RETURN_BIN_IDS[i];
      const opp = RETURN_BIN_IDS[RETURN_BIN_IDS.length - 1 - i];
      probs[id] = avg(a[id] ?? 0, b[opp] ?? 0);
    }
    out.return_distribution = { type: "choice", probs };
  } else if (orig.return_distribution) {
    out.return_distribution = orig.return_distribution;
  }

  if (orig.direction && mir.direction) {
    out.direction = { type: "noul", p: avg(orig.direction.p ?? 0.5, 1 - (mir.direction.p ?? 0.5)) };
  } else if (orig.direction) {
    out.direction = orig.direction;
  }

  if (orig.big_move && mir.big_move) {
    out.big_move = { type: "noul", p: avg(orig.big_move.p ?? 0.5, mir.big_move.p ?? 0.5) };
  } else if (orig.big_move) {
    out.big_move = orig.big_move;
  }

  if (orig.setup_quality && mir.setup_quality) {
    out.setup_quality = {
      type: "score",
      score: Math.round((((orig.setup_quality.score ?? 0) + (mir.setup_quality.score ?? 0)) / 2) * 1000) / 1000,
    };
  } else if (orig.setup_quality) {
    out.setup_quality = orig.setup_quality;
  }

  if (orig.mean_reversion && mir.mean_reversion) {
    out.mean_reversion = {
      type: "noul",
      p: avg(orig.mean_reversion.p ?? 0.5, mir.mean_reversion.p ?? 0.5),
    };
  } else if (orig.mean_reversion) {
    out.mean_reversion = orig.mean_reversion;
  }
  return out;
}

const GEMINI_SYSTEM_INSTRUCTION = `You are a quantitative perpetual-futures probabilistic forecaster inside a live forward-testing calibration harness.
Given a JSON market state snapshot and a set of structured forecasting questions:
1. Anchor every forecast on historical_base_rates when present, deviating only when specific multi-timeframe trend, order flow, order book depth/imbalance, derivatives positioning, or cross-market signals justify a shift.
2. Output strictly calibrated probabilities in [0, 1]. Every choice question's probs object must sum to 1.0 across its options.
3. For noul questions, output p = P(true) in [0, 1].
4. For score questions, output score in [0, 4] matching the criteria rubric.
5. Maintain cross-question mathematical consistency between long_bracket, short_bracket, return_distribution, direction, and big_move.
Respond strictly as JSON matching the requested schema.`;

function buildGeminiSchema(questions: Record<string, any>) {
  const properties: Record<string, any> = {};
  const required: string[] = [];

  for (const [qid, q] of Object.entries<any>(questions)) {
    required.push(qid);
    if (q.type === "choice") {
      const optionKeys =
        q.criteria && typeof q.criteria === "object" && !Array.isArray(q.criteria)
          ? Object.keys(q.criteria)
          : qid === "return_distribution"
            ? RETURN_BIN_IDS
            : BRACKET_IDS;
      const probProps: Record<string, any> = {};
      for (const k of optionKeys) {
        probProps[k] = { type: Type.NUMBER };
      }
      properties[qid] = {
        type: Type.OBJECT,
        properties: {
          probs: {
            type: Type.OBJECT,
            properties: probProps,
            required: optionKeys,
          },
        },
        required: ["probs"],
      };
    } else if (q.type === "noul") {
      properties[qid] = {
        type: Type.OBJECT,
        properties: {
          p: { type: Type.NUMBER },
        },
        required: ["p"],
      };
    } else if (q.type === "score") {
      properties[qid] = {
        type: Type.OBJECT,
        properties: {
          score: { type: Type.NUMBER },
        },
        required: ["score"],
      };
    }
  }

  return {
    type: Type.OBJECT,
    properties,
    required,
  };
}

function extractJsonObject(rawText: string): any {
  const trimmed = String(rawText || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf("{");
    const last = candidate.lastIndexOf("}");
    if (first >= 0 && last > first) {
      return JSON.parse(candidate.slice(first, last + 1));
    }
    throw new Error("invalid JSON");
  }
}

function compactStateForApple(state: Record<string, any>): Record<string, any> {
  const clone: Record<string, any> = {};
  for (const [k, v] of Object.entries(state || {})) {
    if (k === "historical_base_rates" && v && typeof v === "object") {
      const { what_this_is: _omit, ...rest } = v;
      clone[k] = rest;
    } else if (k === "trade_plan" && v && typeof v === "object") {
      const { entry: _omit, ...rest } = v;
      clone[k] = rest;
    } else if (k === "news_context" && Array.isArray(v)) {
      clone[k] = v.slice(0, 3).map((n: any) => ({
        title: String(n.title || "").slice(0, 110),
        impact: n.impact,
        sentiment: n.sentiment,
        age_min: n.age_min,
      }));
    } else {
      clone[k] = v;
    }
  }
  return clone;
}

function compactQuestionsForApple(questions: Record<string, any>, targetIds: string[]): Record<string, any> {
  const out: Record<string, any> = {};
  for (const qid of targetIds) {
    const q = questions[qid];
    if (!q) continue;
    const instructions = q.instructions
      ? String(q.instructions).replace(/\s*\(key:\s*[A-Za-z0-9_]+?\)\s*/gi, " ").trim().slice(0, 220)
      : "";
    out[qid] = {
      type: q.type,
      ...(instructions ? { instructions } : {}),
      ...(q.criteria && typeof q.criteria === "object" ? { keys: Object.keys(q.criteria) } : {}),
    };
  }
  return out;
}

function appleAnswerAliases(questions: Record<string, any>, targetIds: string[]): Record<string, string> {
  const aliases: Record<string, string> = {};
  for (const qid of targetIds) {
    const m = String(questions[qid]?.instructions || "").match(/\(key:\s*([A-Za-z0-9_]+)\)/i);
    if (m && m[1] !== qid) aliases[m[1]] = qid;
  }
  return aliases;
}

function normalizeAppleAnswerValue(q: any, value: any): any {
  let v = value;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) v = Number(v);
  if (typeof v === "number" && Number.isFinite(v)) {
    if (q?.type === "noul") return { p: v };
    if (q?.type === "score") return { score: v };
    if (q?.type === "choice") return { probs: v };
    return value;
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const numericKeys = Object.keys(v).filter((k) => v[k] !== null && v[k] !== "" && Number.isFinite(Number(v[k])));
    if (q?.type === "noul" && numericKeys.length === 1) {
      const hasProbKey = v.p !== undefined || v.prob !== undefined || v.probability !== undefined || v.true !== undefined || (v.probs && typeof v.probs === "object");
      if (!hasProbKey) return { p: v[numericKeys[0]] };
    }
    if (q?.type === "score" && numericKeys.length === 1) {
      if (v.score === undefined && v.value === undefined && v.expected === undefined) return { score: v[numericKeys[0]] };
    }
  }
  return v;
}

export interface ModelClientDeps {
  appleAvailable?: () => boolean;
  appleGenerate?: (prompt: string, timeoutMs?: number) => Promise<{ ok: boolean; text: string | null; error: string | null }>;
}

export class ModelClient {
  settings: Settings;
  private apiKeyOverride?: string;
  private cachedClients = new Map<string, GoogleGenAI>();
  private appleAvailableFn: () => boolean;
  private appleGenerateFn: (prompt: string, timeoutMs?: number) => Promise<{ ok: boolean; text: string | null; error: string | null }>;

  constructor(settings: Settings, apiKeyOverride?: string, deps?: ModelClientDeps) {
    this.settings = settings;
    this.apiKeyOverride = apiKeyOverride?.trim() || undefined;
    this.appleAvailableFn = deps?.appleAvailable ?? appleIntelligenceAvailable;
    this.appleGenerateFn = deps?.appleGenerate ?? appleIntelligenceGenerate;
  }

  private getApiKey(provider: string = this.settings.model_provider): string {
    if (this.apiKeyOverride && provider === "gemini") return this.apiKeyOverride;
    if (provider === "apple") return this.appleAvailableFn() ? "local" : "";
    return this.settings.getModelApiKey(provider);
  }

  private getClient(apiKey: string): GoogleGenAI {
    let client = this.cachedClients.get(apiKey);
    if (!client) {
      client = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
      if (this.cachedClients.size > 4) this.cachedClients.clear();
      this.cachedClients.set(apiKey, client);
    }
    return client;
  }

  get provider(): string {
    return this.settings.model_provider;
  }

  get spec(): ModelSpec {
    return this.settings.model_spec;
  }

  get model(): string {
    return this.settings.getModelId();
  }

  get configured(): boolean {
    const prov = this.provider;
    if (prov === "openai_compatible") {
      return Boolean(this.settings.secondary_ai_base_url?.trim() && this.settings.secondary_ai_model?.trim());
    }
    if (prov === "apple_bridge") {
      return Boolean(this.settings.apple_bridge_url?.trim());
    }
    if (prov === "apple") {
      return Boolean(this.appleAvailableFn());
    }
    return Boolean(this.getApiKey(prov));
  }

  private async callGeminiOnce(
    ai: GoogleGenAI,
    model: string,
    prompt: string,
    questions: Record<string, any>,
    signal?: AbortSignal,
  ): Promise<{ raw: any; latencyMs: number; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }> {
    const t0 = Date.now();
    const isGemini4 = model.startsWith("gemini-4-");
    const timeoutSignal = AbortSignal.timeout(Math.max(5000, this.settings.kairos_timeout_s * 1000));
    const abortSignal = signal ? AbortSignal.any([timeoutSignal, signal]) : timeoutSignal;
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: GEMINI_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: buildGeminiSchema(questions),
        ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        abortSignal,
      },
    });
    const latencyMs = Date.now() - t0;
    const text = response.text?.trim();
    if (!text) {
      throw new Error("Gemini returned an empty response");
    }
    let parsed: any;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Gemini returned invalid JSON: ${text.slice(0, 200)}`);
    }
    const usage = response.usageMetadata ? {
      inputTokens: response.usageMetadata.promptTokenCount,
      outputTokens: response.usageMetadata.candidatesTokenCount,
      totalTokens: response.usageMetadata.totalTokenCount,
    } : undefined;
    return { raw: { answers: parsed }, latencyMs, usage };
  }

  private formatGeminiError(err: any): { msg: string; status: number | undefined; transient: boolean } {
    const rawMsg = String(err?.message || err);
    let parsedErr: any = null;
    try {
      parsedErr = JSON.parse(rawMsg)?.error;
    } catch {
      // not raw JSON
    }
    const status: number | undefined = Number(err?.status ?? err?.statusCode ?? parsedErr?.code) || undefined;
    const statusText = String(parsedErr?.status || "");
    const cleanMsg = String(parsedErr?.message || rawMsg);

    if (status === 429 || /RESOURCE_EXHAUSTED|429|quota/i.test(rawMsg)) {
      return {
        msg: "Gemini rate limit or quota exceeded (429). Wait briefly or lower request rate.",
        status,
        transient: false,
      };
    }
    if (status === 401 || status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(rawMsg)) {
      return {
        msg: "Gemini API authentication failed. Verify GEMINI_API_KEY in Secrets.",
        status,
        transient: false,
      };
    }
    const transient =
      status === 503 ||
      status === 500 ||
      status === 502 ||
      status === 504 ||
      statusText === "UNAVAILABLE" ||
      /UNAVAILABLE|high demand|overloaded|\b503\b|\b500\b|\b502\b|\b504\b|timed out|timeout|aborted|ECONNRESET|ETIMEDOUT/i.test(rawMsg);

    if (transient && (status === 503 || statusText === "UNAVAILABLE" || /high demand/i.test(rawMsg))) {
      return {
        msg: "Gemini is temporarily experiencing high demand (503 UNAVAILABLE). Please try again shortly.",
        status: 503,
        transient: true,
      };
    }
    return { msg: cleanMsg, status, transient };
  }

  private async systemOneGemini(
    apiKey: string,
    model: string,
    state: Record<string, any>,
    questions: Record<string, any>,
    onAttempt?: (attempt: number) => void,
    signal?: AbortSignal,
  ): Promise<SystemOneResult> {
    if (signal?.aborted) {
      throw new Error(String(signal.reason?.message || "Gemini request aborted"));
    }
    const ai = this.getClient(apiKey);
    const prompt = JSON.stringify({ state, questions });
    const plan: Array<{ model: string; waitMs: number }> = [
      { model, waitMs: 800 },
      { model, waitMs: 1800 },
      { model, waitMs: 0 },
    ];
    if (model !== "gemini-3.5-flash-lite") {
      plan.push({ model: "gemini-3.5-flash-lite", waitMs: 1000 });
      plan.push({ model: "gemini-3.5-flash-lite", waitMs: 0 });
    }

    let lastInfo = { msg: "Gemini request failed", status: undefined as number | undefined, transient: false };
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      if (i > 0) onAttempt?.(i + 1);
      try {
        const res = await this.callGeminiOnce(ai, step.model, prompt, questions, signal);
        return {
          ...res,
          attempts: i + 1,
          requestedProvider: "gemini",
          actualProvider: "gemini",
          actualModel: step.model,
          fallbackOccurred: false,
          fallbackReason: null,
          responseStatus: "success",
        };
      } catch (err: any) {
        lastInfo = this.formatGeminiError(err);
        const hasNext = i < plan.length - 1;
        if (!lastInfo.transient || !hasNext) {
          throw new Error(lastInfo.msg);
        }
        if (signal?.aborted) {
          throw new Error(String(signal.reason?.message || "Gemini request aborted"));
        }
        if (step.waitMs > 0) {
          const jitter = Math.floor(Math.random() * 250);
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => {
              clearTimeout(t);
              reject(new Error(String(signal?.reason?.message || "Gemini request aborted")));
            };
            const t = setTimeout(() => {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            }, step.waitMs + jitter);
            signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
      }
    }
    throw new Error(lastInfo.msg);
  }

  async systemOne(
    state: Record<string, any>,
    questions: Record<string, any>,
    providerOverride?: string,
    opts?: { onAttempt?: (attempt: number) => void; noFallback?: boolean; signal?: AbortSignal },
  ): Promise<SystemOneResult> {
    const requestedProvider = providerOverride || this.provider;
    if (this.settings.gemini_only_mode && requestedProvider !== "gemini") {
      throw new Error(`Provider "${requestedProvider}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
    }
    if (requestedProvider === "apple") {
      const canFallback = !opts?.noFallback && Boolean(this.getApiKey("gemini"));
      if (!this.appleAvailableFn()) {
        if (canFallback) {
          const fb = await this.systemOne(state, questions, "gemini", opts);
          return {
            ...fb,
            requestedProvider: "apple",
            fallbackOccurred: true,
            fallbackReason: appleIntelligenceStatus().reason || "Apple Intelligence is not available on this Mac",
            responseStatus: "fallback",
          };
        }
        throw new Error(appleIntelligenceStatus().reason || "Apple Intelligence is not available on this Mac");
      }
      const t0 = Date.now();
      const timeoutMs = Math.max(5000, this.settings.kairos_timeout_s * 1000);
      const required = Object.keys(questions);
      const compactState = compactStateForApple(state);
      const buildPrompt = (missing: string[] = []) => {
        const targetIds = missing.length ? missing : required;
        const targetQuestions = compactQuestionsForApple(questions, targetIds);
        const shapeExamples = targetIds
          .map((id) => {
            const q = questions[id];
            if (!q) return null;
            if (q.type === "noul") return `"${id}":{"p":0.55}`;
            if (q.type === "score") return `"${id}":{"score":2}`;
            if (q.type === "choice") {
              const keys =
                q.criteria && typeof q.criteria === "object" && !Array.isArray(q.criteria) ? Object.keys(q.criteria) : [];
              const probs = keys.length
                ? keys.map((k) => `"${k}":${(1 / keys.length).toFixed(3)}`).join(",")
                : '"option":0.5';
              return `"${id}":{"probs":{${probs}}}`;
            }
            return null;
          })
          .filter(Boolean)
          .join(",");
        return (
          "You are a quantitative perpetual-futures probabilistic forecaster.\n" +
          "Return one valid JSON object only. No markdown, no code fences, no prose, no trailing commas.\n" +
          `You must answer EVERY question id: ${targetIds.join(", ")}.\n` +
          "The top-level object must have exactly one key, \"answers\".\n" +
          "Each answer must use numeric values only, never strings, null, or booleans.\n" +
          "For choice questions, probs must include every option key from that question's keys array and sum to 1.\n" +
          "For noul questions, the answer must be an object with \"p\" as a number from 0 to 1 (not a bare number).\n" +
          "For score questions, the answer must be an object with \"score\" as a number from 0 to 4.\n" +
          "Use the exact question ids as the keys inside answers.\n" +
          "Anchor on historical_base_rates, multi-timeframe trend, order flow, order book, and derivatives.\n" +
          "Do not omit any required id and do not add extra ids.\n\n" +
          `Questions:\n${JSON.stringify(targetQuestions)}\n\n` +
          `Market state:\n${JSON.stringify(compactState)}\n\n` +
          `Answer shape example (replace numbers with your numeric forecasts):\n{"answers":{${shapeExamples}}}\n\n` +
          `Return {\"answers\":{...}} with all ${targetIds.length} question ids.\n` +
          (missing.length ? `The previous response was missing or invalid for: ${missing.join(", ")}. Return corrected numeric answers for those ids.\n` : "") +
          "Return now:"
        );
      };

      const accumulatedAnswers: Record<string, any> = {};
      let issues: string[] = [];
      let missingIds: string[] = [];
      let lastInvalidText: string | null = null;
      let attempts = 0;
      let fallbackAttempted = false;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          if (opts?.signal?.aborted) throw new Error("Request aborted");
          attempts = attempt + 1;
          if (attempt > 0) opts?.onAttempt?.(attempts);
          const result = await this.appleGenerateFn(buildPrompt(missingIds), timeoutMs);
          if (!result.ok || !result.text) {
            throw new Error(result.error || "Apple Intelligence returned no text");
          }
          let parsed: any;
          try {
            parsed = extractJsonObject(String(result.text));
          } catch {
            lastInvalidText = String(result.text);
            issues = ["invalid JSON"];
            missingIds = missingIds.length ? missingIds : required.slice();
            if (attempt < 1) continue;
            break;
          }
          lastInvalidText = null;
          let candidateAnswers = parsed?.answers || parsed?.results || parsed;
          if (Array.isArray(candidateAnswers)) {
            const asObject: Record<string, any> = {};
            for (const item of candidateAnswers) {
              if (item && typeof item === "object" && typeof item.id === "string") {
                const { id, ...rest } = item;
                asObject[id] = Object.keys(rest).length ? rest : item;
              }
            }
            candidateAnswers = asObject;
          }
          const aliases = appleAnswerAliases(questions, required);
          if (candidateAnswers && typeof candidateAnswers === "object" && !Array.isArray(candidateAnswers)) {
            for (const [k, v] of Object.entries(candidateAnswers)) {
              const qid = required.includes(k) ? k : aliases[k];
              if (!qid || v === null || v === undefined) continue;
              const normalized = normalizeAppleAnswerValue(questions[qid], v);
              if (normalized && typeof normalized === "object" && !Array.isArray(normalized)) {
                accumulatedAnswers[qid] = normalized;
              }
            }
          }
          const check = parseSystemOneResponse({ answers: accumulatedAnswers }, questions);
          issues = check.issues;
          missingIds = questionIdsFromIssues(issues, required);
          if (issues.length === 0) break;
        }
        if (lastInvalidText && issues.length > 0 && Object.keys(accumulatedAnswers).length === 0) {
          throw new Error(`Apple Intelligence returned invalid JSON: ${lastInvalidText.slice(0, 200)}`);
        }
        if (issues.length > 0) {
          if (canFallback) {
            fallbackAttempted = true;
            const fb = await this.systemOne(state, questions, "gemini", opts);
            return {
              ...fb,
              requestedProvider: "apple",
              fallbackOccurred: true,
              fallbackReason: `Apple Intelligence incomplete/malformed answers: ${issues.join("; ")}`,
              responseStatus: "fallback",
            };
          }
          if (lastInvalidText) {
            throw new Error(`Apple Intelligence returned invalid JSON: ${lastInvalidText.slice(0, 200)}`);
          }
          throw new Error(`Apple Intelligence returned incomplete answers: ${issues.join("; ")}`);
        }
        return {
          raw: { answers: accumulatedAnswers },
          latencyMs: Date.now() - t0,
          attempts,
          requestedProvider: "apple",
          actualProvider: "apple",
          actualModel: "apple-intelligence",
          fallbackOccurred: false,
          fallbackReason: null,
          responseStatus: "success",
        };
      } catch (err: any) {
        const errMsg = String(err?.message || err);
        if (canFallback && !fallbackAttempted && !opts?.signal?.aborted && !/hourly model budget/i.test(errMsg)) {
          fallbackAttempted = true;
          const fb = await this.systemOne(state, questions, "gemini", opts);
          return {
            ...fb,
            requestedProvider: "apple",
            fallbackOccurred: true,
            fallbackReason: errMsg,
            responseStatus: "fallback",
          };
        }
        throw err;
      }
    }
    if (requestedProvider === "openai_compatible") {
      const res = await callOpenAiCompatibleForecast({
        baseUrl: this.settings.secondary_ai_base_url,
        model: this.settings.secondary_ai_model,
        apiKey: this.settings.secondary_ai_api_key,
        state,
        questions,
        signal: opts?.signal,
        timeoutMs: Math.max(5000, this.settings.kairos_timeout_s * 1000),
        allowLocalEndpoint: this.settings.secondary_ai_allow_local,
      });
      return {
        raw: res.raw,
        latencyMs: res.latencyMs,
        attempts: 1,
        usage: res.usage ?? undefined,
        requestedProvider: "openai_compatible",
        actualProvider: "openai_compatible",
        actualModel: res.actualModel,
        fallbackOccurred: false,
        fallbackReason: null,
        responseStatus: "success",
      };
    }
    if (requestedProvider === "apple_bridge") {
      const res = await callAppleBridgeForecast({
        bridgeUrl: this.settings.apple_bridge_url,
        token: this.settings.apple_bridge_token,
        state,
        questions,
        signal: opts?.signal,
        timeoutMs: Math.max(5000, this.settings.kairos_timeout_s * 1000),
        allowLocalEndpoint: this.settings.apple_bridge_allow_local,
      });
      return {
        raw: res.raw,
        latencyMs: res.latencyMs,
        attempts: 1,
        usage: res.usage ?? undefined,
        requestedProvider: "apple_bridge",
        actualProvider: "apple_bridge",
        actualModel: res.actualModel,
        fallbackOccurred: false,
        fallbackReason: null,
        responseStatus: "success",
      };
    }
    if (requestedProvider !== "gemini") {
      throw new Error(`Unsupported model provider: ${requestedProvider}`);
    }
    const apiKey = this.getApiKey(requestedProvider);
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set");
    }
    const model = this.settings.getModelId(requestedProvider);
    const res = await this.systemOneGemini(apiKey, model, state, questions, opts?.onAttempt, opts?.signal);
    const fellBack = res.actualModel !== model;
    return {
      ...res,
      requestedProvider: "gemini",
      actualProvider: "gemini",
      actualModel: res.actualModel,
      fallbackOccurred: fellBack,
      fallbackReason: fellBack ? `Primary model ${model} fell back to ${res.actualModel}` : null,
      responseStatus: fellBack ? "fallback" : "success",
    };
  }

  private async analyzeNewsWithApple(
    payload: { tracked_symbols: string[]; headlines: any[] },
  ): Promise<any> {
    const prompt =
      "You are a crypto derivatives news analyst.\n" +
      "Return one valid JSON object only matching: {\"forecasts\":[{\"id\":\"...\",\"impact\":\"high|medium|low\",\"sentiment\":\"bullish|bearish|neutral|mixed\",\"horizon_min\":60,\"summary\":\"...\",\"affected_symbols\":[{\"symbol\":\"BTCUSDT\",\"direction\":\"bullish|bearish|neutral\",\"confidence\":0.5}]}]}.\n" +
      "Analyze each headline for short-term perpetual futures impact (horizon_min 15..240) using only tracked_symbols for affected_symbols.\n" +
      `Input:\n${JSON.stringify(payload)}\nReturn JSON now:`;
    const timeoutMs = Math.max(8000, this.settings.kairos_timeout_s * 1000);
    const res = await this.appleGenerateFn(prompt, timeoutMs);
    if (!res.ok || !res.text) {
      throw new Error(res.error || "Apple Intelligence returned no news response");
    }
    const parsed = extractJsonObject(res.text);
    if (!parsed || !Array.isArray(parsed.forecasts)) {
      throw new Error("Apple Intelligence returned invalid news forecasts");
    }
    return parsed;
  }

  async analyzeNewsHeadlines(
    items: Array<{ id: string; source: string; title: string; summary?: string; symbols?: string[]; market_wide?: boolean; published_ts?: number | null }>,
    trackedSymbols: string[],
    providerOverride?: string,
  ): Promise<
    Array<{
      id: string;
      source: string;
      title: string;
      published_ts: number | null;
      impact: "high" | "medium" | "low";
      sentiment: "bullish" | "bearish" | "neutral" | "mixed";
      horizon_min: number;
      summary: string;
      affected_symbols: Array<{ symbol: string; direction: "bullish" | "bearish" | "neutral"; confidence: number }>;
    }>
  > {
    if (!items.length) return [];
    const payload = {
      tracked_symbols: trackedSymbols,
      headlines: items.map((it) => ({
        id: it.id,
        source: it.source,
        title: it.title,
        summary: (it.summary || "").slice(0, 280),
        matched_symbols: it.symbols || [],
        market_wide: Boolean(it.market_wide),
      })),
    };

    const targetProvider = providerOverride || this.provider;
    if (this.settings.gemini_only_mode && targetProvider !== "gemini") {
      throw new Error(`Provider "${targetProvider}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
    }
    const geminiKey = this.getApiKey("gemini");
    let raw: any = null;

    if (targetProvider === "apple") {
      if (!this.appleAvailableFn()) {
        throw new Error(this.settings.modelNotConfiguredMessage("apple"));
      }
      raw = await this.analyzeNewsWithApple(payload);
    } else if (targetProvider === "openai_compatible") {
      const base = this.settings.secondary_ai_base_url;
      const model = this.settings.secondary_ai_model;
      const urlCheck = base ? validateProviderHttpUrl(base, { allowLocalEndpoint: this.settings.secondary_ai_allow_local }) : null;
      if (!urlCheck?.ok || !model) {
        throw new Error(this.settings.modelNotConfiguredMessage("openai_compatible"));
      }
      const cleanBase = urlCheck.url.replace(/\/+$/, "");
      const endpoint = /\/chat\/completions$/i.test(cleanBase) ? cleanBase : `${cleanBase}/chat/completions`;
      const key = String(this.settings.secondary_ai_api_key || "").trim();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (key) headers.Authorization = `Bearer ${key}`;
      const prompt =
        "You are a crypto derivatives news analyst.\n" +
        'Return one valid JSON object only matching: {"forecasts":[{"id":"...","impact":"high|medium|low","sentiment":"bullish|bearish|neutral|mixed","horizon_min":60,"summary":"...","affected_symbols":[{"symbol":"BTCUSDT","direction":"bullish|bearish|neutral","confidence":0.5}]}]}.\n' +
        "Analyze each headline for short-term perpetual futures impact (horizon_min 15..240) using only tracked_symbols for affected_symbols.\n" +
        `Input:\n${JSON.stringify(payload)}\nReturn JSON now:`;
      const res = await secureProviderFetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
        }),
        timeoutMs: Math.max(8000, this.settings.kairos_timeout_s * 1000),
        allowLocalEndpoint: this.settings.secondary_ai_allow_local,
        extraSecrets: key ? [key] : [],
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`OpenAI-compatible news HTTP ${res.status}: ${redactSecrets(errText || res.statusText, key ? [key] : []).slice(0, 200)}`);
      }
      const data: any = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      const text = Array.isArray(content)
        ? content.map((part: any) => (typeof part === "string" ? part : part?.text || "")).join("")
        : typeof content === "string"
          ? content
          : String(content ?? "");
      const parsed = extractFirstJsonObject(text);
      if (!parsed || !Array.isArray(parsed.forecasts)) {
        throw new Error("OpenAI-compatible provider returned invalid news forecasts");
      }
      raw = parsed;
    } else if (targetProvider === "apple_bridge") {
      const base = this.settings.apple_bridge_url;
      const urlCheck = base ? validateProviderHttpUrl(base, { allowLocalEndpoint: this.settings.apple_bridge_allow_local }) : null;
      if (!urlCheck?.ok) {
        throw new Error(this.settings.modelNotConfiguredMessage("apple_bridge"));
      }
      const cleanBase = urlCheck.url.replace(/\/+$/, "");
      const endpoint = /\/forecast$/i.test(cleanBase) ? cleanBase.replace(/\/forecast$/i, "/news") : `${cleanBase}/news`;
      const token = String(this.settings.apple_bridge_token || "").trim();
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await secureProviderFetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        timeoutMs: Math.max(8000, this.settings.kairos_timeout_s * 1000),
        allowLocalEndpoint: this.settings.apple_bridge_allow_local,
        extraSecrets: token ? [token] : [],
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Apple bridge news HTTP ${res.status}: ${redactSecrets(errText || res.statusText, token ? [token] : []).slice(0, 200)}`);
      }
      const data: any = await res.json();
      const parsed = Array.isArray(data?.forecasts) ? data : data?.raw && Array.isArray(data.raw.forecasts) ? data.raw : null;
      if (!parsed) throw new Error("Apple bridge returned invalid news forecasts");
      raw = parsed;
    } else if (targetProvider !== "gemini") {
      throw new Error(`Unsupported model provider: ${targetProvider}`);
    }

    if (!raw) {
      const apiKey = geminiKey;
      if (!apiKey) {
        throw new Error("GEMINI_API_KEY is not set");
      }
      const ai = this.getClient(apiKey);
      const model = this.settings.getModelId("gemini");
      const isGemini4 = model.startsWith("gemini-4-");

      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          forecasts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                impact: { type: Type.STRING },
                sentiment: { type: Type.STRING },
                horizon_min: { type: Type.NUMBER },
                summary: { type: Type.STRING },
                affected_symbols: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      symbol: { type: Type.STRING },
                      direction: { type: Type.STRING },
                      confidence: { type: Type.NUMBER },
                    },
                    required: ["symbol", "direction", "confidence"],
                  },
                },
              },
              required: ["id", "impact", "sentiment", "horizon_min", "summary", "affected_symbols"],
            },
          },
        },
        required: ["forecasts"],
      };

      const runOnce = async (useModel: string) => {
        const resp = await ai.models.generateContent({
          model: useModel,
          contents: JSON.stringify(payload),
          config: {
            systemInstruction:
              "You are a crypto derivatives news analyst. For each headline, assess short-term perpetual futures price impact (impact: 'high'|'medium'|'low', sentiment: 'bullish'|'bearish'|'neutral'|'mixed', horizon_min in 15..240), summarize market implication in one concise sentence, and list affected symbols from tracked_symbols (or BTCUSDT/ETHUSDT for macro crypto events) with direction ('bullish'|'bearish'|'neutral') and confidence in [0,1].",
            responseMimeType: "application/json",
            responseSchema,
            ...(useModel.startsWith("gemini-4-") ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
            abortSignal: AbortSignal.timeout(Math.max(8000, this.settings.kairos_timeout_s * 1000)),
          },
        });
        const text = resp.text?.trim();
        if (!text) throw new Error("Gemini returned an empty news response");
        return JSON.parse(text);
      };

      try {
        raw = await runOnce(model);
      } catch (err: any) {
        const info = this.formatGeminiError(err);
        if (info.transient) {
          await new Promise((r) => setTimeout(r, 900));
          try {
            raw = await runOnce(isGemini4 ? "gemini-3.5-flash-lite" : model);
          } catch (retryErr: any) {
            throw new Error(this.formatGeminiError(retryErr).msg);
          }
        } else {
          throw new Error(info.msg);
        }
      }
    }

    const byId = new Map(items.map((i) => [i.id, i]));
    const out: any[] = [];
    for (const f of raw?.forecasts || []) {
      const src = byId.get(String(f.id || ""));
      if (!src) continue;
      const imp = ["high", "medium", "low"].includes(String(f.impact).toLowerCase()) ? String(f.impact).toLowerCase() : "low";
      const sent = ["bullish", "bearish", "neutral", "mixed"].includes(String(f.sentiment).toLowerCase())
        ? String(f.sentiment).toLowerCase()
        : "neutral";
      out.push({
        id: src.id,
        source: src.source,
        title: src.title,
        published_ts: src.published_ts ?? null,
        analyzed_ts: Date.now() / 1000,
        impact: imp as "high" | "medium" | "low",
        sentiment: sent as "bullish" | "bearish" | "neutral" | "mixed",
        horizon_min: Math.max(15, Math.min(240, Math.round(Number(f.horizon_min) || 60))),
        summary: String(f.summary || "").slice(0, 260),
        affected_symbols: Array.isArray(f.affected_symbols)
          ? f.affected_symbols
              .map((a: any) => ({
                symbol: String(a.symbol || "").toUpperCase(),
                direction: ["bullish", "bearish", "neutral"].includes(String(a.direction).toLowerCase())
                  ? (String(a.direction).toLowerCase() as "bullish" | "bearish" | "neutral")
                  : "neutral",
                confidence: (() => {
                  const conf = Number(a.confidence);
                  return Number.isFinite(conf) ? Math.max(0, Math.min(1, Math.round(conf * 100) / 100)) : 0.5;
                })(),
              }))
              .filter((a: any) => trackedSymbols.includes(a.symbol))
          : [],
      });
    }
    return out;
  }

  async testModel(provider = "gemini") {
    if (provider === "apple") {
      if (!this.appleAvailableFn()) {
        return {
          ok: false,
          provider: "apple",
          error: appleIntelligenceStatus().reason || "Apple Intelligence is not available on this Mac",
        };
      }
      const questions = {
        direction: {
          type: "noul",
          instructions: "Smoke check: will BTCUSDT close higher in 5 minutes?",
          criteria: { true: "Higher", false: "At or lower" },
        },
      };
      const state = { instrument: "BTCUSDT", last_price: 95000, note: "connectivity check" };
      try {
        const { raw, latencyMs } = await this.systemOne(state, questions, "apple", { noFallback: true });
        return { ok: true, provider: "apple", model: "apple-intelligence", latency_ms: latencyMs, sample: raw };
      } catch (err: any) {
        return { ok: false, provider: "apple", error: String(err?.message || err) };
      }
    }
    if (provider === "openai_compatible") {
      if (!this.settings.secondary_ai_base_url?.trim() || !this.settings.secondary_ai_model?.trim()) {
        return { ok: false, provider, error: this.settings.modelNotConfiguredMessage("openai_compatible") };
      }
      const questions = {
        direction: {
          type: "noul",
          instructions: "Smoke check: will BTCUSDT close higher in 5 minutes?",
          criteria: { true: "Higher", false: "At or lower" },
        },
      };
      const state = { instrument: "BTCUSDT", last_price: 95000, note: "connectivity check" };
      try {
        const { raw, latencyMs, actualModel } = await this.systemOne(state, questions, "openai_compatible", { noFallback: true });
        return { ok: true, provider, model: actualModel, latency_ms: latencyMs, sample: raw };
      } catch (err: any) {
        return { ok: false, provider, error: String(err?.message || err) };
      }
    }
    if (provider === "apple_bridge") {
      if (!this.settings.apple_bridge_url?.trim()) {
        return { ok: false, provider, error: this.settings.modelNotConfiguredMessage("apple_bridge") };
      }
      const questions = {
        direction: {
          type: "noul",
          instructions: "Smoke check: will BTCUSDT close higher in 5 minutes?",
          criteria: { true: "Higher", false: "At or lower" },
        },
      };
      const state = { instrument: "BTCUSDT", last_price: 95000, note: "connectivity check" };
      try {
        const { raw, latencyMs, actualModel } = await this.systemOne(state, questions, "apple_bridge", { noFallback: true });
        return { ok: true, provider, model: actualModel, latency_ms: latencyMs, sample: raw };
      } catch (err: any) {
        return { ok: false, provider, error: String(err?.message || err) };
      }
    }
    if (provider !== "gemini") {
      return { ok: false, error: `Unsupported model provider: ${provider}` };
    }
    const apiKey = this.getApiKey(provider);
    if (!apiKey) {
      return { ok: false, error: "GEMINI_API_KEY is not set" };
    }
    const questions = {
      direction: {
        type: "noul",
        instructions: "Smoke check: will BTCUSDT close higher in 5 minutes?",
        criteria: { true: "Higher", false: "At or lower" },
      },
    };
    const state = { instrument: "BTCUSDT", last_price: 95000, note: "connectivity check" };
    try {
      const { raw, latencyMs } = await this.systemOne(state, questions, provider, { noFallback: true });
      return { ok: true, provider, model: this.settings.getModelId(provider), latency_ms: latencyMs, sample: raw };
    } catch (err: any) {
      return { ok: false, provider, error: String(err?.message || err) };
    }
  }
}
