import { RETURN_BIN_IDS } from "./quant.ts";
import { redactSecrets } from "./secrets.ts";
import {
  secureProviderFetch,
  validateEndpointSyntax,
  type DnsLookupFn,
} from "./providerSecurity.ts";

export type SecondaryProviderMode = "disabled" | "auto" | "gemini" | "apple" | "openai_compatible" | "apple_bridge";
export type SecondaryProviderKind = "gemini" | "apple" | "openai_compatible" | "apple_bridge";

export interface SecondaryForecastResponse {
  raw: Record<string, any>;
  actualModel: string;
  usage: Record<string, any> | null;
  latencyMs: number;
}

export interface SecondaryHealthCheckResult {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  models: string[];
  modelFound: boolean | null;
  error: string | null;
  permissionDenied: boolean;
  unreachable: boolean;
}

export const SECONDARY_SYSTEM_INSTRUCTION = `You are a quantitative perpetual-futures probabilistic forecaster inside a live forward-testing calibration harness.
Given a JSON market state snapshot and a set of structured forecasting questions:
1. Anchor every forecast on historical_base_rates when present, deviating only when specific multi-timeframe trend, order flow, order book depth/imbalance, derivatives positioning, or cross-market signals justify a shift.
2. Output strictly calibrated probabilities in [0, 1]. Every choice question's probs object must sum to 1.0 across its options.
3. For noul questions, output p = P(true) in [0, 1].
4. For score questions, output score in [0, 4] matching the criteria rubric.
5. Maintain cross-question mathematical consistency between long_bracket, short_bracket, return_distribution, direction, and big_move.
Respond strictly as a single valid JSON object keyed by the question IDs (no markdown, no explanation).`;

/**
 * Validate an outbound provider URL cleanly (http/https only, no embedded credentials,
 * metadata hosts/IPs always blocked). Loopback/private hosts require explicit allowLocalEndpoint
 * when enforced by the caller.
 */
export function validateProviderHttpUrl(
  rawUrl: string,
  opts: { allowLocalEndpoint?: boolean } = {}
): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { ok: false, reason: "provider URL is empty" };
  }
  const syntax = validateEndpointSyntax(trimmed, {
    allowLocalEndpoint: opts.allowLocalEndpoint ?? true,
  });
  if (!syntax.ok || !syntax.url) {
    return { ok: false, reason: syntax.error || "invalid provider URL" };
  }
  return { ok: true, url: syntax.url };
}

/**
 * Build a concise JSON example skeleton matching the requested questions so local
 * open-weights models (Ollama / LM Studio / vLLM) return exact schema keys reliably.
 */
export function buildForecastSchemaHint(questions: Record<string, any>): Record<string, any> {
  const hint: Record<string, any> = {};
  for (const [qid, q] of Object.entries<any>(questions)) {
    if (q?.type === "choice") {
      const keys =
        q.criteria && typeof q.criteria === "object" && !Array.isArray(q.criteria)
          ? Object.keys(q.criteria)
          : qid === "return_distribution"
            ? RETURN_BIN_IDS
            : ["target_first", "stop_first", "neither"];
      const eq = Math.round((1 / Math.max(1, keys.length)) * 1000) / 1000;
      const probs: Record<string, number> = {};
      for (const k of keys) probs[k] = eq;
      hint[qid] = { probs };
    } else if (q?.type === "noul") {
      hint[qid] = { p: 0.5 };
    } else if (q?.type === "score") {
      hint[qid] = { score: 2 };
    }
  }
  return hint;
}

/** Extract the first valid JSON object from model text (tolerates markdown code fences). */
export function extractFirstJsonObject(text: string): Record<string, any> | null {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;

  const candidates: string[] = [trimmed];
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, any>;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

function buildChatCompletionsUrl(normalizedBaseUrl: string): string {
  if (/\/chat\/completions$/i.test(normalizedBaseUrl)) return normalizedBaseUrl;
  return `${normalizedBaseUrl}/chat/completions`;
}

function buildModelsListUrl(normalizedBaseUrl: string): string {
  const stripped = normalizedBaseUrl.replace(/\/chat\/completions$/i, "").replace(/\/+$/, "");
  if (/\/models$/i.test(stripped)) return stripped;
  return `${stripped}/models`;
}

function buildAppleBridgeForecastUrl(normalizedBridgeUrl: string): string {
  if (/\/forecast$/i.test(normalizedBridgeUrl)) return normalizedBridgeUrl;
  return `${normalizedBridgeUrl}/forecast`;
}

function buildAppleBridgeHealthUrl(normalizedBridgeUrl: string): string {
  const stripped = normalizedBridgeUrl.replace(/\/forecast$/i, "").replace(/\/+$/, "");
  if (/\/health$/i.test(stripped)) return stripped;
  return `${stripped}/health`;
}

/**
 * Check OpenAI-compatible endpoint connectivity & verify whether the configured model
 * exists in `/models` when supported by the server (Ollama, LM Studio, vLLM, OpenAI).
 */
export async function checkOpenAiCompatibleHealth(opts: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  allowLocalEndpoint?: boolean;
  enforceSsrf?: boolean;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}): Promise<SecondaryHealthCheckResult> {
  const t0 = Date.now();
  const allowLocal = opts.allowLocalEndpoint ?? Boolean(opts.fetchImpl && !opts.enforceSsrf);
  const urlCheck = validateProviderHttpUrl(opts.baseUrl, { allowLocalEndpoint: allowLocal });
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - t0,
      models: [],
      modelFound: null,
      error: urlCheck.reason,
      permissionDenied: false,
      unreachable: true,
    };
  }
  const cleanKey = String(opts.apiKey || "").trim();
  const extraSecrets = cleanKey ? [cleanKey] : [];
  const headers: Record<string, string> = {};
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;

  const modelsUrl = buildModelsListUrl(urlCheck.url);
  try {
    const res = await secureProviderFetch(modelsUrl, {
      method: "GET",
      headers,
      timeoutMs: Math.max(1000, Number(opts.timeoutMs ?? 8_000)),
      allowLocalEndpoint: allowLocal,
      enforceSsrf: opts.enforceSsrf,
      lookupFn: opts.lookupFn,
      fetchImpl: opts.fetchImpl,
      extraSecrets,
    });
    const latencyMs = Date.now() - t0;
    if (res.status === 401 || res.status === 403) {
      const txt = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        modelFound: null,
        error: `Authentication failed (HTTP ${res.status}): ${redactSecrets(txt || res.statusText, extraSecrets).slice(0, 180)}`,
        permissionDenied: true,
        unreachable: false,
      };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        modelFound: null,
        error: `Models endpoint HTTP ${res.status}: ${redactSecrets(txt || res.statusText, extraSecrets).slice(0, 180)}`,
        permissionDenied: false,
        unreachable: false,
      };
    }

    const data: any = await res.json().catch(() => null);
    const list: string[] = Array.isArray(data?.data)
      ? data.data.map((m: any) => String(m?.id || m?.name || "").trim()).filter(Boolean)
      : Array.isArray(data?.models)
        ? data.models.map((m: any) => String(m?.name || m?.model || m?.id || "").trim()).filter(Boolean)
        : [];
    const targetModel = String(opts.model || "").trim();
    const modelFound =
      list.length > 0 && targetModel
        ? list.some((id) => id === targetModel || id.toLowerCase() === targetModel.toLowerCase())
        : null;
    if (modelFound === false) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: list.slice(0, 50),
        modelFound: false,
        error: `Configured model "${targetModel}" not found on endpoint (available: ${list.slice(0, 5).join(", ") || "none"})`,
        permissionDenied: false,
        unreachable: false,
      };
    }
    return {
      ok: true,
      status: res.status,
      latencyMs,
      models: list.slice(0, 50),
      modelFound,
      error: null,
      permissionDenied: false,
      unreachable: false,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - t0,
      models: [],
      modelFound: null,
      error: redactSecrets(String(err?.message || err), extraSecrets),
      permissionDenied: false,
      unreachable: true,
    };
  }
}

/**
 * Check remote Apple Intelligence bridge health & auth via `/health`.
 */
export async function checkAppleBridgeHealth(opts: {
  bridgeUrl: string;
  token?: string;
  timeoutMs?: number;
  allowLocalEndpoint?: boolean;
  enforceSsrf?: boolean;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}): Promise<SecondaryHealthCheckResult> {
  const t0 = Date.now();
  const allowLocal = opts.allowLocalEndpoint ?? Boolean(opts.fetchImpl && !opts.enforceSsrf);
  const urlCheck = validateProviderHttpUrl(opts.bridgeUrl, { allowLocalEndpoint: allowLocal });
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - t0,
      models: [],
      modelFound: null,
      error: urlCheck.reason,
      permissionDenied: false,
      unreachable: true,
    };
  }
  const cleanToken = String(opts.token || "").trim();
  const extraSecrets = cleanToken ? [cleanToken] : [];
  const headers: Record<string, string> = {};
  if (cleanToken) headers.Authorization = `Bearer ${cleanToken}`;

  const healthUrl = buildAppleBridgeHealthUrl(urlCheck.url);
  try {
    const res = await secureProviderFetch(healthUrl, {
      method: "GET",
      headers,
      timeoutMs: Math.max(1000, Number(opts.timeoutMs ?? 8_000)),
      allowLocalEndpoint: allowLocal,
      enforceSsrf: opts.enforceSsrf,
      lookupFn: opts.lookupFn,
      fetchImpl: opts.fetchImpl,
      extraSecrets,
    });
    const latencyMs = Date.now() - t0;
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        modelFound: null,
        error: `Apple bridge authentication failed (HTTP ${res.status})`,
        permissionDenied: true,
        unreachable: false,
      };
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        modelFound: null,
        error: `Apple bridge health HTTP ${res.status}: ${redactSecrets(txt || res.statusText, extraSecrets).slice(0, 180)}`,
        permissionDenied: false,
        unreachable: false,
      };
    }
    const data: any = await res.json().catch(() => null);
    if (data && typeof data === "object" && data.available === false) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        models: [],
        modelFound: false,
        error: redactSecrets(String(data.reason || "Apple bridge reports Apple Intelligence unavailable"), extraSecrets),
        permissionDenied: false,
        unreachable: false,
      };
    }
    return {
      ok: true,
      status: res.status,
      latencyMs,
      models: data?.model ? [String(data.model)] : ["apple-bridge"],
      modelFound: true,
      error: null,
      permissionDenied: false,
      unreachable: false,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: null,
      latencyMs: Date.now() - t0,
      models: [],
      modelFound: null,
      error: redactSecrets(String(err?.message || err), extraSecrets),
      permissionDenied: false,
      unreachable: true,
    };
  }
}

/**
 * Call any OpenAI-compatible `/chat/completions` endpoint (Ollama, LM Studio,
 * vLLM, OpenAI, Groq, Together, DeepSeek, etc.) for an independent structured forecast.
 */
export async function callOpenAiCompatibleForecast(opts: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  state: Record<string, any>;
  questions: Record<string, any>;
  signal?: AbortSignal;
  timeoutMs?: number;
  allowLocalEndpoint?: boolean;
  enforceSsrf?: boolean;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}): Promise<SecondaryForecastResponse> {
  const allowLocal = opts.allowLocalEndpoint ?? Boolean(opts.fetchImpl && !opts.enforceSsrf);
  const urlCheck = validateProviderHttpUrl(opts.baseUrl, { allowLocalEndpoint: allowLocal });
  if (!urlCheck.ok) {
    throw new Error(`Invalid secondary AI base URL: ${urlCheck.reason}`);
  }
  const model = String(opts.model || "").trim();
  if (!model) {
    throw new Error("Secondary AI model is not configured (set CTB_SECONDARY_AI_MODEL)");
  }

  const endpoint = buildChatCompletionsUrl(urlCheck.url);
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs ?? 20_000));
  const schemaHint = buildForecastSchemaHint(opts.questions);
  const userContent = JSON.stringify({
    state: opts.state,
    questions: opts.questions,
    response_schema_example: schemaHint,
  });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const cleanKey = String(opts.apiKey || "").trim();
  if (cleanKey) {
    headers.Authorization = `Bearer ${cleanKey}`;
  }

  const t0 = Date.now();
  const extraSecrets = cleanKey ? [cleanKey] : [];

  const doRequest = async (includeResponseFormat: boolean) => {
    const body: Record<string, any> = {
      model,
      temperature: 0,
      messages: [
        { role: "system", content: SECONDARY_SYSTEM_INSTRUCTION },
        { role: "user", content: userContent },
      ],
    };
    if (includeResponseFormat) {
      body.response_format = { type: "json_object" };
    }
    return await secureProviderFetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: opts.signal,
      timeoutMs,
      allowLocalEndpoint: allowLocal,
      enforceSsrf: opts.enforceSsrf,
      lookupFn: opts.lookupFn,
      fetchImpl: opts.fetchImpl,
      extraSecrets,
    });
  };

  let res: Response;
  try {
    res = await doRequest(true);
    if (res.status === 400) {
      const errText = await res.text();
      if (/response_format|json_object/i.test(errText)) {
        res = await doRequest(false);
      } else {
        throw new Error(`Secondary AI HTTP 400: ${redactSecrets(errText, extraSecrets).slice(0, 240)}`);
      }
    }
  } catch (err: any) {
    throw new Error(redactSecrets(String(err?.message || err), extraSecrets));
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Secondary AI HTTP ${res.status}: ${redactSecrets(errText || res.statusText, extraSecrets).slice(0, 240)}`);
  }

  const data: any = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((part: any) => (typeof part === "string" ? part : part?.text || "")).join("")
    : String(content ?? "");
  const parsed = extractFirstJsonObject(text);
  if (!parsed) {
    throw new Error("Secondary AI returned non-JSON or empty forecast content");
  }
  const usage =
    data?.usage && typeof data.usage === "object"
      ? {
          inputTokens: data.usage.prompt_tokens ?? null,
          outputTokens: data.usage.completion_tokens ?? null,
          totalTokens: data.usage.total_tokens ?? null,
        }
      : null;

  return {
    raw: parsed,
    actualModel: typeof data?.model === "string" && data.model.trim() ? data.model.trim() : model,
    usage,
    latencyMs: Date.now() - t0,
  };
}

/**
 * Call an optional remote Apple Silicon HTTP bridge exposing local Apple Intelligence
 * to a Linux/Windows/Docker trading host.
 */
export async function callAppleBridgeForecast(opts: {
  bridgeUrl: string;
  token?: string;
  state: Record<string, any>;
  questions: Record<string, any>;
  signal?: AbortSignal;
  timeoutMs?: number;
  allowLocalEndpoint?: boolean;
  enforceSsrf?: boolean;
  lookupFn?: DnsLookupFn;
  fetchImpl?: typeof fetch;
}): Promise<SecondaryForecastResponse> {
  const allowLocal = opts.allowLocalEndpoint ?? Boolean(opts.fetchImpl && !opts.enforceSsrf);
  const urlCheck = validateProviderHttpUrl(opts.bridgeUrl, { allowLocalEndpoint: allowLocal });
  if (!urlCheck.ok) {
    throw new Error(`Invalid Apple bridge URL: ${urlCheck.reason}`);
  }

  const endpoint = buildAppleBridgeForecastUrl(urlCheck.url);
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs ?? 20_000));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const cleanToken = String(opts.token || "").trim();
  if (cleanToken) {
    headers.Authorization = `Bearer ${cleanToken}`;
  }
  const extraSecrets = cleanToken ? [cleanToken] : [];

  const t0 = Date.now();
  let res: Response;
  try {
    res = await secureProviderFetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ state: opts.state, questions: opts.questions }),
      signal: opts.signal,
      timeoutMs,
      allowLocalEndpoint: allowLocal,
      enforceSsrf: opts.enforceSsrf,
      lookupFn: opts.lookupFn,
      fetchImpl: opts.fetchImpl,
      extraSecrets,
    });
  } catch (err: any) {
    throw new Error(redactSecrets(String(err?.message || err), extraSecrets));
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Apple bridge HTTP ${res.status}: ${redactSecrets(errText || res.statusText, extraSecrets).slice(0, 240)}`);
  }

  const data: any = await res.json();
  const raw =
    data && typeof data === "object" && data.raw && typeof data.raw === "object" && !Array.isArray(data.raw)
      ? data.raw
      : data && typeof data === "object" && !Array.isArray(data)
        ? data
        : null;
  if (!raw) {
    throw new Error("Apple bridge returned invalid forecast JSON");
  }

  return {
    raw,
    actualModel: typeof data?.model === "string" && data.model.trim() ? data.model.trim() : "apple-bridge",
    usage: data?.usage && typeof data.usage === "object" ? data.usage : null,
    latencyMs: Date.now() - t0,
  };
}

