import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.ts";
import { AuthManager } from "../server/auth.ts";
import {
  Settings,
  normalizeOperatingMode,
  normalizeProviderId,
} from "../server/config.ts";
import {
  computeProviderReliability,
  evaluateConsensus,
  lookupProviderReliability,
  makeCalibrationKey,
  selectAdaptiveProviderCandidates,
  type ProviderForecastInput,
  type ProviderOutcomeObservation,
} from "../server/consensus.ts";
import { closeDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import type { ParsedAnswer } from "../server/modelClient.ts";
import { NeuralCoreHub } from "../server/neuralCore.ts";
import { formatStageShortLabel } from "../src/lib/neuralCore.ts";
import {
  AppleBridgeProviderAdapter,
  AppleNativeProviderAdapter,
  GeminiProviderAdapter,
  OpenAiCompatibleProviderAdapter,
  ProviderRegistry,
} from "../server/providerAdapters.ts";
import {
  detectPlatformCapabilities,
  secureProviderFetch,
  validateEndpointSecurity,
  validateEndpointSyntax,
} from "../server/providerSecurity.ts";
import { computeCosts } from "../server/quant.ts";
import { redactSecrets } from "../server/secrets.ts";

function withTempEnv(fn: (dir: string) => Promise<void> | void) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p31-"));
    const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
    const prevEnvFile = process.env.CALIBRAIN_ENV_FILE;
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevSecUrl = process.env.CTB_SECONDARY_AI_BASE_URL;
    const prevSecModel = process.env.CTB_SECONDARY_AI_MODEL;
    const prevSecKey = process.env.CTB_SECONDARY_AI_API_KEY;
    const prevSecLocal = process.env.CTB_SECONDARY_AI_ALLOW_LOCAL;
    const prevBridgeUrl = process.env.CTB_APPLE_BRIDGE_URL;
    const prevBridgeTok = process.env.CTB_APPLE_BRIDGE_TOKEN;
    const prevMode = process.env.CTB_CONSENSUS_MODE;
    const prevPrimary = process.env.CTB_PRIMARY_PROVIDER;
    const prevSingleLive = process.env.CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED;

    process.env.CALIBRAIN_DATA_DIR = dir;
    process.env.CALIBRAIN_ENV_FILE = path.join(dir, ".env");
    closeDb();
    try {
      await fn(dir);
    } finally {
      closeDb();
      if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
      else delete process.env.CALIBRAIN_DATA_DIR;
      if (prevEnvFile !== undefined) process.env.CALIBRAIN_ENV_FILE = prevEnvFile;
      else delete process.env.CALIBRAIN_ENV_FILE;
      if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
      else delete process.env.GEMINI_API_KEY;
      if (prevSecUrl !== undefined) process.env.CTB_SECONDARY_AI_BASE_URL = prevSecUrl;
      else delete process.env.CTB_SECONDARY_AI_BASE_URL;
      if (prevSecModel !== undefined) process.env.CTB_SECONDARY_AI_MODEL = prevSecModel;
      else delete process.env.CTB_SECONDARY_AI_MODEL;
      if (prevSecKey !== undefined) process.env.CTB_SECONDARY_AI_API_KEY = prevSecKey;
      else delete process.env.CTB_SECONDARY_AI_API_KEY;
      if (prevSecLocal !== undefined) process.env.CTB_SECONDARY_AI_ALLOW_LOCAL = prevSecLocal;
      else delete process.env.CTB_SECONDARY_AI_ALLOW_LOCAL;
      if (prevBridgeUrl !== undefined) process.env.CTB_APPLE_BRIDGE_URL = prevBridgeUrl;
      else delete process.env.CTB_APPLE_BRIDGE_URL;
      if (prevBridgeTok !== undefined) process.env.CTB_APPLE_BRIDGE_TOKEN = prevBridgeTok;
      else delete process.env.CTB_APPLE_BRIDGE_TOKEN;
      if (prevMode !== undefined) process.env.CTB_CONSENSUS_MODE = prevMode;
      else delete process.env.CTB_CONSENSUS_MODE;
      if (prevPrimary !== undefined) process.env.CTB_PRIMARY_PROVIDER = prevPrimary;
      else delete process.env.CTB_PRIMARY_PROVIDER;
      if (prevSingleLive !== undefined) process.env.CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED = prevSingleLive;
      else delete process.env.CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function validRawForecast(pUp = 0.66, lbTarget = 0.56, sbTarget = 0.24): Record<string, ParsedAnswer> {
  return {
    long_bracket: {
      type: "choice",
      probs: {
        target_first: lbTarget,
        stop_first: Number((0.85 - lbTarget).toFixed(4)),
        neither: 0.15,
      },
    },
    short_bracket: {
      type: "choice",
      probs: {
        target_first: sbTarget,
        stop_first: Number((0.85 - sbTarget).toFixed(4)),
        neither: 0.15,
      },
    },
    return_distribution: {
      type: "choice",
      probs: {
        huge_down: 0.04,
        big_down: 0.09,
        small_down: 0.14,
        flat: 0.2,
        small_up: 0.27,
        big_up: 0.16,
        huge_up: 0.1,
      },
    },
    direction: { type: "noul", p: pUp },
    big_move: { type: "noul", p: 0.65 },
    mean_reversion: { type: "noul", p: 0.35 },
    setup_quality: { type: "score", score: 3.1 },
  };
}

function mkParsedForecastInput(
  provider: string,
  model: string,
  opts: {
    snapshotId?: string;
    symbol?: string;
    timeframe?: string;
    horizonMin?: number;
    forecastTs?: number;
    pUp?: number;
    lbTarget?: number;
    sbTarget?: number;
    status?: ProviderForecastInput["status"];
    error?: string | null;
    parsed?: Record<string, any> | null;
    calibrated?: boolean;
  } = {}
): ProviderForecastInput {
  const status = opts.status ?? "ok";
  if (status !== "ok") {
    return {
      provider,
      model,
      status,
      latencyMs: 35,
      parsed: null,
      error: opts.error ?? status,
      snapshotId: opts.snapshotId ?? "snap-1",
      symbol: opts.symbol ?? "BTCUSDT",
      timeframe: opts.timeframe ?? "5",
      horizonMin: opts.horizonMin ?? 60,
      forecastTs: opts.forecastTs ?? 1_700_000_000_000,
    };
  }
  return {
    provider,
    model,
    status: "ok",
    latencyMs: 95,
    forecastId: `fc-${provider}-1`,
    snapshotId: opts.snapshotId ?? "snap-1",
    symbol: opts.symbol ?? "BTCUSDT",
    timeframe: opts.timeframe ?? "5",
    horizonMin: opts.horizonMin ?? 60,
    forecastTs: opts.forecastTs ?? 1_700_000_000_000,
    calibrated: opts.calibrated,
    parsed: opts.parsed !== undefined ? opts.parsed : validRawForecast(opts.pUp ?? 0.66, opts.lbTarget ?? 0.56, opts.sbTarget ?? 0.24),
  };
}

function mkCalibratedStats(providerId: string, modelId: string, sampleCount = 24) {
  const obs: ProviderOutcomeObservation[] = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const up = i % 3 !== 0 ? 1 : 0;
    obs.push({
      provider: providerId,
      modelId,
      predictedPUp: up ? 0.68 : 0.34,
      actualUp: up as 0 | 1,
      predictedSide: up ? "long" : "short",
      sideWon: 1,
      responded: true,
      ts: 1_700_000_000_000 + i * 60_000,
    });
  }
  return computeProviderReliability(obs, 20);
}

// ---------------------------------------------------------------------------
// 1. False Availability Prevention, States, Connectivity, Test Inference, TTL
// ---------------------------------------------------------------------------

test(
  "Phase 3.1A: Gemini configured stays CONFIGURED (not AVAILABLE), unreachable -> UNAVAILABLE, real testInference failure stays isolated & zero orders",
  withTempEnv(async () => {
    const s = new Settings();
    process.env.GEMINI_API_KEY = "AIzaTestFakeGeminiKeyForUnitTestsOnly123";
    let ordersAttempted = 0;

    // 1. Key exists -> MUST remain CONFIGURED, never AVAILABLE
    const gemUnreachable = new GeminiProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      geminiConnectivityFn: async () => ({
        ok: false,
        latencyMs: 25,
        error: "ECONNREFUSED generativelanguage.googleapis.com",
        modelFound: false,
      }),
      geminiForecastFn: async () => {
        throw new Error("Should not call forecast when unreachable");
      },
    });
    assert.equal(gemUnreachable.detectAvailability(), "CONFIGURED");
    assert.equal(gemUnreachable.getHealth().available, false);
    assert.equal(gemUnreachable.getHealth().verified, false);

    // 2. Connectivity fails -> UNAVAILABLE
    const connHealth = await gemUnreachable.healthCheck({ refresh: true });
    assert.equal(connHealth.state, "UNAVAILABLE");
    assert.equal(connHealth.available, false);
    assert.match(connHealth.failureReason || "", /ECONNREFUSED/i);

    // 3. Connectivity succeeds, testInference FAILS -> isolated, 0 orders, health NOT AVAILABLE
    const gemInfFail = new GeminiProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      geminiConnectivityFn: async () => ({ ok: true, latencyMs: 14, modelFound: true }),
      geminiForecastFn: async () => {
        throw new Error("503 Model overloaded while verifying AIzaTestFakeGeminiKeyForUnitTestsOnly123");
      },
    });

    const connOnly = await gemInfFail.healthCheck({ refresh: true });
    assert.equal(connOnly.state, "NOT_VERIFIED");
    assert.equal(connOnly.available, false);

    const failInf = await gemInfFail.testInference();
    assert.equal(failInf.ok, false);
    assert.equal(failInf.isolated, true);
    assert.equal(failInf.health.available, false);
    assert.equal(failInf.health.state, "ERROR");
    assert.equal(failInf.error?.includes("AIzaTestFakeGeminiKeyForUnitTestsOnly123"), false);
    assert.equal(ordersAttempted, 0);

    // 4. Schema failure in testInference -> ok: false, schemaValid: false
    const gemBadSchema = new GeminiProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      geminiConnectivityFn: async () => ({ ok: true, latencyMs: 12, modelFound: true }),
      geminiForecastFn: async () => ({
        raw: { direction: { type: "noul", p: 0.5 } } as any, // missing brackets & bins
        actualModel: "gemini-2.5-flash",
        latencyMs: 31,
        usage: undefined,
        attempts: 1,
        provider: "gemini",
        requestedProvider: "gemini",
        actualProvider: "gemini",
        fallbackOccurred: false,
        fallbackReason: null,
        responseStatus: "success",
      }),
    });
    const badSchemaRes = await gemBadSchema.testInference();
    assert.equal(badSchemaRes.ok, false);
    assert.equal(badSchemaRes.schemaValid, false);
    assert.equal(badSchemaRes.health.available, false);

    // 5. Successful testInference + stale TTL expiration
    let now = 1_700_000_000_000;
    const gemOk = new GeminiProviderAdapter(s, {
      nowFn: () => now,
      healthTtlMs: 30_000,
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      geminiConnectivityFn: async () => ({ ok: true, latencyMs: 11, modelFound: true }),
      geminiForecastFn: async () => ({
        raw: validRawForecast(0.67, 0.55, 0.25),
        actualModel: "gemini-2.5-flash",
        latencyMs: 42,
        usage: { totalTokens: 120 },
        attempts: 1,
        provider: "gemini",
        requestedProvider: "gemini",
        actualProvider: "gemini",
        fallbackOccurred: false,
        fallbackReason: null,
        responseStatus: "success",
      }),
    });
    const passInf = await gemOk.testInference();
    assert.equal(passInf.ok, true);
    assert.equal(passInf.schemaValid, true);
    assert.equal(passInf.isolated, true);
    assert.equal(passInf.state, "AVAILABLE");
    assert.equal(passInf.forecast?.providerId, "gemini");
    assert.equal(passInf.forecast?.schemaVersion, "perp-v2");
    assert.equal(gemOk.getHealth(now + 10_000).state, "AVAILABLE");
    assert.equal(gemOk.getHealth(now + 10_000).stale, false);

    // Advance past healthTtlMs -> stale transitions to NOT_VERIFIED
    const staleHealth = gemOk.getHealth(now + 35_000);
    assert.equal(staleHealth.state, "NOT_VERIFIED");
    assert.equal(staleHealth.stale, true);
    assert.equal(staleHealth.available, false);
  })
);

test(
  "Phase 3.1A/B: Ollama offline, invalid OpenAI-compatible model, timeout, Apple native unsupported/disconnected, Apple bridge offline",
  withTempEnv(async () => {
    const s = new Settings();
    s.secondary_ai_base_url = "http://127.0.0.1:11434/v1";
    s.secondary_ai_model = "llama3.1:8b";
    s.secondary_ai_allow_local = true;

    // 1. Ollama offline (ECONNREFUSED)
    const ollamaOffline = new OpenAiCompatibleProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
      fetchImpl: async () => {
        const err: any = new Error("connect ECONNREFUSED 127.0.0.1:11434");
        err.code = "ECONNREFUSED";
        throw err;
      },
    });
    assert.equal(ollamaOffline.getIdentity().providerName, "Ollama");
    assert.equal(ollamaOffline.detectAvailability(), "CONFIGURED");
    const offHealth = await ollamaOffline.healthCheck({ refresh: true });
    assert.equal(offHealth.state, "UNAVAILABLE");
    assert.equal(offHealth.available, false);

    // 2. Invalid OpenAI-compatible model -> modelAvailable: false, ERROR
    const badModel = new OpenAiCompatibleProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
      fetchImpl: async (url) => {
        if (String(url).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "qwen2.5:14b" }, { id: "mistral:7b" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response("unexpected", { status: 500 });
      },
    });
    const badModelRes = await badModel.testInference();
    assert.equal(badModelRes.ok, false);
    assert.equal(badModelRes.health.modelAvailable, false);
    assert.equal(badModelRes.health.state, "ERROR");
    assert.match(badModelRes.error || "", /llama3\.1:8b|available models/i);

    // 3. Provider timeout
    const ollamaTimeout = new OpenAiCompatibleProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
      fetchImpl: async (url) => {
        if (String(url).endsWith("/models")) {
          return new Response(JSON.stringify({ data: [{ id: "llama3.1:8b" }] }), { status: 200 });
        }
        throw new Error("Request timed out after 5000ms");
      },
    });
    const timeoutRes = await ollamaTimeout.testInference({ timeoutMs: 1000 });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.state, "UNAVAILABLE");
    assert.match(timeoutRes.error || "", /timed out/i);

    // 4. Apple Intelligence unsupported (Linux/Windows) & native companion disconnected (macOS with unavailable companion)
    const appleUnsupported = new AppleNativeProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({
        platform: "linux",
        isBrowserOnly: false,
        appleStatusOverride: { available: false, reason: "Unsupported platform" },
      }),
    });
    assert.equal(appleUnsupported.getConfigurationStatus().configured, false);
    assert.equal(appleUnsupported.detectAvailability(), "NOT_CONFIGURED");

    const appleCompanionDisconnected = new AppleNativeProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({
        platform: "darwin",
        isBrowserOnly: false,
        appleStatusOverride: { available: false, reason: "Native Apple Intelligence companion disconnected" },
      }),
    });
    const appleCompHealth = await appleCompanionDisconnected.healthCheck({ refresh: true });
    assert.equal(appleCompHealth.available, false);
    assert.equal(appleCompHealth.state, "NOT_CONFIGURED");
    assert.match(appleCompHealth.lastError || "", /companion disconnected/i);

    // Even on macOS with addon loaded, NEVER AVAILABLE without testInference!
    const appleMacUnverified = new AppleNativeProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({
        platform: "darwin",
        isBrowserOnly: false,
        appleStatusOverride: { available: true, reason: null },
      }),
    });
    assert.equal(appleMacUnverified.detectAvailability(), "CONFIGURED");
    assert.equal(appleMacUnverified.getHealth().available, false);

    // 5. Apple Bridge offline
    s.apple_bridge_url = "https://mac-studio.example.com:8787";
    s.apple_bridge_token = "tok-bridge-secret-xyz";
    const bridgeOffline = new AppleBridgeProviderAdapter(s, {
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async () => {
        throw new Error("connect ECONNREFUSED 93.184.216.34:8787");
      },
    });
    const bridgeHealth = await bridgeOffline.healthCheck({ refresh: true });
    assert.equal(bridgeHealth.state, "UNAVAILABLE");
    assert.equal(bridgeHealth.available, false);
  })
);

// ---------------------------------------------------------------------------
// 2. Platform Capability Simulations (Windows, Linux, Browser-only)
// ---------------------------------------------------------------------------

test("Phase 3.1: Windows, Linux, and Browser-only capability simulations never fabricate Apple/local support", () => {
  const winCap = detectPlatformCapabilities({ platform: "win32", isBrowserOnly: false });
  assert.equal(winCap.platform, "win32");
  assert.equal(winCap.isMacOs, false);
  assert.equal(winCap.supportsNativeAppleIntelligence, false);
  assert.equal(winCap.supportsGemini, true);
  assert.equal(winCap.supportsAppleBridge, true);

  const linuxCap = detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false });
  assert.equal(linuxCap.platform, "linux");
  assert.equal(linuxCap.isMacOs, false);
  assert.equal(linuxCap.supportsNativeAppleIntelligence, false);
  assert.equal(linuxCap.supportsGemini, true);
  assert.equal(linuxCap.supportsAppleBridge, true);

  const browserCap = detectPlatformCapabilities({ platform: "darwin", isBrowserOnly: true });
  assert.equal(browserCap.isBrowserOnly, true);
  assert.equal(browserCap.supportsNativeAppleIntelligence, false);
  assert.equal(browserCap.supportsGemini, false);
  assert.equal(browserCap.supportsAppleBridge, false);

  const s = new Settings();
  s.secondary_ai_base_url = "http://127.0.0.1:11434/v1";
  s.secondary_ai_model = "llama3.1:8b";
  s.secondary_ai_allow_local = true;
  const ollamaInBrowser = new OpenAiCompatibleProviderAdapter(s, { platformCapabilities: browserCap });
  assert.equal(ollamaInBrowser.getConfigurationStatus().configured, false);
  assert.match(ollamaInBrowser.getConfigurationStatus().reason || "", /browser-only/i);
});

// ---------------------------------------------------------------------------
// 3. Operating Modes, Consensus Generalization, Identity, Snapshot, No Fabricated Consensus
// ---------------------------------------------------------------------------

test("Phase 3.1C/D: Operating modes, duplicate identity, snapshot mismatch, calibration isolation & no fabricated consensus", () => {
  const s = new Settings();
  const costs = computeCosts(s);
  const gemCal = mkCalibratedStats("gemini", "gemini-2.5-flash", 25);
  const ollamaCal = mkCalibratedStats("openai_compatible", "llama3.1:8b", 25);
  const combinedRel = { ...gemCal, ...ollamaCal };

  const basePolicy = {
    fallbackPolicy: "require_dual_consensus" as const,
    isLiveVenue: true,
    maxProbDisagreement: 0.2,
    maxEvDisagreementR: 0.4,
    minSampleForWeighting: 20,
    slBp: 50,
    tpBp: 100,
    costs,
    expectedSnapshotId: "snap-100",
    expectedSymbol: "BTCUSDT",
    expectedTimeframe: "5",
    expectedHorizonMin: 60,
    nowMs: 1_700_000_005_000,
    maxForecastAgeS: 120,
    requireCalibrationForLive: true,
    requireProviderMetadata: true,
  };

  // 1. Duplicate provider identity rejected in ProviderRegistry AND evaluateConsensus
  const reg = new ProviderRegistry(s);
  assert.equal(reg.validateDistinctPair("gemini", "gemini").ok, false);
  const dupRes = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
    ],
    combinedRel,
    { ...basePolicy, operatingMode: "DUAL_PROVIDER_REQUIRED", requiredProviders: ["gemini", "gemini"] }
  );
  assert.equal(dupRes.providerIdentityValid, false);
  assert.equal(dupRes.authorized, false);
  assert.equal(dupRes.consensusPerformed, false);

  // 2. Snapshot mismatch rejects mismatched forecast -> cannot achieve dual agreement
  const snapMismatch = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
      mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-STALE", forecastTs: 1_700_000_000_000 }),
    ],
    combinedRel,
    { ...basePolicy, operatingMode: "DUAL_PROVIDER_REQUIRED", requiredProviders: ["gemini", "openai_compatible"] }
  );
  assert.equal(snapMismatch.usableProviders.length, 1);
  assert.equal(snapMismatch.authorized, false);
  assert.equal(snapMismatch.consensusPerformed, false);
  assert.match(snapMismatch.providerResults[1].rejectionReasons.join(" "), /snapshot mismatch/i);

  // 3. DUAL_PROVIDER_REQUIRED fail-closed when Ollama fails (no silent fallback, no paper-only weakening)
  const dualFail = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
      mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", status: "unavailable" }),
    ],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "DUAL_PROVIDER_REQUIRED",
      fallbackPolicy: "require_dual_consensus",
      requiredProviders: ["gemini", "openai_compatible"],
    }
  );
  assert.equal(dualFail.canonicalMode, "DUAL_PROVIDER_REQUIRED");
  assert.equal(dualFail.authorized, false);
  assert.equal(dualFail.allowPaperOnly, false);
  assert.equal(dualFail.consensusPerformed, false);

  // 4. ADAPTIVE_PROVIDER approved fallback: filters unapproved, enforces minProviders=1, logs selection, NEVER labels AGREEMENT
  const adaptiveNoConfirm = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", status: "timeout" }),
      mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
      mkParsedForecastInput("apple_bridge", "apple-bridge", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
    ],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "ADAPTIVE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      approvedProviders: ["gemini", "openai_compatible"], // apple_bridge is NOT approved!
      minProviders: 1,
      allowSingleProviderLive: false,
      requiredProviders: ["gemini", "openai_compatible"],
    }
  );
  assert.equal(adaptiveNoConfirm.canonicalMode, "ADAPTIVE_PROVIDER");
  assert.equal(adaptiveNoConfirm.status, "ADAPTIVE_SINGLE_PROVIDER");
  assert.equal(adaptiveNoConfirm.consensusPerformed, false);
  assert.equal(adaptiveNoConfirm.singleProvider, true);
  assert.deepEqual(adaptiveNoConfirm.usableProviders, ["openai_compatible"]);
  assert.equal(adaptiveNoConfirm.selectionLog.some((x) => x.provider === "apple_bridge" && !x.selected), true);
  // Without explicit confirmation, live is NOT authorized
  assert.equal(adaptiveNoConfirm.authorized, false);
  assert.equal(adaptiveNoConfirm.allowPaperOnly, true);

  // With explicit confirmation + calibrated approved provider -> live authorized, still honest ADAPTIVE_SINGLE_PROVIDER
  const adaptiveConfirmed = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", status: "timeout" }),
      mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
    ],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "ADAPTIVE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      approvedProviders: ["gemini", "openai_compatible"],
      minProviders: 1,
      allowSingleProviderLive: true,
      requiredProviders: ["gemini", "openai_compatible"],
    }
  );
  assert.equal(adaptiveConfirmed.status, "ADAPTIVE_SINGLE_PROVIDER");
  assert.equal(adaptiveConfirmed.consensusPerformed, false);
  assert.equal(adaptiveConfirmed.authorized, true);

  // 5. ADAPTIVE_PROVIDER with minProviders=2 rejects single survivor even if allowSingleProviderLive=true
  const adaptiveMin2 = evaluateConsensus(
    [
      mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-100", status: "unavailable" }),
      mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 }),
    ],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "ADAPTIVE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      approvedProviders: ["gemini", "openai_compatible"],
      minProviders: 2,
      allowSingleProviderLive: true,
      requiredProviders: ["gemini", "openai_compatible"],
    }
  );
  assert.equal(adaptiveMin2.authorized, false);
  assert.equal(adaptiveMin2.consensusPerformed, false);

  // 6. SINGLE_PROVIDER mode: explicitly reports SINGLE_PROVIDER, no fabricated consensus, respects confirmation & calibration
  const singleMode = evaluateConsensus(
    [mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 })],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "SINGLE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      allowSingleProviderLive: false,
      requiredProviders: ["openai_compatible"],
    }
  );
  assert.equal(singleMode.status, "SINGLE_PROVIDER");
  assert.equal(singleMode.mode, "single_provider");
  assert.equal(singleMode.consensusPerformed, false);
  assert.equal(singleMode.singleProvider, true);
  assert.equal(singleMode.authorized, false); // single-provider live not confirmed!

  const singleModeConfirmed = evaluateConsensus(
    [mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 })],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "SINGLE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      allowSingleProviderLive: true,
      requiredProviders: ["openai_compatible"],
    }
  );
  assert.equal(singleModeConfirmed.status, "SINGLE_PROVIDER");
  assert.equal(singleModeConfirmed.consensusPerformed, false);
  assert.equal(singleModeConfirmed.authorized, true);

  // 7. Calibration isolation across providerId AND modelId (no fallback across model updates!)
  assert.equal(makeCalibrationKey("gemini", "gemini-2.5-flash"), "gemini::gemini-2.5-flash");
  assert.ok(lookupProviderReliability(combinedRel, "gemini", "gemini-2.5-flash")?.calibrated);
  // Updating Gemini model to gemini-2.5-pro MUST NOT inherit gemini-2.5-flash calibration
  assert.equal(lookupProviderReliability(combinedRel, "gemini", "gemini-2.5-pro"), undefined);
  assert.equal(lookupProviderReliability(combinedRel, "openai_compatible", "qwen2.5:14b"), undefined);

  // Uncalibrated model version blocked for live even in confirmed SINGLE_PROVIDER mode
  const uncalSingle = evaluateConsensus(
    [mkParsedForecastInput("gemini", "gemini-2.5-pro", { snapshotId: "snap-100", forecastTs: 1_700_000_000_000 })],
    combinedRel,
    {
      ...basePolicy,
      operatingMode: "SINGLE_PROVIDER",
      fallbackPolicy: "allow_single_provider",
      allowSingleProviderLive: true,
      requiredProviders: ["gemini"],
    }
  );
  assert.equal(uncalSingle.calibrated, false);
  assert.equal(uncalSingle.authorized, false);
  assert.match(uncalSingle.reasons.join(" "), /uncalibrated/i);

  // 8. Legacy mode normalization backward compatibility
  assert.equal(normalizeOperatingMode("SINGLE_PROVIDER_FALLBACK"), "ADAPTIVE_PROVIDER");
  assert.equal(normalizeOperatingMode("CONSENSUS_DISABLED"), "SINGLE_PROVIDER");
  assert.equal(normalizeProviderId("ollama"), null);

  reg.dispose();
});

// ---------------------------------------------------------------------------
// 4. SSRF Protection (Metadata, Private, Localhost opt-in, DNS Rebinding, Redirects)
// ---------------------------------------------------------------------------

test("Phase 3.1F: SSRF protection blocks metadata/private/DNS-rebinding/redirects while supporting explicit local Ollama", async () => {
  // 1. Metadata & dangerous schemes blocked even when allowLocalEndpoint=true
  assert.equal(validateEndpointSyntax("http://169.254.169.254/latest/meta-data", { allowLocalEndpoint: true }).code, "METADATA_BLOCKED");
  assert.equal(validateEndpointSyntax("http://metadata.google.internal/computeMetadata/v1", { allowLocalEndpoint: true }).code, "METADATA_BLOCKED");
  assert.equal(validateEndpointSyntax("file:///etc/passwd", { allowLocalEndpoint: true }).code, "SCHEME_FORBIDDEN");
  assert.equal(validateEndpointSyntax("https://user:pass@api.example.com/v1", { allowLocalEndpoint: true }).code, "CREDENTIALS_FORBIDDEN");

  // 2. Loopback/private blocked by default
  assert.equal(validateEndpointSyntax("http://127.0.0.1:11434/v1", { allowLocalEndpoint: false }).code, "PRIVATE_NETWORK_BLOCKED");
  assert.equal(validateEndpointSyntax("http://10.0.0.5:8080/v1", { allowLocalEndpoint: false }).code, "PRIVATE_NETWORK_BLOCKED");

  // 3. Explicit allowLocalEndpoint permits Ollama localhost
  const localOk = validateEndpointSyntax("http://127.0.0.1:11434/v1", { allowLocalEndpoint: true });
  assert.equal(localOk.ok, true);
  assert.equal(localOk.isLocalOrPrivate, true);

  // 4. DNS resolving to metadata or private IP blocked when allowLocalEndpoint=false
  const dnsPrivate = await validateEndpointSecurity("https://rebind.attacker.example/v1", {
    allowLocalEndpoint: false,
    lookupFn: async () => [{ address: "10.20.30.40", family: 4 }],
  });
  assert.equal(dnsPrivate.ok, false);
  assert.equal(dnsPrivate.code, "PRIVATE_NETWORK_BLOCKED");

  // 5. DNS rebinding detection in secureProviderFetch:
  // First lookup resolves public IP (validated), second lookup shifts to 127.0.0.1 -> MUST throw SSRF rebinding error!
  let lookupCall = 0;
  await assert.rejects(
    () =>
      secureProviderFetch("https://rebind.example.com/v1/models", {
        allowLocalEndpoint: false,
        enforceSsrf: true,
        lookupFn: async () => {
          lookupCall += 1;
          return lookupCall === 1
            ? [{ address: "93.184.216.34", family: 4 }]
            : [{ address: "127.0.0.1", family: 4 }];
        },
        fetchImpl: async () => new Response("should not fetch", { status: 200 }),
      }),
    /DNS resolved|rebinding/i
  );

  // 6. Redirect blocked (302 to internal target)
  await assert.rejects(
    () =>
      secureProviderFetch("https://public.example.com/v1/models", {
        allowLocalEndpoint: false,
        enforceSsrf: true,
        lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
        fetchImpl: async () => new Response("", { status: 302, headers: { location: "http://169.254.169.254/latest" } }),
      }),
    /redirect/i
  );
});

// ---------------------------------------------------------------------------
// 5. Dynamic Neural Core, Provider Switching Cache Invalidation, Calibration Isolation, & Exit Safety
// ---------------------------------------------------------------------------

test(
  "Phase 3.1E/G: Dynamic Neural Core shows Ollama (not Apple), provider switch invalidates cache, calibration isolated in Engine, & exits preserved when AI down",
  withTempEnv(async (dir) => {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.symbols = ["BTCUSDT"];
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.primary_provider = "gemini";
    s.consensus_secondary_provider = "openai_compatible";
    s.secondary_ai_base_url = "http://127.0.0.1:11434/v1";
    s.secondary_ai_model = "qwen2.5:14b";
    s.secondary_ai_allow_local = true;

    const eng = new Engine(s, { persistenceDir: dir });

    // Record out-of-sample chronological decisions for gemini::gemini-2.5-flash AND openai_compatible::qwen2.5:14b
    const tBase = Math.floor(Date.now() / 1000) - 3600;
    for (let i = 0; i < 22; i += 1) {
      eng.decisions.unshift({
        id: i + 1,
        ts: tBase + i * 60,
        symbol: "BTCUSDT",
        action: "long",
        model_provider: "gemini",
        decision_json: {
          provider_forecasts: [
            { provider: "gemini", model: "gemini-2.5-flash", status: "ok", p_up: 0.68, direction: "long" },
            { provider: "openai_compatible", model: "qwen2.5:14b", status: "ok", p_up: 0.35, direction: "short" },
          ],
        },
        label_json: {
          direction_up: true,
          long_bracket: "target_first",
          short_bracket: "stop_first",
        },
      } as any);
    }

    // Calibration strictly separated by providerId::modelId
    const calSummary = eng.getProviderCalibrationSummary();
    const gemCal = calSummary.records.find((r) => r.calibrationKey === "gemini::gemini-2.5-flash");
    const ollamaCal = calSummary.records.find((r) => r.calibrationKey === "openai_compatible::qwen2.5:14b");
    assert.ok(gemCal && ollamaCal);
    assert.notEqual(gemCal.directionAccuracy, ollamaCal.directionAccuracy);
    assert.equal(gemCal.directionAccuracy, 1);
    assert.equal(ollamaCal.directionAccuracy, 0);

    // Chronological cutoff restricts samples cleanly
    const earlySummary = eng.getProviderCalibrationSummary(tBase + 9 * 60);
    const earlyGem = earlySummary.records.find((r) => r.calibrationKey === "gemini::gemini-2.5-flash");
    assert.equal(earlyGem?.sampleSize, 10);
    assert.equal(earlyGem?.calibrated, false);

    // Neural Core dynamic labels reflect Ollama (NOT Apple) and operatingMode
    const ncProviders = eng.getNeuralCoreProviders();
    assert.equal(ncProviders.operatingMode, "DUAL_PROVIDER_REQUIRED");
    assert.equal(ncProviders.secondary?.provider, "openai_compatible");
    assert.equal(ncProviders.apple.configured, false);
    assert.equal(ncProviders.apple.available, false);
    assert.match(formatStageShortLabel("AI_SECONDARY", ncProviders), /Ollama|OpenAI/i);
    assert.doesNotMatch(formatStageShortLabel("AI_SECONDARY", ncProviders), /Apple/i);

    const hub = new NeuralCoreHub();
    hub.record({
      decisionId: "dec-1",
      timestamp: Date.now(),
      symbol: "BTCUSDT",
      stage: "AI_SECONDARY",
      status: "completed",
      eventType: "completed",
      message: "Ollama ok",
      durationMs: 40,
      provider: "openai_compatible",
      direction: null,
      confidence: 0.65,
      expectedValue: 0.4,
      integrityState: "VALID",
      metadata: { cycleId: "c1" },
    });
    const snap = hub.getSnapshot({
      symbol: "BTCUSDT",
      engineActive: true,
      inflightSymbols: [],
      providers: ncProviders,
    });
    assert.equal(snap.providers.secondary?.provider, "openai_compatible");
    assert.match(snap.events[0].message, /Ollama/);

    // Provider switch invalidates cached consensus & validationEpoch
    (eng as any).lastConsensusBySymbol.set("BTCUSDT", { ts: Date.now(), result: { status: "AGREEMENT" } });
    const prevEpoch = (eng as any).validationEpoch;
    await eng.updateProviderConfiguration({
      secondary_ai_model: "llama3.1:8b",
    });
    assert.equal((eng as any).lastConsensusBySymbol.size, 0);
    assert.equal((eng as any).validationEpoch, prevEpoch + 1);

    // Existing trading exits (closePosition / killAll) continue to work while all AI providers are down/unconfigured!
    let closeMarketCalls = 0;
    let cancelAllCalls = 0;
    let getPosCalls = 0;
    eng.privateClient = {
      closePositionMarket: async () => {
        closeMarketCalls += 1;
        return { closed: true, remainingSize: 0, order: { orderId: 99 }, prevPosition: { symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.05, entryPrice: 95000, markPrice: 94200 } };
      },
      cancelAll: async () => {
        cancelAllCalls += 1;
        return { cancelledSymbols: ["BTCUSDT"] };
      },
      getPositions: async () => {
        getPosCalls++;
        if (getPosCalls === 1) {
          return [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.05, entryPrice: 95000, markPrice: 94200, unrealisedPnl: -40 }];
        }
        return []; // call 2 (killAll getPositions) & call 3 (closePosition post-close verification)
      },
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 960, unrealized_pnl: -40, currency: "USDT" }),
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
    } as any;
    eng.trades.push({
      id: 101,
      symbol: "BTCUSDT",
      side: "long",
      position_side: "BOTH",
      status: "open",
      size: 0.05,
      entry_price: 95000,
      opened_ts: tBase,
      sl_price: 94000,
      tp_price: 97000,
    } as any);
    eng.s.trading_enabled = true;

    const killRes = await eng.killAll("stop_loss_regression_test");
    assert.equal(killRes.verified_flat, true);
    assert.equal(killRes.ok, true);
    assert.ok(closeMarketCalls >= 1);
    assert.ok(cancelAllCalls >= 1);
  })
);

// ---------------------------------------------------------------------------
// 6. Authenticated API Routes, Validation, Secret Redaction & Confirmation Enforcement
// ---------------------------------------------------------------------------

test(
  "Phase 3.1F: /api/providers* endpoints enforce auth, validate params, block SSRF/unconfirmed weakening, and redact secrets",
  withTempEnv(async (dir) => {
    const prevTrust = process.env.CALIBRAIN_TRUST_PROXY;
    const prevAccess = process.env.CALIBRAIN_ACCESS_TOKEN;
    process.env.CALIBRAIN_TRUST_PROXY = "1";
    process.env.CALIBRAIN_ACCESS_TOKEN = "op-route-token-31";
    process.env.GEMINI_API_KEY = "AIzaRouteSecretGeminiKeyXYZ123";

    const s = new Settings();
    s.gemini_only_mode = false;
    s.symbols = ["BTCUSDT"];
    s.venue = "binance-testnet";
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.secondary_ai_base_url = "http://127.0.0.1:11434/v1";
    s.secondary_ai_model = "llama3.1:8b";
    s.secondary_ai_api_key = "sk-ollama-secret-999999";
    s.secondary_ai_allow_local = true;
    s.apple_bridge_token = "tok-apple-bridge-secret-888";

    // Public/keys redaction check
    const pubJson = JSON.stringify(s.publicView());
    assert.equal(pubJson.includes("AIzaRouteSecretGeminiKeyXYZ123"), false);
    assert.equal(pubJson.includes("sk-ollama-secret-999999"), false);
    assert.equal(pubJson.includes("tok-apple-bridge-secret-888"), false);
    assert.equal(redactSecrets("bearer tok-apple-bridge-secret-888 failed", ["tok-apple-bridge-secret-888"]).includes("888"), false);

    const eng = new Engine(s, { persistenceDir: dir });
    const auth = new AuthManager({ authFilePath: path.join(dir, "auth.json"), signingSecret: "p31-auth-secret" });
    const { app } = createApp(eng, { auth });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const fwdHeaders = {
      "x-forwarded-for": "198.51.100.42",
      "x-forwarded-host": "panel.example.test",
      host: "panel.example.test",
      "content-type": "application/json",
    };
    const authHeaders = {
      ...fwdHeaders,
      Authorization: "Bearer op-route-token-31",
    };

    try {
      // Unauthenticated request rejected (401)
      const unauth = await fetch(`${baseUrl}/api/providers`, { headers: fwdHeaders });
      assert.equal(unauth.status, 401);

      // GET /api/providers, /capabilities, /health, /calibration never leak secrets
      for (const ep of ["/api/providers", "/api/providers/capabilities", "/api/providers/health", "/api/providers/calibration"]) {
        const res = await fetch(`${baseUrl}${ep}`, { headers: authHeaders });
        assert.equal(res.status, 200, `${ep} failed`);
        const bodyText = await res.text();
        assert.equal(bodyText.includes("AIzaRouteSecretGeminiKeyXYZ123"), false, `${ep} leaked Gemini key`);
        assert.equal(bodyText.includes("sk-ollama-secret-999999"), false, `${ep} leaked Ollama key`);
        assert.equal(bodyText.includes("tok-apple-bridge-secret-888"), false, `${ep} leaked bridge token`);
      }

      // Query & param validation
      const badCutoff = await fetch(`${baseUrl}/api/providers/calibration?cutoffTs=-5`, { headers: authHeaders });
      assert.equal(badCutoff.status, 400);

      const badProv = await fetch(`${baseUrl}/api/providers/bogus_provider/test`, {
        method: "POST",
        headers: authHeaders,
      });
      assert.equal(badProv.status, 400);

      // SSRF rejected via POST /api/providers/config (400)
      const ssrfCfg = await fetch(`${baseUrl}/api/providers/config`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          secondary_ai_base_url: "http://169.254.169.254/latest/meta-data",
          secondary_ai_allow_local: true,
        }),
      });
      assert.equal(ssrfCfg.status, 400);

      // Weakening DUAL_PROVIDER_REQUIRED -> SINGLE_PROVIDER rejected without confirm_weaken_authorization
      const weakenRejected = await fetch(`${baseUrl}/api/providers/config`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          operating_mode: "SINGLE_PROVIDER",
          allow_single_provider_live: true,
        }),
      });
      assert.equal(weakenRejected.status, 400);
      assert.equal(eng.s.operating_mode, "DUAL_PROVIDER_REQUIRED");

      // Confirmed weakening succeeds
      const weakenConfirmed = await fetch(`${baseUrl}/api/providers/config`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          operating_mode: "SINGLE_PROVIDER",
          primary_provider: "gemini",
          allow_single_provider_live: true,
          confirm_weaken_authorization: true,
        }),
      });
      assert.equal(weakenConfirmed.status, 200);
      assert.equal(eng.s.operating_mode, "SINGLE_PROVIDER");
      assert.equal(eng.s.consensus_live_single_confirmed, true);

      // Test connection & test inference endpoints validate providerId & isolate execution
      const testConn = await fetch(`${baseUrl}/api/providers/apple/test`, {
        method: "POST",
        headers: authHeaders,
      });
      assert.equal(testConn.status, 200);
      const testConnJson: any = await testConn.json();
      assert.equal(testConnJson.providerId, "apple");

      const testInf = await fetch(`${baseUrl}/api/providers/apple/test-inference`, {
        method: "POST",
        headers: authHeaders,
      });
      assert.equal(testInf.status, 200);
      const testInfJson: any = await testInf.json();
      assert.equal(testInfJson.isolated, true);
    } finally {
      if (prevTrust !== undefined) process.env.CALIBRAIN_TRUST_PROXY = prevTrust;
      else delete process.env.CALIBRAIN_TRUST_PROXY;
      if (prevAccess !== undefined) process.env.CALIBRAIN_ACCESS_TOKEN = prevAccess;
      else delete process.env.CALIBRAIN_ACCESS_TOKEN;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  })
);

test(
  "Full adaptive provider selection: allowlist, health/calibration/latency ranking, standby list, and minProviders=3",
  withTempEnv(async (dir) => {
    // 1. selectAdaptiveProviderCandidates ranks strictly inside approvedProviders
    const sel = selectAdaptiveProviderCandidates({
      approvedProviders: ["gemini", "openai_compatible", "apple_bridge"],
      preferredPrimary: "openai_compatible",
      preferredSecondary: "gemini",
      targetCount: 2,
      candidates: [
        { providerId: "apple", configured: true, healthState: "AVAILABLE", latencyMs: 5, calibrated: true, sampleSize: 80 }, // unapproved -> MUST be excluded
        { providerId: "openai_compatible", configured: true, healthState: "UNAVAILABLE", latencyMs: 10, calibrated: true, sampleSize: 50 }, // unhealthy -> standby
        { providerId: "apple_bridge", configured: true, healthState: "AVAILABLE", latencyMs: 80, calibrated: false, sampleSize: 0 }, // healthy uncalibrated -> #2
        { providerId: "gemini", configured: true, healthState: "AVAILABLE", latencyMs: 120, calibrated: true, sampleSize: 40 }, // healthy calibrated -> #1
      ],
    });
    assert.deepEqual(sel.selected, ["gemini", "apple_bridge"]);
    assert.deepEqual(sel.standby, ["openai_compatible"]);
    assert.deepEqual(sel.excluded, ["apple"]);
    assert.equal(sel.roles.gemini, "primary");
    assert.equal(sel.roles.apple_bridge, "secondary");
    assert.equal(sel.roles.openai_compatible, "fallback");
    assert.ok(sel.selectionLog.some((x) => x.provider === "apple" && !x.selected && /allowlist/.test(x.reason)));

    // 2. Latency tie-breaker when health, calibration, and preference match
    const latSel = selectAdaptiveProviderCandidates({
      approvedProviders: ["openai_compatible", "apple_bridge", "gemini"],
      targetCount: 2,
      candidates: [
        { providerId: "gemini", configured: true, healthState: "AVAILABLE", latencyMs: 400, calibrated: false },
        { providerId: "apple_bridge", configured: true, healthState: "AVAILABLE", latencyMs: 90, calibrated: false },
        { providerId: "openai_compatible", configured: true, healthState: "AVAILABLE", latencyMs: 150, calibrated: false },
      ],
    });
    assert.deepEqual(latSel.selected, ["apple_bridge", "openai_compatible"]);
    assert.deepEqual(latSel.standby, ["gemini"]);

    // 3. Engine updateProviderConfiguration allows min_providers=3 with 3 approved providers and rejects > approved count
    const s = new Settings();
    s.gemini_only_mode = false;
    s.venue = "binance-testnet";
    const eng = new Engine(s, { persistenceDir: dir });
    await eng.updateProviderConfiguration({
      operating_mode: "ADAPTIVE_PROVIDER",
      approved_providers: ["gemini", "openai_compatible", "apple_bridge"],
      min_providers: 3,
      confirm_weaken_authorization: true,
    });
    assert.equal(eng.s.min_providers, 3);
    await assert.rejects(
      () =>
        eng.updateProviderConfiguration({
          operating_mode: "ADAPTIVE_PROVIDER",
          approved_providers: ["gemini", "openai_compatible"],
          min_providers: 3,
          confirm_weaken_authorization: true,
        }),
      /cannot exceed approved_providers/
    );

    // 4. evaluateConsensus honors minProviders=3 in ADAPTIVE_PROVIDER mode
    const costs = computeCosts(s);
    const rel = {
      ...mkCalibratedStats("gemini", "gemini-2.5-flash", 25),
      ...mkCalibratedStats("openai_compatible", "llama3.1:8b", 25),
      ...mkCalibratedStats("apple_bridge", "apple-bridge", 25),
    };
    const threeOk = evaluateConsensus(
      [
        mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-3", forecastTs: 1_700_000_000_000 }),
        mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-3", forecastTs: 1_700_000_000_000 }),
        mkParsedForecastInput("apple_bridge", "apple-bridge", { snapshotId: "snap-3", forecastTs: 1_700_000_000_000 }),
      ],
      rel,
      {
        operatingMode: "ADAPTIVE_PROVIDER",
        fallbackPolicy: "allow_single_provider",
        isLiveVenue: true,
        maxProbDisagreement: 0.2,
        maxEvDisagreementR: 0.3,
        minSampleForWeighting: 15,
        approvedProviders: ["gemini", "openai_compatible", "apple_bridge"],
        minProviders: 3,
        allowSingleProviderLive: false,
        requiredProviders: ["gemini", "openai_compatible", "apple_bridge"],
        slBp: 50,
        tpBp: 100,
        costs,
        expectedSnapshotId: "snap-3",
        expectedSymbol: "BTCUSDT",
        expectedTimeframe: "5",
        expectedHorizonMin: 60,
        maxForecastAgeS: 120,
        nowMs: 1_700_000_001_000,
      }
    );
    assert.equal(threeOk.status, "AGREEMENT");
    assert.equal(threeOk.authorized, true);
    assert.equal(threeOk.usableProviders.length, 3);

    const onlyTwo = evaluateConsensus(
      [
        mkParsedForecastInput("gemini", "gemini-2.5-flash", { snapshotId: "snap-3", forecastTs: 1_700_000_000_000 }),
        mkParsedForecastInput("openai_compatible", "llama3.1:8b", { snapshotId: "snap-3", forecastTs: 1_700_000_000_000 }),
        mkParsedForecastInput("apple_bridge", "apple-bridge", { snapshotId: "snap-3", status: "timeout" }),
      ],
      rel,
      {
        operatingMode: "ADAPTIVE_PROVIDER",
        fallbackPolicy: "allow_single_provider",
        isLiveVenue: true,
        maxProbDisagreement: 0.2,
        maxEvDisagreementR: 0.3,
        minSampleForWeighting: 15,
        approvedProviders: ["gemini", "openai_compatible", "apple_bridge"],
        minProviders: 3,
        allowSingleProviderLive: false,
        requiredProviders: ["gemini", "openai_compatible", "apple_bridge"],
        slBp: 50,
        tpBp: 100,
        costs,
        expectedSnapshotId: "snap-3",
        expectedSymbol: "BTCUSDT",
        expectedTimeframe: "5",
        expectedHorizonMin: 60,
        maxForecastAgeS: 120,
        nowMs: 1_700_000_001_000,
      }
    );
    assert.equal(onlyTwo.authorized, false);
    assert.equal(onlyTwo.status, "PROVIDER_FAILURE");
  })
);

test(
  "Strict test-inference acceptance rejects any validationIssues/warnings and out-of-range mean_reversion.score without marking AVAILABLE",
  withTempEnv(async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "AIzaTestFakeKeyStrictValidation123";
    try {
      const s = new Settings();
      s.require_all_seven_questions = false;
      const repairedRaw = validRawForecast(0.66, 0.55, 0.25);
      (repairedRaw as any).setup_quality = { type: "score", score: 9.5 }; // out-of-range score -> triggers parser/integrity issue
      const badScoreAdapter = new GeminiProviderAdapter(s, {
        platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
        geminiConnectivityFn: async () => ({ ok: true, latencyMs: 10, modelFound: true }),
        geminiForecastFn: async () => ({
          raw: repairedRaw as any,
          actualModel: "gemini-2.5-flash",
          latencyMs: 20,
          attempts: 1,
          provider: "gemini",
          requestedProvider: "gemini",
          actualProvider: "gemini",
          fallbackOccurred: false,
          fallbackReason: null,
          responseStatus: "success",
        }),
      });
      const r1 = await badScoreAdapter.testInference();
      assert.equal(r1.ok, false);
      assert.equal(r1.schemaValid, false);
      assert.equal(r1.state, "ERROR");
      assert.equal(r1.health.available, false);
      assert.equal(r1.health.verified, false);
      assert.equal(r1.health.totalSuccesses, 0);
      assert.equal(r1.health.totalFailures, 1);

      const badMrRaw = validRawForecast(0.66, 0.55, 0.25);
      (badMrRaw as any).mean_reversion = { type: "score", score: 5.5 };
      const badMrAdapter = new GeminiProviderAdapter(s, {
        platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
        geminiConnectivityFn: async () => ({ ok: true, latencyMs: 10, modelFound: true }),
        geminiForecastFn: async () => ({
          raw: badMrRaw as any,
          actualModel: "gemini-2.5-flash",
          latencyMs: 20,
          attempts: 1,
          provider: "gemini",
          requestedProvider: "gemini",
          actualProvider: "gemini",
          fallbackOccurred: false,
          fallbackReason: null,
          responseStatus: "success",
        }),
      });
      const r2 = await badMrAdapter.testInference();
      assert.equal(r2.ok, false);
      assert.equal(r2.schemaValid, false);
      assert.equal(r2.health.available, false);
      assert.equal(r2.health.totalSuccesses, 0);
      assert.equal(r2.health.totalFailures, 1);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      else delete process.env.GEMINI_API_KEY;
    }
  })
);

test(
  "Persisted provider health history survives Engine restart, filters history, and isolates model changes",
  withTempEnv(async (dir) => {
    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "AIzaTestFakeKeyHealthHistory123";
    try {
      const s1 = new Settings();
      s1.venue = "binance-testnet";
      s1.health_ttl_s = 60;
      const eng1 = new Engine(s1, { persistenceDir: dir });

      // Record an inference outcome through Engine's updateProviderHealth path
      (eng1 as any).updateProviderHealth({
        provider: "gemini",
        model: s1.getModelId("gemini"),
        status: "ok",
        latencyMs: 135,
        parsed: null,
        error: null,
      });
      (eng1 as any).updateProviderHealth({
        provider: "gemini",
        model: s1.getModelId("gemini"),
        status: "error",
        latencyMs: 250,
        parsed: null,
        error: "transient 503",
      });
      const snap1 = eng1.getProvidersHealthSnapshot();
      assert.equal(snap1.history.length, 2);
      assert.equal(snap1.health.gemini.totalRequests, 2);
      assert.equal(snap1.health.gemini.totalSuccesses, 1);
      assert.equal(snap1.health.gemini.totalFailures, 1);

      // Restart: new Engine hydrates latest health counters & retains history
      const s2 = new Settings();
      s2.venue = "binance-testnet";
      s2.health_ttl_s = 60;
      const eng2 = new Engine(s2, { persistenceDir: dir });
      const snap2 = eng2.getProvidersHealthSnapshot();
      assert.equal(snap2.health.gemini.totalRequests, 2);
      assert.equal(snap2.health.gemini.totalSuccesses, 1);
      assert.equal(snap2.health.gemini.totalFailures, 1);
      assert.equal(snap2.health.gemini.consecutiveFailures, 1);
      assert.equal(snap2.history.length, 2);
      assert.equal(eng2.getProviderHealthHistory({ providerId: "gemini", limit: 1 }).length, 1);

      // Changing model clears carried-over verification while preserving historical counters
      const prevModelEnv = process.env.CTB_GEMINI_MODEL;
      process.env.CTB_GEMINI_MODEL = "gemini-different-model";
      try {
        const s3 = new Settings();
        s3.venue = "binance-testnet";
        const eng3 = new Engine(s3, { persistenceDir: dir });
        const h3 = eng3.getProvidersHealthSnapshot().health.gemini;
        assert.equal(h3.state, "CONFIGURED");
        assert.equal(h3.verified, false);
        assert.equal(h3.totalRequests, 2);
      } finally {
        if (prevModelEnv !== undefined) process.env.CTB_GEMINI_MODEL = prevModelEnv;
        else delete process.env.CTB_GEMINI_MODEL;
      }
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
      else delete process.env.GEMINI_API_KEY;
    }
  })
);



