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

export interface NeuralCoreHistoryCursor {
  beforeTs: number;
  beforeSeq: number;
}

export interface NeuralCoreHistoryResponse {
  serverTs: number;
  symbol: string | null;
  events: NeuralCoreEvent[];
  hasMore: boolean;
  nextCursor: NeuralCoreHistoryCursor | null;
  total: number;
  available?: boolean;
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
  /** Durable event history loaded from the server (survives restarts), keyed by symbol. */
  historyBySymbol: Record<string, NeuralCoreEvent[]>;
  historyHasMoreBySymbol: Record<string, boolean>;
  /** undefined = never fetched, null = reached the beginning of persisted history. */
  historyCursorBySymbol: Record<string, NeuralCoreHistoryCursor | null | undefined>;
  historyTotalBySymbol: Record<string, number>;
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
  historyBySymbol: {},
  historyHasMoreBySymbol: {},
  historyCursorBySymbol: {},
  historyTotalBySymbol: {},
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
    ...prev,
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
      normalized.stage === "AI_PRIMARY" ||
      normalized.stage === "AI_SECONDARY" ||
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
    (normalized.stage === "AI_GEMINI" ||
      normalized.stage === "AI_APPLE" ||
      normalized.stage === "AI_PRIMARY" ||
      normalized.stage === "AI_SECONDARY" ||
      normalized.stage === "AI_CONSENSUS" ||
      normalized.stage === "FORECAST_VALIDATION" ||
      normalized.stage === "CALIBRATION" ||
      normalized.stage === "FORECAST_INTEGRITY" ||
      normalized.stage === "RISK_AUTHORIZATION" ||
      normalized.stage === "EXECUTION" ||
      normalized.stage === "MARKET_DATA") &&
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


const MAX_HISTORY_PER_SYMBOL = 5000;

/** Merge a page of durable DB history into the client state (dedup by eventId). */
export function applyNeuralCoreHistory(
  prev: NeuralCoreClientState,
  symbol: string,
  events: NeuralCoreEvent[],
  hasMore: boolean,
  nextCursor: NeuralCoreHistoryCursor | null = null,
  total?: number
): NeuralCoreClientState {
  const sym = String(symbol || "").toUpperCase();
  if (!sym) return prev;
  const merged = new Map<string, NeuralCoreEvent>();
  for (const e of prev.historyBySymbol?.[sym] || []) {
    if (e?.eventId) merged.set(e.eventId, e);
  }
  for (const e of events || []) {
    if (e?.eventId) merged.set(e.eventId, { ...e, symbol: String(e.symbol || sym).toUpperCase() });
  }
  const sorted = Array.from(merged.values())
    .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq)
    .slice(-MAX_HISTORY_PER_SYMBOL);
  return {
    ...prev,
    historyBySymbol: { ...(prev.historyBySymbol || {}), [sym]: sorted },
    historyHasMoreBySymbol: { ...(prev.historyHasMoreBySymbol || {}), [sym]: Boolean(hasMore) },
    historyCursorBySymbol: { ...(prev.historyCursorBySymbol || {}), [sym]: nextCursor },
    historyTotalBySymbol: {
      ...(prev.historyTotalBySymbol || {}),
      [sym]: Number.isFinite(Number(total)) ? Number(total) : (prev.historyTotalBySymbol?.[sym] ?? sorted.length),
    },
  };
}

/** Deduplicate and chronologically merge live + persisted events. */
export function mergeNeuralEvents(live: NeuralCoreEvent[] = [], history: NeuralCoreEvent[] = []): NeuralCoreEvent[] {
  const map = new Map<string, NeuralCoreEvent>();
  for (const e of history || []) if (e?.eventId) map.set(e.eventId, e);
  for (const e of live || []) if (e?.eventId) map.set(e.eventId, e);
  return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
}

/** Group raw events into per-decision summaries (used for durable history cycles). */
export function summarizeNeuralEvents(events: NeuralCoreEvent[] = []): NeuralCoreDecisionSummary[] {
  const map = new Map<string, NeuralCoreDecisionSummary>();
  const sorted = (events || [])
    .filter((e) => e && e.eventId && e.decisionId)
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp || a.seq - b.seq);
  for (const ev of sorted) {
    let s = map.get(ev.decisionId);
    if (!s) {
      s = {
        decisionId: ev.decisionId,
        persistedDecisionId: null,
        symbol: String(ev.symbol || "").toUpperCase(),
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
      map.set(ev.decisionId, s);
    }
    if (isNewerStageEvent(s.stages[ev.stage], ev)) s.stages[ev.stage] = ev;
    s.events.push(ev);
    if (s.events.length > 64) s.events.splice(0, s.events.length - 64);
    s.startedAt = Math.min(s.startedAt, ev.timestamp);
    s.updatedAt = Math.max(s.updatedAt, ev.timestamp);
    if (ev.integrityState) s.integrityState = ev.integrityState;
    if (ev.stage === "QUANT_ANALYSIS" && ev.expectedValue != null) s.netEvR = ev.expectedValue;
    if (
      (ev.stage === "AI_GEMINI" ||
        ev.stage === "AI_APPLE" ||
        ev.stage === "AI_PRIMARY" ||
        ev.stage === "AI_SECONDARY" ||
        ev.stage === "AI_CONSENSUS") &&
      ev.confidence != null
    ) {
      s.confidence = ev.confidence;
    }
    if (ev.stage === "FINAL_DECISION") {
      s.finalAction = ev.direction;
      s.finalStatus = ev.status;
      s.completedAt = ev.timestamp;
      s.durationMs = Math.max(0, Math.round(ev.timestamp - s.startedAt));
      if (ev.expectedValue != null) s.netEvR = ev.expectedValue;
      if (ev.confidence != null) s.confidence = ev.confidence;
      const pid = Number((ev.metadata as any)?.persistedDecisionId);
      if (Number.isInteger(pid) && pid > 0) s.persistedDecisionId = pid;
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
        ev.stage === "MARKET_DATA") &&
      !s.completedAt
    ) {
      s.finalStatus = "failed";
    }
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export interface NeuralCoreGateItem {
  kind: "safety" | "alpha" | "integrity" | "pass";
  passed: boolean;
  text: string;
}

export interface NeuralCoreExplanationView extends PersistedInspectorView {
  requestedProvider: string | null;
  attempts: number | null;
  providerLatencyMs: number | null;
  pBigMove: number | null;
  pBigMoveBase: number | null;
  expectedMoveInD: number | null;
  strategyId: string | null;
  strategyVersion: string | null;
  strategyName: string | null;
  strategyFamily: string | null;
  strategySelectionStatus: string | null;
  strategyRegime: string | null;
  strategyScore: number | null;
  strategyExpectedValueR: number | null;
  strategyReasons: string[];
  strategyCandidates: Array<Record<string, any>>;
  strategySelectionReason: string | null;
  sideSource: string | null;
  modelSide: string | null;
  strictAction: string | null;
  exploration: boolean;
  explorationModeClass: string | null;
  mirrorAgree: boolean | null;
  symmetrized: boolean | null;
  regimeDetail: string | null;
  slBp: number | null;
  tpBp: number | null;
  horizonMin: number | null;
  price: number | null;
  reasonParts: string[];
  missingDimensions: string[];
  safetyReasons: string[];
  alphaReasons: string[];
  requiredEdgeEventR: number | null;
  integrityStateEvent: string | null;
  gateItems: NeuralCoreGateItem[];
  weights: Record<string, unknown> | null;
  bestEvR: number | null;
  signalId: string | null;
  signalLifecycle: string | null;
  probabilityUp: number | null;
  probabilityDown: number | null;
  probabilityNeutral: number | null;
  uncertainty: number | null;
  supportingFeatures: string[];
  opposingFeatures: string[];
  invalidationConditions: string[];
  rejectionReasons: string[];
}

function numOrNull(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)).filter((x) => x.length > 0) : [];
}

/**
 * Build a faithful decision explanation purely from a persisted decision record
 * plus optional pipeline events (risk/integrity metadata). No fabricated values:
 * every missing field stays null / "—" in the UI.
 */
export function buildExplanationView(d: any, events: NeuralCoreEvent[] = []): NeuralCoreExplanationView {
  const base = buildInspectorFromDecision(d);
  const dj = d?.decision_json || {};
  const mm = d?.model_meta_json || {};
  const evList = Array.isArray(events) ? events : [];
  const riskEv = evList.find((e) => e.stage === "RISK_AUTHORIZATION") || null;
  const intEv = evList.find((e) => e.stage === "FORECAST_INTEGRITY") || null;
  const riskMeta = (riskEv?.metadata || {}) as any;
  const intMeta = (intEv?.metadata || {}) as any;

  const safetyReasons = stringList(riskMeta.safety_reasons);
  const alphaReasons = stringList(riskMeta.alpha_reasons);
  const requiredEdgeEventR = numOrNull(riskMeta.required_edge_r);
  const integrityReasons = base.integrityReasons.length ? base.integrityReasons : stringList(intMeta.reasons);
  const integrityWarnings = base.integrityWarnings.length ? base.integrityWarnings : stringList(intMeta.warnings);
  const coherenceFlags = base.coherenceFlags.length ? base.coherenceFlags : stringList(intMeta.flags);
  const coherence = base.coherence ?? numOrNull(intMeta.coherence);
  const missingDimensions = stringList(dj.missing_dimensions).length
    ? stringList(dj.missing_dimensions)
    : stringList(intMeta.missing_dimensions);
  const integrityState = base.integrityState ?? intEv?.integrityState ?? null;
  const requiredEdgeR = base.requiredEdgeR ?? requiredEdgeEventR;

  const reasonParts = String(base.reason || "")
    .split(" · ")
    .map((s) => s.trim())
    .filter(Boolean);

  const gateItems: NeuralCoreGateItem[] = [];
  for (const s of safetyReasons) gateItems.push({ kind: "safety", passed: false, text: s });
  for (const s of alphaReasons) gateItems.push({ kind: "alpha", passed: false, text: s });
  for (const s of integrityReasons) {
    if (!safetyReasons.some((x) => x.includes(s))) gateItems.push({ kind: "integrity", passed: false, text: `Integrity gate: ${s}` });
  }
  if (gateItems.length === 0) {
    const authorized = base.action === "long" || base.action === "short";
    if (authorized) {
      gateItems.push({
        kind: "pass",
        passed: true,
        text:
          requiredEdgeR != null
            ? `All safety & integrity gates passed (required EV ≥ ${requiredEdgeR.toFixed(2)}R)`
            : "All safety & integrity gates passed",
      });
    } else {
      for (const part of reasonParts) gateItems.push({ kind: "alpha", passed: false, text: part });
    }
  }

  const evLong = base.evLongR;
  const evShort = base.evShortR;
  const bestEvR =
    base.action === "long"
      ? evLong
      : base.action === "short"
        ? evShort
        : evLong != null && evShort != null
          ? Math.max(evLong, evShort)
          : (evLong ?? evShort ?? null);

  return {
    ...base,
    integrityState,
    integrityReasons,
    integrityWarnings,
    coherenceFlags,
    coherence,
    requiredEdgeR,
    reasonParts,
    missingDimensions,
    safetyReasons,
    alphaReasons,
    requiredEdgeEventR,
    integrityStateEvent: intEv?.integrityState ?? riskEv?.integrityState ?? null,
    gateItems,
    bestEvR,
    requestedProvider: mm.requested_provider ? String(mm.requested_provider) : null,
    attempts: numOrNull(mm.attempts ?? d?.attempts),
    providerLatencyMs: numOrNull(mm.latency_ms),
    pBigMove: numOrNull(dj.p_big_move),
    pBigMoveBase: numOrNull(dj.p_big_move_base),
    expectedMoveInD: numOrNull(dj.expected_move_in_d),
    strategyId: dj.strategy_id ? String(dj.strategy_id) : null,
    strategyVersion: dj.strategy_version ? String(dj.strategy_version) : null,
    strategyName: dj.strategy_name ? String(dj.strategy_name) : null,
    strategyFamily: dj.strategy_family ? String(dj.strategy_family) : null,
    strategySelectionStatus: dj.strategy_selection_status ? String(dj.strategy_selection_status) : null,
    strategyRegime: dj.strategy_regime ? String(dj.strategy_regime) : null,
    strategyScore: numOrNull(dj.strategy_score),
    strategyExpectedValueR: numOrNull(dj.strategy_expected_value_r),
    strategyReasons: stringList(dj.strategy_reasons),
    strategyCandidates: Array.isArray(dj.strategy_candidates) ? dj.strategy_candidates : [],
    strategySelectionReason: dj.strategy_selection_reason ? String(dj.strategy_selection_reason) : null,
    sideSource: dj.side_source ? String(dj.side_source) : null,
    modelSide: dj.model_side ? String(dj.model_side) : null,
    strictAction: dj.strict_action ? String(dj.strict_action) : null,
    exploration: Boolean(dj.exploration),
    explorationModeClass: dj.exploration_mode_class ? String(dj.exploration_mode_class) : null,
    mirrorAgree: typeof dj.mirror_agree === "boolean" ? dj.mirror_agree : null,
    symmetrized: typeof dj.symmetrized === "boolean" ? dj.symmetrized : typeof mm.symmetrized === "boolean" ? mm.symmetrized : null,
    regimeDetail: dj.regime_detail ? String(dj.regime_detail) : null,
    slBp: numOrNull(d?.sl_bp),
    tpBp: numOrNull(d?.tp_bp),
    horizonMin: numOrNull(d?.horizon_min),
    price: numOrNull(d?.price),
    weights: dj.weights && typeof dj.weights === "object" ? (dj.weights as Record<string, unknown>) : null,
    signalId: dj.signal_id ? String(dj.signal_id) : dj.signal_contract?.signalId ? String(dj.signal_contract.signalId) : null,
    signalLifecycle: dj.signal_lifecycle ? String(dj.signal_lifecycle) : dj.signal_contract?.lifecycleState ? String(dj.signal_contract.lifecycleState) : null,
    probabilityUp: numOrNull(dj.signal_contract?.probabilityUp),
    probabilityDown: numOrNull(dj.signal_contract?.probabilityDown),
    probabilityNeutral: numOrNull(dj.signal_contract?.probabilityNeutral),
    uncertainty: numOrNull(dj.signal_contract?.uncertainty),
    supportingFeatures: stringList(dj.signal_contract?.supportingFeatures),
    opposingFeatures: stringList(dj.signal_contract?.opposingFeatures),
    invalidationConditions: stringList(dj.signal_contract?.invalidationConditions),
    rejectionReasons: stringList(dj.signal_contract?.rejectionReasons),
  };
}

export function isPrimaryAiStage(stage: NeuralCoreStage | string | null | undefined): boolean {
  return stage === "AI_GEMINI" || stage === "AI_PRIMARY";
}

export function isSecondaryAiStage(stage: NeuralCoreStage | string | null | undefined): boolean {
  return stage === "AI_APPLE" || stage === "AI_SECONDARY";
}

export function stageMatches(
  eventStage: NeuralCoreStage | string | null | undefined,
  targetStage: NeuralCoreStage | string | null | undefined
): boolean {
  if (!eventStage || !targetStage) return false;
  if (eventStage === targetStage) return true;
  if (isPrimaryAiStage(eventStage) && isPrimaryAiStage(targetStage)) return true;
  if (isSecondaryAiStage(eventStage) && isSecondaryAiStage(targetStage)) return true;
  return false;
}

export function getStageEvent(
  summary: NeuralCoreDecisionSummary | null | undefined,
  stage: NeuralCoreStage
): NeuralCoreEvent | undefined {
  if (!summary) return undefined;
  const direct = summary.stages[stage];
  const alias: NeuralCoreStage | null =
    stage === "AI_GEMINI"
      ? "AI_PRIMARY"
      : stage === "AI_PRIMARY"
        ? "AI_GEMINI"
        : stage === "AI_APPLE"
          ? "AI_SECONDARY"
          : stage === "AI_SECONDARY"
            ? "AI_APPLE"
            : null;
  const alt = alias ? summary.stages[alias] : undefined;
  if (direct && alt) {
    return isNewerStageEvent(direct, alt) ? alt : direct;
  }
  return direct || alt;
}

export function deriveEdgeActive(
  summary: NeuralCoreDecisionSummary | null | undefined,
  fromStage: NeuralCoreStage,
  toStage: NeuralCoreStage
): "idle" | "pulse" | "active" | "blocked" | "inactive" {
  if (!summary) return "idle";
  const from = getStageEvent(summary, fromStage);
  const to = getStageEvent(summary, toStage);
  if (!from && !to) return "idle";
  if (from?.status === "not_executed" || from?.status === "unavailable") return "inactive";
  if (to?.status === "not_executed" || to?.status === "unavailable") return "inactive";
  if (to?.status === "failed" || to?.status === "blocked" || to?.status === "rejected") return "blocked";
  if (from?.status === "failed" || from?.status === "blocked" || from?.status === "rejected") return "blocked";
  if (to?.status === "processing") return "pulse";
  if (from?.status === "completed" && !to) {
    if (fromStage === "FEATURE_ENGINE" && isSecondaryAiStage(toStage) && getStageEvent(summary, "AI_GEMINI")) return "idle";
    if (fromStage === "FEATURE_ENGINE" && isPrimaryAiStage(toStage) && getStageEvent(summary, "AI_APPLE")) return "idle";
    if (fromStage === "FEATURE_ENGINE" && (isPrimaryAiStage(toStage) || isSecondaryAiStage(toStage))) return "idle";
    return "pulse";
  }
  if (to?.status === "completed" || to?.status === "authorized" || to?.status === "caution" || to?.status === "paper_only") {
    return "active";
  }
  return "idle";
}

export function formatStageShortLabel(
  stage: NeuralCoreStage,
  providers?: NeuralCoreProviderAvailability | null
): string {
  switch (stage) {
    case "MARKET_DATA": return "Market Data";
    case "FEATURE_ENGINE": return "Feature Engine";
    case "AI_PRIMARY":
    case "AI_GEMINI":
      return providers?.primary?.providerName || providers?.gemini?.label || "Primary AI";
    case "AI_SECONDARY":
    case "AI_APPLE":
      if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) {
        return "Secondary (Off)";
      }
      return providers?.secondary?.label || providers?.apple?.label || "Secondary AI";
    case "AI_CONSENSUS": return "Consensus";
    case "FORECAST_VALIDATION": return "Forecast Val";
    case "CALIBRATION": return "Calibration";
    case "FORECAST_INTEGRITY": return "Integrity";
    case "QUANT_ANALYSIS": return "Quant EV";
    case "STRATEGY_SELECTION": return "Strategy";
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
