import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { AuthManager } from "../server/auth.ts";
import { ModelClient } from "../server/modelClient.ts";
import { secureProviderFetch } from "../server/providerSecurity.ts";
import { computeAccountingLedger, type TradeAccountingLike } from "../server/accounting.ts";
import { AdaptiveStrategyManager } from "../server/adaptiveStrategy.ts";
import { computeMulticlassCalibration } from "../server/signalContract.ts";
import { BinancePublicFeed } from "../server/binancePublic.ts";
import { MarketStore } from "../server/store.ts";
import http from "node:http";
import { authorizeExploration, classifyIntegrityState } from "../server/signalIntegrity.ts";
import { executeSafeReverse, resolvePositionIntent } from "../server/positionIntelligence.ts";
import { BinancePrivateStream } from "../server/binancePrivate.ts";
import { computePerformanceMetrics, evaluateEdgeExpiration, type ValidationObservation } from "../server/validation.ts";
import { detectMarketRegime } from "../server/regime.ts";
import { rangePosition, binMidpointsR, tfBlock, baseRates } from "../server/quant.ts";
import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { SymbolState, type Bar } from "../server/store.ts";
import { closeDb, initDb, recordSignalDb, readSignalsDb } from "../server/db.ts";

class MockWebSocket extends EventEmitter {
  readyState = 1;
  static OPEN = 1;
  ping() {}
  close() {
    this.readyState = 3;
    this.emit("close");
  }
}

function makeBars(count: number, startPrice = 100, step = 0.5): Bar[] {
  const out: Bar[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = Math.max(0.01, price + step);
    const high = Math.max(open, close) + 0.3;
    const low = Math.max(0.01, Math.min(open, close) - 0.3);
    out.push({
      t: (1_700_000_000 + i * 300) * 1000,
      o: open,
      h: high,
      l: low,
      c: close,
      v: 100 + i,
      turnover: (100 + i) * close,
      closed: true,
    });
    price = close;
  }
  return out;
}

describe("Re-audit fixes", () => {
  it("authorizeExploration rejects non-finite inputs and clamps expRisk <= normalRiskPct", () => {
    const base = {
      explorationMode: true,
      explorationLiveAuthorized: true,
      isLiveVenue: true,
      integrityState: "VALID" as const,
      bestEv: 0.25,
      evLong: 0.25,
      evShort: -0.1,
      minLeanR: 0.1,
      safetyReasons: [],
      alphaReasonsCount: 0,
      exploreRiskPct: 0.05,
      normalRiskPct: 0.25,
    };

    assert.equal(authorizeExploration({ ...base, evLong: Number.NaN }).authorized, false);
    assert.equal(authorizeExploration({ ...base, evShort: Number.POSITIVE_INFINITY }).authorized, false);
    assert.equal(authorizeExploration({ ...base, minLeanR: Number.NaN }).authorized, false);
    assert.equal(authorizeExploration({ ...base, bestEv: Number.NaN }).authorized, false);
    assert.equal(authorizeExploration({ ...base, exploreRiskPct: 0 }).authorized, false);
    assert.equal(authorizeExploration({ ...base, normalRiskPct: Number.NaN }).authorized, false);

    const lowNormal = authorizeExploration({ ...base, normalRiskPct: 0.005, exploreRiskPct: 0.02 });
    assert.equal(lowNormal.authorized, true);
    assert.ok(lowNormal.riskPct <= 0.005, `expected riskPct <= 0.005, got ${lowNormal.riskPct}`);

    const badBestEv = authorizeExploration({ ...base, bestEv: Number.NaN });
    assert.equal(badBestEv.authorized, false);
    assert.ok(!badBestEv.reason.includes("NaN") || badBestEv.reason.length > 0);
  });

  it("classifyIntegrityState includes missingOptional reason when requireAllSevenDimensions is true", () => {
    const res = classifyIntegrityState(
      {
        ok: false,
        missingCore: [],
        missingOptional: ["big_move", "setup_quality"],
        invalidValues: [],
        sumErrors: [],
        warnings: [],
      },
      {
        coherence: 1,
        flags: [],
        criticalFlags: [],
        warnings: [],
      },
      { requireAllSevenDimensions: true }
    );
    assert.equal(res.state, "INVALID");
    assert.ok(res.reasons.length > 0, "expected non-empty reasons for strict 7-question rejection");
    assert.ok(res.reasons.some((r) => r.includes("big_move") && r.includes("setup_quality")));
  });

  it("positionIntelligence handles NaN qty safely without calling closeCurrentPosition", async () => {
    const holdIntent = resolvePositionIntent({
      action: "HOLD",
      marketMode: "futures_hedge",
      currentSide: "long",
      currentQty: Number.NaN,
    });
    assert.equal(holdIntent.executionIntent.positionSide, null);

    let closeCalled = false;
    const rev = await executeSafeReverse("short", {
      verifyCurrentPosition: async () => ({ side: "long", qty: Number.NaN }),
      closeCurrentPosition: async () => {
        closeCalled = true;
        return { ok: true };
      },
      confirmFlat: async () => true,
      reconcileAccount: async () => ({ ok: true }),
      reevaluateNewSignal: async () => ({ authorized: true, reason: "ok" }),
      openNewPosition: async () => ({ ok: true }),
    });
    assert.equal(rev.ok, false);
    assert.equal(rev.abortedAt, "verify_position");
    assert.equal(closeCalled, false);
  });

  it("BinancePrivateStream ignores ACCOUNT_UPDATE with only non-USDT balances", async () => {
    const wsHolder: { current: MockWebSocket | null } = { current: null };
    const walletUpdates: any[][] = [];
    const stream = new BinancePrivateStream(
      "test-key",
      "test-secret",
      { private_rest: "https://testnet.binancefuture.com", private_ws: "wss://stream.binancefuture.com/ws" },
      {
        onStatus: () => {},
        onWallet: (rows) => walletUpdates.push(rows),
        onExecution: () => {},
      },
      {
        fetchImpl: async () => ({ ok: true, json: async () => ({ listenKey: "abc123" }) }) as any,
        wsFactory: () => {
          const mock = new MockWebSocket();
          wsHolder.current = mock;
          return mock as any;
        },
      }
    );

    await stream.start();
    try {
      const wsInstance = wsHolder.current;
      assert.ok(wsInstance);
      wsInstance.emit("open");
      wsInstance.emit(
        "message",
        Buffer.from(
          JSON.stringify({
            e: "ACCOUNT_UPDATE",
            a: {
              B: [{ a: "BNB", wb: "10.0", cw: "10.0" }],
              P: [],
            },
          })
        )
      );
      assert.equal(walletUpdates.length, 0);

      wsInstance.emit(
        "message",
        Buffer.from(
          JSON.stringify({
            e: "ACCOUNT_UPDATE",
            a: {
              B: [
                { a: "BNB", wb: "10.0", cw: "10.0" },
                { a: "USDT", wb: "250.5", cw: "200.0" },
              ],
              P: [],
            },
          })
        )
      );
      assert.equal(walletUpdates.length, 1);
      assert.equal(walletUpdates[0][0].coin[0].coin, "USDT");
      assert.equal(walletUpdates[0][0].coin[0].equity, 250.5);
    } finally {
      stream.stop();
    }
  });

  it("validation orders OOS rows chronologically and ignores invalid probability pairs", () => {
    const baseRows: ValidationObservation[] = [];
    const rVals = [1, 1, -1, -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, -1, 1, -1, 1, 1, 1, -1];
    for (let i = 0; i < rVals.length; i++) {
      baseRows.push({
        id: i + 1,
        ts: 1000 + i * 60,
        endTs: 1050 + i * 60,
        symbol: "BTCUSDT",
        side: "long",
        predictedPUp: 0.6,
        actualUp: rVals[i] > 0 ? 1 : 0,
        netR: rVals[i],
        executed: true,
      });
    }
    const shuffled = [...baseRows].reverse();
    const resChrono = evaluateEdgeExpiration(baseRows, { minSamples: 10 });
    const resShuffled = evaluateEdgeExpiration(shuffled, { minSamples: 10 });
    assert.equal(resChrono.rollingDrawdownR, resShuffled.rollingDrawdownR);

    const poisoned: ValidationObservation[] = [
      ...baseRows.slice(0, 2),
      { ...baseRows[0], id: 901, predictedPUp: 1.8, actualUp: 1, executed: false },
      { ...baseRows[0], id: 902, predictedPUp: -0.2, actualUp: 0, executed: false },
      { ...baseRows[0], id: 903, predictedPUp: 0.5, actualUp: 2 as any, executed: false },
    ];
    const cleanMetrics = computePerformanceMetrics("clean", baseRows.slice(0, 2), { minSamples: 10 });
    const poisonedMetrics = computePerformanceMetrics("poisoned", poisoned, { minSamples: 10 });
    assert.equal(poisonedMetrics.brierScore, cleanMetrics.brierScore);
    assert.equal(poisonedMetrics.logLoss, cleanMetrics.logLoss);
  });

  it("detectMarketRegime ignores invalid BBO spreads and future/non-positive liquidations", () => {
    const s = new Settings();
    const st = new SymbolState("BTCUSDT");
    const bars5 = makeBars(60, 100, 0.2);
    const bars60 = makeBars(60, 95, 0.4);
    const bars240 = makeBars(60, 90, 0.8);
    st.bars[s.decision_tf] = bars5;
    st.bars["60"] = bars60;
    st.bars["240"] = bars240;

    const nowMs = Date.now();
    st.bids = [[0, 10]];
    st.asks = [[-5, 10]];
    st.liquidations = [
      [nowMs + 600_000, "SELL", 50_000_000],
      [nowMs - 1_000, "SELL", -10_000],
    ];
    st.ticker = { last: 112, turnover24h: 10_000_000 };

    const reg = detectMarketRegime(st, s);
    assert.ok(Number.isFinite(reg.trend_score));
    assert.ok(Number.isFinite(reg.micro_stress_score));
    assert.equal(reg.micro_stress_score, 0, "invalid BBO spread and future/negative liquidations should produce zero stress");
  });

  it("quant helpers handle NaN and non-positive denominators safely", () => {
    assert.equal(rangePosition([Number.NaN, 10, 12], [Number.NaN, 8, 9], 10, 3), 0.5);
    assert.equal(rangePosition([Number.NaN], [Number.NaN], 10, 3), null);
    assert.equal(rangePosition([10, 12], [8, 9], Number.NaN, 3), null);

    const midsZero = binMidpointsR(0, 100);
    assert.equal(midsZero.length, 7);
    assert.ok(midsZero.every((m) => Number.isFinite(m)));

    const midsNeg = binMidpointsR(-10, -5);
    assert.ok(midsNeg.every((m) => Number.isFinite(m)));

    const bars = makeBars(30, 100, 0.5);
    bars[bars.length - 13].c = 0;
    bars[bars.length - 6].c = 0;
    bars[bars.length - 21].c = 0;
    bars[bars.length - 3].l = 0;
    const tb = tfBlock(bars);
    assert.ok(tb);
    assert.equal(tb.return_last_12_bars_pct, null);
    assert.equal(tb.chg_5_bars_pct, null);
    assert.equal(tb.chg_20_bars_pct, null);
    assert.equal(tb.dist_to_swing_low_pct, null);

    const brBars = makeBars(50, 100, 0.2);
    brBars[5].c = Number.NaN;
    brBars[6].c = -10;
    const br = baseRates(brBars, 5, 50, 100);
    assert.ok(br);
    assert.ok(Number.isFinite(br.direction_up));
  });

  it("Settings.parseConfig rejects min_sl_bp or min_sl_bp_vol greater than max_sl_bp", () => {
    const s = new Settings();
    assert.throws(() => s.parseConfig({ min_sl_bp: 300, max_sl_bp: 200 }), /Min SL/i);
    assert.throws(() => s.parseConfig({ min_sl_bp_vol: 250, max_sl_bp: 200 }), /Min volatility SL/i);
    const valid = s.parseConfig({ min_sl_bp: 80, max_sl_bp: 200 });
    assert.equal(valid.min_sl_bp, 80);
    assert.equal(valid.max_sl_bp, 200);
  });

  it("Engine.syncAccountImpl calls getOpenOrders only once", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-sync-once-"));
    try {
      const s = new Settings();
      const eng = new Engine(s, { persistenceDir: dir });
      let openOrdersCalls = 0;
      let passedPreloaded: any = undefined;
      eng.privateClient = {
        getOpenOrders: async () => {
          openOrdersCalls++;
          return [];
        },
        getWalletBalance: async () => ({
          equity: 1000,
          available: 1000,
          wallet_balance: 1000,
          unrealized_pnl: 0,
          coins: [{ coin: "USDT", equity: 1000, available: 1000, wallet_balance: 1000, unrealized_pnl: 0 }],
        }),
        getClosedPnl: async () => [],
        getPositions: async (_includeZero: boolean, preloaded?: any[]) => {
          passedPreloaded = preloaded;
          return [];
        },
      } as any;

      await eng.syncAccountImpl();
      assert.equal(openOrdersCalls, 1);
      assert.ok(Array.isArray(passedPreloaded));
      eng.stop();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Engine.start aborts cleanly if stop() is called during initial syncAccount", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-start-stop-"));
    try {
      const s = new Settings();
      const eng = new Engine(s, { persistenceDir: dir });
      let streamStarted = false;
      eng.privateClient = {} as any;
      (eng as any).feed = {
        warmup: async () => {},
        start: () => {},
        stop: () => {},
      };
      (eng as any).context = {
        start: async () => {},
        stop: () => {},
      };
      (eng as any).syncAccount = async () => {
        eng.stop();
      };
      (eng as any).startPrivateStream = () => {
        streamStarted = true;
      };

      await eng.start();
      assert.equal(streamStarted, false);
      assert.equal((eng as any).timers.length, 0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("db resets state on closeDb and persists signals cleanly with throttled pruning", () => {
    const prevDir = process.env.CALIBRAIN_DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-db-reset-"));
    process.env.CALIBRAIN_DATA_DIR = dir;
    try {
      closeDb();
      assert.ok(initDb());
      const ok = recordSignalDb({
        signal_id: "sig-reaudit-1",
        decision_id: null,
        snapshot_id: "snap-reaudit-1",
        symbol: "BTCUSDT",
        market_type: "futures",
        direction: "long",
        proposed_side: "long",
        strategy_id: null,
        strategy_version: null,
        market_regime: "trend_up",
        forecast_horizon: 12,
        forecast_ts: Date.now(),
        expires_at: Date.now() + 3600_000,
        probability_up: 0.6,
        probability_down: 0.3,
        probability_neutral: 0.1,
        expected_return: 0.2,
        expected_value: 0.15,
        uncertainty: 0.2,
        confidence: 0.7,
        validation_status: "VALID",
        authorization_status: "AUTHORIZED",
        lifecycle_state: "ACTIVE",
        calibrated: true,
        payload: { test: true },
      });
      assert.equal(ok, true);
      const rows = readSignalsDb({ limit: 5 });
      assert.ok(rows.some((r) => r.signal_id === "sig-reaudit-1"));
      closeDb();
    } finally {
      closeDb();
      if (prevDir == null) delete process.env.CALIBRAIN_DATA_DIR;
      else process.env.CALIBRAIN_DATA_DIR = prevDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Re-Audit Fixes Batch 2", () => {
  it("AuthManager.loginAsync rejects when passcode changes concurrently during hashing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-auth-race-"));
    try {
      const auth = new AuthManager({
        authFilePath: path.join(dir, "auth.json"),
        signingSecret: "a".repeat(64),
      });
      await auth.claimAsync("1234");

      const origHashAsync = (auth as any).hashPasscodeAsync.bind(auth);
      let releaseLoginHash!: () => void;
      const loginHashGate = new Promise<void>((r) => {
        releaseLoginHash = r;
      });
      let notifyLoginHashing!: () => void;
      const loginHashingStarted = new Promise<void>((r) => {
        notifyLoginHashing = r;
      });
      let blockedLoginHashOnce = false;
      (auth as any).hashPasscodeAsync = async (pass: string, salt: string) => {
        const res = await origHashAsync(pass, salt);
        if (!blockedLoginHashOnce && pass === "1234") {
          blockedLoginHashOnce = true;
          notifyLoginHashing();
          await loginHashGate;
        }
        return res;
      };

      const loginPromise = auth.loginAsync("1234", "1.2.3.4");
      await loginHashingStarted;
      await auth.changePasscodeAsync("1234", "5678", false, "1.2.3.4");
      releaseLoginHash();

      await assert.rejects(() => loginPromise, /changed concurrently/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ModelClient invokes Gemini fallback at most once on Apple incomplete failure and rejects unknown news provider", async () => {
    const s = new Settings();
    s.gemini_only_mode = false;
    s.model_provider = "apple";
    const client = new ModelClient(s, "fake-gemini-key", {
      appleAvailable: () => true,
      appleGenerate: async () => ({ ok: true, text: JSON.stringify({ answers: {} }), error: null }),
    });

    let geminiCalls = 0;
    const origSystemOne = client.systemOne.bind(client);
    client.systemOne = async (state, questions, providerOverride, opts) => {
      if (providerOverride === "gemini") {
        geminiCalls++;
        throw new Error("gemini down");
      }
      return origSystemOne(state, questions, providerOverride, opts);
    };

    const q = {
      direction: { type: "noul", instructions: "dir?", criteria: { true: "up", false: "down" } },
    };
    await assert.rejects(() => client.systemOne({ symbol: "BTCUSDT" }, q, "apple"), /gemini down/);
    assert.equal(geminiCalls, 1);

    await assert.rejects(
      () =>
        client.analyzeNewsHeadlines(
          [{ id: "n1", source: "rss", title: "BTC news" }],
          ["BTCUSDT"],
          "unknown_provider"
        ),
      /Unsupported model provider/i
    );
  });

  it("Engine.applyClosedTradeRow nulls partial PnL instead of locking it as final when close row is missing", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-close-missing-row-"));
    try {
      const s = new Settings();
      const eng = new Engine(s, { persistenceDir: dir });
      eng.riskState.income_ledger = [
        { symbol: "BTCUSDT", income_type: "FUNDING_FEE", income: -1.25, time: 1_700_000_050_000 },
      ] as any;
      const trade: any = {
        id: "tr-partial-1",
        symbol: "BTCUSDT",
        side: "long",
        status: "open",
        qty: 0.5,
        opened_ts: 1_700_000_000,
        decision_price: 50_000,
        entry_price: 50_000,
        risk_usd: 100,
        initial_risk_usd: 100,
        fees: 2,
        entry_fee: 1,
        partial_realized_pnl_usdt: 45,
        partial_commissions_usdt: 1,
        gross_pnl_usdt: 45,
        net_pnl_usdt: 43,
        pnl_usdt: 45,
        realized_pnl: 45,
      };
      (eng as any).applyClosedTradeRow(trade, null, "exchange", 1_700_000_100);
      assert.equal(trade.gross_pnl_usdt, null);
      assert.equal(trade.net_pnl_usdt, null);
      assert.equal(trade.pnl_usdt, null);
      assert.equal(trade.realized_pnl, null);
      assert.equal(trade.r_multiple, null);
      assert.equal(trade.funding_usdt, -1.25);
      eng.stop();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("secureProviderFetch supports null-body 204 and 304 responses without throwing TypeError", async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === "/204") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(304);
      res.end();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    try {
      const addr = srv.address() as any;
      const base = `http://127.0.0.1:${addr.port}`;
      const r204 = await secureProviderFetch(`${base}/204`, { allowLocalEndpoint: true, enforceSsrf: true });
      assert.equal(r204.status, 204);
      const r304 = await secureProviderFetch(`${base}/304`, { allowLocalEndpoint: true, enforceSsrf: true });
      assert.equal(r304.status, 304);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it("computeAccountingLedger skips malformed non-finite timestamps in run scope", () => {
    const trades: TradeAccountingLike[] = [
      {
        id: 1,
        run_id: 1,
        symbol: "BTCUSDT",
        side: "long",
        status: "closed",
        qty: 1,
        notional: 50_000,
        risk_usd: 100,
        entry_price: 50_000,
        exit_price: 50_010,
        fees: 1,
        pnl_usdt: 10,
        realized_pnl: 10,
        r_multiple: 0.09,
        r_mult: 0.09,
        opened_ts: 1_000_000,
        closed_ts: 1_000_100,
        gross_pnl_usdt: 10,
        commissions_usdt: 1,
      },
    ];
    const income = [
      { symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 10, time: 1_000_100_000 },
      { symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 9999, time: Number.NaN },
      { symbol: "ETHUSDT", income_type: "COMMISSION", income: -500, time: "bad-time" as any },
    ];
    const ledger = computeAccountingLedger(trades, income as any, [], { runId: 1, runStartedTs: 999_990 });
    assert.equal(ledger.exchange_realized_pnl_usdt, 10);
    assert.equal(ledger.exchange_commissions_usdt, 0);
  });

  it("AdaptiveStrategyManager handles NaN metrics in selectForContext and skips invalid probabilities in evaluateStrategies", () => {
    const prevDir = process.env.CALIBRAIN_DATA_DIR;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aih-strat-"));
    process.env.CALIBRAIN_DATA_DIR = dir;
    try {
      closeDb();
      const mgr = new AdaptiveStrategyManager();
      const trend = mgr.listStrategies().find((s) => s.strategy_id === "trend-momentum-v1")!;
      trend.performance_summary = {
        total_trades: 12,
        win_rate: 0.5,
        expectancy_r: Number.NaN,
        sharpe: Number.NaN,
        net_pnl_usdt: 0,
        max_drawdown_pct: 0,
      };
      const s = new Settings();
      const sel = mgr.selectForContext({ regime: "STRONG_UPTREND", confidence: 0.9 } as any, s);
      for (const c of sel.candidates) {
        assert.ok(Number.isFinite(c.score), `score should be finite for ${c.strategy_id}`);
      }

      const decs = Array.from({ length: 6 }, (_, i) => ({
        id: i + 1,
        symbol: "BTCUSDT",
        decision_json: { strategy_id: "trend-momentum-v1", p_up: i === 0 ? 1.5 : 0.6 },
        label_json: { direction: true },
      }));
      const evalRes = mgr.evaluateStrategies([], decs);
      const trendEval = evalRes.find((r) => r.strategy.strategy_id === "trend-momentum-v1")!;
      // Remaining 5 valid samples all have p=0.6, y=1 => Brier = (0.6 - 1)^2 = 0.16 exactly (1.5 would clamp to 1.0 and bias to 0.1333)
      assert.equal(trendEval.strategy.performance_summary?.brier_score, 0.16);
    } finally {
      closeDb();
      if (prevDir == null) delete process.env.CALIBRAIN_DATA_DIR;
      else process.env.CALIBRAIN_DATA_DIR = prevDir;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computeMulticlassCalibration skips samples with non-finite endTs or ts", () => {
    const report = computeMulticlassCalibration(
      [
        {
          ts: 1_700_000_000_000,
          endTs: 1_700_000_300_000,
          probabilityUp: 0.7,
          probabilityDown: 0.2,
          probabilityNeutral: 0.1,
          actualClass: "UP",
        },
        {
          ts: 1_700_000_100_000,
          endTs: Number.NaN,
          probabilityUp: 0.7,
          probabilityDown: 0.2,
          probabilityNeutral: 0.1,
          actualClass: "DOWN",
        },
        {
          ts: Number.NaN,
          endTs: 1_700_000_200_000,
          probabilityUp: 0.7,
          probabilityDown: 0.2,
          probabilityNeutral: 0.1,
          actualClass: "DOWN",
        },
      ],
      { minSampleSize: 1, cutoffTs: 1_700_000_500_000, nowMs: 1_700_000_600_000 }
    );
    assert.equal(report.sampleSize, 1);
  });

  it("BinancePublicFeed recycles hung batch socket that never opens within 45s", () => {
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    let intervalFn: (() => void) | null = null;
    (globalThis as any).setInterval = (fn: () => void) => {
      intervalFn = fn;
      return 123 as any;
    };
    (globalThis as any).clearInterval = () => {};
    try {
      const store = new MarketStore(["BTCUSDT"]);
      const created: MockWebSocket[] = [];
      const errors: string[] = [];
      const feed = new BinancePublicFeed(store, "https://testnet.binancefuture.com", {
        onDiagnostic: (src: string, err: unknown) => {
          errors.push(`${src}:${(err as any)?.message || err}`);
        },
        wsFactory: () => {
          const ws = new MockWebSocket();
          created.push(ws);
          return ws as any;
        },
      });
      try {
        (feed as any).connectWs();
        assert.equal(created.length, 1);
        const firstWs = created[0];
        const meta = (feed as any).socketMeta.get(firstWs);
        assert.ok(meta);
        // Simulate hung socket created 50s ago with no open/message ever received
        meta.createdAtSec = Date.now() / 1000 - 50;
        assert.ok(intervalFn);
        (intervalFn as () => void)();
        assert.equal(created.length, 2);
        assert.ok(errors.some((e) => e.includes("silent >45s")));
      } finally {
        feed.stop();
      }
    } finally {
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  });
});

