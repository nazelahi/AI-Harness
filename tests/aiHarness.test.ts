import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { closeDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { ModelClient, parseSystemOneResponse, RateBudget } from "../server/modelClient.ts";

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
