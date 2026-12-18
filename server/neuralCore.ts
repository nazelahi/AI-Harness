export type NeuralCoreStage =
  | "MARKET_DATA"
  | "FEATURE_ENGINE"
  | "AI_GEMINI"
  | "AI_APPLE"
  | "AI_CONSENSUS"
  | "FORECAST_INTEGRITY"
  | "QUANT_ANALYSIS"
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

export interface NeuralCoreProviderAvailability {
  gemini: {
    configured: boolean;
    available: boolean;
    active: boolean;
    label: string;
    reason: string | null;
  };
  apple: {
    configured: boolean;
    available: boolean;
    active: boolean;
    label: string;
    reason: string | null;
  };
  consensusEnabled: boolean;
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

const MAX_EVENTS = 400;
const MAX_DECISIONS_PER_SYMBOL = 20;
const MAX_RECENT_DECISIONS = 40;

export class NeuralCoreHub {
  private seq = 0;
  private eventIds = new Set<string>();
  private eventLog: NeuralCoreEvent[] = [];
  private decisions = new Map<string, NeuralCoreDecisionSummary>();
  private symbolOrder = new Map<string, string[]>();
  private recentIds: string[] = [];

  record(input: Omit<NeuralCoreEvent, "eventId" | "seq"> & { eventId?: string }): NeuralCoreEvent | null {
    const seq = ++this.seq;
    const eventId = input.eventId || `nc-${seq}-${input.decisionId}-${input.stage}-${input.eventType}`;
    if (this.eventIds.has(eventId)) return null;

    const cleanTs = Number.isFinite(input.timestamp) && input.timestamp > 0 ? input.timestamp : Date.now();
    const ev: NeuralCoreEvent = {
      ...input,
      eventId,
      seq,
      timestamp: cleanTs,
      symbol: String(input.symbol || "").toUpperCase(),
      durationMs: input.durationMs != null && Number.isFinite(input.durationMs) ? Math.max(0, Math.round(input.durationMs)) : null,
      confidence: input.confidence != null && Number.isFinite(input.confidence) ? Math.max(0, Math.min(1, input.confidence)) : null,
      expectedValue: input.expectedValue != null && Number.isFinite(input.expectedValue) ? Number(input.expectedValue) : null,
      message: String(input.message || "").slice(0, 320),
    };

    this.eventIds.add(eventId);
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
        list.pop();
      }
      this.symbolOrder.set(ev.symbol, list);

      this.recentIds.unshift(ev.decisionId);
      while (this.recentIds.length > MAX_RECENT_DECISIONS) {
        const dropId = this.recentIds.pop();
        if (dropId && dropId !== ev.decisionId) {
          this.decisions.delete(dropId);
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
    if ((ev.stage === "AI_GEMINI" || ev.stage === "AI_APPLE" || ev.stage === "AI_CONSENSUS") && ev.confidence != null) {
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
    } else if (ev.eventType === "failed" && (ev.stage === "AI_GEMINI" || ev.stage === "AI_APPLE" || ev.stage === "MARKET_DATA")) {
      // Only mark failed if FINAL_DECISION hasn't already completed successfully
      if (!summary.completedAt) {
        summary.finalStatus = "failed";
      }
    }

    return ev;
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
