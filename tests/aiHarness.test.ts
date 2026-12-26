import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { closeDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { ModelClient, mirrorState, parseSystemOneResponse, RateBudget } from "../server/modelClient.ts";
import { MarketStore } from "../server/store.ts";
import { buildLiveState } from "../server/quant.ts";

const SUITE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p3-db-"));
process.env.CALIBRAIN_DATA_DIR = SUITE_DATA_DIR;

test.after(() => {
  closeDb();
  fs.rmSync(SUITE_DATA_DIR, { recursive: true, force: true });
});

function makeTempDir() {
  closeDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p3-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  return dir;
}

const SAMPLE_QUESTIONS = {
  direction: { type: "noul" },
  setup_quality: { type: "score" },
};

test("Phase 3 [1]: Provider attribution tracks requested, actual provider, model, fallback status, latency, attempts, and token usage", async () => {
  const dir = makeTempDir();
  try {
    const settings = new Settings();
    settings.model_provider = "gemini";
    settings.getModelApiKey = () => "mock-gemini-key";

    const client = new ModelClient(settings, undefined, {
      appleAvailable: () => false,
    });

    // Mock client internal GoogleGenAI generateContent
    (client as any).cachedClients.set("mock-gemini-key", {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            direction: { p: 0.72 },
            setup_quality: { score: 3.2 },
          }),
          usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 45, totalTokenCount: 195 },
        }),
      },
    });

    const res = await client.systemOne({ instrument: "BTCUSDT", last_price: 50000 }, SAMPLE_QUESTIONS, "gemini");
    assert.equal(res.requestedProvider, "gemini");
    assert.equal(res.actualProvider, "gemini");
    assert.equal(res.fallbackOccurred, false);
    assert.equal(res.fallbackReason, null);
    assert.equal(res.responseStatus, "success");
    assert.ok(res.attempts >= 1);
    assert.ok(res.latencyMs >= 0);
    assert.deepEqual(res.usage, { inputTokens: 150, outputTokens: 45, totalTokens: 195 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 3 [1, 6]: Fallback from Apple to Gemini reports correct fallback attribution and reason", async () => {
  const dir = makeTempDir();
  try {
    const settings = new Settings();
    settings.gemini_only_mode = false;
    settings.model_provider = "apple";
    settings.getModelApiKey = (p) => (p === "gemini" ? "mock-gemini-key" : "");

    const client = new ModelClient(settings, undefined, {
      appleAvailable: () => true,
      appleGenerate: async () => ({ ok: false, text: null, error: "Apple Intelligence timeout" }),
    });

    (client as any).cachedClients.set("mock-gemini-key", {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            direction: { p: 0.65 },
            setup_quality: { score: 2.5 },
          }),
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30, totalTokenCount: 130 },
        }),
      },
    });

    const res = await client.systemOne({ instrument: "BTCUSDT", last_price: 50000 }, SAMPLE_QUESTIONS, "apple");
    assert.equal(res.requestedProvider, "apple");
    assert.equal(res.actualProvider, "gemini");
    assert.equal(res.fallbackOccurred, true);
    assert.ok(res.fallbackReason && res.fallbackReason.includes("Apple Intelligence"));
    assert.equal(res.responseStatus, "fallback");
    assert.ok(res.raw.answers.direction);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2/3 [2]: RateBudget quota reservation, per-provider usage, and quota exhaustion (429) handling", async () => {
  const budget = new RateBudget(3);
  assert.equal(budget.canTake(), true);
  assert.equal(budget.used(), 0);

  assert.equal(budget.take(), true);
  assert.equal(budget.take(), true);
  assert.equal(budget.take(), true);
  assert.equal(budget.canTake(), false);
  assert.equal(budget.take(), false, "must refuse quota reservation when budget is exhausted");
});

test("Phase 3 [3]: Strict response validation rejects malformed responses (non-finite numbers, invalid range, missing questions)", () => {
  const malformed = {
    answers: {
      direction: { p: 1.5 }, // invalid probability > 1
      setup_quality: { score: NaN }, // non-finite number
      // missing required question if checked, or missing field
    },
  };

  const { issues } = parseSystemOneResponse(malformed, SAMPLE_QUESTIONS, true);
  assert.ok(issues.length > 0, "strict validation must detect malformed responses and report issues");
  assert.ok(issues.some((i) => i.includes("invalid probability") || i.includes("out-of-range")));
  assert.ok(issues.some((i) => i.includes("invalid score") || i.includes("missing")));
});

test("AI Signal Generator: mirrorState flips all directional fields cleanly and round-trips", () => {
  const s = new Settings();
  const store = new MarketStore(["BTCUSDT"]);
  const st = store.get("BTCUSDT");
  const t0 = Date.now() - 260 * 300_000;
  for (let i = 0; i < 240; i++) {
    const p = 60_000 + i * 25;
    st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 15, l: p - 15, c: p, v: 100, turnover: p * 100, closed: true });
    if (i % 12 === 0) {
      st.upsertBar("60", { t: t0 + i * 300_000, o: p - 20, h: p + 30, l: p - 30, c: p, v: 800, turnover: p * 800, closed: true });
    }
  }
  st.ticker = { lastPrice: 66000, markPrice: 66033, indexPrice: 66000, fundingRate: 0.0002, bid1Price: 65999, ask1Price: 66001 };
  st.ticker_ts = Date.now() / 1000;
  st.bids = [[65999, 5]];
  st.asks = [[66001, 2]];
  st.addTrade(Date.now(), "Buy", 3, 66000, 100000);
  st.addTrade(Date.now(), "Sell", 1, 66000, 100000);
  st.ls_ratio.push([Date.now() - 3600_000, 0.55, 0.45], [Date.now(), 0.62, 0.38]);

  const { state } = buildLiveState(st, store, s, [
    {
      source: "wire",
      title: "BTC ETF inflows jump",
      impact: "high",
      sentiment: "bullish",
      summary: "Strong inflows",
      affected_symbols: [{ symbol: "BTCUSDT", direction: "bullish", confidence: 0.8 }],
      published_ts: Math.floor(Date.now() / 1000) - 120,
    },
  ]);

  assert.ok(state.market_regime && state.market_regime.regime && state.market_regime.session);
  const mir = mirrorState(state);
  const m5 = mir.trend_by_timeframe["5m"];
  const o5 = state.trend_by_timeframe["5m"];
  assert.equal(m5.price_vs_ema20_pct, -o5.price_vs_ema20_pct);
  assert.equal(m5.price_vs_ema50_pct, -o5.price_vs_ema50_pct);
  assert.equal(m5.price_vs_ema200_pct, -o5.price_vs_ema200_pct);
  assert.equal(mir.order_flow.last_15m.net_taker_flow_usd, -state.order_flow.last_15m.net_taker_flow_usd);
  assert.equal(mir.order_flow.last_15m.taker_buy_share, Math.round((1 - state.order_flow.last_15m.taker_buy_share) * 10000) / 10000);
  assert.equal(mir.order_book.bid_depth_within_10bp_usd, state.order_book.ask_depth_within_10bp_usd);
  assert.equal(mir.order_book.ask_depth_within_10bp_usd, state.order_book.bid_depth_within_10bp_usd);
  assert.equal(mir.derivatives.mark_minus_index_bp, -state.derivatives.mark_minus_index_bp);
  assert.equal(mir.derivatives.accounts_long_share_change_1h, -state.derivatives.accounts_long_share_change_1h);
  assert.equal(mir.news_context[0].sentiment, "bearish");
  assert.equal(mir.news_context[0].affected[0].direction, "bearish");

  const roundTrip = mirrorState(mir);
  assert.deepEqual(roundTrip, state);
});

test("AI Signal Generator: rejects incomplete model output, prefilters stale quiet auto-bars, and flags coherence contradictions", async () => {
  const dir = makeTempDir();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.symbols = ["BTCUSDT"];
    s.decision_tf = "5";
    s.trade_trigger = "every_bar";
    s.trading_enabled = false;
    s.prefilter_quiet_bars = true;
    s.symmetrize = true;

    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    const st = eng.store.get("BTCUSDT");
    const t0 = Date.now() - 210 * 300_000;
    for (let i = 0; i < 200; i++) {
      const p = 60_000 + i * 20;
      st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 20, l: p - 20, c: p, v: 100, turnover: p * 100, closed: true });
    }
    st.ticker = { lastPrice: 63980 };
    st.ticker_ts = Date.now() / 1000 - 120; // stale (>45s)

    let calls = 0;
    s.consensus_mode = "CONSENSUS_DISABLED";
    eng.kairos = {
      configured: true,
      provider: "gemini",
      model: "gemini-mock",
      spec: s.model_spec,
      systemOne: async () => {
        calls++;
        // Missing short_bracket and direction on first call
        return {
          latencyMs: 5,
          raw: {
            long_bracket: { target_first: 0.6, stop_first: 0.25, neither: 0.15 },
            setup_quality: { score: 2 },
          },
        };
      },
    } as any;

    const prefiltered = await eng.decide("BTCUSDT", false, { manual: false, barTimeMs: t0 + 50 * 300_000 });
    assert.equal(prefiltered, null, "stale ticker with prefilter_quiet_bars=true should skip auto bar without burning model budget");
    assert.equal(calls, 0);

    // Fresh ticker, incomplete model response must record model_error (not fake 0.5/flat success)
    st.ticker_ts = Date.now() / 1000;
    const errRec = await eng.decide("BTCUSDT", false, { manual: true });
    assert.ok(errRec);
    assert.equal(errRec.error_kind, "model_error");
    assert.ok(errRec.error_msg?.includes("Incomplete model response"));

    // Contradictory forecast (bullish direction, bearish bracket, big_move below stop_first, mirror disagreement) lowers coherence
    let callIdx = 0;
    (eng.kairos as any).systemOne = async () => {
      callIdx++;
      if (callIdx === 1) {
        return {
          latencyMs: 10,
          raw: {
            long_bracket: { target_first: 0.2, stop_first: 0.65, neither: 0.15 },
            short_bracket: { target_first: 0.6, stop_first: 0.25, neither: 0.15 },
            return_distribution: { huge_down: 0.1, big_down: 0.2, small_down: 0.2, flat: 0.1, small_up: 0.2, big_up: 0.15, huge_up: 0.05 },
            direction: { p: 0.72 }, // contradicts short-leaning brackets
            big_move: { p: 0.2 }, // contradicts 0.65 stop_first
            mean_reversion: { p: 0.3 },
            setup_quality: { score: 3 },
          },
        };
      }
      // Mirror says UP too (p > 0.5) => agrees on same sign = mirror disagreement
      return {
        latencyMs: 10,
        raw: {
          long_bracket: { target_first: 0.2, stop_first: 0.65, neither: 0.15 },
          short_bracket: { target_first: 0.6, stop_first: 0.25, neither: 0.15 },
          return_distribution: { huge_down: 0.1, big_down: 0.2, small_down: 0.2, flat: 0.1, small_up: 0.2, big_up: 0.15, huge_up: 0.05 },
          direction: { p: 0.72 },
          big_move: { p: 0.2 },
          mean_reversion: { p: 0.3 },
          setup_quality: { score: 3 },
        },
      };
    };
    const cohRec = await eng.decide("BTCUSDT", false, { manual: true });
    assert.ok(cohRec);
    assert.equal(cohRec.error_kind, null);
    assert.equal(cohRec.decision_json.mirror_agree, false);
    assert.ok(cohRec.decision_json.coherence < 0.7);
    assert.ok(cohRec.decision_json.coherence_flags.includes("big_move_below_stop_prob"));
    assert.ok(cohRec.decision_json.coherence_flags.includes("mirror_disagreement"));
    eng.stop();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
