import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDb, initDb, readNeuralCoreHistoryDb, readNeuralCoreHydrationDb, readNeuralCoreMaxSeqDb, recordNeuralCoreEventDb } from "../server/db.ts";
import { NeuralCoreHub, type NeuralCoreEvent } from "../server/neuralCore.ts";
import {
  INITIAL_NEURAL_CORE_STATE,
  applyNeuralCoreHistory,
  buildExplanationView,
  mergeNeuralEvents,
  summarizeNeuralEvents,
} from "../src/lib/neuralCore.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-ncpro-"));
}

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

test("neural core pro: hub persists live events, hydrates without re-persisting and keeps seq monotonic", () => {
  const persisted: NeuralCoreEvent[] = [];
  const hub = new NeuralCoreHub({ persist: (ev) => persisted.push(ev) });
  const ts = 1_760_100_000_000;

  const first = hub.record({
    decisionId: "d1",
    timestamp: ts,
    symbol: "BTCUSDT",
    stage: "MARKET_DATA",
    eventType: "completed",
    status: "completed",
    durationMs: 3,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "ready",
  })!;
  const second = hub.record({
    decisionId: "d1",
    timestamp: ts + 100,
    symbol: "BTCUSDT",
    stage: "AI_GEMINI",
    eventType: "completed",
    status: "completed",
    durationMs: 420,
    provider: "gemini",
    direction: "LONG",
    confidence: 0.64,
    expectedValue: null,
    integrityState: null,
    message: "gemini done",
  })!;
  assert.equal(persisted.length, 2);
  assert.equal(first.seq, 1);
  assert.equal(second.seq, 2);

  // Hydrate from durable rows: original ids/seq stay, nothing is re-persisted, duplicates ignored.
  const persistedCountBefore = persisted.length;
  const restoredFrom = [
    { ...first },
    { ...second },
    makeEv({
      eventId: "persisted-3",
      seq: 9,
      decisionId: "d0",
      symbol: "ETHUSDT",
      timestamp: ts - 5000,
      stage: "FINAL_DECISION",
      eventType: "completed",
      status: "authorized",
      direction: "BUY",
      message: "older decision",
    }),
  ];
  assert.ok(hub.hydrate(restoredFrom) >= 1);
  assert.equal(persisted.length, persistedCountBefore);

  // A fresh hub (simulating a process restart) restores every persisted event.
  const freshHub = new NeuralCoreHub({ persist: (ev) => persisted.push(ev) });
  assert.equal(freshHub.hydrate(restoredFrom), 3);
  assert.equal(persisted.length, persistedCountBefore);
  const freshSnap = freshHub.getSnapshot({
    symbol: "BTCUSDT",
    engineActive: true,
    inflightSymbols: [],
    providers: { gemini: { configured: true, available: true, active: true, label: "Gemini", reason: null }, apple: { configured: false, available: false, active: false, label: "Apple", reason: null }, consensusEnabled: false, consensusNote: "" },
  });
  assert.equal(freshSnap.lastSeq, 9);
  assert.equal(freshSnap.activeBySymbol["BTCUSDT"].stages.MARKET_DATA?.eventId, first.eventId);

  // seqFloor protects against id collisions when older incomplete rows exist beyond the hydrated slice.
  const flooredHub = new NeuralCoreHub({ persist: (ev) => persisted.push(ev) });
  assert.equal(flooredHub.hydrate(restoredFrom.slice(0, 2), 25), 2);
  const flooredNext = flooredHub.record({
    decisionId: "d1",
    timestamp: ts + 300,
    symbol: "BTCUSDT",
    stage: "EXECUTION",
    eventType: "completed",
    status: "completed",
    durationMs: 5,
    provider: null,
    direction: null,
    confidence: null,
    expectedValue: null,
    integrityState: null,
    message: "execution handled",
  })!;
  assert.equal(flooredNext.seq, 26);

  const snap = hub.getSnapshot({
    symbol: "BTCUSDT",
    engineActive: true,
    inflightSymbols: [],
    providers: { gemini: { configured: true, available: true, active: true, label: "Gemini", reason: null }, apple: { configured: false, available: false, active: false, label: "Apple", reason: null }, consensusEnabled: false, consensusNote: "" },
  });
  assert.equal(snap.lastSeq, 9);
  assert.equal(snap.events.find((e) => e.eventId === second.eventId)?.seq, 2);

  // Next live event continues after the highest hydrated sequence.
  const third = hub.record({
    decisionId: "d1",
    timestamp: ts + 200,
    symbol: "BTCUSDT",
    stage: "FINAL_DECISION",
    eventType: "completed",
    status: "authorized",
    durationMs: 12,
    provider: null,
    direction: "LONG",
    confidence: 0.66,
    expectedValue: 0.3,
    integrityState: "VALID",
    message: "done",
  })!;
  assert.equal(third.seq, 10);
  // Only the two live records (third + flooredNext) persisted after hydration; hydrated rows never re-persist.
  assert.equal(persisted.length, persistedCountBefore + 2);
});

test("neural core pro: SQLite event history paginates, filters, and hydrates only completed decisions", () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  try {
    assert.ok(initDb());
    const base = 1_760_200_000_000;
    const write = (
      decisionId: string,
      i: number,
      stage: NeuralCoreEvent["stage"],
      extra: Partial<NeuralCoreEvent> = {}
    ) => {
      recordNeuralCoreEventDb({
        eventId: `${decisionId}-${stage}-${i}`,
        seq: i,
        decisionId,
        timestamp: base + i * 1000,
        symbol: extra.symbol || "BTCUSDT",
        stage,
        eventType: extra.eventType || "completed",
        status: extra.status || "completed",
        durationMs: extra.durationMs ?? 10,
        provider: extra.provider ?? null,
        direction: extra.direction ?? null,
        confidence: extra.confidence ?? null,
        expectedValue: extra.expectedValue ?? null,
        integrityState: extra.integrityState ?? null,
        message: extra.message || `${stage} event`,
        metadata: extra.metadata,
      });
    };

    // Completed decision d1 (has FINAL_DECISION)
    write("d1", 1, "MARKET_DATA", { metadata: { note: "md" } });
    write("d1", 2, "AI_GEMINI", { provider: "gemini", confidence: 0.7 });
    write("d1", 3, "FINAL_DECISION", { status: "authorized", direction: "LONG", expectedValue: 0.25 });
    // Incomplete crash leftover d2 (no FINAL_DECISION)
    write("d2", 4, "MARKET_DATA", { symbol: "ETHUSDT" });
    // Another completed decision d3
    write("d3", 5, "FORECAST_INTEGRITY", { status: "blocked", integrityState: "INVALID" });
    write("d3", 6, "FINAL_DECISION", { status: "rejected", direction: "FLAT" });

    // Pagination: limit 2, newest first internally, ascending within page
    const page1 = readNeuralCoreHistoryDb({ symbol: "BTCUSDT", limit: 2 });
    assert.equal(page1.available, true);
    assert.equal(page1.total, 5);
    assert.equal(page1.events.length, 2);
    assert.ok(page1.hasMore);
    assert.ok(page1.nextCursor);
    assert.ok(page1.events[0].timestamp < page1.events[1].timestamp);
    assert.equal(page1.events[0].eventId, "d3-FORECAST_INTEGRITY-5");
    assert.equal(page1.events[1].eventId, "d3-FINAL_DECISION-6");

    const page2 = readNeuralCoreHistoryDb({
      symbol: "BTCUSDT",
      limit: 2,
      beforeTs: page1.nextCursor!.beforeTs,
      beforeSeq: page1.nextCursor!.beforeSeq,
    });
    assert.equal(page2.events.length, 2);
    assert.equal(page2.hasMore, true);
    assert.ok(page2.nextCursor);

    const page3 = readNeuralCoreHistoryDb({
      symbol: "BTCUSDT",
      limit: 2,
      beforeTs: page2.nextCursor!.beforeTs,
      beforeSeq: page2.nextCursor!.beforeSeq,
    });
    assert.equal(page3.events.length, 1);
    assert.equal(page3.hasMore, false);
    const combined = [...page3.events, ...page2.events, ...page1.events];
    assert.equal(new Set(combined.map((e) => e.eventId)).size, 5);
    assert.equal(combined[0].eventId, "d1-MARKET_DATA-1");
    assert.equal(combined[combined.length - 1].eventId, "d3-FINAL_DECISION-6");
    assert.equal(combined[0].metadata?.note, "md");

    // Filters
    const onlyGemini = readNeuralCoreHistoryDb({ symbol: "BTCUSDT", stage: "AI_GEMINI" });
    assert.equal(onlyGemini.events.length, 1);
    assert.equal(onlyGemini.events[0].provider, "gemini");
    const onlyBlocked = readNeuralCoreHistoryDb({ symbol: "BTCUSDT", status: "blocked" });
    assert.equal(onlyBlocked.events.length, 1);
    assert.equal(onlyBlocked.events[0].decisionId, "d3");
    const onlyDecision = readNeuralCoreHistoryDb({ symbol: "BTCUSDT", decisionId: "d1" });
    assert.equal(onlyDecision.events.length, 3);
    const eth = readNeuralCoreHistoryDb({ symbol: "ETHUSDT" });
    assert.equal(eth.events.length, 1);

    // Hydration only includes decisions with a FINAL_DECISION event (d2 excluded).
    assert.equal(readNeuralCoreMaxSeqDb(), 6);
    const hydrated = readNeuralCoreHydrationDb(100);
    assert.equal(hydrated.length, 5);
    assert.ok(hydrated.every((e) => e.decisionId !== "d2"));
    assert.ok(hydrated[0].timestamp <= hydrated[hydrated.length - 1].timestamp);
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

test("neural core pro: client history merging dedupes live+persisted and summarizes decision cycles", () => {
  const ts = 1_760_300_000_000;
  const ev1 = makeEv({ eventId: "h1", seq: 1, decisionId: "dx", symbol: "BTCUSDT", stage: "MARKET_DATA", eventType: "completed", status: "completed", timestamp: ts, durationMs: 4 });
  const ev2 = makeEv({ eventId: "h2", seq: 2, decisionId: "dx", symbol: "BTCUSDT", stage: "QUANT_ANALYSIS", eventType: "completed", status: "completed", timestamp: ts + 100, durationMs: 6, expectedValue: 0.31 });
  const ev3 = makeEv({ eventId: "h3", seq: 3, decisionId: "dx", symbol: "BTCUSDT", stage: "FINAL_DECISION", eventType: "completed", status: "authorized", timestamp: ts + 200, direction: "BUY", confidence: 0.62, metadata: { persistedDecisionId: 77 } });

  let state = applyNeuralCoreHistory(INITIAL_NEURAL_CORE_STATE, "BTCUSDT", [ev3, ev1], true, { beforeTs: ts, beforeSeq: 1 }, 10);
  assert.deepEqual(state.historyBySymbol.BTCUSDT.map((e) => e.eventId), ["h1", "h3"]);
  assert.equal(state.historyHasMoreBySymbol.BTCUSDT, true);
  assert.deepEqual(state.historyCursorBySymbol.BTCUSDT, { beforeTs: ts, beforeSeq: 1 });
  assert.equal(state.historyTotalBySymbol.BTCUSDT, 10);

  // Older page adds ev2 and overlaps h1; must dedupe and keep chronological order.
  state = applyNeuralCoreHistory(state, "BTCUSDT", [ev2, ev1], false, null, 10);
  assert.deepEqual(state.historyBySymbol.BTCUSDT.map((e) => e.eventId), ["h1", "h2", "h3"]);
  assert.equal(state.historyHasMoreBySymbol.BTCUSDT, false);
  assert.equal(state.historyCursorBySymbol.BTCUSDT, null);

  const merged = mergeNeuralEvents([ev2, ev3], state.historyBySymbol.BTCUSDT);
  assert.deepEqual(merged.map((e) => e.eventId), ["h1", "h2", "h3"]);

  const cycles = summarizeNeuralEvents(state.historyBySymbol.BTCUSDT);
  assert.equal(cycles.length, 1);
  assert.equal(cycles[0].decisionId, "dx");
  assert.equal(cycles[0].finalAction, "BUY");
  assert.equal(cycles[0].finalStatus, "authorized");
  assert.equal(cycles[0].persistedDecisionId, 77);
  assert.equal(cycles[0].netEvR, 0.31);
  assert.equal(cycles[0].confidence, 0.62);
  assert.equal(cycles[0].durationMs, 200);
  assert.equal(cycles[0].stages.QUANT_ANALYSIS?.eventId, "h2");
});

test("neural core pro: explanation view is derived strictly from persisted fields and event metadata", () => {
  const persisted = {
    id: 123,
    symbol: "BTCUSDT",
    ts: 1_760_400_000,
    action: "short",
    latency_ms: 940,
    model_provider: "gemini",
    model_meta_json: { actual_provider: "gemini", actual_model: "gemini-2.5-flash", requested_provider: "gemini", attempts: 1, latency_ms: 880, fallback_occurred: false },
    decision_json: {
      integrity_state: "VALID",
      integrity_reasons: [],
      integrity_warnings: ["wide_spread"],
      coherence: 0.72,
      coherence_flags: [],
      ev_long_r: 0.05,
      ev_short_r: 0.38,
      ev_long_raw_r: 0.21,
      ev_short_raw_r: 0.54,
      required_edge_r: 0.15,
      p_up: 0.36,
      p_up_raw: 0.33,
      p_big_move: 0.61,
      p_big_move_base: 0.48,
      expected_move_in_d: 0.82,
      setup_quality: 2.4,
      regime: "trend_down",
      regime_detail: "ema_stack_bear",
      flow_score: -0.42,
      strategy_id: "strat-main",
      strategy_name: "Calibrain Perp Vol",
      side_source: "model",
      model_side: "short",
      strict_action: "short",
      exploration: false,
      exploration_mode_class: "normal",
      mirror_agree: true,
      symmetrized: false,
      reason: "EV short 0.38R clears 0.15R hurdle · integrity VALID",
      events: ["forecast ok", "risk authorized"],
      missing_dimensions: [],
      weights: { orderbook_imbalance: -0.34, trend_coherence: 0.22 },
      meta: { costs: { target_bp: 16, stop_bp: 14, time_bp: 11 } },
    },
    state_json: { order_book: { spread_bp: 1.4 } },
    price: 61234.5,
    sl_bp: 22,
    tp_bp: 48,
    horizon_min: 30,
  };

  const events: NeuralCoreEvent[] = [
    makeEv({ decisionId: "d9", symbol: "BTCUSDT", stage: "FORECAST_INTEGRITY", eventType: "completed", status: "completed", integrityState: "VALID", metadata: { coherence: 0.71, flags: [], reasons: [], warnings: ["wide_spread"], missing_dimensions: [] } }),
    makeEv({ decisionId: "d9", symbol: "BTCUSDT", stage: "RISK_AUTHORIZATION", eventType: "completed", status: "authorized", metadata: { safety_reasons: [], alpha_reasons: [], required_edge_r: 0.15, exploration_mode_class: "normal" } }),
  ];

  const view = buildExplanationView(persisted, events);
  assert.equal(view.decisionId, 123);
  assert.equal(view.action, "short");
  assert.equal(view.model, "gemini-2.5-flash");
  assert.equal(view.requestedProvider, "gemini");
  assert.equal(view.attempts, 1);
  assert.equal(view.providerLatencyMs, 880);
  assert.equal(view.bestEvR, 0.38);
  assert.equal(view.requiredEdgeR, 0.15);
  assert.equal(view.pBigMove, 0.61);
  assert.equal(view.pBigMoveBase, 0.48);
  assert.equal(view.expectedMoveInD, 0.82);
  assert.equal(view.strategyName, "Calibrain Perp Vol");
  assert.equal(view.sideSource, "model");
  assert.equal(view.modelSide, "short");
  assert.equal(view.strictAction, "short");
  assert.equal(view.exploration, false);
  assert.equal(view.mirrorAgree, true);
  assert.equal(view.symmetrized, false);
  assert.equal(view.regimeDetail, "ema_stack_bear");
  assert.equal(view.slBp, 22);
  assert.equal(view.tpBp, 48);
  assert.equal(view.horizonMin, 30);
  assert.equal(view.price, 61234.5);
  assert.deepEqual(view.reasonParts, ["EV short 0.38R clears 0.15R hurdle", "integrity VALID"]);
  assert.equal(view.integrityWarnings[0], "wide_spread");
  assert.equal(view.weights?.orderbook_imbalance, -0.34);
  assert.equal(view.gateItems.length, 1);
  assert.equal(view.gateItems[0].kind, "pass");
  assert.equal(view.gateItems[0].passed, true);

  // Blocked decision carries safety/alpha reasons from event metadata into gate items.
  const blocked = buildExplanationView(
    {
      id: 124,
      symbol: "BTCUSDT",
      ts: 1_760_400_100,
      action: "flat",
      model_provider: "gemini",
      model_meta_json: { actual_provider: "gemini", fallback_occurred: true, fallback_reason: "rate limit" },
      decision_json: { reason: "blocked by risk gate", integrity_state: "RESTRICTED", integrity_reasons: ["mutual_target_first"] },
    },
    [
      makeEv({ decisionId: "d10", symbol: "BTCUSDT", stage: "FORECAST_INTEGRITY", eventType: "blocked", status: "blocked", integrityState: "RESTRICTED", metadata: { reasons: ["mutual_target_first"] } }),
      makeEv({ decisionId: "d10", symbol: "BTCUSDT", stage: "RISK_AUTHORIZATION", eventType: "blocked", status: "blocked", metadata: { safety_reasons: ["daily_loss_limit"], alpha_reasons: ["edge_below_required"] } }),
    ]
  );
  assert.equal(blocked.fallbackOccurred, true);
  assert.equal(blocked.fallbackReason, "rate limit");
  assert.deepEqual(blocked.safetyReasons, ["daily_loss_limit"]);
  assert.deepEqual(blocked.alphaReasons, ["edge_below_required"]);
  assert.deepEqual(blocked.integrityReasons, ["mutual_target_first"]);
  assert.ok(blocked.gateItems.some((g) => g.kind === "safety" && g.text === "daily_loss_limit"));
  assert.ok(blocked.gateItems.some((g) => g.kind === "alpha" && g.text === "edge_below_required"));
  assert.ok(blocked.gateItems.some((g) => g.kind === "integrity"));
  assert.equal(blocked.pBigMove, null);
  assert.equal(blocked.strategyName, null);
  assert.equal(blocked.slBp, null);
});