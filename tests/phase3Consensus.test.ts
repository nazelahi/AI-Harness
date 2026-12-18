import assert from "node:assert/strict";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { computeCosts } from "../server/quant.ts";
import {
  computeProviderReliability,
  evaluateConsensus,
  runIndependentConsensusForecast,
  type ProviderForecastInput,
} from "../server/consensus.ts";

function mkForecast(
  provider: string,
  lbTf: number,
  sbTf: number,
  pUp: number,
  status: ProviderForecastInput["status"] = "ok",
  extra: Record<string, any> = {}
): ProviderForecastInput {
  if (status !== "ok") {
    return { provider, status, latencyMs: 50, parsed: null, error: status };
  }
  return {
    provider,
    model: `${provider}-test`,
    status: "ok",
    latencyMs: 120,
    parsed: {
      long_bracket: { type: "choice", probs: { target_first: lbTf, stop_first: Number((0.85 - lbTf).toFixed(4)), neither: 0.15 } },
      short_bracket: { type: "choice", probs: { target_first: sbTf, stop_first: Number((0.85 - sbTf).toFixed(4)), neither: 0.15 } },
      return_distribution: {
        type: "choice",
        probs: {
          huge_down: 0.05,
          big_down: 0.1,
          small_down: 0.15,
          flat: 0.2,
          small_up: 0.25,
          big_up: 0.15,
          huge_up: 0.1,
        },
      },
      direction: { type: "noul", p: pUp },
      big_move: { type: "noul", p: 0.7 },
      mean_reversion: { type: "noul", p: 0.3 },
      setup_quality: { type: "score", score: 3.0 },
      ...extra,
    },
  };
}

function mkPolicy(overrides: Record<string, any> = {}) {
  const s = new Settings();
  s.entry_mode = "taker";
  s.taker_fee_bp = 5;
  s.slippage_bp = 2;
  return {
    fallbackPolicy: "paper_only_single_provider" as const,
    isLiveVenue: true,
    maxProbDisagreement: 0.2,
    maxEvDisagreementR: 0.4,
    minSampleForWeighting: 20,
    slBp: 50,
    tpBp: 100,
    costs: computeCosts(s),
    ...overrides,
  };
}

test("Phase 3: all 9 multi-provider consensus & fallback scenarios", async () => {
  const relEmpty = computeProviderReliability([], 20);

  // 1. Both providers agree
  const agree = evaluateConsensus(
    [mkForecast("gemini", 0.55, 0.25, 0.68), mkForecast("apple", 0.52, 0.28, 0.64)],
    relEmpty,
    mkPolicy()
  );
  assert.equal(agree.mode, "dual_consensus");
  assert.equal(agree.directionAgreement, true);
  assert.equal(agree.consensusDirection, "long");
  assert.equal(agree.authorized, true);
  assert.equal(agree.integrityImpact, "none");

  // 2. Providers strongly disagree on direction -> blocked for live, restricted
  const disagree = evaluateConsensus(
    [mkForecast("gemini", 0.6, 0.2, 0.75), mkForecast("apple", 0.2, 0.6, 0.25)],
    relEmpty,
    mkPolicy()
  );
  assert.equal(disagree.mode, "dual_consensus");
  assert.equal(disagree.directionAgreement, false);
  assert.equal(disagree.authorized, false);
  assert.equal(disagree.integrityImpact, "restricted");

  // 3. Gemini unavailable -> single-provider fallback (Apple), paper-only blocks live
  const noGem = evaluateConsensus(
    [mkForecast("gemini", 0, 0, 0, "unavailable"), mkForecast("apple", 0.55, 0.25, 0.68)],
    relEmpty,
    mkPolicy({ fallbackPolicy: "paper_only_single_provider", isLiveVenue: true })
  );
  assert.equal(noGem.mode, "single_provider_fallback");
  assert.deepEqual(noGem.usableProviders, ["apple"]);
  assert.equal(noGem.authorized, false);
  assert.equal(noGem.allowPaperOnly, true);

  // 4. Apple unavailable -> explicit require_dual_consensus rejects
  const noAppleStrict = evaluateConsensus(
    [mkForecast("gemini", 0.55, 0.25, 0.68), mkForecast("apple", 0, 0, 0, "unavailable")],
    relEmpty,
    mkPolicy({ fallbackPolicy: "require_dual_consensus" })
  );
  assert.equal(noAppleStrict.mode, "single_provider_fallback");
  assert.equal(noAppleStrict.authorized, false);
  assert.equal(noAppleStrict.allowPaperOnly, false);

  // 5. One provider times out -> allow_single_provider permits with caution
  const timeoutFb = evaluateConsensus(
    [mkForecast("gemini", 0.55, 0.25, 0.68), mkForecast("apple", 0, 0, 0, "timeout")],
    relEmpty,
    mkPolicy({ fallbackPolicy: "allow_single_provider" })
  );
  assert.equal(timeoutFb.mode, "single_provider_fallback");
  assert.equal(timeoutFb.authorized, true);
  assert.equal(timeoutFb.integrityImpact, "caution");

  // 6. One provider returns malformed forecast -> treated as invalid_forecast
  const malformed = evaluateConsensus(
    [
      mkForecast("gemini", 0.55, 0.25, 0.68),
      mkForecast("apple", 0.9, 0.2, NaN),
    ],
    relEmpty,
    mkPolicy({ fallbackPolicy: "paper_only_single_provider", isLiveVenue: false })
  );
  assert.equal(malformed.mode, "single_provider_fallback");
  assert.equal(malformed.unavailableOrFailed[0].status, "invalid_forecast");
  assert.equal(malformed.authorized, true); // paper venue allowed

  // 7. One provider returns extreme probability disagreement despite same direction
  const extremeDiff = evaluateConsensus(
    [mkForecast("gemini", 0.80, 0.1, 0.90), mkForecast("apple", 0.45, 0.30, 0.52)],
    relEmpty,
    mkPolicy({ maxProbDisagreement: 0.2 })
  );
  assert.equal(extremeDiff.directionAgreement, true);
  assert.equal(extremeDiff.authorized, false);
  assert.ok((extremeDiff.probabilityDisagreement ?? 0) > 0.2);

  // 8. Both providers fail -> no_valid_forecast, invalid
  const bothFail = evaluateConsensus(
    [mkForecast("gemini", 0, 0, 0, "error"), mkForecast("apple", 0, 0, 0, "unavailable")],
    relEmpty,
    mkPolicy()
  );
  assert.equal(bothFail.mode, "no_valid_forecast");
  assert.equal(bothFail.authorized, false);
  assert.equal(bothFail.integrityImpact, "invalid");

  // 9. Independent parallel execution isolates snapshot and enforces timeout
  const seenSnapshots: any[] = [];
  const rawResults = await runIndependentConsensusForecast(
    { symbol: "BTCUSDT", price: 50000 },
    [
      {
        provider: "gemini",
        available: true,
        forecast: async (snap) => {
          snap.price = 99999; // mutate local clone; must NOT leak to apple!
          seenSnapshots.push({ p: "gemini", price: 50000 });
          return mkForecast("gemini", 0.55, 0.25, 0.68).parsed!;
        },
      },
      {
        provider: "apple",
        available: true,
        forecast: async (snap) => {
          seenSnapshots.push({ p: "apple", price: snap.price });
          return mkForecast("apple", 0.52, 0.28, 0.64).parsed!;
        },
      },
    ],
    2000
  );
  assert.equal(seenSnapshots.find((x) => x.p === "apple")?.price, 50000, "providers must get isolated snapshots");
  assert.equal(rawResults.filter((r) => r.status === "ok").length, 2);
});

test("Phase 3: computeProviderReliability distinguishes insufficient_evidence vs empirical weighting", () => {
  const smallObs = Array.from({ length: 5 }, (_, i) => ({
    provider: "gemini",
    predictedPUp: 0.7,
    actualUp: (i % 2 === 0 ? 1 : 0) as 0 | 1,
    predictedSide: "long" as const,
    sideWon: (i % 2 === 0 ? 1 : 0) as 0 | 1,
    responded: true,
  }));
  const relSmall = computeProviderReliability(smallObs, 20);
  assert.equal(relSmall.gemini.status, "insufficient_evidence");
  assert.equal(relSmall.gemini.brierScore, null);
  assert.equal(relSmall.gemini.weight, 1.0);

  const largeObs = [
    ...Array.from({ length: 25 }, () => ({
      provider: "gemini",
      predictedPUp: 0.85,
      actualUp: 1 as const,
      predictedSide: "long" as const,
      sideWon: 1 as const,
      responded: true,
    })),
    ...Array.from({ length: 25 }, () => ({
      provider: "apple",
      predictedPUp: 0.85,
      actualUp: 0 as const,
      predictedSide: "short" as const,
      sideWon: 0 as const,
      responded: true,
    })),
  ];
  const relLarge = computeProviderReliability(largeObs, 20);
  assert.equal(relLarge.gemini.status, "sufficient");
  assert.equal(relLarge.apple.status, "sufficient");
  assert.ok(relLarge.gemini.weight > relLarge.apple.weight, "more accurate provider receives higher weight");
  assert.equal(relLarge.gemini.longWinRate, 1);
  assert.equal(relLarge.apple.shortWinRate, 0);
});
