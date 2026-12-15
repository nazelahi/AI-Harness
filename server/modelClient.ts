import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { MODELS, type ModelSpec, type Settings } from "./config.ts";
import { appleIntelligenceAvailable, appleIntelligenceGenerate } from "./appleIntelligence.ts";
import { BRACKET_IDS, RETURN_BIN_IDS } from "./quant.ts";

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
    if (required.length === 0 || required.includes(id)) ids.add(id);
  }
  return [...ids];
}

// Backwards/alias-friendly names for callers and tests.
export const extractQuestionIds = questionIdsFromIssues;
export const extractQuestionIdsFromIssues = questionIdsFromIssues;
export const missingQuestionIds = questionIdsFromIssues;

export function parseSystemOneResponse(raw: any, questions: Record<string, any>): { parsed: Record<string, ParsedAnswer>; issues: string[] } {
  const answers = raw?.answers || raw?.results || raw || {};
  const parsed: Record<string, ParsedAnswer> = {};
  const issues: string[] = [];

  for (const [qid, q] of Object.entries<any>(questions)) {
    const a = answers[qid];
    if (!a || typeof a !== "object") {
      issues.push(`missing ${qid}`);
      continue;
    }
    if (q.type === "choice") {
      const ids = qid === "return_distribution" ? RETURN_BIN_IDS : BRACKET_IDS;
      const src = a.probs || a.probabilities || a;
      const probs: Record<string, number> = {};
      let sum = 0;
      for (const id of ids) {
        const v = Number(src[id]);
        probs[id] = Number.isFinite(v) && v >= 0 ? v : 0;
        sum += probs[id];
      }
      if (sum <= 0) {
        issues.push(`${qid}: zero probability sum`);
        continue;
      }
      for (const id of ids) probs[id] = Math.round((probs[id] / sum) * 10000) / 10000;
      parsed[qid] = { type: "choice", probs };
    } else if (q.type === "noul") {
      let p = Number(a.p ?? a.prob ?? a.probability ?? a.probs?.true ?? a.true);
      if (!Number.isFinite(p)) {
        issues.push(`${qid}: invalid probability`);
        continue;
      }
      p = Math.max(0, Math.min(1, p));
      parsed[qid] = { type: "noul", p: Math.round(p * 10000) / 10000 };
    } else if (q.type === "score") {
      let score = Number(a.score ?? a.value ?? a.expected);
      if (!Number.isFinite(score) && Array.isArray(a.probs)) {
        score = a.probs.reduce((acc: number, v: number, idx: number) => acc + Number(v) * idx, 0);
      }
      if (!Number.isFinite(score)) {
        issues.push(`${qid}: invalid score`);
        continue;
      }
      score = Math.max(0, Math.min(4, score));
      parsed[qid] = { type: "score", score: Math.round(score * 1000) / 1000 };
    }
  }
  return { parsed, issues };
}

export function mirrorState(state: Record<string, any>): Record<string, any> {
  const clone = JSON.parse(JSON.stringify(state));
  if (typeof clone.range_position_24h_0_to_1 === "number") {
    clone.range_position_24h_0_to_1 = Math.round((1 - clone.range_position_24h_0_to_1) * 100) / 100;
  }
  if (clone.trend_by_timeframe) {
    for (const blk of Object.values<any>(clone.trend_by_timeframe)) {
      if (typeof blk.ema20_dist_pct === "number") blk.ema20_dist_pct = -blk.ema20_dist_pct;
      if (typeof blk.ema50_dist_pct === "number") blk.ema50_dist_pct = -blk.ema50_dist_pct;
      if (typeof blk.rsi14 === "number") blk.rsi14 = Math.round((100 - blk.rsi14) * 10) / 10;
      if (typeof blk.di_plus_minus_di === "number") blk.di_plus_minus_di = -blk.di_plus_minus_di;
      if (typeof blk.chg_5_bars_pct === "number") blk.chg_5_bars_pct = -blk.chg_5_bars_pct;
      if (typeof blk.chg_20_bars_pct === "number") blk.chg_20_bars_pct = -blk.chg_20_bars_pct;
    }
  }
  if (clone.order_flow) {
    for (const fw of Object.values<any>(clone.order_flow)) {
      if (typeof fw.imbalance === "number") fw.imbalance = -fw.imbalance;
      if (typeof fw.cvd_usd === "number") fw.cvd_usd = -fw.cvd_usd;
      const buy = fw.buy_usd;
      fw.buy_usd = fw.sell_usd;
      fw.sell_usd = buy;
    }
  }
  if (clone.order_book && typeof clone.order_book.imbalance_top5 === "number") {
    clone.order_book.imbalance_top5 = -clone.order_book.imbalance_top5;
  }
  if (clone.derivatives) {
    if (typeof clone.derivatives.funding_rate_bp === "number") {
      clone.derivatives.funding_rate_bp = -clone.derivatives.funding_rate_bp;
    }
    if (typeof clone.derivatives.accounts_long_share === "number") {
      clone.derivatives.accounts_long_share = Math.round((1 - clone.derivatives.accounts_long_share) * 1000) / 1000;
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

  if (orig.mean_reversion) out.mean_reversion = orig.mean_reversion;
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

export class ModelClient {
  settings: Settings;
  private apiKeyOverride?: string;
  private cachedClients = new Map<string, GoogleGenAI>();

  constructor(settings: Settings, apiKeyOverride?: string) {
    this.settings = settings;
    this.apiKeyOverride = apiKeyOverride?.trim() || undefined;
  }

  private getApiKey(provider: string = this.settings.model_provider): string {
    if (this.apiKeyOverride && provider === "gemini") return this.apiKeyOverride;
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
    return Boolean(this.getApiKey());
  }

  private async callGeminiOnce(
    ai: GoogleGenAI,
    model: string,
    prompt: string,
    questions: Record<string, any>,
  ): Promise<{ raw: any; latencyMs: number }> {
    const t0 = Date.now();
    const isGemini4 = model.startsWith("gemini-4-");
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: GEMINI_SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        responseSchema: buildGeminiSchema(questions),
        ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
        abortSignal: AbortSignal.timeout(Math.max(5000, this.settings.kairos_timeout_s * 1000)),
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
    return { raw: { answers: parsed }, latencyMs };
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
      /UNAVAILABLE|high demand|overloaded|503|timed out|ECONNRESET|ETIMEDOUT/i.test(rawMsg);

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
  ): Promise<{ raw: any; latencyMs: number; attempts: number }> {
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
        const res = await this.callGeminiOnce(ai, step.model, prompt, questions);
        return { ...res, attempts: i + 1 };
      } catch (err: any) {
        lastInfo = this.formatGeminiError(err);
        const hasNext = i < plan.length - 1;
        if (!lastInfo.transient || !hasNext) {
          throw new Error(lastInfo.msg);
        }
        if (step.waitMs > 0) {
          const jitter = Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, step.waitMs + jitter));
        }
      }
    }
    throw new Error(lastInfo.msg);
  }

  async systemOne(
    state: Record<string, any>,
    questions: Record<string, any>,
    providerOverride?: string,
    opts?: { onAttempt?: (attempt: number) => void },
  ): Promise<{ raw: any; latencyMs: number; attempts?: number }> {
    const provider = providerOverride || this.provider;
    if (provider === "apple") {
      if (!appleIntelligenceAvailable()) {
        if (this.getApiKey("gemini")) {
          return this.systemOne(state, questions, "gemini", opts);
        }
        throw new Error("Apple Intelligence is not available on this Mac");
      }
      const t0 = Date.now();
      const required = Object.keys(questions);
      const buildPrompt = (missing: string[] = []) => {
        const targetIds = missing.length ? missing : required;
        return (
          "You are a quantitative perpetual-futures probabilistic forecaster.\n" +
          "Return one valid JSON object only. No markdown, no code fences, no prose, no trailing commas.\n" +
          `You must answer EVERY question id: ${targetIds.join(", ")}.\n` +
          "The top-level object must have exactly one key, \"answers\".\n" +
          "Each answer must use numeric values only, never strings, null, or booleans.\n" +
          "For choice questions, probs must include every option key from that question's criteria and sum to 1.\n" +
          "For noul questions, p must be a number from 0 to 1.\n" +
          "For score questions, score must be a number from 0 to 4.\n" +
          "Use the question instructions, criteria, historical base rates, and market state.\n" +
          "Do not omit any required id and do not add extra ids.\n" +
          "Do not copy placeholder values; compute your own numbers.\n\n" +
          `Questions:\n${JSON.stringify(questions)}\n\n` +
          `Market state:\n${JSON.stringify(state)}\n\n` +
          `Return {\"answers\":{...}} with all ${targetIds.length} question ids.\n` +
          (missing.length ? `The previous response was missing or invalid for: ${missing.join(", ")}. Return corrected numeric answers for those ids.\n` : "") +
          "Return now:"
        );
      };

      let rawAnswers: any = null;
      let issues: string[] = [];
      let missingIds: string[] = [];
      let lastInvalidText: string | null = null;
      let attempts = 0;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          attempts = attempt + 1;
          const result = await appleIntelligenceGenerate(buildPrompt(missingIds));
          if (!result.ok || !result.text) {
            throw new Error(result.error || "Apple Intelligence returned no text");
          }
          let parsed: any;
          try {
            const rawText = String(result.text).trim();
            const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
            const jsonText = fenced ? fenced[1].trim() : rawText;
            parsed = JSON.parse(jsonText);
          } catch {
            lastInvalidText = String(result.text);
            issues = ["invalid JSON"];
            missingIds = required.slice();
            rawAnswers = null;
            if (attempt < 1) continue;
            break;
          }
          lastInvalidText = null;
          rawAnswers = parsed?.answers || parsed?.results || parsed;
          const check = parseSystemOneResponse({ answers: rawAnswers }, questions);
          issues = check.issues;
          missingIds = questionIdsFromIssues(issues, required);
          if (issues.length === 0) break;
        }
        if (lastInvalidText && issues.length > 0) {
          throw new Error(`Apple Intelligence returned invalid JSON: ${lastInvalidText.slice(0, 200)}`);
        }
        if (issues.length > 0) {
          if (this.getApiKey("gemini")) {
            return this.systemOne(state, questions, "gemini", opts);
          }
          throw new Error(`Apple Intelligence returned incomplete answers: ${issues.join("; ")}`);
        }
        return { raw: { answers: rawAnswers }, latencyMs: Date.now() - t0, attempts };
      } catch (err: any) {
        if (this.getApiKey("gemini")) {
          return this.systemOne(state, questions, "gemini", opts);
        }
        throw err;
      }
    }
    if (provider !== "gemini") {
      throw new Error(`Unsupported model provider: ${provider}`);
    }
    const apiKey = this.getApiKey(provider);
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set");
    }
    const model = this.settings.getModelId(provider);
    return this.systemOneGemini(apiKey, model, state, questions, opts?.onAttempt);
  }

  async analyzeNewsHeadlines(
    items: Array<{ id: string; source: string; title: string; summary?: string; symbols?: string[]; market_wide?: boolean; published_ts?: number | null }>,
    trackedSymbols: string[],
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
    const apiKey = this.getApiKey("gemini");
    if (!apiKey) {
      throw new Error("GEMINI_API_KEY is not set");
    }
    const ai = this.getClient(apiKey);
    const model = this.settings.getModelId("gemini");
    const isGemini4 = model.startsWith("gemini-4-");
    const payload = {
      tracked_symbols: trackedSymbols,
      headlines: items.map((it) => ({
        id: it.id,
        source: it.source,
        title: it.title,
        summary: (it.summary || "").slice(0, 320),
        matched_symbols: it.symbols || [],
        market_wide: Boolean(it.market_wide),
      })),
    };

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

    let raw: any;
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
                confidence: Math.max(0, Math.min(1, Math.round(Number(a.confidence || 0) * 100) / 100)),
              }))
              .filter((a: any) => trackedSymbols.includes(a.symbol))
          : [],
      });
    }
    return out;
  }

  async testModel(provider = "gemini") {
    if (provider === "apple") {
      if (!appleIntelligenceAvailable()) {
        return { ok: false, provider: "apple", error: "Apple Intelligence is not available on this Mac" };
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
        const { raw, latencyMs } = await this.systemOne(state, questions, "apple");
        return { ok: true, provider: "apple", model: "apple-intelligence", latency_ms: latencyMs, sample: raw };
      } catch (err: any) {
        return { ok: false, provider: "apple", error: String(err?.message || err) };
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
      const { raw, latencyMs } = await this.systemOne(state, questions, provider);
      return { ok: true, provider, model: this.settings.getModelId(provider), latency_ms: latencyMs, sample: raw };
    } catch (err: any) {
      return { ok: false, provider, error: String(err?.message || err) };
    }
  }
}
