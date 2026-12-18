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
  timestamp: number;
  symbol: string;
  stage: NeuralCoreStage;
  eventType: NeuralCoreEventType;
  status: NeuralCoreStatus;
  durationMs: number | null;
  provider: string | null;
  direction: "LONG" | "SHORT" | "FLAT" | "BUY" | "SELL" | "HOLD" | "REDUCE" | "EXIT" | "REVERSE" | null;
  confidence: number | null;
  expectedValue: number | null;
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

export interface NeuralCoreClientState {
  connected: boolean;
  loaded: boolean;
  lastSeq: number;
  engineActive: boolean;
  inflightSymbols: string[];
  providers: NeuralCoreProviderAvailability | null;
  seenIds: Record<string, true>;
  bySymbol: Record<string, NeuralCoreDecisionSummary>;
  recentBySymbol: Record<string, NeuralCoreDecisionSummary[]>;
  eventsBySymbol: Record<string, NeuralCoreEvent[]>;
}

export const INITIAL_NEURAL_CORE_STATE: NeuralCoreClientState = {
  connected: false,
  loaded: false,
  lastSeq: 0,
  engineActive: false,
  inflightSymbols: [],
  providers: null,
  seenIds: {},
  bySymbol: {},
  recentBySymbol: {},
  eventsBySymbol: {},
};

const MAX_EVENTS_PER_SYMBOL = 160;
const MAX_RECENT_PER_SYMBOL = 20;
const MAX_SEEN_IDS = 1200;

function trimSeenIds(seen: Record<string, true>): Record<string, true> {
  const keys = Object.keys(seen);
  if (keys.length <= MAX_SEEN_IDS) return seen;
  const next: Record<string, true> = {};
  for (let i = keys.length - MAX_SEEN_IDS; i < keys.length; i++) {
    next[keys[i]] = true;
  }
  return next;
}

function isNewerStageEvent(prev: NeuralCoreEvent | undefined, next: NeuralCoreEvent): boolean {
  if (!prev) return true;
  if (next.timestamp > prev.timestamp) return true;
  if (next.timestamp < prev.timestamp) return false;
  return next.seq >= prev.seq;
}

export function applyNeuralCoreSnapshot(
  prev: NeuralCoreClientState,
  snap: NeuralCoreSnapshot
): NeuralCoreClientState {
  const seenIds: Record<string, true> = { ...prev.seenIds };
  const bySymbol: Record<string, NeuralCoreDecisionSummary> = { ...prev.bySymbol };
  const recentBySymbol: Record<string, NeuralCoreDecisionSummary[]> = { ...prev.recentBySymbol };
  const eventsBySymbol: Record<string, NeuralCoreEvent[]> = { ...prev.eventsBySymbol };

  for (const [sym, summary] of Object.entries(snap.activeBySymbol || {})) {
    const existing = bySymbol[sym];
    if (!existing || summary.updatedAt >= existing.updatedAt) {
      bySymbol[sym] = summary;
    }
  }

  for (const dec of snap.recentDecisions || []) {
    const sym = dec.symbol.toUpperCase();
    const cur = [...(recentBySymbol[sym] || [])];
    const idx = cur.findIndex((x) => x.decisionId === dec.decisionId);
    if (idx >= 0) {
      if (dec.updatedAt >= cur[idx].updatedAt) cur[idx] = dec;
    } else {
      cur.push(dec);
    }
    cur.sort((a, b) => b.updatedAt - a.updatedAt);
    recentBySymbol[sym] = cur.slice(0, MAX_RECENT_PER_SYMBOL);
  }

  for (const ev of snap.events || []) {
    const sym = ev.symbol.toUpperCase();
    seenIds[ev.eventId] = true;
    const cur = [...(eventsBySymbol[sym] || [])];
    if (!cur.some((x) => x.eventId === ev.eventId)) {
      cur.push(ev);
      cur.sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
      eventsBySymbol[sym] = cur.slice(-MAX_EVENTS_PER_SYMBOL);
    }
  }

  return {
    connected: true,
    loaded: true,
    lastSeq: Math.max(prev.lastSeq, snap.lastSeq || 0),
    engineActive: Boolean(snap.engineActive),
    inflightSymbols: Array.isArray(snap.inflightSymbols) ? snap.inflightSymbols : [],
    providers: snap.providers || prev.providers,
    seenIds: trimSeenIds(seenIds),
    bySymbol,
    recentBySymbol,
    eventsBySymbol,
  };
}

export function applyNeuralCoreEvent(
  prev: NeuralCoreClientState,
  ev: NeuralCoreEvent
): NeuralCoreClientState {
  if (!ev || !ev.eventId || !ev.symbol || !ev.decisionId || !ev.stage) return prev;
  if (prev.seenIds[ev.eventId]) return prev;

  const sym = ev.symbol.toUpperCase();
  const normalized: NeuralCoreEvent = { ...ev, symbol: sym };

  const seenIds = trimSeenIds({ ...prev.seenIds, [normalized.eventId]: true });

  const prevList = prev.eventsBySymbol[sym] || [];
  const nextEvents = [...prevList, normalized]
    .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq)
    .slice(-MAX_EVENTS_PER_SYMBOL);

  const prevRecent = prev.recentBySymbol[sym] || [];
  const existingIdx = prevRecent.findIndex((d) => d.decisionId === normalized.decisionId);
  const existingCurrent =
    prev.bySymbol[sym]?.decisionId === normalized.decisionId
      ? prev.bySymbol[sym]
      : existingIdx >= 0
        ? prevRecent[existingIdx]
        : undefined;

  const base: NeuralCoreDecisionSummary = existingCurrent
    ? {
        ...existingCurrent,
        stages: { ...existingCurrent.stages },
        events: [...existingCurrent.events],
      }
    : {
        decisionId: normalized.decisionId,
        persistedDecisionId: null,
        symbol: sym,
        startedAt: normalized.timestamp,
        updatedAt: normalized.timestamp,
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

  if (isNewerStageEvent(base.stages[normalized.stage], normalized)) {
    base.stages[normalized.stage] = normalized;
  }

  base.events.push(normalized);
  base.events.sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
  if (base.events.length > 64) {
    base.events.splice(0, base.events.length - 64);
  }
  base.startedAt = Math.min(base.startedAt, normalized.timestamp);
  base.updatedAt = Math.max(base.updatedAt, normalized.timestamp);
  if (normalized.integrityState) base.integrityState = normalized.integrityState;
  if (normalized.stage === "QUANT_ANALYSIS" && normalized.expectedValue != null) {
    base.netEvR = normalized.expectedValue;
  }
  if (
    (normalized.stage === "AI_GEMINI" ||
      normalized.stage === "AI_APPLE" ||
      normalized.stage === "AI_CONSENSUS") &&
    normalized.confidence != null
  ) {
    base.confidence = normalized.confidence;
  }
  if (normalized.stage === "FINAL_DECISION") {
    base.finalAction = normalized.direction;
    base.finalStatus = normalized.status;
    base.completedAt = normalized.timestamp;
    base.durationMs = Math.max(0, Math.round(normalized.timestamp - base.startedAt));
    if (normalized.expectedValue != null) base.netEvR = normalized.expectedValue;
    if (normalized.confidence != null) base.confidence = normalized.confidence;
    const pid = Number((normalized.metadata as any)?.persistedDecisionId);
    if (Number.isInteger(pid) && pid > 0) base.persistedDecisionId = pid;
  } else if (
    normalized.eventType === "failed" &&
    (normalized.stage === "AI_GEMINI" || normalized.stage === "AI_APPLE" || normalized.stage === "MARKET_DATA") &&
    !base.completedAt
  ) {
    base.finalStatus = "failed";
  }

  const nextRecent = existingIdx >= 0
    ? prevRecent.map((d, i) => (i === existingIdx ? base : d))
    : [base, ...prevRecent];
  nextRecent.sort((a, b) => b.updatedAt - a.updatedAt);

  const curActive = prev.bySymbol[sym];
  const nextActive =
    !curActive || base.decisionId === curActive.decisionId || base.updatedAt >= curActive.updatedAt
      ? base
      : curActive;

  return {
    ...prev,
    connected: true,
    loaded: true,
    lastSeq: Math.max(prev.lastSeq, normalized.seq || 0),
    seenIds,
    bySymbol: { ...prev.bySymbol, [sym]: nextActive },
    recentBySymbol: { ...prev.recentBySymbol, [sym]: nextRecent.slice(0, MAX_RECENT_PER_SYMBOL) },
    eventsBySymbol: { ...prev.eventsBySymbol, [sym]: nextEvents },
  };
}

export function deriveEdgeActive(
  summary: NeuralCoreDecisionSummary | null | undefined,
  fromStage: NeuralCoreStage,
  toStage: NeuralCoreStage
): "idle" | "pulse" | "active" | "blocked" | "inactive" {
  if (!summary) return "idle";
  const from = summary.stages[fromStage];
  const to = summary.stages[toStage];
  if (!from && !to) return "idle";
  if (from?.status === "not_executed" || from?.status === "unavailable") return "inactive";
  if (to?.status === "not_executed" || to?.status === "unavailable") return "inactive";
  if (to?.status === "failed" || to?.status === "blocked" || to?.status === "rejected") return "blocked";
  if (from?.status === "failed" || from?.status === "blocked" || from?.status === "rejected") return "blocked";
  if (to?.status === "processing") return "pulse";
  if (from?.status === "completed" && !to) {
    if (fromStage === "FEATURE_ENGINE" && toStage === "AI_APPLE" && summary.stages.AI_GEMINI) return "idle";
    if (fromStage === "FEATURE_ENGINE" && toStage === "AI_GEMINI" && summary.stages.AI_APPLE) return "idle";
    if (fromStage === "FEATURE_ENGINE" && (toStage === "AI_GEMINI" || toStage === "AI_APPLE")) return "idle";
    return "pulse";
  }
  if (to?.status === "completed" || to?.status === "authorized" || to?.status === "caution" || to?.status === "paper_only") {
    return "active";
  }
  return "idle";
}

export function formatStageShortLabel(stage: NeuralCoreStage): string {
  switch (stage) {
    case "MARKET_DATA": return "Market Data";
    case "FEATURE_ENGINE": return "Feature Engine";
    case "AI_GEMINI": return "Gemini AI";
    case "AI_APPLE": return "Apple Intel";
    case "AI_CONSENSUS": return "Consensus";
    case "FORECAST_INTEGRITY": return "Integrity";
    case "QUANT_ANALYSIS": return "Quant EV";
    case "RISK_AUTHORIZATION": return "Risk Gate";
    case "FINAL_DECISION": return "Signal";
    case "EXECUTION": return "Execution";
  }
}

export function statusTone(status: NeuralCoreStatus | undefined): "teal" | "ok" | "info" | "warn" | "bad" | "muted" {
  switch (status) {
    case "authorized":
      return "ok";
    case "processing":
      return "info";
    case "completed":
      return "teal";
    case "caution":
    case "paper_only":
    case "waiting":
      return "warn";
    case "blocked":
    case "failed":
    case "rejected":
      return "bad";
    case "unavailable":
    case "not_executed":
    case "idle":
    default:
      return "muted";
  }
}

export function stageStatusDisplay(status: NeuralCoreStatus | undefined): string {
  switch (status) {
    case "processing": return "Processing";
    case "completed": return "Completed";
    case "caution": return "Caution";
    case "blocked": return "Blocked";
    case "failed": return "Failed";
    case "unavailable": return "Unavailable";
    case "not_executed": return "Not Run";
    case "authorized": return "Authorized";
    case "paper_only": return "Paper Only";
    case "rejected": return "Rejected";
    case "waiting": return "Waiting";
    case "idle":
    default: return "Idle";
  }
}

export interface PersistedInspectorView {
  decisionId: number;
  symbol: string;
  ts: number;
  action: string;
  provider: string;
  model: string | null;
  fallbackOccurred: boolean;
  fallbackReason: string | null;
  latencyMs: number | null;
  integrityState: string | null;
  integrityReasons: string[];
  integrityWarnings: string[];
  coherence: number | null;
  coherenceFlags: string[];
  evLongR: number | null;
  evShortR: number | null;
  evLongRawR: number | null;
  evShortRawR: number | null;
  requiredEdgeR: number | null;
  targetCostBp: number | null;
  stopCostBp: number | null;
  timeCostBp: number | null;
  spreadBp: number | null;
  regime: string | null;
  events: string[];
  flowScore: number | null;
  pUp: number | null;
  pUpRaw: number | null;
  setupQuality: number | null;
  consensusPerformed: boolean;
  reason: string;
  errorMsg: string | null;
}

export function buildInspectorFromDecision(d: any): PersistedInspectorView {
  const dj = d?.decision_json || {};
  const meta = dj?.meta || {};
  const costs = meta?.costs || dj?.costs || {};
  const mm = d?.model_meta_json || {};
  const ob = d?.state_json?.order_book || {};
  return {
    decisionId: Number(d?.id || 0),
    symbol: String(d?.symbol || ""),
    ts: Number(d?.ts || 0),
    action: String(d?.action || "flat"),
    provider: String(mm.actual_provider || d?.model_provider || "unknown"),
    model: mm.actual_model ? String(mm.actual_model) : null,
    fallbackOccurred: Boolean(mm.fallback_occurred),
    fallbackReason: mm.fallback_reason ? String(mm.fallback_reason) : null,
    latencyMs: d?.latency_ms != null ? Number(d.latency_ms) : null,
    integrityState: dj.integrity_state ? String(dj.integrity_state) : null,
    integrityReasons: Array.isArray(dj.integrity_reasons) ? dj.integrity_reasons.map(String) : [],
    integrityWarnings: Array.isArray(dj.integrity_warnings) ? dj.integrity_warnings.map(String) : [],
    coherence: dj.coherence != null ? Number(dj.coherence) : null,
    coherenceFlags: Array.isArray(dj.coherence_flags) ? dj.coherence_flags.map(String) : [],
    evLongR: dj.ev_long_r != null ? Number(dj.ev_long_r) : null,
    evShortR: dj.ev_short_r != null ? Number(dj.ev_short_r) : null,
    evLongRawR: dj.ev_long_raw_r != null ? Number(dj.ev_long_raw_r) : null,
    evShortRawR: dj.ev_short_raw_r != null ? Number(dj.ev_short_raw_r) : null,
    requiredEdgeR: dj.required_edge_r != null ? Number(dj.required_edge_r) : null,
    targetCostBp: costs.target_bp != null ? Number(costs.target_bp) : null,
    stopCostBp: costs.stop_bp != null ? Number(costs.stop_bp) : null,
    timeCostBp: costs.time_bp != null ? Number(costs.time_bp) : null,
    spreadBp: ob.spread_bp != null ? Number(ob.spread_bp) : null,
    regime: dj.regime ? String(dj.regime) : null,
    events: Array.isArray(dj.events) ? dj.events.map(String) : [],
    flowScore: dj.flow_score != null ? Number(dj.flow_score) : null,
    pUp: dj.p_up != null ? Number(dj.p_up) : null,
    pUpRaw: dj.p_up_raw != null ? Number(dj.p_up_raw) : null,
    setupQuality: dj.setup_quality != null ? Number(dj.setup_quality) : null,
    consensusPerformed: Boolean(dj.consensus_performed || mm.consensus_performed),
    reason: String(dj.reason || ""),
    errorMsg: d?.error_msg ? String(d.error_msg) : null,
  };
}
