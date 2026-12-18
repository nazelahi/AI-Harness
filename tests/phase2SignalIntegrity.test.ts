import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeExploration,
  classifyIntegrityState,
  evaluateForecastCoherence,
  validateSevenQuestionForecast,
} from "../server/signalIntegrity.ts";

function validSevenQuestions(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    long_bracket: { type: "choice", probs: { target_first: 0.55, stop_first: 0.30, neither: 0.15 } },
    short_bracket: { type: "choice", probs: { target_first: 0.25, stop_first: 0.60, neither: 0.15 } },
    return_distribution: {
      type: "choice",
      probs: {
        huge_down: 0.03,
        big_down: 0.05,
        small_down: 0.17,
        flat: 0.20,
        small_up: 0.35,
        big_up: 0.15,
        huge_up: 0.05,
      },
    },
    direction: { type: "noul", p: 0.68 },
    big_move: { type: "noul", p: 0.65 },
    mean_reversion: { type: "noul", p: 0.3 },
    setup_quality: { type: "score", score: 3.1 },
    ...overrides,
  };
}

test("Phase 2.1: validateSevenQuestionForecast catches missing dims, non-finite probs, and sum errors", () => {
  const clean = validateSevenQuestionForecast(validSevenQuestions());
  assert.equal(clean.ok, true);
  assert.equal(clean.missingCore.length, 0);
  assert.equal(clean.missingOptional.length, 0);

  const badSum = validateSevenQuestionForecast(
    validSevenQuestions({ long_bracket: { probs: { target_first: 0.7, stop_first: 0.5, neither: 0.2 } } })
  );
  assert.equal(badSum.ok, false);
  assert.ok(badSum.sumErrors.some((e) => e.startsWith("long_bracket_sum=")));

  const nanProb = validateSevenQuestionForecast(validSevenQuestions({ direction: { p: NaN } }));
  assert.equal(nanProb.ok, false);
  assert.ok(nanProb.invalidValues.some((e) => e.startsWith("direction.p=")));

  const missingOpt = validateSevenQuestionForecast(
    validSevenQuestions({ return_distribution: undefined, mean_reversion: undefined })
  );
  assert.equal(missingOpt.ok, true);
  assert.deepEqual(missingOpt.missingOptional.sort(), ["mean_reversion", "return_distribution"]);
});

test("Phase 2.2 & 2.3: coherence checks drive VALID | CAUTION | RESTRICTED | INVALID integrity state machine", () => {
  const vOk = validateSevenQuestionForecast(validSevenQuestions());

  // Clean forecast -> VALID
  const cohValid = evaluateForecastCoherence({
    lbUsed: { target_first: 0.55, stop_first: 0.30, neither: 0.15 },
    sbUsed: { target_first: 0.25, stop_first: 0.60, neither: 0.15 },
    evLongRaw: 0.25,
    evShortRaw: -0.45,
    pUpUsed: 0.68,
    pBigRaw: 0.65,
    mirrorAgree: true,
  });
  const decValid = classifyIntegrityState(vOk, cohValid);
  assert.equal(decValid.state, "VALID");
  assert.equal(decValid.allowLiveNormal, true);
  assert.equal(decValid.evMarginMultiplier, 1.0);

  // Mirror disagreement alone -> CAUTION with stricter EV margin
  const cohCaution = evaluateForecastCoherence({
    lbUsed: { target_first: 0.55, stop_first: 0.30, neither: 0.15 },
    sbUsed: { target_first: 0.25, stop_first: 0.60, neither: 0.15 },
    evLongRaw: 0.25,
    evShortRaw: -0.45,
    pUpUsed: 0.68,
    pBigRaw: 0.65,
    mirrorAgree: false,
  });
  const decCaution = classifyIntegrityState(vOk, cohCaution);
  assert.equal(decCaution.state, "CAUTION");
  assert.ok(decCaution.flags.includes("mirror_disagreement"));
  assert.ok(decCaution.evMarginMultiplier > 1);
  assert.equal(decCaution.allowLiveNormal, true);

  // mutual_target_first (0.55 & 0.55) -> RESTRICTED (no live entry, paper only)
  const cohRestricted = evaluateForecastCoherence({
    lbUsed: { target_first: 0.55, stop_first: 0.30, neither: 0.15 },
    sbUsed: { target_first: 0.55, stop_first: 0.30, neither: 0.15 },
    evLongRaw: 0.1,
    evShortRaw: 0.1,
    pUpUsed: 0.52,
    pBigRaw: 0.6,
    mirrorAgree: true,
  });
  const decRestricted = classifyIntegrityState(vOk, cohRestricted);
  assert.equal(decRestricted.state, "RESTRICTED");
  assert.ok(decRestricted.flags.includes("mutual_target_first"));
  assert.ok(decRestricted.flags.includes("dual_positive_raw_ev"));
  assert.equal(decRestricted.allowLiveNormal, false);
  assert.equal(decRestricted.allowLiveExperimental, false);
  assert.equal(decRestricted.allowPaperExperimental, true);

  // Impossible mutual target_first (0.7 & 0.7) -> INVALID (never authorize anything)
  const cohInvalid = evaluateForecastCoherence({
    lbUsed: { target_first: 0.7, stop_first: 0.2, neither: 0.1 },
    sbUsed: { target_first: 0.7, stop_first: 0.2, neither: 0.1 },
    evLongRaw: 0.4,
    evShortRaw: 0.4,
    pUpUsed: 0.8,
    pBigRaw: 0.05,
    mirrorAgree: false,
  });
  const decInvalid = classifyIntegrityState(vOk, cohInvalid);
  assert.equal(decInvalid.state, "INVALID");
  assert.equal(decInvalid.allowLiveNormal, false);
  assert.equal(decInvalid.allowLiveExperimental, false);
  assert.equal(decInvalid.allowPaperExperimental, false);
  assert.ok(decInvalid.flags.includes("big_move_below_stop_prob"));
  assert.ok(decInvalid.flags.includes("impossible_probability_combo"));

  // Direction vs bracket conflict flag detected
  const cohConflict = evaluateForecastCoherence({
    lbUsed: { target_first: 0.2, stop_first: 0.6, neither: 0.2 },
    sbUsed: { target_first: 0.55, stop_first: 0.25, neither: 0.2 },
    evLongRaw: -0.4,
    evShortRaw: 0.2,
    pUpUsed: 0.75,
    pBigRaw: 0.7,
    mirrorAgree: true,
  });
  assert.ok(cohConflict.flags.includes("direction_bracket_conflict"));

  // Invalid validation result always forces INVALID
  const badVal = validateSevenQuestionForecast(validSevenQuestions({ direction: { p: 1.5 } }));
  assert.equal(classifyIntegrityState(badVal, cohValid).state, "INVALID");
});

test("Phase 2.5: exploration cannot authorize live trades with negative EV, missing opt-in, RESTRICTED, or INVALID states", () => {
  const base = {
    explorationMode: true,
    explorationLiveAuthorized: false,
    isLiveVenue: true,
    integrityState: "VALID" as const,
    bestEv: -0.05,
    evLong: -0.05,
    evShort: -0.25,
    minLeanR: 0.05,
    safetyReasons: [] as string[],
    alphaReasonsCount: 1,
    exploreRiskPct: 0.1,
    normalRiskPct: 0.5,
  };

  // Default live exploration blocked (paper default)
  assert.equal(authorizeExploration(base).authorized, false);

  // Even WITH explicit opt-in, negative EV MUST block live exploration!
  const negEv = authorizeExploration({ ...base, explorationLiveAuthorized: true, bestEv: -0.05 });
  assert.equal(negEv.authorized, false);
  assert.match(negEv.reason, /negative\/zero net EV/i);

  // RESTRICTED blocked on live venue
  const restricted = authorizeExploration({
    ...base,
    explorationLiveAuthorized: true,
    integrityState: "RESTRICTED",
    bestEv: 0.08,
    evLong: 0.08,
    evShort: -0.1,
  });
  assert.equal(restricted.authorized, false);

  // INVALID blocked everywhere (even paper)
  const invalidPaper = authorizeExploration({
    ...base,
    isLiveVenue: false,
    integrityState: "INVALID",
    bestEv: 0.1,
    evLong: 0.1,
    evShort: -0.1,
  });
  assert.equal(invalidPaper.authorized, false);

  // Positive EV + explicit live opt-in + VALID state -> authorized with separate exploreRiskPct budget
  const okLive = authorizeExploration({
    ...base,
    explorationLiveAuthorized: true,
    bestEv: 0.08,
    evLong: 0.08,
    evShort: -0.1,
  });
  assert.equal(okLive.authorized, true);
  assert.equal(okLive.mode, "live_experimental");
  assert.equal(okLive.riskPct, 0.1);
});
