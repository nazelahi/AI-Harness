export type NeuralCoreStage =
  | "MARKET_DATA"
  | "FEATURE_ENGINE"
  | "AI_PRIMARY"
  | "AI_SECONDARY"
  | "AI_GEMINI"
  | "AI_APPLE"
  | "AI_CONSENSUS"
  | "FORECAST_VALIDATION"
  | "CALIBRATION"
  | "FORECAST_INTEGRITY"
  | "QUANT_ANALYSIS"
  | "STRATEGY_SELECTION"
  | "RISK_AUTHORIZATION"
  | "FINAL_DECISION"
  | "EXECUTION";

export type NeuralCoreEventType =
  | "started"
  | "progress"
  | "completed"
  | "failed"
  | "blocked"
  | "skipped"
  | "cancelled";

export type NeuralCoreStatus =
  | "idle"
  | "waiting"
  | "processing"
  | "completed"
  | "caution"
  | "blocked"
  | "failed"
  | "unavailable"
  | "not_executed"
  | "authorized"
  | "paper_only"
  | "rejected";

export type NeuralIntegrityState = "VALID" | "CAUTION" | "RESTRICTED" | "INVALID" | null;

export interface NeuralCoreEvent {
  eventId: string;
  seq: number;
  decisionId: string;
  timestamp: number; // unix ms
  symbol: string;
  stage: NeuralCoreStage;
  eventType: NeuralCoreEventType;
  status: NeuralCoreStatus;
  durationMs: number | null;
  provider: string | null;
  direction: "LONG" | "SHORT" | "FLAT" | "BUY" | "SELL" | "HOLD" | "REDUCE" | "EXIT" | "REVERSE" | null;
  confidence: number | null; // 0..1
  expectedValue: number | null; // R-multiple
  integrityState: NeuralIntegrityState;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface NeuralCoreDecisionSummary {
  decisionId: string;
  persistedDecisionId: number | null;
  symbol: string;
  startedAt: number;
  updatedAt: number;
  completedAt: number | null;
  finalAction: NeuralCoreEvent["direction"];
  finalStatus: NeuralCoreStatus;
  integrityState: NeuralIntegrityState;
  netEvR: number | null;
  confidence: number | null;
  durationMs: number | null;
  stages: Partial<Record<NeuralCoreStage, NeuralCoreEvent>>;
  events: NeuralCoreEvent[];
}

export interface NeuralCoreDynamicProviderInfo {
  providerId: string;
  providerName: string;
  modelId: string | null;
  configurationStatus: "NOT_CONFIGURED" | "CONFIGURED" | "ERROR";
  runtimeHealth: string;
  configured: boolean;
  available: boolean;
  verified: boolean;
  active: boolean;
  consensusParticipation: "primary" | "secondary" | "approved" | "standby" | "excluded";
  operatingMode: string;
  lastSuccessfulInferenceAt: number | null;
  latencyMs: number | null;
  lastError: string | null;
  reason: string | null;
}

export interface NeuralCoreProviderAvailability {
  gemini: {
    configured: boolean;
    available: boolean;
    active: boolean;
    label: string;
    reason: string | null;
    runtimeHealth?: string;
    modelId?: string | null;
    latencyMs?: number | null;
    lastSuccessfulInferenceAt?: number | null;
    lastError?: string | null;
  };
  apple: {
    configured: boolean;
    available: boolean;
    active: boolean;
    label: string;
    reason: string | null;
    runtimeHealth?: string;
    modelId?: string | null;
    latencyMs?: number | null;
    lastSuccessfulInferenceAt?: number | null;
    lastError?: string | null;
  };
  primary?: NeuralCoreDynamicProviderInfo;
  secondary?: {
    provider: string;
    mode: string;
    configured: boolean;
    available: boolean;
    active: boolean;
    label: string;
    model: string | null;
    reason: string | null;
    configurationStatus?: string;
    runtimeHealth?: string;
    latencyMs?: number | null;
    lastSuccessfulInferenceAt?: number | null;
    lastError?: string | null;
    consensusParticipation?: string;
    operatingMode?: string;
  };
  allProviders?: NeuralCoreDynamicProviderInfo[];
  requiredProviders?: string[];
  approvedProviders?: string[];
  minProviders?: number;
  consensusEnabled: boolean;
  operatingMode?: "DUAL_PROVIDER_REQUIRED" | "ADAPTIVE_PROVIDER" | "SINGLE_PROVIDER";
  consensusMode?:
    | "DUAL_PROVIDER_REQUIRED"
    | "ADAPTIVE_PROVIDER"
    | "SINGLE_PROVIDER"
    | "SINGLE_PROVIDER_FALLBACK"
    | "CONSENSUS_DISABLED";
  singleProviderFallbackEnabled?: boolean;
  consensusNote: string;
}

export interface NeuralCoreSnapshot {
  serverTs: number;
  lastSeq: number;
  symbol: string | null;
  engineActive: boolean;
  inflightSymbols: string[];
  providers: NeuralCoreProviderAvailability;
  activeBySymbol: Record<string, NeuralCoreDecisionSummary>;
  recentDecisions: NeuralCoreDecisionSummary[];
  events: NeuralCoreEvent[];
}

export interface NeuralCoreHubOptions {
  /** Durable write-through hook (SQLite). Must never throw into the live pipeline. */
  persist?: (event: NeuralCoreEvent) => void;
}

const MAX_EVENTS = 400;
const MAX_DECISIONS_PER_SYMBOL = 20;
const MAX_RECENT_DECISIONS = 40;

function normalizeEvent(
  input: any,
  seq: number,
  explicitEventId?: string
): NeuralCoreEvent | null {
  if (!input || typeof input !== "object") return null;
  const decisionId = String(input.decisionId || "").trim();
  const stage = input.stage as NeuralCoreStage;
  const eventType = input.eventType as NeuralCoreEventType;
  const status = input.status as NeuralCoreStatus;
  if (!decisionId || !stage || !eventType || !status) return null;
  const cleanTs = Number.isFinite(input.timestamp) && Number(input.timestamp) > 0 ? Number(input.timestamp) : Date.now();
  const eventId = explicitEventId || input.eventId || `nc-${seq}-${decisionId}-${stage}-${eventType}`;
  return {
    ...input,
    eventId,
    seq,
    timestamp: cleanTs,
    symbol: String(input.symbol || "").toUpperCase(),
    durationMs:
      input.durationMs != null && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.round(Number(input.durationMs)))
        : null,
    provider: input.provider ?? null,
    direction: input.direction ?? null,
    confidence:
      input.confidence != null && Number.isFinite(input.confidence)
        ? Math.max(0, Math.min(1, Number(input.confidence)))
        : null,
    expectedValue:
      input.expectedValue != null && Number.isFinite(input.expectedValue) ? Number(input.expectedValue) : null,
    integrityState: input.integrityState ?? null,
    message: String(input.message || "").slice(0, 320),
  };
}

export class NeuralCoreHub {
  private seq = 0;
  private eventIds = new Set<string>();
  private eventLog: NeuralCoreEvent[] = [];
  private decisions = new Map<string, NeuralCoreDecisionSummary>();
  private symbolOrder = new Map<string, string[]>();
  private recentIds: string[] = [];

  private opts: NeuralCoreHubOptions;

  constructor(opts: NeuralCoreHubOptions = {}) {
    this.opts = opts;
  }

  record(input: Omit<NeuralCoreEvent, "eventId" | "seq"> & { eventId?: string }): NeuralCoreEvent | null {
    const seq = ++this.seq;
    const ev = normalizeEvent(input, seq, input.eventId);
    if (!ev) return null;
    if (!this.ingest(ev, true)) return null;
    return ev;
  }

  /**
   * Restore previously persisted events into the in-memory live view.
   * Events keep their original ids, sequences and timestamps; nothing is re-persisted.
   */
  hydrate(events: NeuralCoreEvent[], seqFloor = 0): number {
    const floor = Number.isFinite(Number(seqFloor)) ? Math.max(0, Math.trunc(Number(seqFloor))) : 0;
    this.seq = Math.max(this.seq, floor);
    const sorted = (Array.isArray(events) ? events : [])
      .filter((e) => e && typeof e === "object")
      .slice()
      .sort((a, b) => Number(a.timestamp) - Number(b.timestamp) || Number(a.seq) - Number(b.seq));
    let restored = 0;
    for (const raw of sorted) {
      const ev = normalizeEvent(raw, Number.isFinite(Number(raw.seq)) ? Math.max(1, Math.trunc(Number(raw.seq))) : 0, raw.eventId);
      if (!ev || !ev.eventId) continue;
      this.seq = Math.max(this.seq, ev.seq);
      if (this.ingest(ev, false)) restored++;
    }
    return restored;
  }

  private ingest(ev: NeuralCoreEvent, live: boolean): boolean {
    if (this.eventIds.has(ev.eventId)) return false;
    this.eventIds.add(ev.eventId);
    this.eventLog.push(ev);
    if (this.eventLog.length > MAX_EVENTS) {
      const removed = this.eventLog.shift();
      if (removed) this.eventIds.delete(removed.eventId);
    }

    let summary = this.decisions.get(ev.decisionId);
    if (!summary) {
      summary = {
        decisionId: ev.decisionId,
        persistedDecisionId: null,
        symbol: ev.symbol,
        startedAt: ev.timestamp,
        updatedAt: ev.timestamp,
        completedAt: null,
        finalAction: null,
        finalStatus: "processing",
        integrityState: null,
        netEvR: null,
        confidence: null,
        durationMs: null,
        stages: {},
        events: [],
      };
      this.decisions.set(ev.decisionId, summary);

      const list = this.symbolOrder.get(ev.symbol) || [];
      list.unshift(ev.decisionId);
      while (list.length > MAX_DECISIONS_PER_SYMBOL) {
        const dropSymId = list.pop();
        if (dropSymId && dropSymId !== ev.decisionId) {
          this.decisions.delete(dropSymId);
          const ri = this.recentIds.indexOf(dropSymId);
          if (ri >= 0) this.recentIds.splice(ri, 1);
        }
      }
      this.symbolOrder.set(ev.symbol, list);

      this.recentIds.unshift(ev.decisionId);
      while (this.recentIds.length > MAX_RECENT_DECISIONS) {
        const dropId = this.recentIds.pop();
        if (dropId && dropId !== ev.decisionId) {
          const dropped = this.decisions.get(dropId);
          this.decisions.delete(dropId);
          if (dropped) {
            const symList = this.symbolOrder.get(dropped.symbol);
            if (symList) {
              const filtered = symList.filter((id) => id !== dropId);
              if (filtered.length > 0) this.symbolOrder.set(dropped.symbol, filtered);
              else this.symbolOrder.delete(dropped.symbol);
            }
          }
        }
      }
    }

    // Out-of-order guard per stage: keep latest by (timestamp, seq)
    const prevStage = summary.stages[ev.stage];
    if (!prevStage || ev.timestamp > prevStage.timestamp || (ev.timestamp === prevStage.timestamp && ev.seq >= prevStage.seq)) {
      summary.stages[ev.stage] = ev;
    }

    summary.events.push(ev);
    summary.events.sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
    if (summary.events.length > 64) {
      summary.events.splice(0, summary.events.length - 64);
    }

    summary.updatedAt = Math.max(summary.updatedAt, ev.timestamp);
    if (ev.integrityState) summary.integrityState = ev.integrityState;
    if (ev.stage === "QUANT_ANALYSIS" && ev.expectedValue != null) summary.netEvR = ev.expectedValue;
    if ((ev.stage === "AI_GEMINI" || ev.stage === "AI_APPLE" || ev.stage === "AI_PRIMARY" || ev.stage === "AI_SECONDARY" || ev.stage === "AI_CONSENSUS") && ev.confidence != null) {
      summary.confidence = ev.confidence;
    }
    if (ev.stage === "FINAL_DECISION") {
      summary.finalAction = ev.direction;
      summary.finalStatus = ev.status;
      summary.completedAt = ev.timestamp;
      summary.durationMs = Math.max(0, Math.round(ev.timestamp - summary.startedAt));
      if (ev.expectedValue != null) summary.netEvR = ev.expectedValue;
      if (ev.confidence != null) summary.confidence = ev.confidence;
      const pid = Number((ev.metadata as any)?.persistedDecisionId);
      if (Number.isInteger(pid) && pid > 0) summary.persistedDecisionId = pid;
    } else if (
      ev.eventType === "failed" &&
      (ev.stage === "AI_GEMINI" ||
        ev.stage === "AI_APPLE" ||
        ev.stage === "AI_PRIMARY" ||
        ev.stage === "AI_SECONDARY" ||
        ev.stage === "AI_CONSENSUS" ||
        ev.stage === "FORECAST_VALIDATION" ||
        ev.stage === "CALIBRATION" ||
        ev.stage === "FORECAST_INTEGRITY" ||
        ev.stage === "RISK_AUTHORIZATION" ||
        ev.stage === "EXECUTION" ||
        ev.stage === "MARKET_DATA")
    ) {
      // Only mark failed if FINAL_DECISION hasn't already completed successfully
      if (!summary.completedAt) {
        summary.finalStatus = "failed";
      }
    }

    if (live) {
      try {
        this.opts.persist?.(ev);
      } catch {
        // durable write-through must never break the live decision pipeline
      }
    }
    return true;
  }

  getSnapshot(opts: {
    symbol?: string | null;
    engineActive: boolean;
    inflightSymbols: string[];
    providers: NeuralCoreProviderAvailability;
    limitEvents?: number;
  }): NeuralCoreSnapshot {
    const sym = opts.symbol ? opts.symbol.toUpperCase() : null;
    const activeBySymbol: Record<string, NeuralCoreDecisionSummary> = {};
    for (const [s, ids] of this.symbolOrder.entries()) {
      const latestId = ids[0];
      const summary = latestId ? this.decisions.get(latestId) : undefined;
      if (summary) activeBySymbol[s] = summary;
    }

    const filteredRecent = this.recentIds
      .map((id) => this.decisions.get(id))
      .filter((d): d is NeuralCoreDecisionSummary => Boolean(d) && (!sym || d!.symbol === sym))
      .slice(0, 20);

    const limit = Math.max(10, Math.min(opts.limitEvents ?? 120, MAX_EVENTS));
    const filteredEvents = (sym ? this.eventLog.filter((e) => e.symbol === sym) : this.eventLog)
      .slice(-limit)
      .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);

    return {
      serverTs: Date.now(),
      lastSeq: this.seq,
      symbol: sym,
      engineActive: opts.engineActive,
      inflightSymbols: opts.inflightSymbols,
      providers: opts.providers,
      activeBySymbol,
      recentDecisions: filteredRecent,
      events: filteredEvents,
    };
  }
}
