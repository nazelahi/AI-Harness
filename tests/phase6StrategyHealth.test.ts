import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDb, initDb } from "../server/db.ts";
import {
  StrategyRegistry,
  canPromoteStrategy,
  evaluateStrategyHealth,
  type StrategyRecord,
} from "../server/strategyRegistry.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p6-"));
}

test("Phase 6: strategy lifecycle enforces documented promotion gates and blocks skipping stages", () => {
  const rec: StrategyRecord = {
    strategy_id: "strat-main",
    version: "1.0.0",
    name: "Calibrain Perp Vol",
    lifecycle_state: "EXPERIMENTAL",
    config_json: { entry_mode: "maker" },
    symbols: ["BTCUSDT"],
    markets: ["futures"],
    timeframes: ["5"],
    risk_profile: { risk_per_trade_pct: 0.5 },
    validation_history: [],
    performance_summary: {},
    suspended_reason: null,
    updated_at: Date.now() / 1000,
  };

  // Cannot jump EXPERIMENTAL -> ACTIVE
  assert.equal(canPromoteStrategy(rec, "ACTIVE", { operatorApproved: true }).ok, false);
  // Cannot enter PAPER_VALIDATED without evidence
  assert.equal(canPromoteStrategy(rec, "PAPER_VALIDATED", {}).ok, false);
  // Valid promotion with evidence
  assert.equal(canPromoteStrategy(rec, "PAPER_VALIDATED", { paperValidated: true }).ok, true);
});

test("Phase 6: health degradation suspends entries, preserves exits, and persists across restart without auto-reactivation", () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const reg = new StrategyRegistry();
    reg.upsert({
      strategy_id: "strat-live",
      version: "1.0.0",
      name: "Live Candidate",
      lifecycle_state: "ACTIVE",
      config_json: {},
      symbols: ["BTCUSDT", "ETHUSDT"],
      markets: ["futures"],
      timeframes: ["5"],
      risk_profile: { risk_per_trade_pct: 0.5 },
      validation_history: [],
      performance_summary: {},
      suspended_reason: null,
      updated_at: Date.now() / 1000,
    });

    const healthDegraded = reg.evaluateAndPersistHealth("strat-live", {
      netExpectancyR: -0.25,
      sampleSize: 30,
      drawdownPct: 11.5,
      brierScore: 0.31,
      ece: 0.14,
      slippageDeviationBp: 18,
      feeDeviationBp: 2,
      dataQualityScore: 0.75,
      coveragePct: 80,
      reconciliationFailures: 3,
    });
    assert.equal(healthDegraded.status, "SUSPENDED");
    assert.equal(healthDegraded.suspendNewEntries, true);
    assert.equal(healthDegraded.preserveProtectiveExits, true);

    // Simulate process restart: close & reopen SQLite!
    closeDb();
    initDb();
    const regAfterRestart = new StrategyRegistry();
    const loaded = regAfterRestart.get("strat-live")!;
    assert.equal(loaded.lifecycle_state, "SUSPENDED");

    // Nominal health reading MUST NOT auto-reactivate a suspended strategy!
    const nominalCheck = regAfterRestart.evaluateAndPersistHealth("strat-live", {
      netExpectancyR: 0.25,
      sampleSize: 30,
      drawdownPct: 0.5,
      brierScore: 0.18,
      ece: 0.03,
      slippageDeviationBp: 1,
      feeDeviationBp: 0,
      dataQualityScore: 0.99,
      coveragePct: 99,
      reconciliationFailures: 0,
    });
    assert.equal(nominalCheck.suspendNewEntries, true);
    assert.equal(nominalCheck.persistedState, "SUSPENDED");

    // Direct jump SUSPENDED -> ACTIVE blocked
    assert.equal(regAfterRestart.promote("strat-live", "ACTIVE", { operatorApproved: true }).ok, false);
    // Must pass through APPROVED review first
    assert.equal(regAfterRestart.promote("strat-live", "APPROVED", { operatorApproved: true }).ok, true);
    assert.equal(regAfterRestart.promote("strat-live", "ACTIVE").ok, true);

    const healthyStandalone = evaluateStrategyHealth({
      netExpectancyR: 0.2,
      sampleSize: 30,
      drawdownPct: 1,
      brierScore: 0.19,
      ece: 0.04,
      slippageDeviationBp: 1,
      feeDeviationBp: 0.5,
      dataQualityScore: 0.98,
      coveragePct: 98,
      reconciliationFailures: 0,
    });
    assert.equal(healthyStandalone.status, "HEALTHY");
    assert.equal(healthyStandalone.suspendNewEntries, false);
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
