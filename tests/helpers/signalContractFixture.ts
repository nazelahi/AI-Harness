import { recordSignalDb } from "../../server/db.ts";
import type { Engine } from "../../server/engine.ts";
import {
  resolveExpectedAuthorizationForVenue,
  type SignalAuthorizationStatus,
  type SignalContract,
} from "../../server/signalContract.ts";

/**
 * Test-only fixture helper: attaches a valid, SQLite-persisted SignalContract
 * to synthetic DecisionRecords constructed directly in legacy execution unit tests.
 * Never bypasses production authorization checks.
 */
export function withApprovedTestSignalContract<T extends Record<string, any>>(
  eng: Engine,
  dec: T,
  overrides: Partial<SignalContract> = {}
): T {
  const dj = dec.decision_json || (dec.decision_json = {});
  const tsSec = Number.isFinite(dec.ts) && dec.ts > 0 ? Number(dec.ts) : Date.now() / 1000;
  const forecastMs = Math.round(tsSec * 1000);
  const expiresMs =
    dj.expires_at != null && Number.isFinite(Number(dj.expires_at))
      ? Math.round(Number(dj.expires_at) * 1000)
      : forecastMs + Math.max(60, eng.s.signal_max_age_s || 120) * 1000;

  if (dec.sl_bp === undefined) (dec as any).sl_bp = 50;
  if (dec.tp_bp === undefined) (dec as any).tp_bp = 100;

  const action = dec.action === "long" || dec.action === "short" ? dec.action : "long";
  const direction = action === "long" ? "BUY" : "SELL";
  const venueAuth: SignalAuthorizationStatus =
    resolveExpectedAuthorizationForVenue(eng.s.venue) || "AUTHORIZED_TESTNET";
  const evR =
    action === "long"
      ? Number(dj.ev_long_adj_r ?? dj.ev_long_r ?? 0.25)
      : Number(dj.ev_short_adj_r ?? dj.ev_short_r ?? 0.25);

  const signalId = `sig-test-${dec.run_id ?? 1}-${dec.symbol}-${dec.id}-${forecastMs}-${Math.random().toString(36).slice(2, 6)}`;
  const snapshotId = `snap-test-${dec.run_id ?? 1}-${dec.symbol}-${dec.id}`;
  const marketType = eng.s.market_type === "spot" ? "spot" : "futures";

  const sc: SignalContract = {
    signalId,
    decisionId: dec.id ?? null,
    symbol: dec.symbol,
    marketType,
    direction,
    proposedSide: action,
    forecastTimestamp: forecastMs,
    snapshotId,
    snapshotTimestamp: forecastMs,
    expiresAt: expiresMs,
    strategyId: overrides.strategyId ?? dj.strategy_id ?? "trend-momentum-v1",
    strategyVersion: overrides.strategyVersion !== undefined ? overrides.strategyVersion : "1.0.0",
    strategyConfigVersion: overrides.strategyConfigVersion !== undefined ? overrides.strategyConfigVersion : "1.0.0",
    providerIdentities: overrides.providerIdentities ?? ["gemini"],
    modelIdentities: overrides.modelIdentities ?? ["gemini-mock"],
    forecastHorizon: Number(dec.horizon_min || 30),
    targetReturnDef: `SL ${dec.sl_bp ?? 50}bp / TP ${dec.tp_bp ?? 100}bp bracket`,
    marketRegime: String(dj.strategy_regime || dj.regime || "TRENDING"),
    probabilityUp: action === "long" ? 0.65 : 0.2,
    probabilityDown: action === "short" ? 0.65 : 0.2,
    probabilityNeutral: 0.15,
    expectedReturn: action === "long" ? 0.35 : -0.35,
    expectedValue: Number.isFinite(evR) ? evR : 0.25,
    uncertainty: 0.28,
    confidence: 0.65,
    volatilityEstimate: 45,
    invalidationConditions: ["Snapshot invalidated or horizon expired"],
    supportingFeatures: ["synthetic test fixture"],
    opposingFeatures: [],
    riskMetadata: {
      slBp: Number(dec.sl_bp || 50),
      tpBp: Number(dec.tp_bp || 100),
      rewardRiskRatio: (Number(dec.tp_bp || 100) / Math.max(1, Number(dec.sl_bp || 50))),
      requiredEdgeR: Number(eng.s.min_edge_r ?? 0.05),
      rawEvLongR: dj.ev_long_r ?? null,
      rawEvShortR: dj.ev_short_r ?? null,
      adjEvLongR: dj.ev_long_adj_r ?? dj.ev_long_r ?? null,
      adjEvShortR: dj.ev_short_adj_r ?? dj.ev_short_r ?? null,
      costEntryBp: 4,
      costTargetBp: 4,
      costStopBp: 4,
      costTimeBp: 4,
      fundingCostBp: 0,
      spreadBp: 1,
      depth10Usd: 100_000,
      tailSkewPenaltyR: 0,
      riskScale: dj.strategy_risk_scale ?? 1,
      costUncertaintyBp: 0,
    },
    forecastValidationStatus: "VALID",
    authorizationStatus: venueAuth,
    lifecycleState: "APPROVED",
    qualityGates: [
      { gate: "data_integrity", passed: true, hard: true, value: "VALID", threshold: "VALID", reason: "ok" },
      { gate: "snapshot_freshness", passed: true, hard: true, value: 1, threshold: 45, reason: "ok" },
      { gate: "market_liquidity", passed: true, hard: true, value: true, threshold: true, reason: "ok" },
      { gate: "forecast_validity", passed: true, hard: true, value: "VALID", threshold: "VALID", reason: "ok" },
      { gate: "probability_calibration", passed: true, hard: true, value: true, threshold: true, reason: "ok" },
      { gate: "consensus_quality", passed: true, hard: true, value: "AGREEMENT", threshold: "AUTHORIZED", reason: "ok" },
      { gate: "strategy_eligibility", passed: true, hard: true, value: true, threshold: true, reason: "ok" },
      { gate: "net_expected_value", passed: true, hard: true, value: evR, threshold: eng.s.min_edge_r ?? 0.05, reason: "ok" },
      { gate: "regime_suitability", passed: true, hard: true, value: "TRENDING", threshold: "COMPATIBLE", reason: "ok" },
      { gate: "execution_feasibility", passed: true, hard: true, value: true, threshold: true, reason: "ok" },
    ],
    rejectionReasons: [],
    calibrated: true,
    calibrationMetadata: {
      directionCalibrated: true,
      bracketCalibrated: true,
      returnDistributionCalibrated: true,
      multiclassCalibrated: true,
      providerCalibrated: true,
      rawReturnDistributionUsed: false,
      probabilitiesCalibrated: true,
      calibrationSource: "test_fixture",
      rawConfidence: 0.65,
    },
    consensusStatus: "AGREEMENT",
    consensusPerformed: true,
    providerConfigHash: eng.getCurrentProviderConfigHash(),
    ...overrides,
  };

  dj.signal_id = sc.signalId;
  dj.snapshot_id = sc.snapshotId;
  dj.signal_lifecycle = sc.lifecycleState;
  dj.signal_contract = sc;

  recordSignalDb({
    signal_id: sc.signalId,
    decision_id: sc.decisionId,
    snapshot_id: sc.snapshotId,
    symbol: sc.symbol,
    market_type: sc.marketType,
    direction: sc.direction,
    proposed_side: sc.proposedSide,
    strategy_id: sc.strategyId,
    strategy_version: sc.strategyVersion,
    market_regime: sc.marketRegime,
    forecast_horizon: sc.forecastHorizon,
    forecast_ts: sc.forecastTimestamp,
    expires_at: sc.expiresAt,
    probability_up: sc.probabilityUp,
    probability_down: sc.probabilityDown,
    probability_neutral: sc.probabilityNeutral,
    expected_return: sc.expectedReturn,
    expected_value: sc.expectedValue,
    uncertainty: sc.uncertainty,
    confidence: sc.confidence,
    validation_status: sc.forecastValidationStatus,
    authorization_status: sc.authorizationStatus,
    lifecycle_state: sc.lifecycleState,
    calibrated: sc.calibrated,
    payload: {
      ...(sc as unknown as Record<string, any>),
      lifecycleHistory: [
        { from: null, to: "GENERATED", ts: forecastMs, reason: "test fixture" },
        { from: "GENERATED", to: "VALIDATING", ts: forecastMs, reason: "test fixture" },
        { from: "VALIDATING", to: sc.lifecycleState, ts: forecastMs, reason: "test fixture" },
      ],
    },
  });

  eng.recordMarketSnapshot(sc.symbol, sc.snapshotId, { capturedAtMs: forecastMs, skipRevalidation: true });
  return dec;
}
