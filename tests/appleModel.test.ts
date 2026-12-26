import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.ts";
import { AuthManager } from "../server/auth.ts";
import { Settings } from "../server/config.ts";
import { closeDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { ModelClient, type ModelClientDeps } from "../server/modelClient.ts";

const COMPLETE_ANSWERS = {
  direction: { p: 0.6 },
};

const MULTI_ANSWERS = {
  direction: { p: 0.62 },
  big_move: { p: 0.35 },
};

const QUESTIONS = {
  direction: { type: "noul" },
};

const MULTI_QUESTIONS = {
  direction: { type: "noul" },
  big_move: { type: "noul" },
};

function makeSettings(geminiKey: boolean) {
  const settings = new Settings();
  settings.gemini_only_mode = false;
  settings.model_provider = "apple";
  const orig = settings.getModelApiKey.bind(settings);
  settings.getModelApiKey = (p: string) => (p === "gemini" ? (geminiKey ? "test-key" : "") : orig(p));
  return settings;
}

function makeMockGemini(payload: any = COMPLETE_ANSWERS) {
  return {
    models: {
      generateContent: async () => ({
        text: JSON.stringify(payload),
      }),
    },
  };
}

function makeClient(
  opts: { geminiKey?: boolean; appleAvailable?: boolean; scenario?: string; geminiPayload?: any } = {},
) {
  const prompts: string[] = [];
  const timeouts: Array<number | undefined> = [];
  const geminiCalls: number[] = [];
  const settings = makeSettings(Boolean(opts.geminiKey));
  const scenario = opts.scenario || "complete";

  const deps: ModelClientDeps = {
    appleAvailable: () => opts.appleAvailable ?? true,
    appleGenerate: async (prompt: string, timeoutMs?: number) => {
      prompts.push(prompt);
      timeouts.push(timeoutMs);
      const n = prompts.length;
      if (scenario === "unavailable") {
        return { ok: false, text: null, error: "Apple Intelligence is not available on this Mac" };
      }
      if (scenario === "fail") {
        return { ok: false, text: null, error: "generation failed" };
      }
      if (scenario === "markdown") {
        return { ok: true, text: "```json\n" + JSON.stringify({ answers: COMPLETE_ANSWERS }) + "\n```", error: null };
      }
      if (scenario === "prose") {
        return { ok: true, text: `Here is your forecast:\n${JSON.stringify({ answers: COMPLETE_ANSWERS })}\nDone.`, error: null };
      }
      if (scenario === "flat_numeric") {
        return { ok: true, text: JSON.stringify({ answers: { direction: 0.6 } }), error: null };
      }
      if (scenario === "alias_key") {
        return { ok: true, text: JSON.stringify({ answers: { price_higher_at_horizon: 0.6 } }), error: null };
      }
      if (scenario === "wrapped_numeric") {
        return { ok: true, text: JSON.stringify({ answers: { direction: { value: 0.6 } } }), error: null };
      }
      if (scenario === "incomplete") {
        if (n === 1) {
          return { ok: true, text: JSON.stringify({ answers: {} }), error: null };
        }
        return { ok: true, text: JSON.stringify({ answers: COMPLETE_ANSWERS }), error: null };
      }
      if (scenario === "partial_merge") {
        if (n === 1) {
          return { ok: true, text: JSON.stringify({ answers: { direction: MULTI_ANSWERS.direction } }), error: null };
        }
        return { ok: true, text: JSON.stringify({ answers: { big_move: MULTI_ANSWERS.big_move } }), error: null };
      }
      if (scenario === "alwaysincomplete") {
        return { ok: true, text: JSON.stringify({ answers: {} }), error: null };
      }
      if (scenario === "invalidjson") {
        if (n === 1) {
          return { ok: true, text: "not json", error: null };
        }
        return { ok: true, text: JSON.stringify({ answers: COMPLETE_ANSWERS }), error: null };
      }
      if (scenario === "alwaysinvalidjson") {
        return { ok: true, text: "not json", error: null };
      }
      if (scenario === "news") {
        return {
          ok: true,
          text: JSON.stringify({
            forecasts: [
              {
                id: "h1",
                impact: "high",
                sentiment: "bullish",
                horizon_min: 90,
                summary: "Spot ETF inflows support BTC short-term bid.",
                affected_symbols: [{ symbol: "BTCUSDT", direction: "bullish", confidence: 0.78 }],
              },
            ],
          }),
          error: null,
        };
      }
      return { ok: true, text: JSON.stringify({ answers: COMPLETE_ANSWERS }), error: null };
    },
  };

  const client = new ModelClient(settings, undefined, deps);
  (client as any).cachedClients.set("test-key", {
    models: {
      generateContent: async () => {
        geminiCalls.push(Date.now());
        return makeMockGemini(opts.geminiPayload).models.generateContent();
      },
    },
  });

  return { client, settings, prompts, timeouts, geminiCalls };
}

test("apple unavailable with no gemini key throws", async () => {
  const { client } = makeClient({ geminiKey: false, appleAvailable: false, scenario: "unavailable" });
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence|macOS/);
});

test("apple unavailable falls back to gemini when key present", async () => {
  const { client, geminiCalls } = makeClient({ geminiKey: true, appleAvailable: false, scenario: "unavailable" });
  const res = await client.systemOne({}, QUESTIONS);
  assert.ok(res.raw.answers.direction);
  assert.equal(geminiCalls.length, 1);
});

test("apple generation failure falls back to gemini when key present", async () => {
  const { client, geminiCalls } = makeClient({ geminiKey: true, appleAvailable: true, scenario: "fail" });
  const res = await client.systemOne({}, QUESTIONS);
  assert.ok(res.raw.answers.direction);
  assert.equal(geminiCalls.length, 1);
});

test("testModel('apple') does not fall back to gemini when apple fails", async () => {
  const { client, geminiCalls } = makeClient({ geminiKey: true, appleAvailable: true, scenario: "fail" });
  const res = await client.testModel("apple");
  assert.equal(res.ok, false);
  assert.equal(geminiCalls.length, 0);
});

test("apple markdown-wrapped and prose-wrapped JSON are parsed", async () => {
  const md = makeClient({ appleAvailable: true, scenario: "markdown" });
  const r1 = await md.client.systemOne({}, QUESTIONS);
  assert.equal(r1.raw.answers.direction.p, 0.6);

  const prose = makeClient({ appleAvailable: true, scenario: "prose" });
  const r2 = await prose.client.systemOne({}, QUESTIONS);
  assert.equal(r2.raw.answers.direction.p, 0.6);
});

test("apple incomplete answers retry then succeed and report attempt callback", async () => {
  const { client, prompts, timeouts } = makeClient({ appleAvailable: true, scenario: "incomplete" });
  const attemptsSeen: number[] = [];
  const res = await client.systemOne({}, QUESTIONS, undefined, {
    onAttempt: (a) => attemptsSeen.push(a),
  });
  assert.equal(prompts.length, 2);
  assert.deepEqual(attemptsSeen, [2]);
  assert.ok(timeouts[0] && timeouts[0] >= 5000);
  assert.ok(res.raw.answers.direction);
});

test("apple partial answers across retry are merged instead of overwritten", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "partial_merge" });
  const res = await client.systemOne({}, MULTI_QUESTIONS);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /big_move/);
  assert.equal(res.raw.answers.direction.p, 0.62);
  assert.equal(res.raw.answers.big_move.p, 0.35);
});

test("apple accepts a flat numeric noul answer", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "flat_numeric" });
  const res = await client.systemOne({}, QUESTIONS);
  assert.equal(prompts.length, 1);
  assert.equal(res.raw.answers.direction.p, 0.6);
});

test("apple accepts a single-value wrapper object for noul", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "wrapped_numeric" });
  const res = await client.systemOne({}, QUESTIONS);
  assert.equal(prompts.length, 1);
  assert.equal(res.raw.answers.direction.p, 0.6);
});

test("apple answer aliases from question instructions map to the question id", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "alias_key" });
  const questions = {
    direction: {
      type: "noul",
      instructions: "Will price be higher in 60 minutes? (key: price_higher_at_horizon)",
    },
  };
  const res = await client.systemOne({}, questions);
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0].includes("(key:"), "the hint key must not be sent to the model");
  assert.equal(res.raw.answers.direction.p, 0.6);
});

test("apple prompt gives an explicit shape example for every question type", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "complete" });
  await assert.rejects(() =>
    client.systemOne({}, {
      direction: { type: "noul" },
      setup_quality: { type: "score" },
      long_bracket: { type: "choice", criteria: { target_first: "a", stop_first: "b", neither: "c" } },
    }),
  );
  assert.ok(prompts[0].includes('"direction":{"p":0.55}'));
  assert.ok(prompts[0].includes('"setup_quality":{"score":2}'));
  assert.ok(prompts[0].includes('"long_bracket":{"probs":{'));
});

test("apple incomplete answers with no gemini key throws", async () => {
  const { client } = makeClient({ geminiKey: false, appleAvailable: true, scenario: "alwaysincomplete" });
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence returned incomplete answers/);
});

test("apple invalid JSON retries then succeeds", async () => {
  const { client, prompts } = makeClient({ appleAvailable: true, scenario: "invalidjson" });
  const res = await client.systemOne({}, QUESTIONS);
  assert.equal(prompts.length, 2);
  assert.ok(res.raw.answers.direction);
});

test("apple invalid JSON with no gemini key throws", async () => {
  const { client } = makeClient({ geminiKey: false, appleAvailable: true, scenario: "alwaysinvalidjson" });
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence returned invalid JSON/);
});

test("analyzeNewsHeadlines works locally with apple provider without GEMINI_API_KEY", async () => {
  const { client, geminiCalls } = makeClient({ geminiKey: false, appleAvailable: true, scenario: "news" });
  const out = await client.analyzeNewsHeadlines(
    [{ id: "h1", source: "CoinDesk", title: "BTC ETF sees record inflows", symbols: ["BTCUSDT"], published_ts: 1700000000 }],
    ["BTCUSDT", "ETHUSDT"],
  );
  assert.equal(geminiCalls.length, 0);
  assert.equal(out.length, 1);
  assert.equal(out[0].impact, "high");
  assert.equal(out[0].sentiment, "bullish");
  assert.equal(out[0].affected_symbols[0].symbol, "BTCUSDT");
});

test("/api/apple-intelligence endpoints enforce remote auth and prompt validation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-apple-api-"));
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  const prevTrustProxy = process.env.CALIBRAIN_TRUST_PROXY;
  process.env.CALIBRAIN_DATA_DIR = dir;
  process.env.CALIBRAIN_TRUST_PROXY = "1";
  closeDb();

  const settings = new Settings();
  settings.gemini_only_mode = false;
  settings.symbols = ["BTCUSDT"];
  const eng = new Engine(settings, { persistenceDir: dir });
  const auth = new AuthManager({ authFilePath: path.join(dir, "auth.json"), signingSecret: "apple-test-secret" });
  const { app } = createApp(eng, { auth });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const fwd = { "x-forwarded-for": "198.51.100.80", "x-forwarded-host": "apple.example.test", host: "apple.example.test" };

    // Unauthenticated remote requests must receive 401
    const unauthStatus = await fetch(`${baseUrl}/api/apple-intelligence/status`, { headers: fwd });
    assert.equal(unauthStatus.status, 401);

    const unauthGen = await fetch(`${baseUrl}/api/apple-intelligence/generate`, {
      method: "POST",
      headers: { ...fwd, "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });
    assert.equal(unauthGen.status, 401);

    // Localhost requests succeed and enforce prompt validation
    const localStatus = await fetch(`${baseUrl}/api/apple-intelligence/status`);
    assert.equal(localStatus.status, 200);
    const statusJson: any = await localStatus.json();
    assert.equal(typeof statusJson.available, "boolean");
    assert.equal(typeof statusJson.platform, "string");

    const emptyPrompt = await fetch(`${baseUrl}/api/apple-intelligence/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "   " }),
    });
    assert.equal(emptyPrompt.status, 400);

    const hugePrompt = await fetch(`${baseUrl}/api/apple-intelligence/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "x".repeat(32005) }),
    });
    assert.equal(hugePrompt.status, 400);
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    if (prevTrustProxy !== undefined) process.env.CALIBRAIN_TRUST_PROXY = prevTrustProxy;
    else delete process.env.CALIBRAIN_TRUST_PROXY;
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
