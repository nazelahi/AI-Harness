import test from "node:test";
import assert from "node:assert/strict";
import { NeuralCoreHub } from "../server/neuralCore.ts";
import {
  INITIAL_NEURAL_CORE_STATE,
  applyNeuralCoreEvent,
  applyNeuralCoreSnapshot,
  buildInspectorFromDecision,
  deriveEdgeActive,
  getStageEvent,
  stageMatches,
  type NeuralCoreEvent,
  type NeuralCoreProviderAvailability,
} from "../src/lib/neuralCore.ts";

const PROVIDERS_GEMINI_ONLY: NeuralCoreProviderAvailability = {
  gemini: { configured: true, available: true, active: true, label: "Gemini", reason: null },
  apple: { configured: false, available: false, active: false, label: "Apple Intelligence", reason: "macOS only" },
  consensusEnabled: false,
  consensusNote: "Single-provider mode",
};

function makeEv(overrides: Partial<NeuralCoreEvent> & Pick<NeuralCoreEvent, "decisionId" | "symbol" | "stage" | "eventType" | "status">): NeuralCoreEvent {
  return {
    eventId: `ev-${Math.random().toString(36).slice(2)}`,
    seq: 1,
    timestamp: Date.now(),
    durationMs: null,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: `${overrides.stage} ${overrides.eventType}`,
    ...overrides,
  };
}

test("neural core: stage activation, provider isolation, and honest consensus skipping", () => {
  const hub = new NeuralCoreHub();
  const baseTs = 1_760_000_000_000;

  const md = hub.record({
    decisionId: "d1",
    timestamp: baseTs,
    symbol: "BTCUSDT",
    stage: "MARKET_DATA",
    eventType: "completed",
    status: "completed",
    durationMs: 2,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "BTCUSDT ready",
  })!;
  const fe = hub.record({
    decisionId: "d1",
    timestamp: baseTs + 100,
    symbol: "BTCUSDT",
    stage: "FEATURE_ENGINE",
    eventType: "completed",
    status: "completed",
    durationMs: 8,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "features computed",
  })!;
  const gm = hub.record({
    decisionId: "d1",
    timestamp: baseTs + 200,
    symbol: "BTCUSDT",
    stage: "AI_GEMINI",
    eventType: "started",
    status: "processing",
    durationMs: null,
    provider: "gemini",
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "gemini started",
  })!;

  let state = INITIAL_NEURAL_CORE_STATE;
  state = applyNeuralCoreEvent(state, md);
  state = applyNeuralCoreEvent(state, fe);
  state = applyNeuralCoreEvent(state, gm);

  const cur = state.bySymbol["BTCUSDT"];
  assert.equal(cur.stages.MARKET_DATA?.status, "completed");
  assert.equal(cur.stages.FEATURE_ENGINE?.status, "completed");
  assert.equal(cur.stages.AI_GEMINI?.status, "processing");
  assert.equal(cur.stages.AI_APPLE, undefined); // Apple must NOT activate when Gemini runs
  assert.equal(cur.stages.AI_CONSENSUS, undefined); // Consensus must NOT fabricate activity
  assert.equal(deriveEdgeActive(cur, "FEATURE_ENGINE", "AI_GEMINI"), "pulse");
  assert.equal(deriveEdgeActive(cur, "FEATURE_ENGINE", "AI_APPLE"), "idle");

  // Consensus skipped honestly
  const cs = hub.record({
    decisionId: "d1",
    timestamp: baseTs + 900,
    symbol: "BTCUSDT",
    stage: "AI_CONSENSUS",
    eventType: "skipped",
    status: "not_executed",
    durationMs: 0,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "Single-provider only",
  })!;
  state = applyNeuralCoreEvent(state, cs);
  assert.equal(state.bySymbol["BTCUSDT"].stages.AI_CONSENSUS?.status, "not_executed");
  assert.equal(deriveEdgeActive(state.bySymbol["BTCUSDT"], "AI_GEMINI", "AI_CONSENSUS"), "inactive");
});

test("neural core: Apple-only activation, provider failure, integrity block, and risk rejection", () => {
  let state = INITIAL_NEURAL_CORE_STATE;
  const ts = 1_760_000_010_000;

  // Apple processing only
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "a1", seq: 1, decisionId: "da", symbol: "ETHUSDT", stage: "AI_APPLE", eventType: "started", status: "processing", timestamp: ts, provider: "apple",
  }));
  assert.equal(state.bySymbol["ETHUSDT"].stages.AI_APPLE?.status, "processing");
  assert.equal(state.bySymbol["ETHUSDT"].stages.AI_GEMINI, undefined);

  // Provider failure
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "a2", seq: 2, decisionId: "da", symbol: "ETHUSDT", stage: "AI_APPLE", eventType: "failed", status: "failed", timestamp: ts + 500, provider: "apple", message: "timeout",
  }));
  assert.equal(state.bySymbol["ETHUSDT"].stages.AI_APPLE?.status, "failed");
  assert.equal(state.bySymbol["ETHUSDT"].finalStatus, "failed");

  // Integrity rejection blocks final decision edge
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "r1", seq: 3, decisionId: "db", symbol: "SOLUSDT", stage: "FORECAST_INTEGRITY", eventType: "blocked", status: "blocked", integrityState: "INVALID", timestamp: ts + 1000,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "r2", seq: 4, decisionId: "db", symbol: "SOLUSDT", stage: "RISK_AUTHORIZATION", eventType: "blocked", status: "blocked", direction: "FLAT", timestamp: ts + 1100,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "r3", seq: 5, decisionId: "db", symbol: "SOLUSDT", stage: "FINAL_DECISION", eventType: "blocked", status: "rejected", direction: "FLAT", timestamp: ts + 1200,
  }));
  const sol = state.bySymbol["SOLUSDT"];
  assert.equal(sol.finalStatus, "rejected");
  assert.equal(sol.finalAction, "FLAT");
  assert.equal(deriveEdgeActive(sol, "FORECAST_INTEGRITY", "QUANT_ANALYSIS"), "blocked");
  assert.equal(deriveEdgeActive(sol, "RISK_AUTHORIZATION", "FINAL_DECISION"), "blocked");

  // Authorized decision
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "ok1", seq: 6, decisionId: "dc", symbol: "BNBUSDT", stage: "RISK_AUTHORIZATION", eventType: "completed", status: "completed", direction: "BUY", timestamp: ts + 2000,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "ok2", seq: 7, decisionId: "dc", symbol: "BNBUSDT", stage: "FINAL_DECISION", eventType: "completed", status: "authorized", direction: "BUY", expectedValue: 0.24, confidence: 0.68, timestamp: ts + 2100,
    metadata: { persistedDecisionId: 42 },
  }));
  const bnb = state.bySymbol["BNBUSDT"];
  assert.equal(bnb.finalStatus, "authorized");
  assert.equal(bnb.finalAction, "BUY");
  assert.equal(bnb.persistedDecisionId, 42);
  assert.equal(deriveEdgeActive(bnb, "RISK_AUTHORIZATION", "FINAL_DECISION"), "active");
});

test("neural core: deduplication, out-of-order guard, multi-symbol isolation, and reconnect snapshot recovery", () => {
  const hub = new NeuralCoreHub();
  const ts = 1_760_000_020_000;

  const dup = hub.record({
    eventId: "fixed-id-1",
    decisionId: "dm1",
    timestamp: ts + 500,
    symbol: "BTCUSDT",
    stage: "AI_GEMINI",
    eventType: "completed",
    status: "completed",
    durationMs: 420,
    provider: "gemini",
    direction: "LONG",
    confidence: 0.62,
    expectedValue: null,
    integrityState: null,
    message: "completed",
  });
  assert.ok(dup);
  assert.equal(hub.record({
    eventId: "fixed-id-1",
    decisionId: "dm1",
    timestamp: ts + 500,
    symbol: "BTCUSDT",
    stage: "AI_GEMINI",
    eventType: "completed",
    status: "completed",
    durationMs: 420,
    provider: "gemini",
    direction: "LONG",
    confidence: 0.62,
    expectedValue: null,
    integrityState: null,
    message: "completed",
  }), null);

  // Older out-of-order event must NOT overwrite completed stage
  const older = hub.record({
    decisionId: "dm1",
    timestamp: ts + 100,
    symbol: "BTCUSDT",
    stage: "AI_GEMINI",
    eventType: "started",
    status: "processing",
    durationMs: null,
    provider: "gemini",
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "started late arrival",
  })!;

  // Different symbol must remain isolated
  hub.record({
    decisionId: "de1",
    timestamp: ts + 600,
    symbol: "ETHUSDT",
    stage: "MARKET_DATA",
    eventType: "completed",
    status: "completed",
    durationMs: 1,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "ETH ready",
  });

  const snapBtc = hub.getSnapshot({
    symbol: "BTCUSDT",
    engineActive: true,
    inflightSymbols: [],
    providers: PROVIDERS_GEMINI_ONLY,
  });
  assert.equal(snapBtc.activeBySymbol["BTCUSDT"].stages.AI_GEMINI?.status, "completed");
  assert.ok(snapBtc.events.every((e) => e.symbol === "BTCUSDT"));

  // Reconnect recovery restores exact state & deduplicates duplicate replays
  let recovered = applyNeuralCoreSnapshot(INITIAL_NEURAL_CORE_STATE, snapBtc);
  assert.equal(recovered.bySymbol["BTCUSDT"].stages.AI_GEMINI?.status, "completed");
  const prevLen = recovered.eventsBySymbol["BTCUSDT"].length;
  recovered = applyNeuralCoreEvent(recovered, dup!); // duplicate replay
  assert.equal(recovered.eventsBySymbol["BTCUSDT"].length, prevLen);
  recovered = applyNeuralCoreEvent(recovered, older); // out-of-order older event
  assert.equal(recovered.bySymbol["BTCUSDT"].stages.AI_GEMINI?.status, "completed");
});

test("neural core: Signal Detail Inspector maps persisted record faithfully without fabricating fields", () => {
  const view = buildInspectorFromDecision({
    id: 99,
    symbol: "BTCUSDT",
    ts: 1_760_000_050,
    action: "flat",
    latency_ms: 812,
    model_provider: "gemini",
    model_meta_json: { actual_provider: "gemini", actual_model: "gemini-2.5-flash", fallback_occurred: false },
    decision_json: {
      integrity_state: "RESTRICTED",
      integrity_reasons: ["mutual_target_first"],
      coherence: 0.58,
      coherence_flags: ["mutual_target_first"],
      ev_long_r: 0.12,
      ev_short_r: 0.08,
      required_edge_r: 0.15,
      regime: "range_low_vol",
      flow_score: -0.1,
      p_up: 0.51,
      p_up_raw: 0.54,
      setup_quality: 2.1,
      reason: "forecast RESTRICTED (mutual_target_first)",
      meta: { costs: { target_bp: 14, stop_bp: 15, time_bp: 12 } },
    },
    state_json: { order_book: { spread_bp: 1.2 } },
  });
  assert.equal(view.decisionId, 99);
  assert.equal(view.consensusPerformed, false);
  assert.equal(view.integrityState, "RESTRICTED");
  assert.deepEqual(view.integrityReasons, ["mutual_target_first"]);
  assert.equal(view.targetCostBp, 14);
  assert.equal(view.spreadBp, 1.2);
  assert.equal(view.action, "flat");
});

test("neural core: dynamic AI_PRIMARY and AI_SECONDARY stages map cleanly to graph nodes and edges", () => {
  const ts = 1_760_000_090_000;
  let state = INITIAL_NEURAL_CORE_STATE;
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "d1-fe", seq: 1, decisionId: "dyn1", symbol: "BTCUSDT", stage: "FEATURE_ENGINE", eventType: "completed", status: "completed", timestamp: ts,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "d1-p", seq: 2, decisionId: "dyn1", symbol: "BTCUSDT", stage: "AI_PRIMARY", eventType: "completed", status: "completed", timestamp: ts + 100, provider: "openai_compatible", direction: "LONG", confidence: 0.72, durationMs: 320,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "d1-s", seq: 3, decisionId: "dyn1", symbol: "BTCUSDT", stage: "AI_SECONDARY", eventType: "completed", status: "completed", timestamp: ts + 120, provider: "gemini", direction: "LONG", confidence: 0.68, durationMs: 410,
  }));
  state = applyNeuralCoreEvent(state, makeEv({
    eventId: "d1-c", seq: 4, decisionId: "dyn1", symbol: "BTCUSDT", stage: "AI_CONSENSUS", eventType: "started", status: "processing", timestamp: ts + 130,
  }));

  const cur = state.bySymbol["BTCUSDT"];
  assert.equal(getStageEvent(cur, "AI_GEMINI")?.provider, "openai_compatible");
  assert.equal(getStageEvent(cur, "AI_APPLE")?.provider, "gemini");
  assert.equal(stageMatches("AI_PRIMARY", "AI_GEMINI"), true);
  assert.equal(stageMatches("AI_SECONDARY", "AI_APPLE"), true);
  assert.equal(stageMatches("AI_PRIMARY", "AI_APPLE"), false);
  assert.equal(deriveEdgeActive(cur, "FEATURE_ENGINE", "AI_GEMINI"), "active");
  assert.equal(deriveEdgeActive(cur, "FEATURE_ENGINE", "AI_APPLE"), "active");
  assert.equal(deriveEdgeActive(cur, "AI_GEMINI", "AI_CONSENSUS"), "pulse");
  assert.equal(deriveEdgeActive(cur, "AI_APPLE", "AI_CONSENSUS"), "pulse");
});

