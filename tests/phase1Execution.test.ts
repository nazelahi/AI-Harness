import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings } from "../server/config.ts";
import { Engine, validateMakerBbo } from "../server/engine.ts";
import { computeCosts, computeSpreadCrossingBp } from "../server/quant.ts";
import { parseInstrumentFilters } from "../server/binancePrivate.ts";
import { closeDb, initDb, readRiskIncidentsDb } from "../server/db.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-p1-"));
}

test("Phase 1.1: computeCosts models TakeProfitMarket, limit_maker, Spot vs Futures, spread crossing, and funding accurately without double counting", () => {
  const s = new Settings();
  s.market_type = "futures";
  s.entry_mode = "maker";
  s.target_exit_mode = "market";
  s.maker_fee_bp = 2;
  s.taker_fee_bp = 5;
  s.slippage_bp = 2;
  s.target_slip_bp = 3;
  s.stop_slip_bp = 5;
  s.time_exit_slip_bp = 2;
  s.spread_crossing_bp = 0;
  s.futures_funding_rate_bp = 0;
  s.cost_realism = true;

  // Maker entry (2bp, 0 slip) + TakeProfitMarket exit (5bp taker + 3bp slip) = 10bp (NOT 4bp!)
  const futuresMaker = computeCosts(s, { liveSpreadBp: 4 });
  assert.equal(futuresMaker.entry_bp, 2); // maker does not cross spread
  assert.equal(futuresMaker.breakdown.target_spread_bp, 2); // half of 4bp spread
  assert.equal(futuresMaker.target_bp, 12); // 2 + (5 + 3 + 2)
  assert.equal(futuresMaker.stop_bp, 14); // 2 + (5 + 5 + 2)

  // Explicit limit_maker exit uses maker fee, 0 slip, 0 spread
  const limitTarget = computeCosts(s, { targetExitMode: "limit_maker", liveSpreadBp: 4 });
  assert.equal(limitTarget.target_bp, 4); // 2 + 2

  // Futures funding accrual: 8bp per 8h over 240min (4h) = 4bp for long, 0bp for short
  const longFunded = computeCosts(s, {
    horizonMin: 240,
    fundingRateBpPer8h: 8,
    side: "long",
    liveSpreadBp: 0,
  });
  const shortFunded = computeCosts(s, {
    horizonMin: 240,
    fundingRateBpPer8h: 8,
    side: "short",
    liveSpreadBp: 0,
  });
  assert.equal(longFunded.funding_bp, 4);
  assert.equal(longFunded.target_bp, 14); // 2 + 8 + 4
  assert.equal(shortFunded.funding_bp, 0);
  assert.equal(shortFunded.target_bp, 10);

  // Spot fees use spot_maker_fee_bp / spot_taker_fee_bp and zero funding
  s.spot_maker_fee_bp = 10;
  s.spot_taker_fee_bp = 12;
  const spotCost = computeCosts(s, {
    marketType: "spot",
    entryMode: "taker",
    targetExitMode: "market",
    horizonMin: 480,
    fundingRateBpPer8h: 10,
    liveSpreadBp: 2,
  });
  assert.equal(spotCost.funding_bp, 0);
  // entry = 12 + 2 + 1 = 15; target = 12 + 3 + 1 = 16; total = 31
  assert.equal(spotCost.entry_bp, 15);
  assert.equal(spotCost.target_bp, 31);

  // Half-spread helper
  assert.equal(computeSpreadCrossingBp(100, 100.1, "taker"), 4.998);
  assert.equal(computeSpreadCrossingBp(100, 100.1, "maker"), 0);
  assert.equal(computeSpreadCrossingBp(100.1, 100, "taker"), 0);
});

test("Phase 1.2: validateMakerBbo rejects missing, invalid/crossed, stale, and wide-spread BBO", () => {
  assert.equal(validateMakerBbo({ bid1: 100, ask1: 100.05 }, 2, 15, 10).ok, true);
  assert.equal(validateMakerBbo({ bid1: 0, ask1: 100 }, 2, 15, 10).reason, "missing_bbo");
  assert.equal(validateMakerBbo({ bid1: NaN, ask1: 100 }, 2, 15, 10).reason, "missing_bbo");
  assert.equal(validateMakerBbo({ bid1: 101, ask1: 100 }, 2, 15, 10).reason, "invalid_bbo");
  assert.equal(validateMakerBbo({ bid1: 100, ask1: 100.05 }, null, 15, 10).reason, "stale_bbo");
  assert.equal(validateMakerBbo({ bid1: 100, ask1: 100.05 }, 20, 15, 10).reason, "stale_bbo");
  assert.equal(validateMakerBbo({ bid1: 100, ask1: 100.5 }, 2, 15, 10).reason, "spread_exceeded");
});

test("Phase 1.3 & 1.2: authorizePostFillRisk detects risk overshoot, records DB incident, halts entries, and reduces excess qty", async () => {
  const dir = makeTempDir();
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  initDb();
  try {
    const s = new Settings();
    s.trading_enabled = true;
    s.risk_budget_tolerance_pct = 5;
    s.entry_mode = "maker";
    s.maker_allow_market_fallback = false;
    const eng = new Engine(s);
    const placed: any[] = [];
    eng.privateClient = {
      placeOrder: async (params: any) => {
        placed.push(params);
        return { order_id: "rr1", status: "Filled", executed_qty: Number(params.qty), avg_price: 100 };
      },
    } as any;

    const filters = parseInstrumentFilters({
      symbol: "BTCUSDT",
      filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.1", minPrice: "1", maxPrice: "1000000" },
        { filterType: "LOT_SIZE", stepSize: "0.01", minQty: "0.01", maxQty: "100" },
        { filterType: "MARKET_LOT_SIZE", stepSize: "0.01", minQty: "0.01", maxQty: "100" },
        { filterType: "MIN_NOTIONAL", notional: "5" },
      ],
    });

    const tr: any = {
      id: 42,
      run_id: 1,
      decision_id: 1,
      symbol: "BTCUSDT",
      side: "long",
      position_side: "BOTH",
      mode: "strict",
      status: "open",
      entry_mode: "taker",
      opened_ts: Date.now() / 1000,
      closed_ts: null,
      ref_price: 100,
      decision_price: 100,
      entry_price: 102, // worse fill!
      exit_price: null,
      requested_qty: 10,
      qty: 10,
      notional: 1020,
      risk_usd: 40,
      authorized_risk_usd: 20, // authorized $20 risk, actual is 10 * (102 - 98) = $40!
      authorized_notional: 1050,
      ev_r: 0.2,
      sl_price: 98,
      tp_price: 110,
      fees: 0,
      pnl_usdt: null,
      realized_pnl: null,
      r_multiple: null,
      r_mult: null,
      close_reason: null,
      entry_slip_bp: 0,
      exit_slip_bp: null,
      exit_fills: null,
      entry_wait_ms: 0,
      entry_latency_ms: 10,
    };

    const res = await eng.authorizePostFillRisk(tr, filters);
    assert.equal(res.ok, false);
    assert.equal(res.actualRiskUsd, 40);
    assert.equal(tr.risk_breach, true);
    assert.equal(eng.s.trading_enabled, false, "should halt new entries on post-fill risk breach");
    assert.equal(placed.length, 1, "should place safe reduceOnly order for excess qty");
    assert.equal(placed[0].reduceOnly, true);
    assert.equal(Number(placed[0].qty), 5); // reduce 10 -> 5 so risk = 5 * 4 = $20
    assert.equal(tr.authorized_risk_usd, 20, "must never raise authorized risk budget");

    const dbIncidents = readRiskIncidentsDb(10);
    assert.ok(dbIncidents.length >= 1, "incident should persist in SQLite risk_incidents table");
    assert.equal(dbIncidents[0].kind, "post_fill_risk_breach");
    assert.equal(dbIncidents[0].actual_risk_usd, 40);
    eng.stop();
  } finally {
    closeDb();
    if (prevDir === undefined) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
