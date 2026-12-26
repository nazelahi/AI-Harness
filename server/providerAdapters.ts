import { appleIntelligenceStatus } from "./appleIntelligence.ts";
import type { Settings } from "./config.ts";
import {
  ModelClient,
  parseSystemOneResponse,
  type ParsedAnswer,
  type SystemOneResult,
} from "./modelClient.ts";
import {
  detectPlatformCapabilities,
  secureProviderFetch,
  validateEndpointSyntax,
  type DnsLookupFn,
  type PlatformCapabilities,
  type ProviderAvailabilityState,
} from "./providerSecurity.ts";
import { bracketEv, buildQuestions, computeCosts } from "./quant.ts";
import { validateSevenQuestionForecast } from "./signalIntegrity.ts";
import { redactSecrets } from "./secrets.ts";
import {
  callAppleBridgeForecast,
  callOpenAiCompatibleForecast,
  checkAppleBridgeHealth,
  checkOpenAiCompatibleHealth,
} from "./secondaryProvider.ts";

export type AIProviderId = "gemini" | "apple" | "openai_compatible" | "apple_bridge";

export const ALL_PROVIDER_IDS: readonly AIProviderId[] = [
  "gemini",
  "apple",
  "openai_compatible",
  "apple_bridge",
];

export interface ProviderIdentity {
  providerId: AIProviderId;
  providerName: string;
  modelId: string;
  kind: "cloud_api" | "native_local" | "openai_compatible" | "remote_bridge";
  isLocal: boolean;
  supportsModelListing: boolean;
}

export interface ProviderConfigurationStatus {
  providerId: AIProviderId;
  configured: boolean;
  state: "NOT_CONFIGURED" | "CONFIGURED" | "ERROR";
  reason: string | null;
  endpointHost: string | null;
  endpointUrl?: string | null;
  allowLocalEndpoint: boolean;
  modelId: string;
}

export interface ProviderHealthRecord {
  providerId: AIProviderId;
  providerName: string;
  modelId: string;
  state: ProviderAvailabilityState;
  configured: boolean;
  available: boolean;
  verified: boolean;
  stale: boolean;
  connectivityOk: boolean | null;
  modelAvailable: boolean | null;
  lastCheckedAt: number | null;
  lastSuccessfulInferenceAt: number | null;
  lastFailureAt: number | null;
  verifiedAt: number | null;
  expiresAt: number | null;
  latencyMs: number | null;
  lastError: string | null;
  failureReason: string | null;
  consecutiveFailures: number;
  totalRequests: number;
  totalSuccesses: number;
  totalFailures: number;
  availableModels?: string[];
}

export interface ProviderForecastRequest {
  snapshotId: string;
  symbol: string;
  timeframe: string;
  horizonMin?: number;
  slBp?: number;
  tpBp?: number;
  state: Record<string, any>;
  questions: Record<string, any>;
  signal?: AbortSignal;
  timeoutMs?: number;
  isTestInference?: boolean;
}

export interface NormalizedProviderForecast {
  providerId: AIProviderId;
  providerName: string;
  modelId: string;
  forecastId: string;
  snapshotId: string;
  symbol: string;
  timeframe: string;
  timestamp: number;
  direction: "LONG" | "SHORT" | "NEUTRAL";
  probabilities: {
    pUp: number;
    holdProb: number;
    longBracket: Record<string, number>;
    shortBracket: Record<string, number>;
    bigMove: number | null;
    meanReversion: number | null;
    returnDistribution: Record<string, number> | null;
  };
  expectedValue: {
    longR: number | null;
    shortR: number | null;
    bestR: number | null;
  };
  uncertainty: number | null;
  confidence: number | null;
  schemaVersion: "perp-v2";
  parsed: Record<string, ParsedAnswer>;
  validationIssues: string[];
  latencyMs: number;
  usage: Record<string, any> | null;
  attempts: number;
}

export interface TestInferenceResult {
  ok: boolean;
  providerId: AIProviderId;
  providerName: string;
  modelId: string;
  state: ProviderAvailabilityState;
  latencyMs: number;
  schemaValid: boolean;
  validationIssues: string[];
  error: string | null;
  isolated: true;
  forecast: NormalizedProviderForecast | null;
  health: ProviderHealthRecord;
}

export interface HealthCheckOptions {
  timeoutMs?: number;
  verifyInference?: boolean;
  refresh?: boolean;
}

export interface AIProviderAdapter {
  getIdentity(): ProviderIdentity;
  getConfigurationStatus(): ProviderConfigurationStatus;
  detectAvailability(): ProviderAvailabilityState;
  healthCheck(opts?: HealthCheckOptions): Promise<ProviderHealthRecord>;
  testInference(opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<TestInferenceResult>;
  generateForecast(req: ProviderForecastRequest): Promise<NormalizedProviderForecast>;
  getHealth(nowMs?: number): ProviderHealthRecord;
  hydrateHealth(snapshot: Partial<ProviderHealthRecord> & { state?: ProviderAvailabilityState }): void;
  recordOutcome(outcome: {
    status: "ok" | "error" | "timeout" | "unavailable" | "invalid";
    latencyMs?: number | null;
    error?: string | null;
    ts?: number;
  }): ProviderHealthRecord;
  dispose(): void;
}

export const DEFAULT_HEALTH_TTL_MS = 5 * 60_000;

export function buildIsolatedTestProbe(): {
  snapshotId: string;
  symbol: string;
  timeframe: string;
  horizonMin: number;
  slBp: number;
  tpBp: number;
  state: Record<string, any>;
  questions: Record<string, any>;
} {
  const slBp = 45;
  const tpBp = 90;
  const horizonMin = 60;
  return {
    snapshotId: `test-probe-${Date.now()}`,
    symbol: "BTCUSDT",
    timeframe: "5",
    horizonMin,
    slBp,
    tpBp,
    state: {
      probe: true,
      isolated_from_execution: true,
      symbol: "BTCUSDT",
      price: 95_000,
      trend_by_timeframe: {
        "5m": { ema20_slope_bp: 1.5, price_vs_ema20_pct: 0.08, rsi14: 54 },
        "1h": { ema20_slope_bp: 4.2, price_vs_ema20_pct: 0.25, rsi14: 56 },
      },
      order_book: { available: true, spread_bp: 1.1, imbalance: 0.05 },
      historical_base_rates: {
        long_bracket: { target_first: 0.36, stop_first: 0.44, neither: 0.2 },
        short_bracket: { target_first: 0.33, stop_first: 0.47, neither: 0.2 },
        direction_up: 0.51,
        big_move: 0.42,
      },
    },
    questions: buildQuestions(slBp, tpBp, horizonMin),
  };
}

function deriveDirectionAndMetrics(
  parsed: Record<string, ParsedAnswer>,
  settings: Settings,
  slBp: number,
  tpBp: number,
  costCtx: { liveSpreadBp?: number; fundingRateBpPer8h?: number; horizonMin?: number } = {}
): {
  direction: "LONG" | "SHORT" | "NEUTRAL";
  pUp: number;
  holdProb: number;
  evLongR: number | null;
  evShortR: number | null;
  bestEvR: number | null;
  confidence: number | null;
  uncertainty: number | null;
} {
  const costsLong = computeCosts(settings, { ...costCtx, side: "long" });
  const costsShort = computeCosts(settings, { ...costCtx, side: "short" });
  const lb = parsed.long_bracket?.probs;
  const sb = parsed.short_bracket?.probs;
  const evLongR = lb ? bracketEv(lb, slBp, tpBp, costsLong) : null;
  const evShortR = sb ? bracketEv(sb, slBp, tpBp, costsShort) : null;
  const bestEvR =
    evLongR != null && evShortR != null
      ? Math.max(evLongR, evShortR)
      : evLongR ?? evShortR ?? null;
  const pUp = typeof parsed.direction?.p === "number" && Number.isFinite(parsed.direction.p)
    ? parsed.direction.p
    : 0.5;
  const lbNeither = lb?.neither ?? 0;
  const sbNeither = sb?.neither ?? 0;
  const holdProb = Math.max(0, Math.min(1, (lbNeither + sbNeither) / 2));

  let direction: "LONG" | "SHORT" | "NEUTRAL" = "NEUTRAL";
  if (evLongR != null && evShortR != null) {
    if (evLongR > evShortR && pUp >= 0.5) direction = "LONG";
    else if (evShortR > evLongR && pUp <= 0.5) direction = "SHORT";
    else if (Math.abs(pUp - 0.5) >= 0.03) direction = pUp >= 0.5 ? "LONG" : "SHORT";
  } else if (Math.abs(pUp - 0.5) >= 0.02) {
    direction = pUp >= 0.5 ? "LONG" : "SHORT";
  }

  const confidence = Math.max(pUp, 1 - pUp);
  const clampedP = Math.min(1 - 1e-9, Math.max(1e-9, pUp));
  const uncertainty = -(clampedP * Math.log2(clampedP) + (1 - clampedP) * Math.log2(1 - clampedP));

  return {
    direction,
    pUp,
    holdProb,
    evLongR,
    evShortR,
    bestEvR,
    confidence,
    uncertainty,
  };
}

function classifyHttpOrRuntimeError(
  errMsg: string,
  fallbackDefault: ProviderAvailabilityState = "ERROR"
): ProviderAvailabilityState {
  const low = errMsg.toLowerCase();
  if (
    low.includes("401") ||
    low.includes("403") ||
    low.includes("permission") ||
    low.includes("unauthorized") ||
    low.includes("invalid api key") ||
    low.includes("authentication failed")
  ) {
    return "PERMISSION_DENIED";
  }
  if (
    low.includes("econnrefused") ||
    low.includes("enotfound") ||
    low.includes("unreachable") ||
    low.includes("network") ||
    low.includes("timed out") ||
    low.includes("timeout") ||
    low.includes("aborted") ||
    low.includes("not supported") ||
    low.includes("unavailable") ||
    low.includes("not running")
  ) {
    return "UNAVAILABLE";
  }
  if (low.includes("429") || low.includes("rate limit") || low.includes("quota")) {
    return "DEGRADED";
  }
  return fallbackDefault;
}

export interface AdapterTestHooks {
  fetchImpl?: typeof fetch;
  lookupFn?: DnsLookupFn;
  platformCapabilities?: PlatformCapabilities;
  appleStatusFn?: () => { available: boolean; reason: string | null };
  geminiForecastFn?: (req: ProviderForecastRequest) => Promise<SystemOneResult>;
  geminiConnectivityFn?: (apiKey: string, modelId: string, timeoutMs: number) => Promise<{ ok: boolean; status?: number; latencyMs: number; error?: string; modelFound?: boolean | null }>;
  appleForecastFn?: (req: ProviderForecastRequest) => Promise<SystemOneResult>;
  healthTtlMs?: number;
  nowFn?: () => number;
}

abstract class BaseProviderAdapter implements AIProviderAdapter {
  protected settings: Settings;
  protected hooks: AdapterTestHooks;
  protected healthTtlMs: number;
  protected nowFn: () => number;
  protected disposed = false;
  protected abortControllers = new Set<AbortController>();
  protected healthState: {
    state: ProviderAvailabilityState;
    connectivityOk: boolean | null;
    modelAvailable: boolean | null;
    lastCheckedAt: number | null;
    lastSuccessfulInferenceAt: number | null;
    lastFailureAt: number | null;
    verifiedAt: number | null;
    expiresAt: number | null;
    latencyMs: number | null;
    lastError: string | null;
    failureReason: string | null;
    consecutiveFailures: number;
    totalRequests: number;
    totalSuccesses: number;
    totalFailures: number;
    availableModels?: string[];
  };

  constructor(settings: Settings, hooks: AdapterTestHooks = {}) {
    this.settings = settings;
    this.hooks = hooks;
    this.healthTtlMs = Math.max(5_000, hooks.healthTtlMs ?? DEFAULT_HEALTH_TTL_MS);
    this.nowFn = hooks.nowFn ?? (() => Date.now());
    this.healthState = {
      state: "NOT_CONFIGURED",
      connectivityOk: null,
      modelAvailable: null,
      lastCheckedAt: null,
      lastSuccessfulInferenceAt: null,
      lastFailureAt: null,
      verifiedAt: null,
      expiresAt: null,
      latencyMs: null,
      lastError: null,
      failureReason: null,
      consecutiveFailures: 0,
      totalRequests: 0,
      totalSuccesses: 0,
      totalFailures: 0,
    };
  }

  abstract getIdentity(): ProviderIdentity;
  abstract getConfigurationStatus(): ProviderConfigurationStatus;
  protected abstract performConnectivityCheck(timeoutMs: number): Promise<{
    ok: boolean;
    state: ProviderAvailabilityState;
    latencyMs: number;
    modelAvailable: boolean | null;
    availableModels?: string[];
    error: string | null;
  }>;
  protected abstract performRawForecast(req: ProviderForecastRequest): Promise<{
    raw: Record<string, any>;
    actualModel: string;
    latencyMs: number;
    usage: Record<string, any> | null;
    attempts: number;
  }>;

  detectAvailability(): ProviderAvailabilityState {
    const cfg = this.getConfigurationStatus();
    if (!cfg.configured) {
      if (cfg.state === "ERROR") return "ERROR";
      return "NOT_CONFIGURED";
    }
    const now = this.nowFn();
    if (this.healthState.state === "INITIALIZING") return "INITIALIZING";
    if (this.healthState.state === "AVAILABLE" || this.healthState.state === "DEGRADED") {
      if (this.healthState.expiresAt != null && now <= this.healthState.expiresAt) {
        return this.healthState.state;
      }
      return "NOT_VERIFIED";
    }
    if (
      this.healthState.state === "PERMISSION_DENIED" ||
      this.healthState.state === "UNAVAILABLE" ||
      this.healthState.state === "ERROR" ||
      this.healthState.state === "NOT_VERIFIED"
    ) {
      return this.healthState.state;
    }
    // Critical invariant: configured credentials/URL/model/macOS NEVER mean AVAILABLE alone.
    return "CONFIGURED";
  }

  getHealth(nowMs = this.nowFn()): ProviderHealthRecord {
    const id = this.getIdentity();
    const cfg = this.getConfigurationStatus();
    let state: ProviderAvailabilityState;
    let stale = false;

    if (!cfg.configured) {
      state = cfg.state === "ERROR" ? "ERROR" : "NOT_CONFIGURED";
    } else if (this.healthState.state === "INITIALIZING") {
      state = "INITIALIZING";
    } else if (this.healthState.state === "AVAILABLE" || this.healthState.state === "DEGRADED") {
      if (this.healthState.expiresAt != null && nowMs > this.healthState.expiresAt) {
        stale = true;
        state = "NOT_VERIFIED";
      } else {
        state = this.healthState.state;
      }
    } else if (this.healthState.lastCheckedAt == null && this.healthState.lastSuccessfulInferenceAt == null) {
      state = "CONFIGURED";
    } else {
      state = this.healthState.state;
    }

    const available = state === "AVAILABLE" || state === "DEGRADED";
    const verified = available && !stale && this.healthState.lastSuccessfulInferenceAt != null;

    return {
      providerId: id.providerId,
      providerName: id.providerName,
      modelId: id.modelId,
      state,
      configured: cfg.configured,
      available,
      verified,
      stale,
      connectivityOk: this.healthState.connectivityOk,
      modelAvailable: this.healthState.modelAvailable,
      lastCheckedAt: this.healthState.lastCheckedAt,
      lastSuccessfulInferenceAt: this.healthState.lastSuccessfulInferenceAt,
      lastFailureAt: this.healthState.lastFailureAt,
      verifiedAt: this.healthState.verifiedAt,
      expiresAt: this.healthState.expiresAt,
      latencyMs: this.healthState.latencyMs,
      lastError: this.healthState.lastError ?? cfg.reason,
      failureReason: this.healthState.failureReason ?? cfg.reason,
      consecutiveFailures: this.healthState.consecutiveFailures,
      totalRequests: this.healthState.totalRequests,
      totalSuccesses: this.healthState.totalSuccesses,
      totalFailures: this.healthState.totalFailures,
      ...(this.healthState.availableModels ? { availableModels: this.healthState.availableModels } : {}),
    };
  }

  hydrateHealth(snapshot: Partial<ProviderHealthRecord> & { state?: ProviderAvailabilityState }): void {
    const cfg = this.getConfigurationStatus();
    if (!cfg.configured) return;
    if (snapshot.state) this.healthState.state = snapshot.state;
    if (snapshot.connectivityOk !== undefined) this.healthState.connectivityOk = snapshot.connectivityOk;
    if (snapshot.modelAvailable !== undefined) this.healthState.modelAvailable = snapshot.modelAvailable;
    if (snapshot.lastCheckedAt !== undefined) this.healthState.lastCheckedAt = snapshot.lastCheckedAt;
    if (snapshot.lastSuccessfulInferenceAt !== undefined) {
      this.healthState.lastSuccessfulInferenceAt = snapshot.lastSuccessfulInferenceAt;
    }
    if (snapshot.lastFailureAt !== undefined) this.healthState.lastFailureAt = snapshot.lastFailureAt;
    if (snapshot.verifiedAt !== undefined) this.healthState.verifiedAt = snapshot.verifiedAt;
    if (snapshot.expiresAt !== undefined) this.healthState.expiresAt = snapshot.expiresAt;
    if (snapshot.latencyMs !== undefined) this.healthState.latencyMs = snapshot.latencyMs;
    if (snapshot.lastError !== undefined) this.healthState.lastError = snapshot.lastError;
    if (snapshot.failureReason !== undefined) this.healthState.failureReason = snapshot.failureReason;
    if (snapshot.consecutiveFailures !== undefined) this.healthState.consecutiveFailures = snapshot.consecutiveFailures;
    if (snapshot.totalRequests !== undefined) this.healthState.totalRequests = snapshot.totalRequests;
    if (snapshot.totalSuccesses !== undefined) this.healthState.totalSuccesses = snapshot.totalSuccesses;
    if (snapshot.totalFailures !== undefined) this.healthState.totalFailures = snapshot.totalFailures;
  }

  recordOutcome(outcome: {
    status: "ok" | "error" | "timeout" | "unavailable" | "invalid";
    latencyMs?: number | null;
    error?: string | null;
    ts?: number;
  }): ProviderHealthRecord {
    const ts = outcome.ts ?? this.nowFn();
    this.healthState.totalRequests += 1;
    this.healthState.lastCheckedAt = ts;
    if (outcome.latencyMs != null && Number.isFinite(outcome.latencyMs)) {
      this.healthState.latencyMs = Math.max(0, outcome.latencyMs);
    }
    if (outcome.status === "ok") {
      this.healthState.totalSuccesses += 1;
      this.healthState.consecutiveFailures = 0;
      this.healthState.lastSuccessfulInferenceAt = ts;
      this.healthState.verifiedAt = ts;
      this.healthState.expiresAt = ts + this.healthTtlMs;
      this.healthState.connectivityOk = true;
      this.healthState.modelAvailable = true;
      this.healthState.lastError = null;
      this.healthState.failureReason = null;
      this.healthState.state = "AVAILABLE";
    } else if (outcome.status === "unavailable") {
      const msg = redactSecrets(outcome.error || `${this.getIdentity().providerName} unavailable`);
      this.healthState.totalFailures += 1;
      this.healthState.consecutiveFailures += 1;
      this.healthState.lastFailureAt = ts;
      this.healthState.lastError = msg;
      this.healthState.failureReason = msg;
      this.healthState.state = "UNAVAILABLE";
    } else {
      const msg = redactSecrets(outcome.error || `provider ${outcome.status}`);
      this.healthState.totalFailures += 1;
      this.healthState.consecutiveFailures += 1;
      this.healthState.lastFailureAt = ts;
      this.healthState.lastError = msg;
      this.healthState.failureReason = msg;
      this.healthState.state = this.healthState.consecutiveFailures >= 3 ? "ERROR" : "DEGRADED";
    }
    return this.getHealth(ts);
  }

  async healthCheck(opts: HealthCheckOptions = {}): Promise<ProviderHealthRecord> {
    if (this.disposed) {
      this.healthState.state = "UNAVAILABLE";
      this.healthState.lastError = "Provider adapter disposed";
      this.healthState.failureReason = "Provider adapter disposed";
      return this.getHealth();
    }

    const now = this.nowFn();
    const cfg = this.getConfigurationStatus();
    if (!cfg.configured) {
      this.healthState.state = cfg.state === "ERROR" ? "ERROR" : "NOT_CONFIGURED";
      this.healthState.connectivityOk = false;
      this.healthState.modelAvailable = false;
      this.healthState.lastCheckedAt = now;
      this.healthState.lastError = cfg.reason;
      this.healthState.failureReason = cfg.reason;
      return this.getHealth(now);
    }

    // Return fresh cached verified health unless refresh requested or inference verification forced
    if (
      !opts.refresh &&
      !opts.verifyInference &&
      (this.healthState.state === "AVAILABLE" || this.healthState.state === "DEGRADED") &&
      this.healthState.expiresAt != null &&
      now <= this.healthState.expiresAt
    ) {
      return this.getHealth(now);
    }

    this.healthState.state = "INITIALIZING";
    const check = await this.performConnectivityCheck(opts.timeoutMs ?? 8_000);
    const doneAt = this.nowFn();
    this.healthState.lastCheckedAt = doneAt;
    this.healthState.latencyMs = check.latencyMs;
    this.healthState.connectivityOk = check.ok;
    this.healthState.modelAvailable = check.modelAvailable;
    if (check.availableModels) this.healthState.availableModels = check.availableModels;

    if (!check.ok) {
      this.healthState.state = check.state;
      this.healthState.lastFailureAt = doneAt;
      this.healthState.lastError = check.error;
      this.healthState.failureReason = check.error;
      this.healthState.verifiedAt = null;
      this.healthState.expiresAt = null;
      return this.getHealth(doneAt);
    }

    if (opts.verifyInference) {
      const inf = await this.testInference({ timeoutMs: opts.timeoutMs });
      return inf.health;
    }

    // Connectivity passed! Keep AVAILABLE ONLY if we already have a fresh unexpired inference check;
    // otherwise report NOT_VERIFIED until actual inference is proven.
    if (
      this.healthState.lastSuccessfulInferenceAt != null &&
      this.healthState.expiresAt != null &&
      doneAt <= this.healthState.expiresAt
    ) {
      this.healthState.state = "AVAILABLE";
      this.healthState.lastError = null;
      this.healthState.failureReason = null;
    } else {
      this.healthState.state = "NOT_VERIFIED";
      this.healthState.lastError = null;
      this.healthState.failureReason = "Connectivity passed; test inference required to verify forecast execution";
    }
    return this.getHealth(doneAt);
  }

  async testInference(opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<TestInferenceResult> {
    const id = this.getIdentity();
    const cfg = this.getConfigurationStatus();
    if (!cfg.configured) {
      const reason = cfg.reason || `${id.providerName} is not configured`;
      this.healthState.state = cfg.state === "ERROR" ? "ERROR" : "NOT_CONFIGURED";
      this.healthState.lastCheckedAt = this.nowFn();
      this.healthState.lastError = reason;
      this.healthState.failureReason = reason;
      return {
        ok: false,
        providerId: id.providerId,
        providerName: id.providerName,
        modelId: id.modelId,
        state: this.healthState.state,
        latencyMs: 0,
        schemaValid: false,
        validationIssues: [reason],
        error: reason,
        isolated: true,
        forecast: null,
        health: this.getHealth(),
      };
    }

    // First verify connectivity/model availability
    const conn = await this.performConnectivityCheck(opts.timeoutMs ?? 8_000);
    const connTs = this.nowFn();
    this.healthState.lastCheckedAt = connTs;
    this.healthState.connectivityOk = conn.ok;
    this.healthState.modelAvailable = conn.modelAvailable;
    if (conn.availableModels) this.healthState.availableModels = conn.availableModels;

    if (!conn.ok) {
      this.healthState.state = conn.state;
      this.healthState.lastFailureAt = connTs;
      this.healthState.latencyMs = conn.latencyMs;
      this.healthState.lastError = conn.error;
      this.healthState.failureReason = conn.error;
      this.healthState.consecutiveFailures += 1;
      this.healthState.totalRequests += 1;
      this.healthState.totalFailures += 1;
      return {
        ok: false,
        providerId: id.providerId,
        providerName: id.providerName,
        modelId: id.modelId,
        state: conn.state,
        latencyMs: conn.latencyMs,
        schemaValid: false,
        validationIssues: conn.error ? [conn.error] : ["Connectivity check failed"],
        error: conn.error,
        isolated: true,
        forecast: null,
        health: this.getHealth(connTs),
      };
    }

    const probe = buildIsolatedTestProbe();
    const t0 = this.nowFn();
    try {
      const forecast = await this.generateForecast({
        snapshotId: probe.snapshotId,
        symbol: probe.symbol,
        timeframe: probe.timeframe,
        horizonMin: probe.horizonMin,
        slBp: probe.slBp,
        tpBp: probe.tpBp,
        state: probe.state,
        questions: probe.questions,
        signal: opts.signal,
        timeoutMs: opts.timeoutMs ?? 15_000,
        isTestInference: true,
      });
      const schemaIssues = [...forecast.validationIssues];
      const integrity = validateSevenQuestionForecast(forecast.parsed, { requireAllSevenDimensions: true });
      const integrityReasons = [
        ...integrity.missingCore.map((m) => `missing ${m}`),
        ...integrity.invalidValues,
        ...integrity.sumErrors,
        ...integrity.warnings,
      ];
      if (!integrity.ok || schemaIssues.length > 0 || integrity.warnings.length > 0) {
        schemaIssues.push(...integrityReasons);
        const schemaMsg = `Strict test-inference schema validation failed: ${schemaIssues.join("; ")}`;
        const failedAt = this.nowFn();
        // Roll back optimistic success only if no newer success replaced it
        if (this.healthState.lastSuccessfulInferenceAt === forecast.timestamp) {
          this.healthState.totalSuccesses = Math.max(0, this.healthState.totalSuccesses - 1);
          this.healthState.totalFailures += 1;
          this.healthState.consecutiveFailures += 1;
          this.healthState.lastCheckedAt = failedAt;
          this.healthState.lastFailureAt = failedAt;
          this.healthState.lastSuccessfulInferenceAt = null;
          this.healthState.verifiedAt = null;
          this.healthState.expiresAt = null;
          this.healthState.lastError = schemaMsg;
          this.healthState.failureReason = schemaMsg;
          this.healthState.state = "ERROR";
        }
        throw new Error(schemaMsg);
      }
      return {
        ok: true,
        providerId: id.providerId,
        providerName: forecast.providerName,
        modelId: forecast.modelId,
        state: this.healthState.state,
        latencyMs: forecast.latencyMs,
        schemaValid: true,
        validationIssues: [],
        error: null,
        isolated: true,
        forecast,
        health: this.getHealth(),
      };
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      const latencyMs = Math.max(0, this.nowFn() - t0);
      return {
        ok: false,
        providerId: id.providerId,
        providerName: id.providerName,
        modelId: id.modelId,
        state: this.healthState.state,
        latencyMs,
        schemaValid: false,
        validationIssues: [msg],
        error: msg,
        isolated: true,
        forecast: null,
        health: this.getHealth(),
      };
    }
  }

  async generateForecast(req: ProviderForecastRequest): Promise<NormalizedProviderForecast> {
    if (this.disposed) {
      throw new Error(`${this.getIdentity().providerName} adapter is disposed`);
    }
    const id = this.getIdentity();
    const cfg = this.getConfigurationStatus();
    if (!cfg.configured) {
      const reason = cfg.reason || `${id.providerName} is not configured`;
      this.healthState.state = cfg.state === "ERROR" ? "ERROR" : "NOT_CONFIGURED";
      this.healthState.lastError = reason;
      this.healthState.failureReason = reason;
      throw new Error(reason);
    }

    this.healthState.totalRequests += 1;
    const t0 = this.nowFn();
    try {
      const rawRes = await this.performRawForecast(req);
      const { parsed, issues } = parseSystemOneResponse(rawRes.raw, req.questions);
      if (issues.length > 0 && (!parsed.long_bracket?.probs || !parsed.short_bracket?.probs || parsed.direction?.p == null)) {
        throw new Error(`Incomplete ${id.providerId} forecast schema: ${issues.join("; ")}`);
      }
      const integrityCheck = validateSevenQuestionForecast(parsed, {
        requireAllSevenDimensions: Boolean(req.isTestInference || this.settings.require_all_seven_questions),
      });
      if (!integrityCheck.ok || (req.isTestInference && (issues.length > 0 || integrityCheck.warnings.length > 0))) {
        const reasons = [
          ...integrityCheck.missingCore.map((m) => `missing ${m}`),
          ...integrityCheck.invalidValues,
          ...integrityCheck.sumErrors,
          ...(req.isTestInference ? [...issues, ...integrityCheck.warnings] : []),
        ];
        throw new Error(
          req.isTestInference
            ? `Strict test-inference schema validation failed: ${reasons.join("; ")}`
            : `Invalid ${id.providerId} forecast probabilities: ${reasons.join("; ")}`
        );
      }

      const slBp = req.slBp ?? 45;
      const tpBp = req.tpBp ?? 90;
      const rawSpread = req.state?.order_book?.spread_bp;
      const rawFunding = req.state?.derivatives?.funding_rate_bp;
      const derived = deriveDirectionAndMetrics(parsed, this.settings, slBp, tpBp, {
        liveSpreadBp: typeof rawSpread === "number" && Number.isFinite(rawSpread) ? rawSpread : undefined,
        fundingRateBpPer8h: typeof rawFunding === "number" && Number.isFinite(rawFunding) ? rawFunding : undefined,
        horizonMin: req.horizonMin,
      });
      const doneAt = this.nowFn();
      const latencyMs = rawRes.latencyMs > 0 ? rawRes.latencyMs : Math.max(1, doneAt - t0);

      this.healthState.totalSuccesses += 1;
      this.healthState.consecutiveFailures = 0;
      this.healthState.lastCheckedAt = doneAt;
      this.healthState.lastSuccessfulInferenceAt = doneAt;
      this.healthState.verifiedAt = doneAt;
      this.healthState.expiresAt = doneAt + this.healthTtlMs;
      this.healthState.latencyMs = latencyMs;
      this.healthState.connectivityOk = true;
      this.healthState.modelAvailable = true;
      this.healthState.lastError = null;
      this.healthState.failureReason = null;
      this.healthState.state = issues.length > 0 ? "DEGRADED" : "AVAILABLE";

      return {
        providerId: id.providerId,
        providerName: id.providerName,
        modelId: rawRes.actualModel || id.modelId,
        forecastId: `fc-${id.providerId}-${doneAt}-${Math.random().toString(36).slice(2, 7)}`,
        snapshotId: req.snapshotId,
        symbol: req.symbol,
        timeframe: req.timeframe,
        timestamp: doneAt,
        direction: derived.direction,
        probabilities: {
          pUp: derived.pUp,
          holdProb: derived.holdProb,
          longBracket: parsed.long_bracket?.probs || {},
          shortBracket: parsed.short_bracket?.probs || {},
          bigMove: parsed.big_move?.p ?? null,
          meanReversion: parsed.mean_reversion?.p ?? null,
          returnDistribution: parsed.return_distribution?.probs ?? null,
        },
        expectedValue: {
          longR: derived.evLongR,
          shortR: derived.evShortR,
          bestR: derived.bestEvR,
        },
        uncertainty: derived.uncertainty,
        confidence: derived.confidence,
        schemaVersion: "perp-v2",
        parsed,
        validationIssues: issues,
        latencyMs,
        usage: rawRes.usage,
        attempts: rawRes.attempts,
      };
    } catch (err: any) {
      const doneAt = this.nowFn();
      const msg = redactSecrets(String(err?.message || err));
      const latencyMs = Math.max(0, doneAt - t0);
      this.healthState.totalFailures += 1;
      this.healthState.consecutiveFailures += 1;
      this.healthState.lastCheckedAt = doneAt;
      this.healthState.lastFailureAt = doneAt;
      if (req.isTestInference) this.healthState.lastSuccessfulInferenceAt = null;
      this.healthState.latencyMs = latencyMs;
      this.healthState.lastError = msg;
      this.healthState.failureReason = msg;
      this.healthState.verifiedAt = null;
      this.healthState.expiresAt = null;
      this.healthState.state = classifyHttpOrRuntimeError(msg, "ERROR");
      throw new Error(msg);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const ac of this.abortControllers) {
      try {
        ac.abort(new Error("Adapter disposed"));
      } catch {
        // ignore
      }
    }
    this.abortControllers.clear();
  }
}

export class GeminiProviderAdapter extends BaseProviderAdapter {
  private clientFactory: () => ModelClient;

  constructor(settings: Settings, hooks: AdapterTestHooks = {}, clientFactory?: () => ModelClient) {
    super(settings, hooks);
    this.clientFactory = clientFactory || (() => new ModelClient(this.settings));
  }

  getIdentity(): ProviderIdentity {
    return {
      providerId: "gemini",
      providerName: "Gemini",
      modelId: this.settings.getModelId("gemini"),
      kind: "cloud_api",
      isLocal: false,
      supportsModelListing: true,
    };
  }

  getConfigurationStatus(): ProviderConfigurationStatus {
    const plat = this.hooks.platformCapabilities ?? detectPlatformCapabilities();
    const modelId = this.settings.getModelId("gemini");
    if (!plat.supportsGemini) {
      return {
        providerId: "gemini",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "Gemini cloud API cannot run in browser-only deployment without server proxy",
        endpointHost: "generativelanguage.googleapis.com",
        allowLocalEndpoint: false,
        modelId,
      };
    }
    const key = this.settings.getModelApiKey("gemini");
    if (!key) {
      return {
        providerId: "gemini",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "GEMINI_API_KEY is not configured",
        endpointHost: "generativelanguage.googleapis.com",
        allowLocalEndpoint: false,
        modelId,
      };
    }
    return {
      providerId: "gemini",
      configured: true,
      state: "CONFIGURED",
      reason: null,
      endpointHost: "generativelanguage.googleapis.com",
      allowLocalEndpoint: false,
      modelId,
    };
  }

  protected async performConnectivityCheck(timeoutMs: number) {
    const key = this.settings.getModelApiKey("gemini");
    const modelId = this.settings.getModelId("gemini");
    if (!key) {
      return {
        ok: false,
        state: "NOT_CONFIGURED" as const,
        latencyMs: 0,
        modelAvailable: false,
        error: "GEMINI_API_KEY is not configured",
      };
    }
    if (this.hooks.geminiConnectivityFn) {
      const custom = await this.hooks.geminiConnectivityFn(key, modelId, timeoutMs);
      return {
        ok: custom.ok,
        state: custom.ok
          ? ("NOT_VERIFIED" as const)
          : classifyHttpOrRuntimeError(custom.error || "", "UNAVAILABLE"),
        latencyMs: custom.latencyMs,
        modelAvailable: custom.modelFound ?? custom.ok,
        error: custom.error ?? null,
      };
    }

    const t0 = this.nowFn();
    const extraSecrets = [key];
    const modelName = modelId.startsWith("models/") ? modelId : `models/${modelId}`;
    const url = `https://generativelanguage.googleapis.com/v1beta/${encodeURIComponent(modelName).replace("%2F", "/")}`;
    try {
      const res = await secureProviderFetch(url, {
        method: "GET",
        headers: { "x-goog-api-key": key },
        timeoutMs,
        allowLocalEndpoint: false,
        enforceSsrf: !this.hooks.fetchImpl,
        lookupFn: this.hooks.lookupFn,
        fetchImpl: this.hooks.fetchImpl,
        extraSecrets,
      });
      const latencyMs = Math.max(0, this.nowFn() - t0);
      if (res.status === 401 || res.status === 403) {
        const body = await res.text().catch(() => "");
        return {
          ok: false,
          state: "PERMISSION_DENIED" as const,
          latencyMs,
          modelAvailable: false,
          error: `Gemini authentication failed (HTTP ${res.status}): ${redactSecrets(body || res.statusText, extraSecrets).slice(0, 180)}`,
        };
      }
      if (res.status === 404) {
        return {
          ok: false,
          state: "ERROR" as const,
          latencyMs,
          modelAvailable: false,
          error: `Gemini model "${modelId}" was not found (HTTP 404)`,
        };
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const msg = `Gemini connectivity HTTP ${res.status}: ${redactSecrets(body || res.statusText, extraSecrets).slice(0, 180)}`;
        return {
          ok: false,
          state: classifyHttpOrRuntimeError(msg, "UNAVAILABLE"),
          latencyMs,
          modelAvailable: null,
          error: msg,
        };
      }
      return {
        ok: true,
        state: "NOT_VERIFIED" as const,
        latencyMs,
        modelAvailable: true,
        error: null,
      };
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err), extraSecrets);
      return {
        ok: false,
        state: classifyHttpOrRuntimeError(msg, "UNAVAILABLE"),
        latencyMs: Math.max(0, this.nowFn() - t0),
        modelAvailable: null,
        error: msg,
      };
    }
  }

  protected async performRawForecast(req: ProviderForecastRequest) {
    if (this.hooks.geminiForecastFn) {
      const res = await this.hooks.geminiForecastFn(req);
      return {
        raw: res.raw,
        actualModel: res.actualModel,
        latencyMs: res.latencyMs,
        usage: res.usage ?? null,
        attempts: res.attempts,
      };
    }
    const client = this.clientFactory();
    const res = await client.systemOne(req.state, req.questions, "gemini", {
      noFallback: true,
      signal: req.signal,
    });
    return {
      raw: res.raw,
      actualModel: res.actualModel,
      latencyMs: res.latencyMs,
      usage: res.usage ?? null,
      attempts: res.attempts,
    };
  }
}

export class AppleNativeProviderAdapter extends BaseProviderAdapter {
  private clientFactory: () => ModelClient;

  constructor(settings: Settings, hooks: AdapterTestHooks = {}, clientFactory?: () => ModelClient) {
    super(settings, hooks);
    this.clientFactory = clientFactory || (() => new ModelClient(this.settings));
  }

  getIdentity(): ProviderIdentity {
    return {
      providerId: "apple",
      providerName: "Apple Intelligence",
      modelId: this.settings.getModelId("apple") || "apple-intelligence",
      kind: "native_local",
      isLocal: true,
      supportsModelListing: false,
    };
  }

  private getPlatformAppleStatus(): { available: boolean; reason: string | null } {
    if (this.hooks.platformCapabilities) {
      return {
        available: this.hooks.platformCapabilities.supportsNativeAppleIntelligence,
        reason: this.hooks.platformCapabilities.appleNativeReason,
      };
    }
    if (this.hooks.appleStatusFn) {
      return this.hooks.appleStatusFn();
    }
    const st = appleIntelligenceStatus();
    return { available: Boolean(st.available), reason: st.reason };
  }

  getConfigurationStatus(): ProviderConfigurationStatus {
    const plat = this.hooks.platformCapabilities ?? detectPlatformCapabilities({
      appleStatusOverride: this.hooks.appleStatusFn ? this.hooks.appleStatusFn() : undefined,
    });
    const modelId = this.settings.getModelId("apple") || "apple-intelligence";
    if (!plat.isMacOs || plat.isBrowserOnly) {
      return {
        providerId: "apple",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: plat.appleNativeReason || "Apple Intelligence native runtime requires macOS",
        endpointHost: "local-native",
        allowLocalEndpoint: true,
        modelId,
      };
    }
    const st = this.getPlatformAppleStatus();
    if (!st.available) {
      return {
        providerId: "apple",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: st.reason || "Apple Intelligence native addon or companion unavailable",
        endpointHost: "local-native",
        allowLocalEndpoint: true,
        modelId,
      };
    }
    return {
      providerId: "apple",
      configured: true,
      state: "CONFIGURED",
      reason: null,
      endpointHost: "local-native",
      allowLocalEndpoint: true,
      modelId,
    };
  }

  protected async performConnectivityCheck(_timeoutMs: number) {
    const plat = this.hooks.platformCapabilities ?? detectPlatformCapabilities({
      appleStatusOverride: this.hooks.appleStatusFn ? this.hooks.appleStatusFn() : undefined,
    });
    if (!plat.isMacOs || plat.isBrowserOnly || !plat.supportsNativeAppleIntelligence) {
      return {
        ok: false,
        state: "UNAVAILABLE" as const,
        latencyMs: 0,
        modelAvailable: false,
        error: plat.appleNativeReason || "Apple Intelligence is unavailable on this platform",
      };
    }
    return {
      ok: true,
      state: "NOT_VERIFIED" as const,
      latencyMs: 0,
      modelAvailable: true,
      error: null,
    };
  }

  protected async performRawForecast(req: ProviderForecastRequest) {
    const plat = this.hooks.platformCapabilities ?? detectPlatformCapabilities({
      appleStatusOverride: this.hooks.appleStatusFn ? this.hooks.appleStatusFn() : undefined,
    });
    if (!plat.supportsNativeAppleIntelligence) {
      throw new Error(plat.appleNativeReason || "Apple Intelligence native runtime unavailable");
    }
    if (this.hooks.appleForecastFn) {
      const res = await this.hooks.appleForecastFn(req);
      return {
        raw: res.raw,
        actualModel: res.actualModel,
        latencyMs: res.latencyMs,
        usage: res.usage ?? null,
        attempts: res.attempts,
      };
    }
    const client = this.clientFactory();
    const res = await client.systemOne(req.state, req.questions, "apple", {
      noFallback: true,
      signal: req.signal,
    });
    return {
      raw: res.raw,
      actualModel: res.actualModel,
      latencyMs: res.latencyMs,
      usage: res.usage ?? null,
      attempts: res.attempts,
    };
  }
}

export class OpenAiCompatibleProviderAdapter extends BaseProviderAdapter {
  getIdentity(): ProviderIdentity {
    const base = String(this.settings.secondary_ai_base_url || "").toLowerCase();
    const isOllama = base.includes("11434") || base.includes("ollama");
    const isLmStudio = base.includes("1234") || base.includes("lmstudio");
    const providerName = isOllama
      ? "Ollama"
      : isLmStudio
        ? "LM Studio"
        : "OpenAI-Compatible";
    const syntax = validateEndpointSyntax(this.settings.secondary_ai_base_url, { allowLocalEndpoint: true });
    return {
      providerId: "openai_compatible",
      providerName,
      modelId: String(this.settings.secondary_ai_model || "").trim() || "unconfigured",
      kind: "openai_compatible",
      isLocal: Boolean(syntax.isLocalOrPrivate),
      supportsModelListing: true,
    };
  }

  getConfigurationStatus(): ProviderConfigurationStatus {
    const plat = this.hooks.platformCapabilities ?? detectPlatformCapabilities();
    const modelId = String(this.settings.secondary_ai_model || "").trim();
    const baseUrl = String(this.settings.secondary_ai_base_url || "").trim();
    const allowLocal = Boolean(this.settings.secondary_ai_allow_local);
    if (!baseUrl) {
      return {
        providerId: "openai_compatible",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "OpenAI-compatible endpoint URL is not configured",
        endpointHost: null,
        allowLocalEndpoint: allowLocal,
        modelId,
      };
    }
    const syntax = validateEndpointSyntax(baseUrl, { allowLocalEndpoint: allowLocal });
    if (!syntax.ok) {
      return {
        providerId: "openai_compatible",
        configured: false,
        state: "ERROR",
        reason: syntax.error || "Invalid OpenAI-compatible endpoint URL",
        endpointHost: syntax.hostname ?? null,
        allowLocalEndpoint: allowLocal,
        modelId,
      };
    }
    if (!modelId) {
      return {
        providerId: "openai_compatible",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "Secondary AI model ID is not configured",
        endpointHost: syntax.hostname ?? null,
        allowLocalEndpoint: allowLocal,
        modelId: "",
      };
    }
    if (plat.isBrowserOnly && syntax.isLocalOrPrivate) {
      return {
        providerId: "openai_compatible",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "Localhost inference endpoint is unreachable from browser-only deployment",
        endpointHost: syntax.hostname ?? null,
        allowLocalEndpoint: allowLocal,
        modelId,
      };
    }
    return {
      providerId: "openai_compatible",
      configured: true,
      state: "CONFIGURED",
      reason: null,
      endpointHost: syntax.hostname ?? null,
      endpointUrl: syntax.url ?? baseUrl,
      allowLocalEndpoint: allowLocal,
      modelId,
    };
  }

  protected async performConnectivityCheck(timeoutMs: number) {
    const res = await checkOpenAiCompatibleHealth({
      baseUrl: this.settings.secondary_ai_base_url,
      model: this.settings.secondary_ai_model,
      apiKey: this.settings.secondary_ai_api_key,
      timeoutMs,
      allowLocalEndpoint: Boolean(this.settings.secondary_ai_allow_local),
      enforceSsrf: true,
      lookupFn: this.hooks.lookupFn,
      fetchImpl: this.hooks.fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        state: res.permissionDenied
          ? ("PERMISSION_DENIED" as const)
          : res.unreachable
            ? ("UNAVAILABLE" as const)
            : res.modelFound === false
              ? ("ERROR" as const)
              : classifyHttpOrRuntimeError(res.error || "", "ERROR"),
        latencyMs: res.latencyMs,
        modelAvailable: res.modelFound,
        availableModels: res.models,
        error: res.error,
      };
    }
    return {
      ok: true,
      state: "NOT_VERIFIED" as const,
      latencyMs: res.latencyMs,
      modelAvailable: res.modelFound ?? true,
      availableModels: res.models,
      error: null,
    };
  }

  protected async performRawForecast(req: ProviderForecastRequest) {
    const res = await callOpenAiCompatibleForecast({
      baseUrl: this.settings.secondary_ai_base_url,
      model: this.settings.secondary_ai_model,
      apiKey: this.settings.secondary_ai_api_key,
      state: req.state,
      questions: req.questions,
      signal: req.signal,
      timeoutMs: req.timeoutMs ?? Math.max(1000, Math.round((this.settings.consensus_timeout_s || 20) * 1000)),
      allowLocalEndpoint: Boolean(this.settings.secondary_ai_allow_local),
      enforceSsrf: true,
      lookupFn: this.hooks.lookupFn,
      fetchImpl: this.hooks.fetchImpl,
    });
    return {
      raw: res.raw,
      actualModel: res.actualModel,
      latencyMs: res.latencyMs,
      usage: res.usage,
      attempts: 1,
    };
  }
}

export class AppleBridgeProviderAdapter extends BaseProviderAdapter {
  getIdentity(): ProviderIdentity {
    const syntax = validateEndpointSyntax(this.settings.apple_bridge_url, { allowLocalEndpoint: true });
    return {
      providerId: "apple_bridge",
      providerName: "Apple Intelligence Bridge",
      modelId: "apple-bridge",
      kind: "remote_bridge",
      isLocal: Boolean(syntax.isLocalOrPrivate),
      supportsModelListing: false,
    };
  }

  getConfigurationStatus(): ProviderConfigurationStatus {
    const bridgeUrl = String(this.settings.apple_bridge_url || "").trim();
    const allowLocal = Boolean(this.settings.apple_bridge_allow_local);
    if (!bridgeUrl) {
      return {
        providerId: "apple_bridge",
        configured: false,
        state: "NOT_CONFIGURED",
        reason: "Apple bridge URL is not configured",
        endpointHost: null,
        allowLocalEndpoint: allowLocal,
        modelId: "apple-bridge",
      };
    }
    const syntax = validateEndpointSyntax(bridgeUrl, { allowLocalEndpoint: allowLocal });
    if (!syntax.ok) {
      return {
        providerId: "apple_bridge",
        configured: false,
        state: "ERROR",
        reason: syntax.error || "Invalid Apple bridge URL",
        endpointHost: syntax.hostname ?? null,
        allowLocalEndpoint: allowLocal,
        modelId: "apple-bridge",
      };
    }
    return {
      providerId: "apple_bridge",
      configured: true,
      state: "CONFIGURED",
      reason: null,
      endpointHost: syntax.hostname ?? null,
      endpointUrl: syntax.url ?? bridgeUrl,
      allowLocalEndpoint: allowLocal,
      modelId: "apple-bridge",
    };
  }

  protected async performConnectivityCheck(timeoutMs: number) {
    const res = await checkAppleBridgeHealth({
      bridgeUrl: this.settings.apple_bridge_url,
      token: this.settings.apple_bridge_token,
      timeoutMs,
      allowLocalEndpoint: Boolean(this.settings.apple_bridge_allow_local),
      enforceSsrf: true,
      lookupFn: this.hooks.lookupFn,
      fetchImpl: this.hooks.fetchImpl,
    });
    if (!res.ok) {
      return {
        ok: false,
        state: res.permissionDenied
          ? ("PERMISSION_DENIED" as const)
          : res.unreachable
            ? ("UNAVAILABLE" as const)
            : classifyHttpOrRuntimeError(res.error || "", "UNAVAILABLE"),
        latencyMs: res.latencyMs,
        modelAvailable: res.modelFound ?? false,
        availableModels: res.models,
        error: res.error,
      };
    }
    return {
      ok: true,
      state: "NOT_VERIFIED" as const,
      latencyMs: res.latencyMs,
      modelAvailable: true,
      availableModels: res.models,
      error: null,
    };
  }

  protected async performRawForecast(req: ProviderForecastRequest) {
    const res = await callAppleBridgeForecast({
      bridgeUrl: this.settings.apple_bridge_url,
      token: this.settings.apple_bridge_token,
      state: req.state,
      questions: req.questions,
      signal: req.signal,
      timeoutMs: req.timeoutMs ?? Math.max(1000, Math.round((this.settings.consensus_timeout_s || 20) * 1000)),
      allowLocalEndpoint: Boolean(this.settings.apple_bridge_allow_local),
      enforceSsrf: true,
      lookupFn: this.hooks.lookupFn,
      fetchImpl: this.hooks.fetchImpl,
    });
    return {
      raw: res.raw,
      actualModel: res.actualModel,
      latencyMs: res.latencyMs,
      usage: res.usage,
      attempts: 1,
    };
  }
}

export class ProviderRegistry {
  private adapters: Record<AIProviderId, AIProviderAdapter>;

  constructor(settings: Settings, hooks: AdapterTestHooks = {}, clientFactory?: () => ModelClient) {
    this.adapters = {
      gemini: new GeminiProviderAdapter(settings, hooks, clientFactory),
      apple: new AppleNativeProviderAdapter(settings, hooks, clientFactory),
      openai_compatible: new OpenAiCompatibleProviderAdapter(settings, hooks),
      apple_bridge: new AppleBridgeProviderAdapter(settings, hooks),
    };
  }

  getAdapter(id: string): AIProviderAdapter | null {
    const clean = String(id || "").trim().toLowerCase() as AIProviderId;
    return Object.hasOwn(this.adapters, clean) ? this.adapters[clean] : null;
  }

  listAdapters(): AIProviderAdapter[] {
    return ALL_PROVIDER_IDS.map((id) => this.adapters[id]);
  }

  getAllHealth(nowMs?: number): Record<AIProviderId, ProviderHealthRecord> {
    return {
      gemini: this.adapters.gemini.getHealth(nowMs),
      apple: this.adapters.apple.getHealth(nowMs),
      openai_compatible: this.adapters.openai_compatible.getHealth(nowMs),
      apple_bridge: this.adapters.apple_bridge.getHealth(nowMs),
    };
  }

  hydrateAllHealth(
    records: Array<Partial<ProviderHealthRecord> & { providerId: string; state?: ProviderAvailabilityState }>
  ): void {
    for (const r of records) {
      const ad = this.getAdapter(r.providerId);
      if (!ad) continue;
      const curModel = ad.getIdentity().modelId;
      // Do not carry over verification status across model changes (keep only counters reset-free on matching model)
      const sameModel =
        Boolean(r.modelId) &&
        Boolean(curModel) &&
        String(r.modelId).trim().toLowerCase() === String(curModel).trim().toLowerCase();
      if (sameModel) {
        ad.hydrateHealth(r);
      } else {
        ad.hydrateHealth({
          totalRequests: r.totalRequests,
          totalSuccesses: r.totalSuccesses,
          totalFailures: r.totalFailures,
          consecutiveFailures: 0,
          state: "CONFIGURED",
          lastSuccessfulInferenceAt: null,
          verifiedAt: null,
          expiresAt: null,
        });
      }
    }
  }

  /**
   * Detect duplicate provider identity (same providerId, or two adapters pointing at the exact same endpoint+model).
   */
  validateDistinctPair(primaryId: AIProviderId, secondaryId: AIProviderId): { ok: boolean; reason: string | null } {
    if (primaryId === secondaryId) {
      return { ok: false, reason: `Duplicate provider identity: "${primaryId}" cannot serve as both primary and secondary` };
    }
    const pAdapter = this.adapters[primaryId];
    const sAdapter = this.adapters[secondaryId];
    const pId = pAdapter.getIdentity();
    const sId = sAdapter.getIdentity();
    const pCfg = pAdapter.getConfigurationStatus();
    const sCfg = sAdapter.getConfigurationStatus();
    const normalizeEndpointKey = (url?: string | null, host?: string | null): string | null => {
      const raw = String(url || "").trim();
      if (raw) {
        try {
          const u = new URL(raw);
          return `${u.origin}${u.pathname.replace(/\/+$/, "")}`.toLowerCase();
        } catch {
          return raw.replace(/\/+$/, "").toLowerCase();
        }
      }
      return host ? host.toLowerCase() : null;
    };
    const pEndpointKey = normalizeEndpointKey(pCfg.endpointUrl, pCfg.endpointHost);
    const sEndpointKey = normalizeEndpointKey(sCfg.endpointUrl, sCfg.endpointHost);
    if (
      pCfg.configured &&
      sCfg.configured &&
      pId.kind === sId.kind &&
      pEndpointKey &&
      sEndpointKey &&
      pEndpointKey === sEndpointKey &&
      pId.modelId === sId.modelId
    ) {
      return {
        ok: false,
        reason: `Duplicate model/endpoint identity between ${primaryId} and ${secondaryId} (${pEndpointKey}/${pId.modelId})`,
      };
    }
    return { ok: true, reason: null };
  }

  dispose(): void {
    for (const ad of this.listAdapters()) {
      ad.dispose();
    }
  }
}
