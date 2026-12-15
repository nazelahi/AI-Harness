import assert from "node:assert/strict";
import test from "node:test";
import { mock } from "node:test";

const COMPLETE_ANSWERS = {
  direction: { p: 0.6 },
};

const QUESTIONS = {
  direction: { type: "noul" },
};

mock.module("@google/genai", {
  namedExports: {
    GoogleGenAI: class {
      constructor(_opts: any) {}
      models = {
        generateContent: async (_args: any) => ({
          text: JSON.stringify(COMPLETE_ANSWERS),
        }),
      };
    },
    ThinkingLevel: { LOW: "LOW" },
    Type: { NUMBER: "NUMBER", OBJECT: "OBJECT", ARRAY: "ARRAY", STRING: "STRING" },
  },
});

mock.module("../server/appleIntelligence.ts", {
  namedExports: {
    appleIntelligenceAvailable: () => (globalThis as any).__appleAvailable ?? true,
    appleIntelligenceGenerate: async (prompt: string) => {
      const g = globalThis as any;
      g.__applePrompts = g.__applePrompts || [];
      g.__applePrompts.push(prompt);
      const scenario = g.__appleScenario || "complete";
      const n = g.__applePrompts.length;
      if (scenario === "unavailable") {
        return { ok: false, text: null, error: "Apple Intelligence is not available on this Mac" };
      }
      if (scenario === "fail") {
        return { ok: false, text: null, error: "generation failed" };
      }
      if (scenario === "markdown") {
        return { ok: true, text: "```json\n" + JSON.stringify({ answers: COMPLETE_ANSWERS }) + "\n```", error: null };
      }
      if (scenario === "incomplete") {
        if (n === 1) {
          return { ok: true, text: JSON.stringify({ answers: {} }), error: null };
        }
        return { ok: true, text: JSON.stringify({ answers: COMPLETE_ANSWERS }), error: null };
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
      return { ok: true, text: JSON.stringify({ answers: COMPLETE_ANSWERS }), error: null };
    },
  },
});

const { ModelClient } = await import("../server/modelClient.ts");
const { Settings } = await import("../server/config.ts");

function makeSettings(geminiKey: boolean) {
  const settings = new Settings();
  settings.model_provider = "apple";
  const orig = settings.getModelApiKey.bind(settings);
  settings.getModelApiKey = (p: string) => (p === "gemini" ? (geminiKey ? "test-key" : "") : orig(p));
  return settings;
}

function reset(scenario: string, appleAvailable = true, geminiKey = "") {
  const g = globalThis as any;
  g.__appleScenario = scenario;
  g.__appleAvailable = appleAvailable;
  g.__applePrompts = [];
  if (geminiKey) process.env.GEMINI_API_KEY = geminiKey;
  else delete process.env.GEMINI_API_KEY;
}

test("apple unavailable with no gemini key throws", async () => {
  reset("unavailable", false, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence is not available on this Mac/);
});

test("apple unavailable falls back to gemini when key present", async () => {
  reset("unavailable", false, "test-key");
  const settings = makeSettings(true);
  const client = new ModelClient(settings);
  const res = await client.systemOne({}, QUESTIONS);
  assert.ok(res.raw.answers.direction);
});

test("apple generation failure falls back to gemini when key present", async () => {
  reset("fail", true, "test-key");
  const settings = makeSettings(true);
  const client = new ModelClient(settings);
  const res = await client.systemOne({}, QUESTIONS);
  assert.ok(res.raw.answers.direction);
});

test("apple markdown-wrapped JSON is parsed", async () => {
  reset("markdown", true, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  const res = await client.systemOne({}, QUESTIONS);
  assert.ok(res.raw.answers.direction);
});

test("apple incomplete answers retry then succeed", async () => {
  reset("incomplete", true, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  const res = await client.systemOne({}, QUESTIONS);
  const prompts = (globalThis as any).__applePrompts;
  assert.equal(prompts.length, 2);
  assert.ok(res.raw.answers.direction);
});

test("apple incomplete answers with no gemini key throws", async () => {
  reset("alwaysincomplete", true, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence returned incomplete answers/);
});

test("apple invalid JSON retries then succeeds", async () => {
  reset("invalidjson", true, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  const res = await client.systemOne({}, QUESTIONS);
  const prompts = (globalThis as any).__applePrompts;
  assert.equal(prompts.length, 2);
  assert.ok(res.raw.answers.direction);
});

test("apple invalid JSON with no gemini key throws", async () => {
  reset("alwaysinvalidjson", true, "");
  const settings = makeSettings(false);
  const client = new ModelClient(settings);
  await assert.rejects(() => client.systemOne({}, QUESTIONS), /Apple Intelligence returned invalid JSON/);
});
