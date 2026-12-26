import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { computeProviderReliability, evaluateConsensus, type ProviderForecastInput } from "../server/consensus.ts";
import { closeDb, readConsensusDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { computeCosts } from "../server/quant.ts";
import {
  callAppleBridgeForecast,
  callOpenAiCompatibleForecast,
  extractFirstJsonObject,
  validateProviderHttpUrl,
} from "../server/secondaryProvider.ts";

function rawForecast(lbTf: number, lbSf: number, sbTf: number, sbSf: number, pUp: number) {
  return {
    long_bracket: { target_first: lbTf, stop_first: lbSf, neither: Number(Math.max(0, 1 - lbTf - lbSf).toFixed(4)) },
    short_bracket: { target_first: sbTf, stop_first: sbSf, neither: Number(Math.max(0, 1 - sbTf - sbSf).toFixed(4)) },
    return_distribution: {
      huge_down: 0.04,
      big_down: 0.08,
      small_down: 0.14,
      flat: 0.18,
      small_up: 0.28,
      big_up: 0.18,
      huge_up: 0.1,
    },
    direction: { p: pUp },
    big_move: { p: 0.72 },
    mean_reversion: { p: 0.25 },
    setup_quality: { score: 3.0 },
  };
}

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctb-sec-prov-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  closeDb();
  process.env.CALIBRAIN_DATA_DIR = dir;
  return {
    dir,
    cleanup: () => {
      closeDb();
      if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
      else process.env.CALIBRAIN_DATA_DIR = prevDir;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function seedUptrendBars(eng: Engine, symbol = "BTCUSDT") {
  const st = eng.store.get(symbol);
  const t0 = Date.now() - 210 * 300_000;
  for (let i = 0; i < 200; i++) {
    const wave = Math.sin(i * 0.9) * (i < 160 ? 60 : 18);
    const p = 60_000 + i * 22 + wave;
    st.upsertBar("5", { t: t0 + i * 300_000, o: p - 10, h: p + 25, l: p - 25, c: p, v: 100, turnover: p * 100, closed: true });
  }
  const lastPrice = Number(st.bars["5"]?.at(-1)?.c || 64400);
  st.ticker = { lastPrice };
  st.ticker_ts = Date.now() / 1000;
  st.bids = [[lastPrice - 1, 10]];
  st.asks = [[lastPrice + 1, 10]];
  st.book_ts = Date.now() / 1000;
  return { t0 };
}

test("secondary provider URL validation and JSON extraction", () => {
  assert.deepEqual(validateProviderHttpUrl("http://localhost:11434/v1/"), { ok: true, url: "http://localhost:11434/v1" });
  assert.deepEqual(validateProviderHttpUrl("https://api.example.com/v1"), { ok: true, url: "https://api.example.com/v1" });
  assert.equal(validateProviderHttpUrl("").ok, false);
  assert.equal(validateProviderHttpUrl("not-a-url").ok, false);
  assert.equal(validateProviderHttpUrl("file:///etc/passwd").ok, false);
  assert.equal(validateProviderHttpUrl("https://user:pass@api.example.com/v1").ok, false);

  assert.deepEqual(extractFirstJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(extractFirstJsonObject('Here is output:\n```json\n{"a":2}\n```'), { a: 2 });
  assert.equal(extractFirstJsonObject("no json here"), null);
});

test("OpenAI-compatible and Apple bridge clients handle auth, response_format fallback, and secret redaction", async () => {
  const sample = rawForecast(0.62, 0.23, 0.2, 0.65, 0.72);
  const questions = {
    long_bracket: { type: "choice", criteria: { target_first: "", stop_first: "", neither: "" } },
    short_bracket: { type: "choice", criteria: { target_first: "", stop_first: "", neither: "" } },
    direction: { type: "noul" },
  };

  // 1. OpenAI-compatible retries without response_format if server returns 400 mentioning it
  const calls: Array<{ url: string; auth: string | null; body: any }> = [];
  const res = await callOpenAiCompatibleForecast({
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5:14b",
    apiKey: "sk-test-secret-123456",
    state: { price: 64000 },
    questions,
    fetchImpl: (async (url: any, init: any) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url: String(url), auth: init.headers?.Authorization ?? null, body });
      if (calls.length === 1) {
        return new Response('{"error":"response_format json_object not supported"}', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          model: "qwen2.5:14b",
          choices: [{ message: { content: "```json\n" + JSON.stringify(sample) + "\n```" } }],
          usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://localhost:11434/v1/chat/completions");
  assert.equal(calls[0].auth, "Bearer sk-test-secret-123456");
  assert.ok(calls[0].body.response_format);
  assert.equal(calls[1].body.response_format, undefined);
  assert.equal(res.actualModel, "qwen2.5:14b");
  assert.equal(res.raw.direction.p, 0.72);
  assert.equal(res.usage?.totalTokens, 140);

  // 2. API key is redacted on HTTP error
  const secretKey = "sk-supersecret-leak-check-999";
  await assert.rejects(
    callOpenAiCompatibleForecast({
      baseUrl: "https://api.example.com/v1",
      model: "gpt-4o-mini",
      apiKey: secretKey,
      state: { price: 64000 },
      questions,
      fetchImpl: (async () => new Response(`invalid key ${secretKey}`, { status: 401 })) as typeof fetch,
    }),
    (err: any) => {
      assert.ok(!String(err.message).includes(secretKey), "API key must be redacted from error");
      return true;
    }
  );

  // 3. Apple bridge client sends bearer token and unwraps { raw, model }
  let seenBridgeUrl = "";
  let seenBridgeAuth = "";
  const bridgeRes = await callAppleBridgeForecast({
    bridgeUrl: "http://mac-studio.local:8787/",
    token: "bridge-tok-secret-123",
    state: { price: 64000 },
    questions,
    fetchImpl: (async (url: any, init: any) => {
      seenBridgeUrl = String(url);
      seenBridgeAuth = String(init.headers?.Authorization ?? "");
      return new Response(JSON.stringify({ model: "apple-fm-bridge", raw: sample }), { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(seenBridgeUrl, "http://mac-studio.local:8787/forecast");
  assert.equal(seenBridgeAuth, "Bearer bridge-tok-secret-123");
  assert.equal(bridgeRes.actualModel, "apple-fm-bridge");
  assert.equal(bridgeRes.raw.direction.p, 0.72);
});

test("Settings resolution, non-secret views, and Engine dual-AI consensus with openai_compatible secondary", async () => {
  const { dir, cleanup } = makeTempEnv();
  try {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_secondary_provider = "auto";
    s.secondary_ai_base_url = "http://localhost:11434/v1";
    s.secondary_ai_model = "qwen2.5:14b";
    s.secondary_ai_api_key = "sk-never-expose-me-12345";
    s.apple_bridge_token = "tok-never-expose-me-67890";
    s.trading_enabled = false;
    s.strategy_selection_enabled = true;
    s.consensus_timeout_s = 2;

    assert.equal(s.resolveSecondaryProvider(), "openai_compatible");
    const pub = s.publicView() as Record<string, any>;
    const strat = s.strategyView() as Record<string, any>;
    assert.equal(pub.consensus_secondary_resolved, "openai_compatible");
    assert.equal(pub.secondary_ai_key_configured, true);
    assert.ok(!JSON.stringify(pub).includes("sk-never-expose-me-12345"));
    assert.ok(!JSON.stringify(strat).includes("sk-never-expose-me-12345"));
    assert.ok(!JSON.stringify(pub).includes("tok-never-expose-me-67890"));

    // Auto mode selects apple_bridge when OpenAI-compatible not configured
    const sBridge = new Settings();
    sBridge.consensus_secondary_provider = "auto";
    sBridge.secondary_ai_base_url = "";
    sBridge.secondary_ai_model = "";
    sBridge.apple_bridge_url = "http://mac.local:8787";
    assert.equal(sBridge.resolveSecondaryProvider(), "apple_bridge");

    // Engine integration using gemini + openai_compatible
    const eng = new Engine(s, { persistenceDir: dir });
    eng.probe_rate = 0;
    const { t0 } = seedUptrendBars(eng, "BTCUSDT");

    const ncProv = eng.getNeuralCoreProviders();
    assert.deepEqual(ncProv.requiredProviders, ["gemini", "openai_compatible"]);
    assert.equal(ncProv.secondary?.provider, "openai_compatible");
    assert.equal(ncProv.secondary?.configured, true);

    eng.dualProviderOverrides = {
      gemini: { available: true, model: "gemini-mock", forecast: async () => rawForecast(0.64, 0.21, 0.18, 0.67, 0.74) },
      openai_compatible: { available: true, model: "qwen2.5:14b", forecast: async () => rawForecast(0.6, 0.25, 0.22, 0.63, 0.7) },
    };
    const dec = await eng.decide("BTCUSDT", false, { manual: true, barTimeMs: t0 + 120 * 300_000 });
    assert.ok(dec);
    assert.equal(dec.decision_json.consensus_status, "AGREEMENT");
    assert.equal(dec.decision_json.consensus_direction, "LONG");
    assert.equal(dec.decision_json.consensus_authorized, true);
    assert.equal(dec.decision_json.consensus_provider_identity_valid, true);
    assert.equal(dec.decision_json.consensus_secondary_provider, "openai_compatible");
    assert.ok(dec.decision_json.consensus_secondary_forecast_id);

    const dbRows = readConsensusDb({ symbol: "BTCUSDT", limit: 5 });
    assert.equal(dbRows.length, 1);
    assert.equal(dbRows[0].status, "AGREEMENT");

    const summary = eng.getConsensusSummary("BTCUSDT", 5);
    assert.deepEqual(summary.requiredProviders, ["gemini", "openai_compatible"]);
    assert.equal(summary.secondaryProvider.provider, "openai_compatible");

    // Wrong secondary provider ("apple") must be rejected when ["gemini", "openai_compatible"] is required
    const rel = computeProviderReliability([], 20);
    const wrongInput: ProviderForecastInput[] = [
      {
        provider: "gemini",
        status: "ok",
        latencyMs: 10,
        snapshotId: "snap-x",
        forecastTs: 1_700_000_000_000,
        symbol: "BTCUSDT",
        timeframe: "5",
        horizonMin: 120,
        marketRegime: "TRENDING_UP",
        parsed: {
          long_bracket: { type: "choice", probs: rawForecast(0.62, 0.23, 0.2, 0.65, 0.72).long_bracket },
          short_bracket: { type: "choice", probs: rawForecast(0.62, 0.23, 0.2, 0.65, 0.72).short_bracket },
          return_distribution: { type: "choice", probs: rawForecast(0.62, 0.23, 0.2, 0.65, 0.72).return_distribution },
          direction: { type: "noul", p: 0.72 },
          big_move: { type: "noul", p: 0.72 },
          mean_reversion: { type: "noul", p: 0.25 },
          setup_quality: { type: "score", score: 3 },
        },
      },
      {
        provider: "apple",
        status: "ok",
        latencyMs: 10,
        snapshotId: "snap-x",
        forecastTs: 1_700_000_000_000,
        symbol: "BTCUSDT",
        timeframe: "5",
        horizonMin: 120,
        marketRegime: "TRENDING_UP",
        parsed: {
          long_bracket: { type: "choice", probs: rawForecast(0.6, 0.25, 0.22, 0.63, 0.7).long_bracket },
          short_bracket: { type: "choice", probs: rawForecast(0.6, 0.25, 0.22, 0.63, 0.7).short_bracket },
          return_distribution: { type: "choice", probs: rawForecast(0.6, 0.25, 0.22, 0.63, 0.7).return_distribution },
          direction: { type: "noul", p: 0.7 },
          big_move: { type: "noul", p: 0.72 },
          mean_reversion: { type: "noul", p: 0.25 },
          setup_quality: { type: "score", score: 3 },
        },
      },
    ];
    const wrongRes = evaluateConsensus(wrongInput, rel, {
      operatingMode: "DUAL_PROVIDER_REQUIRED",
      fallbackPolicy: "require_dual_consensus",
      isLiveVenue: false,
      maxProbDisagreement: 0.2,
      maxEvDisagreementR: 0.4,
      minSampleForWeighting: 20,
      slBp: 50,
      tpBp: 100,
      costs: computeCosts(s),
      expectedSnapshotId: "snap-x",
      expectedSymbol: "BTCUSDT",
      expectedTimeframe: "5",
      expectedHorizonMin: 120,
      expectedMarketRegime: "TRENDING_UP",
      requiredProviders: ["gemini", "openai_compatible"],
      nowMs: 1_700_000_010_000,
    });
    assert.equal(wrongRes.providerIdentityValid, false);
    assert.equal(wrongRes.authorized, false);

    eng.stop();
  } finally {
    cleanup();
  }
});
