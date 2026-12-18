import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMultipleTestingControls,
  buildChronologicalSplits,
  buildSegmentedValidationReport,
  computePerformanceMetrics,
  evaluateEdgeExpiration,
  walkForwardCalibrate,
  type ValidationObservation,
} from "../server/validation.ts";

function makeObs(n: number, netRPattern: (i: number) => number): ValidationObservation[] {
  const baseTs = 1_700_000_000;
  return Array.from({ length: n }, (_, i) => {
    const ts = baseTs + i * 600;
    const endTs = ts + 900; // overlaps 1 neighbor
    const r = netRPattern(i);
    const side = i % 2 === 0 ? "long" : "short";
    return {
      id: i + 1,
      ts,
      endTs,
      symbol: "BTCUSDT",
      timeframe: "5",
      regime: "trend",
      strategyId: "default-v1",
      provider: "gemini",
      side,
      predictedPUp: r > 0 ? 0.65 : 0.4,
      actualUp: r > 0 ? 1 : 0,
      basePUp: 0.5,
      netR: r,
      executed: true,
    };
  });
}

test("Phase 4: chronological splits enforce purging, embargo, zero overlap, and deterministic SHA-256 hash", () => {
  const obs = makeObs(100, (i) => (i % 3 === 0 ? -1 : 1.2));
  const s1 = buildChronologicalSplits(obs, { embargoSec: 300 });
  const s2 = buildChronologicalSplits(obs, { embargoSec: 300 });
  assert.equal(s1.datasetHash, s2.datasetHash);
  assert.equal(s1.overlapDetected, false);
  assert.ok(s1.training.purgedBeforeBoundary > 0, "boundary-crossing labels must be purged");
  assert.ok(s1.validation.count > 0);
  assert.ok(s1.oos.count > 0);
  const sWide = buildChronologicalSplits(obs, { embargoSec: 1200 });
  assert.equal(sWide.overlapDetected, false);
  assert.equal(sWide.training.purgedBeforeBoundary, 0);
});

test("Phase 4: walkForwardCalibrate uses strictly past-only purged training rows", () => {
  const obs = makeObs(60, (i) => (i % 2 === 0 ? 1.5 : -0.8));
  const folds = walkForwardCalibrate(obs, 4, 15);
  assert.ok(folds.length >= 3);
  for (const f of folds) {
    assert.ok(f.trainEndTs < f.evalStartTs, `fold ${f.fold} must have zero future leakage`);
    assert.ok(f.learnedWeight >= 0 && f.learnedWeight <= 1);
  }
});

test("Phase 4: metrics report INSUFFICIENT_EVIDENCE on small samples and full stats on sufficient samples", () => {
  const small = makeObs(8, () => 1.0);
  const mSmall = computePerformanceMetrics("SMALL", small, { minSamples: 25 });
  assert.equal(mSmall.status, "INSUFFICIENT_EVIDENCE");
  assert.equal(mSmall.expectancyR, null);
  assert.equal(mSmall.sharpeRatio, null);

  const large = makeObs(80, (i) => (i % 3 === 0 ? -1.0 : 1.5));
  const mLarge = computePerformanceMetrics("LARGE", large, { minSamples: 25 });
  assert.equal(mLarge.status, "SUFFICIENT");
  assert.ok((mLarge.expectancyR ?? 0) > 0);
  assert.ok((mLarge.profitFactor ?? 0) > 1);
  assert.ok(mLarge.sharpeRatio != null);
  assert.ok(mLarge.sortinoRatio != null);
  assert.ok(mLarge.brierScore != null);
  assert.ok(mLarge.ece != null);
  assert.ok(mLarge.logLoss != null);
  assert.ok(mLarge.ci90LowR != null && mLarge.ci90HighR != null);

  const mt = applyMultipleTestingControls(0.1, 30, 50);
  assert.equal(mt.selectionBiasWarning, true);
  assert.equal(mt.bonferroniAlpha, 0.001);
});

test("Phase 4: edge-expiration controller suspends entries on degraded OOS while preserving protective exits", () => {
  const badOos = makeObs(30, () => -1.0);
  const edge = evaluateEdgeExpiration(badOos, { minSamples: 20 });
  assert.equal(edge.status, "EXPIRED");
  assert.equal(edge.suspendNewEntries, true);
  assert.equal(edge.preserveProtectiveExits, true);

  const report = buildSegmentedValidationReport(makeObs(150, (i) => (i % 2 === 0 ? 1.2 : -0.9)), { nTrials: 5, minSamples: 10 });
  assert.equal(report.overlapDetected, false);
  assert.ok(report.datasetHash.length === 64);
  assert.equal(report.long.label, "LONG_OOS");
  assert.equal(report.short.label, "SHORT_OOS");
});
