import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { computeAccountingLedger, syncTradeFinancialFields } from "../server/accounting.ts";
import {
  closeDb,
  readSignalByIdDb,
  readSignalOutcomesDb,
  recordSignalDb,
} from "../server/db.ts";

function makeTempEngine(opts?: { venue?: "binance" | "binance-testnet"; tradingEnabled?: boolean }) {
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-deepfix-"));
  process.env.CALIBRAIN_DATA_DIR = dir;
  closeDb();
  const s = new Settings();
  s.venue = opts?.venue ?? "binance-testnet";
  s.trading_enabled = opts?.tradingEnabled ?? true;
  s.exit_mode = "exchange";
  s.max_consec_losses = 2;
  s.daily_loss_limit_pct = 50;
  s.max_drawdown_pct = 50;
  const engine = new Engine(s, { persistenceDir: dir });
  const cleanup = () => {
    try {
      engine.persistence?.flushNow?.();
    } catch {}
    closeDb();
    if (prevDir == null) delete process.env.CALIBRAIN_DATA_DIR;
    else process.env.CALIBRAIN_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { engine, s, cleanup };
}

describe("Re-audit deep fixes", () => {
  it("1. Failed getOpenOrders does not liquidate healthy open position or halt on external position", async () => {
    const { engine, cleanup } = makeTempEngine({ tradingEnabled: true });
    try {
      let placeProtectiveCalls = 0;
      let emergencyCloseCalls = 0;
      engine.trades.push({
        id: 1,
        run_id: engine.run.id,
        decision_id: null,
        symbol: "BTCUSDT",
        side: "long",
        mode: "strict",
        status: "open",
        entry_mode: "taker",
        opened_ts: Date.now() / 1000 - 120,
        closed_ts: null,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50000,
        exit_price: null,
        requested_qty: 0.1,
        qty: 0.1,
        notional: 5000,
        risk_usd: 50,
        ev_r: 0.2,
        sl_price: 49500,
        tp_price: 51000,
        exchange_sl_price: 49500,
        sl_order_id: "sl-1",
        tp_order_id: "tp-1",
        protection_verified: true,
        fees: 2,
        entry_fee: 2,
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
      });

      engine.privateClient = {
        getOpenOrders: async () => {
          throw new Error("503 Service Unavailable");
        },
        getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 5 }),
        getClosedPnl: async () => [],
        getPositions: async (_includeOrders: boolean, preloaded?: any[]) => {
          // Simulate BinancePrivateClient returning unhydrated stop_loss=null when preloaded is undefined
          assert.equal(preloaded, undefined);
          return [
            {
              symbol: "BTCUSDT",
              side: "long",
              positionSide: "BOTH",
              size: 0.1,
              entry_price: 50000,
              mark_price: 50050,
              unrealised_pnl: 5,
              stop_loss: null,
              take_profit: null,
              sl_order_id: null,
              tp_order_id: null,
            },
            {
              symbol: "ETHUSDT",
              side: "short",
              positionSide: "BOTH",
              size: 0.5,
              entry_price: 3000,
              mark_price: 2990,
              unrealised_pnl: 5,
              stop_loss: null,
              take_profit: null,
            },
          ];
        },
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
        placeProtectiveOrders: async () => {
          placeProtectiveCalls++;
          throw new Error("should not be called during incomplete snapshot");
        },
        closePositionMarket: async () => {
          emergencyCloseCalls++;
          throw new Error("should not liquidate healthy position during incomplete snapshot");
        },
      } as any;

      await engine.syncAccount();
      assert.equal(placeProtectiveCalls, 0);
      assert.equal(emergencyCloseCalls, 0);
      assert.equal(engine.trades[0].status, "open");
      assert.equal(engine.trades[0].protection_verified, true);
      assert.equal(engine.haltedReason, null);
      assert.equal(engine.s.trading_enabled, true);
    } finally {
      cleanup();
    }
  });

  it("2. Internal closes (closePosition & failed-protection emergencyCloseExposedPosition) record signal_outcomes and EXECUTED lifecycle", async () => {
    const { engine, cleanup } = makeTempEngine();
    try {
      const sig1 = "sig-manual-1";
      recordSignalDb({
        signal_id: sig1,
        decision_id: 101,
        snapshot_id: "snap-101",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "UP",
        proposed_side: "long",
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        market_regime: "LOW_VOL_TREND",
        forecast_horizon: 120,
        forecast_ts: Date.now() - 60_000,
        expires_at: Date.now() + 60_000,
        probability_up: 0.65,
        probability_down: 0.2,
        probability_neutral: 0.15,
        expected_return: 0.01,
        expected_value: 0.2,
        uncertainty: 0.2,
        confidence: 0.7,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "EXECUTION_PENDING",
        calibrated: true,
        payload: {},
      });

      const sig2 = "sig-emerg-2";
      recordSignalDb({
        signal_id: sig2,
        decision_id: 102,
        snapshot_id: "snap-102",
        symbol: "ETHUSDT",
        market_type: "futures",
        direction: "DOWN",
        proposed_side: "short",
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        market_regime: "LOW_VOL_TREND",
        forecast_horizon: 120,
        forecast_ts: Date.now() - 60_000,
        expires_at: Date.now() + 60_000,
        probability_up: 0.2,
        probability_down: 0.65,
        probability_neutral: 0.15,
        expected_return: -0.01,
        expected_value: 0.2,
        uncertainty: 0.2,
        confidence: 0.7,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "EXECUTION_PENDING",
        calibrated: true,
        payload: {},
      });

      engine.decisions.push(
        {
          id: 101,
          run_id: engine.run.id,
          ts: Date.now() / 1000 - 60,
          symbol: "BTCUSDT",
          decision_tf: "5",
          model_provider: "gemini",
          action: "long",
          price: 50000,
          sl_bp: 50,
          tp_bp: 100,
          horizon_min: 120,
          latency_ms: 50,
          error_kind: null,
          error_msg: null,
          issues_json: [],
          parsed_json: null,
          decision_json: { signal_id: sig1, signal_lifecycle: "EXECUTION_PENDING", strategy_id: "trend-momentum-v1" },
          state_json: null,
          label_json: null,
          probe: null,
          probe_of: null,
          qset_version: "perp-v2",
        },
        {
          id: 102,
          run_id: engine.run.id,
          ts: Date.now() / 1000 - 60,
          symbol: "ETHUSDT",
          decision_tf: "5",
          model_provider: "gemini",
          action: "short",
          price: 3000,
          sl_bp: 50,
          tp_bp: 100,
          horizon_min: 120,
          latency_ms: 50,
          error_kind: null,
          error_msg: null,
          issues_json: [],
          parsed_json: null,
          decision_json: { signal_id: sig2, signal_lifecycle: "EXECUTION_PENDING", strategy_id: "trend-momentum-v1" },
          state_json: null,
          label_json: null,
          probe: null,
          probe_of: null,
          qset_version: "perp-v2",
        }
      );

      engine.trades.push(
        {
          id: 11,
          run_id: engine.run.id,
          decision_id: 101,
          signal_id: sig1,
          venue: "binance-testnet",
          symbol: "BTCUSDT",
          side: "long",
          position_side: "BOTH",
          mode: "strict",
          status: "open",
          entry_mode: "taker",
          opened_ts: Date.now() / 1000 - 30,
          closed_ts: null,
          ref_price: 50000,
          decision_price: 50000,
          entry_price: 50000,
          exit_price: null,
          requested_qty: 0.1,
          qty: 0.1,
          notional: 5000,
          risk_usd: 25,
          initial_risk_usd: 25,
          ev_r: 0.2,
          sl_price: 49750,
          tp_price: 50500,
          fees: 2,
          entry_fee: 2,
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
          strategy_id: "trend-momentum-v1",
        },
        {
          id: 12,
          run_id: engine.run.id,
          decision_id: 102,
          signal_id: sig2,
          venue: "binance-testnet",
          symbol: "ETHUSDT",
          side: "short",
          position_side: "BOTH",
          mode: "strict",
          status: "open",
          entry_mode: "taker",
          opened_ts: Date.now() / 1000 - 30,
          closed_ts: null,
          ref_price: 3000,
          decision_price: 3000,
          entry_price: 3000,
          exit_price: null,
          requested_qty: 1,
          qty: 1,
          notional: 3000,
          risk_usd: 15,
          initial_risk_usd: 15,
          ev_r: 0.2,
          sl_price: 3015,
          tp_price: 2970,
          fees: 1.5,
          entry_fee: 1.5,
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
          strategy_id: "trend-momentum-v1",
        }
      );

      engine.privateClient = {
        getPositions: async () => [],
        getOpenOrders: async () => [],
        getWalletBalance: async () => ({ total: 1000, available: 1000, equity: 1000, unrealized_pnl: 0 }),
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
        closePositionMarket: async (sym: string) => {
          if (sym === "BTCUSDT") {
            return {
              closed: true,
              remainingSize: 0,
              order: { order_id: "cls-btc-1", avg_price: 50400 },
              prevPosition: { symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.1, mark_price: 50400, unrealised_pnl: 40 },
            };
          }
          // Multi-fill emergency close for ETHUSDT
          return {
            closed: true,
            remainingSize: 0,
            order: { order_id: "cls-eth-em-1", avg_price: 2980 },
            prevPosition: { symbol: "ETHUSDT", side: "short", positionSide: "BOTH", size: 1, mark_price: 2980, unrealised_pnl: 20 },
          };
        },
        getClosedPnl: async (sym: string) => {
          if (sym === "BTCUSDT") {
            return [
              {
                symbol: "BTCUSDT",
                order_id: "cls-btc-1",
                positionSide: "BOTH",
                closed_pnl: 40,
                close_fee: 2,
                exec_qty: 0.1,
                exit_price: 50400,
                fill_count: 1,
                updated_ms: Date.now(),
              },
            ];
          }
          return [
            {
              symbol: "ETHUSDT",
              order_id: "cls-eth-em-1",
              positionSide: "BOTH",
              closed_pnl: 12,
              close_fee: 0.9,
              exec_qty: 0.6,
              exit_price: 2980,
              fill_count: 1,
              updated_ms: Date.now(),
            },
            {
              symbol: "ETHUSDT",
              order_id: "cls-eth-em-1",
              positionSide: "BOTH",
              closed_pnl: 8,
              close_fee: 0.6,
              exec_qty: 0.4,
              exit_price: 2980,
              fill_count: 1,
              updated_ms: Date.now(),
            },
          ];
        },
      } as any;

      await engine.closePosition("BTCUSDT", "manual", { side: "long", skipSync: true });
      const out1 = readSignalOutcomesDb({ signalId: sig1 });
      assert.equal(out1.length, 1);
      assert.equal(out1[0].trade_id, 11);
      assert.equal(out1[0].realized_net_pnl_usdt, 36);
      assert.equal(readSignalByIdDb(sig1)?.lifecycle_state, "EXECUTED");

      // Also verify emergencyCloseExposedPosition merges split rows (#5) and records order_id + signal_outcomes (#2)
      const emRes = await (engine as any).emergencyCloseExposedPosition(engine.trades[1], "protective_order_failure", {
        tickSize: 0.01,
        qtyStep: 0.001,
        minQty: 0.001,
        minNotional: 5,
        minPrice: 1,
        maxPrice: 100000,
      });
      assert.equal(emRes.closed, true);
      assert.ok(engine.trades[1].exit_order_ids?.includes("cls-eth-em-1"));
      assert.equal(engine.trades[1].gross_pnl_usdt, 20);
      assert.equal(engine.trades[1].exit_fills, 2);
      const out2 = readSignalOutcomesDb({ signalId: sig2 });
      assert.equal(out2.length, 1);
      assert.equal(out2[0].trade_id, 12);
      assert.equal(out2[0].realized_net_pnl_usdt, 17); // 20 - (1.5 + 0.9 + 0.6)
      assert.equal(readSignalByIdDb(sig2)?.lifecycle_state, "EXECUTED");
    } finally {
      cleanup();
    }
  });

  it("3. Delayed closed PnL rows backfill unreconciled closed trades cleanly on later sync", async () => {
    const { engine, cleanup } = makeTempEngine();
    try {
      const nowSec = Date.now() / 1000;
      const sigId = "sig-backfill-1";
      recordSignalDb({
        signal_id: sigId,
        decision_id: 201,
        snapshot_id: "snap-201",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "UP",
        proposed_side: "long",
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        market_regime: "LOW_VOL_TREND",
        forecast_horizon: 120,
        forecast_ts: Date.now() - 60_000,
        expires_at: Date.now() + 60_000,
        probability_up: 0.6,
        probability_down: 0.2,
        probability_neutral: 0.2,
        expected_return: 0.01,
        expected_value: 0.2,
        uncertainty: 0.2,
        confidence: 0.6,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "EXECUTION_PENDING",
        calibrated: true,
        payload: {},
      });
      engine.decisions.push({
        id: 201,
        run_id: engine.run.id,
        ts: nowSec - 60,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long",
        price: 50000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 120,
        latency_ms: 50,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: { signal_id: sigId, signal_lifecycle: "EXECUTION_PENDING" },
        state_json: null,
        label_json: null,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });

      engine.trades.push({
        id: 21,
        run_id: engine.run.id,
        decision_id: 201,
        signal_id: sigId,
        venue: "binance-testnet",
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        mode: "strict",
        status: "closed",
        entry_mode: "taker",
        opened_ts: nowSec - 45,
        closed_ts: nowSec - 5,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50000,
        exit_price: 50100,
        requested_qty: 0.1,
        qty: 0.1,
        notional: 5000,
        risk_usd: 25,
        initial_risk_usd: 25,
        ev_r: 0.2,
        sl_price: 49750,
        tp_price: 50500,
        fees: 2,
        entry_fee: 2,
        pnl_usdt: null,
        realized_pnl: null,
        gross_pnl_usdt: null,
        net_pnl_usdt: null,
        r_multiple: null,
        r_mult: null,
        close_reason: "manual",
        close_error: "No closed PnL row found after close; accounting unverified",
        exit_order_ids: ["delayed-exit-21"],
        reconciled: false,
        entry_slip_bp: 0,
        exit_slip_bp: null,
        exit_fills: null,
        entry_wait_ms: 0,
        entry_latency_ms: 10,
      });

      let requestedIncludeIds: string[] | undefined;
      engine.privateClient = {
        getOpenOrders: async () => [],
        getWalletBalance: async () => ({ total: 1000, available: 1000, equity: 1000, unrealized_pnl: 0 }),
        getPositions: async () => [],
        getClosedPnl: async (_sym?: string, _lim?: number, opts?: { includeOrderIds?: string[] }) => {
          requestedIncludeIds = opts?.includeOrderIds;
          return [
            {
              symbol: "BTCUSDT",
              order_id: "delayed-exit-21",
              positionSide: "BOTH",
              closed_pnl: 15,
              close_fee: 1.5,
              exec_qty: 0.1,
              exit_price: 50150,
              fill_count: 1,
              updated_ms: Date.now(),
            },
          ];
        },
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
      } as any;

      await engine.syncAccount();
      assert.ok(requestedIncludeIds?.includes("delayed-exit-21"));
      const tr = engine.trades[0];
      assert.equal(tr.reconciled, true);
      assert.equal(tr.close_error, null);
      assert.equal(tr.close_reason, "manual"); // Preserved internal close_reason
      assert.equal(tr.pnl_usdt, 15);
      assert.equal(tr.net_pnl_usdt, 11.5); // 15 - (2 + 1.5)
      const outs = readSignalOutcomesDb({ signalId: sigId });
      assert.equal(outs.length, 1);
      assert.equal(outs[0].realized_net_pnl_usdt, 11.5);
    } finally {
      cleanup();
    }
  });

  it("4. Consecutive losses and daily accounting are isolated per venue after switchVenueRiskState", async () => {
    const { engine, s, cleanup } = makeTempEngine({ venue: "binance-testnet", tradingEnabled: true });
    try {
      const nowSec = Date.now() / 1000;
      const testnetRun = engine.run; // venue = binance-testnet
      engine.trades.push(
        {
          id: 31,
          run_id: testnetRun.id,
          venue: "binance-testnet",
          decision_id: null,
          symbol: "BTCUSDT",
          side: "long",
          mode: "strict",
          status: "closed",
          entry_mode: "taker",
          opened_ts: nowSec - 300,
          closed_ts: nowSec - 200,
          ref_price: 50000,
          decision_price: 50000,
          entry_price: 50000,
          exit_price: 49800,
          requested_qty: 0.1,
          qty: 0.1,
          notional: 5000,
          risk_usd: 25,
          ev_r: 0.2,
          sl_price: 49750,
          tp_price: 50500,
          fees: 2,
          pnl_usdt: -20,
          realized_pnl: -20,
          r_multiple: -0.8,
          r_mult: -0.8,
          close_reason: "stop",
          entry_slip_bp: 0,
          exit_slip_bp: 0,
          exit_fills: 1,
          entry_wait_ms: 0,
          entry_latency_ms: 10,
        },
        {
          id: 32,
          run_id: testnetRun.id,
          venue: "binance-testnet",
          decision_id: null,
          symbol: "BTCUSDT",
          side: "long",
          mode: "strict",
          status: "closed",
          entry_mode: "taker",
          opened_ts: nowSec - 150,
          closed_ts: nowSec - 60,
          ref_price: 50000,
          decision_price: 50000,
          entry_price: 50000,
          exit_price: 49800,
          requested_qty: 0.1,
          qty: 0.1,
          notional: 5000,
          risk_usd: 25,
          ev_r: 0.2,
          sl_price: 49750,
          tp_price: 50500,
          fees: 2,
          pnl_usdt: -20,
          realized_pnl: -20,
          r_multiple: -0.8,
          r_mult: -0.8,
          close_reason: "stop",
          entry_slip_bp: 0,
          exit_slip_bp: 0,
          exit_fills: 1,
          entry_wait_ms: 0,
          entry_latency_ms: 10,
        }
      );

      // Switch to live binance venue
      s.venue = "binance";
      engine.switchVenueRiskState("binance-testnet", "binance");
      engine.createRun("Live Run", null);
      engine.privateClient = {
        getOpenOrders: async () => [],
        getWalletBalance: async () => ({ total: 2000, available: 2000, equity: 2000, unrealized_pnl: 0 }),
        getPositions: async () => [],
        getClosedPnl: async () => [],
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
      } as any;

      const acct = await engine.reconcileDailyAccounting({ total: 2000, available: 2000, equity: 2000, unrealized_pnl: 0 });
      assert.equal(acct.consecutiveLosses, 0);
      assert.equal(acct.accountingState, "COMPLETE");
      assert.equal(engine.haltedReason, null);
    } finally {
      cleanup();
    }
  });

  it("5. killAll resolves fresh resting opening maker trades when exchange confirms zero orders and flat positions", async () => {
    const { engine, cleanup } = makeTempEngine();
    try {
      const sigId = "sig-kill-opening-1";
      recordSignalDb({
        signal_id: sigId,
        decision_id: 301,
        snapshot_id: "snap-301",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "UP",
        proposed_side: "long",
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        market_regime: "LOW_VOL_TREND",
        forecast_horizon: 120,
        forecast_ts: Date.now() - 1000,
        expires_at: Date.now() + 60_000,
        probability_up: 0.6,
        probability_down: 0.2,
        probability_neutral: 0.2,
        expected_return: 0.01,
        expected_value: 0.2,
        uncertainty: 0.2,
        confidence: 0.6,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "EXECUTION_PENDING",
        calibrated: true,
        payload: {},
      });
      engine.decisions.push({
        id: 301,
        run_id: engine.run.id,
        ts: Date.now() / 1000 - 1,
        symbol: "BTCUSDT",
        decision_tf: "5",
        model_provider: "gemini",
        action: "long",
        price: 50000,
        sl_bp: 50,
        tp_bp: 100,
        horizon_min: 120,
        latency_ms: 50,
        error_kind: null,
        error_msg: null,
        issues_json: [],
        parsed_json: null,
        decision_json: { signal_id: sigId, signal_lifecycle: "EXECUTION_PENDING" },
        state_json: null,
        label_json: null,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      });

      engine.trades.push({
        id: 41,
        run_id: engine.run.id,
        decision_id: 301,
        signal_id: sigId,
        venue: "binance-testnet",
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        mode: "strict",
        status: "opening",
        order_state: "new",
        order_id: "maker-fresh-41",
        client_order_id: "cb_maker_41",
        entry_mode: "maker",
        opened_ts: Date.now() / 1000 - 1, // < 8s maker wait window
        closed_ts: null,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 49990,
        exit_price: null,
        requested_qty: 0.1,
        qty: 0,
        notional: 0,
        risk_usd: 25,
        ev_r: 0.2,
        sl_price: 49750,
        tp_price: 50500,
        fees: 0,
        pnl_usdt: null,
        realized_pnl: null,
        r_multiple: null,
        r_mult: null,
        close_reason: null,
        entry_slip_bp: 0,
        exit_slip_bp: null,
        exit_fills: null,
        entry_wait_ms: null,
        entry_latency_ms: 10,
      });

      engine.privateClient = {
        cancelAll: async () => ({ cancelledSymbols: ["BTCUSDT"] }),
        getPositions: async () => [],
        getOpenOrders: async () => [],
        getOrder: async () => ({ order_id: "maker-fresh-41", status: "Cancelled", executed_qty: 0 }),
      } as any;

      const killRes = await engine.killAll("test kill");
      assert.equal(killRes.verified_flat, true);
      assert.equal(engine.trades[0].status, "unfilled");
      assert.equal(engine.trades[0].order_state, "cancelled");
      assert.equal(engine.trades[0].close_reason, "kill_switch");
      assert.equal(readSignalByIdDb(sigId)?.lifecycle_state, "CANCELLED");
    } finally {
      cleanup();
    }
  });

  it("6. Unverified closed trades keep null PnL/R across syncTradeFinancialFields and reconcileDailyAccounting", async () => {
    const { engine, cleanup } = makeTempEngine({ venue: "binance-testnet", tradingEnabled: true });
    try {
      const nowSec = Date.now() / 1000;
      const tr: any = {
        id: 61,
        run_id: engine.run.id,
        venue: "binance-testnet",
        decision_id: null,
        symbol: "BTCUSDT",
        side: "long",
        mode: "strict",
        status: "closed",
        entry_mode: "taker",
        opened_ts: nowSec - 120,
        closed_ts: nowSec - 60,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50000,
        exit_price: 50100,
        requested_qty: 0.1,
        qty: 0.1,
        notional: 5000,
        risk_usd: 25,
        initial_risk_usd: 25,
        ev_r: 0.2,
        sl_price: 49750,
        tp_price: 50500,
        fees: 2.5,
        entry_fee: 2.5,
        pnl_usdt: null,
        realized_pnl: null,
        gross_pnl_usdt: null,
        net_pnl_usdt: null,
        r_multiple: null,
        r_mult: null,
        reconciled: false,
        close_reason: "exchange_closed_unverified",
        entry_slip_bp: 0,
        exit_slip_bp: null,
        exit_fills: null,
        entry_wait_ms: 0,
        entry_latency_ms: 10,
      };
      syncTradeFinancialFields(tr, -0.5);
      assert.equal(tr.pnl_usdt, null);
      assert.equal(tr.gross_pnl_usdt, null);
      assert.equal(tr.net_pnl_usdt, null);
      assert.equal(tr.realized_pnl, null);
      assert.equal(tr.r_multiple, null);
      assert.equal(tr.funding_usdt, -0.5);

      engine.s.max_consec_losses = 1;
      engine.trades.push(tr);
      engine.privateClient = {
        getOpenOrders: async () => [],
        getPositions: async () => [],
        getWalletBalance: async () => ({ total: 1000, available: 1000, equity: 1000, unrealized_pnl: 0 }),
        getClosedPnl: async () => [],
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
      } as any;

      await engine.syncAccount();
      assert.equal(engine.trades[0].pnl_usdt, null);
      assert.equal(engine.trades[0].net_pnl_usdt, null);
      assert.equal(engine.trades[0].reconciled, false);
      assert.equal(engine.riskState.halted_reason, null);
    } finally {
      cleanup();
    }
  });

  it("7. Venue isolation scopes knownExitIds, reconcileWithExchange, and getAccountingLedger(null)", async () => {
    const { engine, cleanup } = makeTempEngine({ venue: "binance-testnet", tradingEnabled: true });
    try {
      const nowSec = Date.now() / 1000;
      const testnetRunId = engine.run.id;
      engine.trades.push({
        id: 71,
        run_id: testnetRunId,
        venue: "binance-testnet",
        decision_id: null,
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        mode: "strict",
        status: "closed",
        entry_mode: "taker",
        opened_ts: nowSec - 60,
        closed_ts: nowSec - 10,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50000,
        exit_price: null,
        requested_qty: 0.1,
        qty: 0.1,
        notional: 5000,
        risk_usd: 25,
        ev_r: 0.2,
        sl_price: 49750,
        tp_price: 50500,
        fees: 2,
        entry_fee: 2,
        pnl_usdt: null,
        realized_pnl: null,
        gross_pnl_usdt: null,
        net_pnl_usdt: null,
        r_multiple: null,
        r_mult: null,
        reconciled: false,
        exit_order_ids: ["testnet-exit-71"],
        close_reason: "exchange_closed_unverified",
        entry_slip_bp: 0,
        exit_slip_bp: null,
        exit_fills: null,
        entry_wait_ms: 0,
        entry_latency_ms: 10,
      });

      engine.s.venue = "binance";
      engine.switchVenueRiskState("binance-testnet", "binance");
      engine.riskState.income_ledger = [];

      let includeIds: string[] | undefined;
      engine.privateClient = {
        getOpenOrders: async () => [],
        getPositions: async () => [],
        getWalletBalance: async () => ({ total: 5000, available: 5000, equity: 5000, unrealized_pnl: 0 }),
        getClosedPnl: async (_sym?: string, _lim?: number, opts?: { includeOrderIds?: string[] }) => {
          includeIds = opts?.includeOrderIds;
          return [
            {
              symbol: "BTCUSDT",
              order_id: "live-exit-99",
              positionSide: "BOTH",
              closed_pnl: 999,
              close_fee: 1,
              exec_qty: 0.1,
              exit_price: 59990,
              fill_count: 1,
              updated_ms: Date.now(),
            },
          ];
        },
        getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
      } as any;

      await engine.syncAccount();
      assert.equal(includeIds, undefined);
      assert.equal(engine.trades[0].reconciled, false);
      assert.equal(engine.trades[0].pnl_usdt, null);
      const liveLedger = engine.getAccountingLedger(null);
      assert.equal(liveLedger.closed_trades, 0);
    } finally {
      cleanup();
    }
  });

  it("8. mergeClosedRows keeps all order_ids and prevents double-claiming secondary exits", async () => {
    const { engine, cleanup } = makeTempEngine({ venue: "binance-testnet" });
    try {
      const nowSec = Date.now() / 1000;
      const merged = (engine as any).mergeClosedRows([
        { symbol: "BTCUSDT", order_id: "ord-a", exec_qty: 0.4, exit_price: 50100, closed_pnl: 40, close_fee: 1, fill_count: 1, updated_ms: Date.now() - 1000 },
        { symbol: "BTCUSDT", order_id: "ord-b", exec_qty: 0.6, exit_price: 50200, closed_pnl: 60, close_fee: 1.5, fill_count: 1, updated_ms: Date.now() },
      ]);
      assert.deepEqual(merged.order_ids, ["ord-a", "ord-b"]);

      const t1: any = {
        id: 81,
        run_id: engine.run.id,
        venue: "binance-testnet",
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        status: "closed",
        reconciled: false,
        opened_ts: nowSec - 60,
        closed_ts: nowSec - 5,
        entry_price: 50000,
        qty: 1,
        notional: 50000,
        risk_usd: 100,
        fees: 2,
        entry_fee: 2,
        pnl_usdt: null,
        realized_pnl: null,
        exit_order_ids: ["ord-a", "ord-b"],
      };
      const t2: any = {
        id: 82,
        run_id: engine.run.id,
        venue: "binance-testnet",
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        status: "closed",
        reconciled: false,
        opened_ts: nowSec - 50,
        closed_ts: nowSec - 4,
        entry_price: 50000,
        qty: 1,
        notional: 50000,
        risk_usd: 100,
        fees: 2,
        entry_fee: 2,
        pnl_usdt: null,
        realized_pnl: null,
      };
      engine.trades.push(t1, t2);
      await (engine as any).reconcileWithExchange(
        { total: 1000, available: 1000, equity: 1000, unrealized_pnl: 0 },
        [],
        [],
        [
          { symbol: "BTCUSDT", order_id: "ord-a", positionSide: "BOTH", exec_qty: 0.4, exit_price: 50100, closed_pnl: 40, close_fee: 1, fill_count: 1, updated_ms: Date.now() - 1000 },
          { symbol: "BTCUSDT", order_id: "ord-b", positionSide: "BOTH", exec_qty: 0.6, exit_price: 50200, closed_pnl: 60, close_fee: 1.5, fill_count: 1, updated_ms: Date.now() },
        ]
      );
      assert.equal(t1.reconciled, true);
      assert.deepEqual(t1.exit_order_ids, ["ord-a", "ord-b"]);
      assert.equal(t2.reconciled, false);
    } finally {
      cleanup();
    }
  });

  it("9. computeAccountingLedger handles signed COMMISSION and COMMISSION_REBATE", () => {
    const ledger = computeAccountingLedger(
      [
        {
          id: 91,
          run_id: 1,
          symbol: "BTCUSDT",
          side: "long",
          status: "closed",
          opened_ts: 1000,
          closed_ts: 1100,
          qty: 1,
          notional: 50000,
          risk_usd: 100,
          entry_price: 50000,
          exit_price: 50010,
          fees: 1.5,
          pnl_usdt: 10,
          realized_pnl: 10,
          gross_pnl_usdt: 10,
          commissions_usdt: 1.5,
          r_multiple: 0.085,
          r_mult: 0.085,
        },
      ],
      [
        { id: "i1", tran_id: "1", symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 10, time: 1100_000, asset: "USDT" },
        { id: "i2", tran_id: "2", symbol: "BTCUSDT", income_type: "COMMISSION", income: -2.0, time: 1100_000, asset: "USDT" },
        { id: "i3", tran_id: "3", symbol: "BTCUSDT", income_type: "COMMISSION_REBATE", income: 0.5, time: 1100_000, asset: "USDT" },
      ] as any,
      [],
      { runId: 1, runStartedTs: 990 }
    );
    assert.equal(ledger.exchange_commissions_usdt, 1.5);
    assert.equal(ledger.exchange_net_realized_pnl_usdt, 8.5);
    assert.equal(ledger.reconciliation_gap_usdt, 0);
  });

  it("10. reconcileMakerEntry refuses to adopt unrelated position on 0 fill, and runs authorizePostFillRisk on real fill", async () => {
    const { engine, cleanup } = makeTempEngine({ venue: "binance-testnet" });
    try {
      const sigId = "sig-maker-guard-1";
      recordSignalDb({
        signal_id: sigId,
        decision_id: 901,
        snapshot_id: "snap-901",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "UP",
        proposed_side: "long",
        strategy_id: "trend-momentum-v1",
        strategy_version: "1.0.0",
        market_regime: "LOW_VOL_TREND",
        forecast_horizon: 120,
        forecast_ts: Date.now() - 10_000,
        expires_at: Date.now() + 60_000,
        probability_up: 0.6,
        probability_down: 0.2,
        probability_neutral: 0.2,
        expected_return: 0.01,
        expected_value: 0.2,
        uncertainty: 0.2,
        confidence: 0.6,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "EXECUTION_PENDING",
        calibrated: true,
        payload: {},
      });

      const zeroFillTr: any = {
        id: 101,
        run_id: engine.run.id,
        venue: "binance-testnet",
        decision_id: 901,
        signal_id: sigId,
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        mode: "strict",
        status: "opening",
        order_state: "new",
        order_id: "mk-0",
        entry_mode: "maker",
        opened_ts: Date.now() / 1000 - 10,
        closed_ts: null,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 49990,
        exit_price: null,
        requested_qty: 0.1,
        qty: 0,
        notional: 0,
        risk_usd: 25,
        authorized_risk_usd: 10,
        ev_r: 0.2,
        sl_price: 49750,
        tp_price: 50500,
        fees: 0,
        pnl_usdt: null,
        realized_pnl: null,
        r_multiple: null,
        r_mult: null,
        close_reason: null,
      };
      engine.trades.push(zeroFillTr);
      engine.privateClient = {
        cancelOrder: async () => ({ order_id: "mk-0", status: "Cancelled", executed_qty: 0 }),
        getOrder: async () => ({ order_id: "mk-0", status: "Cancelled", executed_qty: 0 }),
        getOpenOrders: async () => [],
        getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.5, entry_price: 50000, stop_loss: 49000, take_profit: 52000 }],
      } as any;

      await (engine as any).reconcileMakerEntry(zeroFillTr);
      assert.equal(zeroFillTr.status, "unfilled");
      assert.equal(zeroFillTr.qty, 0);

      // Now verify real fill runs authorizePostFillRisk & marks signal EXECUTED via tr.signal_id
      let authCalled = false;
      const origAuth = engine.authorizePostFillRisk.bind(engine);
      engine.authorizePostFillRisk = async (t: any, f: any) => {
        authCalled = true;
        return origAuth(t, f);
      };
      const filledTr: any = {
        ...zeroFillTr,
        id: 102,
        status: "opening",
        order_state: "new",
        order_id: "mk-1",
        qty: 0,
        authorized_risk_usd: 10,
        risk_breach: false,
      };
      engine.trades.push(filledTr);
      engine.privateClient = {
        cancelOrder: async () => ({ order_id: "mk-1", status: "Cancelled", executed_qty: 0.2, avg_price: 50000 }),
        getOpenOrders: async () => [],
        getPositions: async () => [{ symbol: "BTCUSDT", side: "long", positionSide: "BOTH", size: 0.2, entry_price: 50000, stop_loss: 49750, take_profit: 50500 }],
        placeOrder: async () => ({ order_id: "trim-1", executed_qty: 0.1, avg_price: 50000 }),
        getClosedPnl: async () => [],
      } as any;
      await (engine as any).reconcileMakerEntry(filledTr);
      assert.equal(filledTr.status, "open");
      assert.equal(authCalled, true);
      assert.equal(filledTr.risk_breach, true);
      assert.equal(readSignalByIdDb(sigId)?.lifecycle_state, "EXECUTED");
    } finally {
      cleanup();
    }
  });

  it("11. killAll merges multi-order closed rows and excludes recordedPartialIds", async () => {
    const { engine, cleanup } = makeTempEngine({ venue: "binance-testnet" });
    try {
      const nowSec = Date.now() / 1000;
      const tr: any = {
        id: 111,
        run_id: engine.run.id,
        venue: "binance-testnet",
        decision_id: null,
        symbol: "BTCUSDT",
        side: "long",
        position_side: "BOTH",
        mode: "strict",
        status: "opening",
        order_state: "partially_filled",
        order_id: "mk-kill-1",
        client_order_id: "cb_mk_kill_1",
        entry_mode: "maker",
        opened_ts: nowSec - 30,
        closed_ts: null,
        ref_price: 50000,
        decision_price: 50000,
        entry_price: 50000,
        exit_price: null,
        requested_qty: 1,
        qty: 1,
        notional: 50000,
        risk_usd: 100,
        ev_r: 0.2,
        sl_price: 49900,
        tp_price: 50300,
        fees: 2,
        entry_fee: 2,
        pnl_usdt: null,
        realized_pnl: null,
        r_multiple: null,
        r_mult: null,
        close_reason: null,
        partial_closes: [{ ts: nowSec - 20, qty: 0.2, exit_price: 50050, gross_pnl_usdt: 10, commission_usdt: 0.5, source: "exchange", order_id: "part-1" }],
        partial_realized_pnl_usdt: 10,
        partial_commissions_usdt: 0.5,
      };
      engine.trades.push(tr);
      engine.privateClient = {
        cancelAll: async () => ({ cancelledSymbols: ["BTCUSDT"] }),
        getPositions: async () => [],
        getOpenOrders: async () => [],
        getOrder: async () => ({ order_id: "mk-kill-1", status: "Cancelled", executed_qty: 1 }),
        getClosedPnl: async () => [
          { symbol: "BTCUSDT", order_id: "part-1", positionSide: "BOTH", exec_qty: 0.2, exit_price: 50050, closed_pnl: 10, close_fee: 0.5, fill_count: 1, updated_ms: Date.now() - 20_000 },
          { symbol: "BTCUSDT", order_id: "kill-a", positionSide: "BOTH", exec_qty: 0.3, exit_price: 50100, closed_pnl: 30, close_fee: 0.6, fill_count: 1, updated_ms: Date.now() - 1_000 },
          { symbol: "BTCUSDT", order_id: "kill-b", positionSide: "BOTH", exec_qty: 0.5, exit_price: 50200, closed_pnl: 100, close_fee: 1.0, fill_count: 1, updated_ms: Date.now() },
        ],
      } as any;

      await engine.killAll("test multi-order kill");
      assert.equal(tr.status, "closed");
      assert.equal(tr.gross_pnl_usdt, 140); // 10 partial + 30 kill-a + 100 kill-b (part-1 excluded!)
      assert.deepEqual(tr.exit_order_ids, ["kill-a", "kill-b"]);
    } finally {
      cleanup();
    }
  });
});
