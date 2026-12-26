import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Settings, STRATEGY_CHOICES } from "../server/config.ts";
import { SecretVault, VaultCorruptError, resetSecretKeyCache } from "../server/secrets.ts";
import { AuthLockoutError, AuthManager } from "../server/auth.ts";
import { BinanceError, BinancePrivateClient, BinancePrivateStream, BinanceValidationError } from "../server/binancePrivate.ts";
import { computeAccountingLedger, type TradeAccountingLike } from "../server/accounting.ts";
import { computeCorrelationMatrix, evaluatePreTradePortfolioRisk } from "../server/portfolioRisk.ts";
import { mirrorState } from "../server/modelClient.ts";
import { computeProviderReliability, evaluateConsensus } from "../server/consensus.ts";
import { applyMultipleTestingControls, computePerformanceMetrics } from "../server/validation.ts";
import { computeCosts } from "../server/quant.ts";
import { SymbolState, MarketStore } from "../server/store.ts";
import { StatePersistence } from "../server/persistence.ts";
import { closeDb, initDb, recordConsensusDb, readConsensusDb } from "../server/db.ts";
import { createApp } from "../server/app.ts";
import { Engine } from "../server/engine.ts";
import { withApprovedTestSignalContract } from "./helpers/signalContractFixture.ts";

test("Audit A: config editable kairos_news_max_per_hour, envBool blank default, and dynamic secret getters", () => {
  const prevExplore = process.env.CTB_EXPLORATION;
  const prevPrefilter = process.env.CTB_PREFILTER_QUIET_BARS;
  const prevSecKey = process.env.CTB_SECONDARY_AI_API_KEY;
  try {
    process.env.CTB_EXPLORATION = "   ";
    process.env.CTB_PREFILTER_QUIET_BARS = "   ";
    process.env.CTB_SECONDARY_AI_API_KEY = "initial-sec-key-123";
    const s = new Settings();
    assert.equal(s.exploration_mode, false);
    assert.equal(s.prefilter_quiet_bars, true);
    assert.equal(s.secondary_ai_api_key, "initial-sec-key-123");

    process.env.CTB_SECONDARY_AI_API_KEY = "rotated-sec-key-456";
    assert.equal(s.secondary_ai_api_key, "rotated-sec-key-456");

    const parsed = s.parseConfig({ kairos_news_max_per_hour: 14 });
    assert.equal(parsed.kairos_news_max_per_hour, 14);
  } finally {
    if (prevExplore !== undefined) process.env.CTB_EXPLORATION = prevExplore;
    else delete process.env.CTB_EXPLORATION;
    if (prevPrefilter !== undefined) process.env.CTB_PREFILTER_QUIET_BARS = prevPrefilter;
    else delete process.env.CTB_PREFILTER_QUIET_BARS;
    if (prevSecKey !== undefined) process.env.CTB_SECONDARY_AI_API_KEY = prevSecKey;
    else delete process.env.CTB_SECONDARY_AI_API_KEY;
  }
});

test("Audit A: SecretVault partial corruption emits diagnostic with failed key name, full corruption throws", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-vault-diag-"));
  const prevMaster = process.env.CALIBRAIN_MASTER_KEY;
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  try {
    process.env.CALIBRAIN_DATA_DIR = dir;
    closeDb();
    resetSecretKeyCache();
    process.env.CALIBRAIN_MASTER_KEY = "audit-test-master-key-0001";
    const diags: string[] = [];
    const vault = new SecretVault(dir, "secrets.enc.json", (m) => diags.push(m));
    vault.setMany({ GOOD_KEY: "value-good-1234", CORRUPT_KEY: "value-bad-5678" });

    // Corrupt only one entry in file (and advance updated_at > db so file wins)
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "secrets.enc.json"), "utf8"));
    raw.entries.CORRUPT_KEY.tag = "0".repeat(32);
    raw.updated_at = Number(raw.updated_at || 0) + 100;
    fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify(raw, null, 2));

    const out = vault.getAll();
    assert.equal(out.GOOD_KEY, "value-good-1234");
    assert.equal(out.CORRUPT_KEY, undefined);
    assert.equal(diags.some((d) => d.includes("CORRUPT_KEY")), true);

    raw.entries.GOOD_KEY.tag = "0".repeat(32);
    raw.updated_at += 100;
    fs.writeFileSync(path.join(dir, "secrets.enc.json"), JSON.stringify(raw, null, 2));
    assert.throws(() => vault.getAll(), VaultCorruptError);
  } finally {
    closeDb();
    resetSecretKeyCache();
    if (prevMaster !== undefined) process.env.CALIBRAIN_MASTER_KEY = prevMaster;
    else delete process.env.CALIBRAIN_MASTER_KEY;
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit A: AuthManager resets expired lockout failure count instead of locking on next single failure", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-auth-reset-"));
  try {
    const auth = new AuthManager({
      authFilePath: path.join(dir, "auth.json"),
      signingSecret: "a".repeat(32),
    });
    auth.claim("9876");
    const ip = "198.51.100.77";
    for (let i = 0; i < 4; i++) {
      assert.throws(() => auth.login("0000", ip), /Invalid/);
    }
    assert.throws(() => auth.login("0000", ip), AuthLockoutError);

    // Expire lockout in internal map to simulate elapsed cooldown window
    const failMap = (auth as any).failByIp as Map<string, { count: number; lockoutUntilMs: number; lastFailMs?: number }>;
    const rec = failMap.get(ip)!;
    rec.lockoutUntilMs = Date.now() - 1000;

    // Next bad attempt after cooldown starts fresh from 1 (not locked immediately)
    assert.throws(() => auth.login("0000", ip), /Invalid/);
    assert.equal(failMap.get(ip)!.count, 1);
    assert.equal(failMap.get(ip)!.lockoutUntilMs, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit B: BinancePrivateStream aggregates multi-position unrealized PnL across partial ACCOUNT_UPDATE deltas", () => {
  const wallets: any[] = [];
  const stream = new BinancePrivateStream(
    "k",
    "sec",
    {
      private_rest: "https://example.invalid",
      private_ws: "wss://example.invalid",
    },
    {
      onStatus: () => {},
      onWallet: (w) => wallets.push(w[0]),
      onPosition: () => {},
      onOrder: () => {},
      onExecution: () => {},
    }
  );

  const wsEvents: Record<string, Function> = {};
  (stream as any).wsFactory = () => ({
    readyState: 1,
    on: (ev: string, fn: Function) => {
      wsEvents[ev] = fn;
    },
    close: () => {},
  });
  (stream as any).fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ listenKey: "lk_test_1" }),
  });

  return stream.start().then(() => {
    wsEvents.open?.();
    // Delta 1: BTCUSDT +12.50, ETHUSDT -2.50
    wsEvents.message?.(
      Buffer.from(
        JSON.stringify({
          e: "ACCOUNT_UPDATE",
          a: {
            B: [{ a: "USDT", wb: "1000", cw: "950" }],
            P: [
              { s: "BTCUSDT", ps: "BOTH", pa: "0.1", up: "12.5" },
              { s: "ETHUSDT", ps: "BOTH", pa: "1", up: "-2.5" },
            ],
          },
        })
      )
    );
    assert.equal(wallets.at(-1).totalEquity, 1010);

    // Delta 2: partial update with only BTCUSDT changing to +20 (ETHUSDT stays -2.5)
    wsEvents.message?.(
      Buffer.from(
        JSON.stringify({
          e: "ACCOUNT_UPDATE",
          a: {
            B: [{ a: "USDT", wb: "1000", cw: "950" }],
            P: [{ s: "BTCUSDT", ps: "BOTH", pa: "0.1", up: "20" }],
          },
        })
      )
    );
    assert.equal(wallets.at(-1).totalEquity, 1017.5);

    // Delta 3: ETHUSDT closes (pa: 0)
    wsEvents.message?.(
      Buffer.from(
        JSON.stringify({
          e: "ACCOUNT_UPDATE",
          a: {
            B: [{ a: "USDT", wb: "997.5", cw: "950" }],
            P: [{ s: "ETHUSDT", ps: "BOTH", pa: "0", up: "0" }],
          },
        })
      )
    );
    assert.equal(wallets.at(-1).totalEquity, 1017.5);
    stream.stop();
  });
});

test("Audit B: placeAlgoOrder validates minPrice/minQty, sets priceProtect, and surfaces uncertain error on ambiguous failure", async () => {
  const client = new BinancePrivateClient("key", "secret", {
    name: "binance-testnet",
    private_rest: "https://example.invalid",
  });
  const captured: any[] = [];
  (client as any).getDualSidePosition = async () => false;
  (client as any).request = async (method: string, route: string, params: Record<string, any>) => {
    if (route === "/fapi/v1/openOrders" || route === "/fapi/v1/openAlgoOrders") {
      throw new Error("lookup network down");
    }
    captured.push({ method, route, params });
    if (Number(params.triggerPrice) === 65000) {
      throw new BinanceError(-1007, "Timeout waiting for response", { retryable: true, path: route });
    }
    return {
      algoId: 777,
      clientAlgoId: params.clientAlgoId,
      symbol: params.symbol,
      side: params.side,
      type: params.type,
      triggerPrice: params.triggerPrice,
      algoStatus: "NEW",
    };
  };

  const filters = {
    tickSize: "0.1",
    minPrice: 1,
    maxPrice: 200000,
    qtyStep: "0.001",
    minQty: 0.001,
    maxQty: 100,
    marketMinQty: 0.001,
    marketMaxQty: 100,
    marketQtyStep: "0.001",
    qtyPrecision: 3,
    pricePrecision: 1,
    minNotional: 5,
  };

  await assert.rejects(
    () => client.placeOrder({ symbol: "BTCUSDT", side: "Sell", orderType: "StopMarket", stopPrice: 0.5, qty: 0.01, reduceOnly: true }, filters),
    BinanceValidationError
  );

  const ok = await client.placeOrder(
    { symbol: "BTCUSDT", side: "Sell", orderType: "StopMarket", stopPrice: 60000, qty: 0.01, reduceOnly: true, workingType: "MarkPrice" },
    filters
  );
  assert.equal(ok.order_id, "algo:777");
  assert.equal(captured[0].params.priceProtect, "TRUE");
  assert.equal(captured[0].params.reduceOnly, "true");

  await assert.rejects(
    () => client.placeOrder({ symbol: "BTCUSDT", side: "Sell", orderType: "StopMarket", stopPrice: 65000, qty: 0.01, reduceOnly: true }, filters),
    (err: any) => err instanceof BinanceError && err.uncertain === true && err.retryable === false
  );
});

test("Audit B: accounting ledger includes open-trade partials/commissions/funding in gap calculation & portfolioRisk caps solo excessive position", () => {
  const openTrade: TradeAccountingLike = {
    id: 1,
    run_id: 1,
    symbol: "BTCUSDT",
    side: "long",
    status: "open",
    opened_ts: 1_000_000,
    closed_ts: null,
    qty: 0.1,
    notional: 6000,
    risk_usd: 100,
    entry_price: 60000,
    exit_price: null,
    fees: 3.5,
    pnl_usdt: 0,
    realized_pnl: 0,
    r_multiple: null,
    r_mult: null,
    commissions_usdt: 3.5,
    funding_usdt: -1.2,
    partial_closes: [{ ts: 1_000_100, qty: 0.05, exit_price: 61000, gross_pnl_usdt: 25, commission_usdt: 1.5, source: "exchange", order_id: "p1" }],
  };
  const income = [
    { id: "r1", tran_id: "r1", time: 1_000_100_000, symbol: "BTCUSDT", income_type: "REALIZED_PNL", income: 25, asset: "USDT" },
    { id: "c1", tran_id: "c1", time: 1_000_100_000, symbol: "BTCUSDT", income_type: "COMMISSION", income: -3.5, asset: "USDT" },
    { id: "f1", tran_id: "f1", time: 1_000_200_000, symbol: "BTCUSDT", income_type: "FUNDING_FEE", income: -1.2, asset: "USDT" },
  ];
  const ledger = computeAccountingLedger([openTrade], income, [], { incomeComplete: true, nowSec: 1_000_300 });
  assert.equal(ledger.bot_net_realized_pnl_usdt, 0);
  assert.equal(ledger.reconciliation_gap_usdt, 0);

  const s = new Settings();
  s.max_portfolio_corr_risk_pct = 2.0;
  const store = new MarketStore(["BTCUSDT"]);
  const evalSolo = evaluatePreTradePortfolioRisk(
    { symbol: "BTCUSDT", side: "long", notional_usdt: 5000, risk_usd: 50 },
    [],
    [],
    store,
    s,
    1000
  );
  assert.equal(evalSolo.allowed, false);
  assert.match(String(evalSolo.reason || ""), /correlated portfolio stop risk/i);
});

test("Audit C: mirrorState involution with trend_state, consensus ts & undated filtering, and validation metrics", () => {
  const sampleState = {
    market_regime: { regime: "trend_up_vol_high", trend_state: "trend_up" },
    order_flow: { "15m": { imbalance: 0.3, cvd_usd: 5000, buy_usd: 8000, sell_usd: 3000, taker_buy_share: 0.7273 } },
  };
  const mirrored = mirrorState(sampleState);
  assert.equal(mirrored.market_regime.trend_state, "trend_down");
  assert.equal(mirrored.market_regime.regime, "trend_down_vol_high");
  const roundTrip = mirrorState(mirrored);
  assert.deepEqual(roundTrip, sampleState);

  const rel = computeProviderReliability(
    [
      { provider: "gemini", predictedPUp: 0.7, actualUp: 1, predictedSide: "long", sideWon: 1, responded: true }, // missing ts -> excluded
      { provider: "gemini", predictedPUp: 0.65, actualUp: 1, predictedSide: "long", sideWon: 1, responded: true, ts: 900 }, // historical -> included
      { provider: "gemini", predictedPUp: 0.65, actualUp: 1, predictedSide: "long", sideWon: 1, responded: true, ts: 2000 }, // future -> excluded
    ],
    1,
    1000
  );
  assert.equal(rel.gemini.sampleSize, 1);

  const s = new Settings();
  const cons = evaluateConsensus(
    [
      {
        provider: "gemini",
        status: "ok",
        latencyMs: 50,
        parsed: {
          long_bracket: { type: "choice", probs: { target_first: 0.55, stop_first: 0.3, neither: 0.15 } },
          short_bracket: { type: "choice", probs: { target_first: 0.25, stop_first: 0.6, neither: 0.15 } },
          direction: { type: "noul", p: 0.7 },
          big_move: { type: "noul", p: 0.6 },
          mean_reversion: { type: "noul", p: 0.3 },
          setup_quality: { type: "score", score: 3 },
        },
      },
      {
        provider: "apple",
        status: "ok",
        latencyMs: 50,
        parsed: {
          long_bracket: { type: "choice", probs: { target_first: 0.54, stop_first: 0.31, neither: 0.15 } },
          short_bracket: { type: "choice", probs: { target_first: 0.26, stop_first: 0.59, neither: 0.15 } },
          direction: { type: "noul", p: 0.68 },
          big_move: { type: "noul", p: 0.6 },
          mean_reversion: { type: "noul", p: 0.3 },
          setup_quality: { type: "score", score: 3 },
        },
      },
    ],
    rel,
    {
      fallbackPolicy: "paper_only_single_provider",
      isLiveVenue: false,
      maxProbDisagreement: 0.2,
      maxEvDisagreementR: 0.4,
      minSampleForWeighting: 20,
      slBp: 50,
      tpBp: 100,
      costs: computeCosts(s),
      requireProviderMetadata: true,
      maxForecastAgeS: 60,
    }
  );
  assert.equal(cons.mode, "no_valid_forecast");
  assert.equal(cons.usableProviders.length, 0);

  const mtSmall = applyMultipleTestingControls(1.5, 25, 10);
  const mtLarge = applyMultipleTestingControls(1.5, 500, 10);
  assert.ok((mtLarge.deflatedSharpeApprox ?? 0) > (mtSmall.deflatedSharpeApprox ?? 0));

  const zeroLossRows = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    ts: 1_000 + i * 3600,
    endTs: 1_000 + i * 3600 + 1800,
    symbol: "BTCUSDT",
    side: "long" as const,
    predictedPUp: 0.7,
    actualUp: 1 as const,
    netR: 0.8,
    executed: true,
  }));
  const metrics = computePerformanceMetrics("ZERO_LOSS", zeroLossRows, { minSamples: 5 });
  assert.equal(metrics.profitFactor, null);
});

test("Audit D & E: store gap reconciliation, flowStartTs pruning, persistence retry, db symbol casing, and API routes", async () => {
  // 1. store.ts missing_candle_gaps clears when historical backfill arrives
  const st = new SymbolState("BTCUSDT");
  st.upsertBar("5", { t: 600_000, o: 100, h: 101, l: 99, c: 100, v: 10, turnover: 1000, closed: true });
  const gapRes = st.upsertBar("5", { t: 1_200_000, o: 100, h: 101, l: 99, c: 100, v: 10, turnover: 1000, closed: true });
  assert.equal(gapRes.gapDetected, true);
  assert.equal(st.missing_candle_gaps["5"], 1);
  st.upsertBar("5", { t: 900_000, o: 100, h: 101, l: 99, c: 100, v: 10, turnover: 1000, closed: true });
  assert.equal(st.missing_candle_gaps["5"], 0);

  // 2. db.ts readConsensusDb normalizes lowercase symbol
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-audit-api-"));
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  try {
    process.env.CALIBRAIN_DATA_DIR = dir;
    closeDb();
    initDb();
    recordConsensusDb({
      consensus_id: "cons-case-1",
      decision_id: null,
      snapshot_id: null,
      symbol: "BTCUSDT",
      timeframe: "5",
      ts: 1700000000,
      operating_mode: "DUAL_PROVIDER_REQUIRED",
      status: "AGREEMENT",
      direction: "LONG",
      disagreement_score: 0.05,
      combined_ev_r: 0.35,
      gemini_forecast_id: "g1",
      apple_forecast_id: "a1",
      strategy_id: null,
      strategy_version: null,
      calibrated: false,
      payload: {},
    });
    const rows = readConsensusDb({ symbol: "btcusdt" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].consensus_id, "cons-case-1");

    // 3. persistence.ts reschedules retry timer when flushNow fails while dirty
    const persist = new StatePersistence(dir);
    persist.bind(() => {
      throw new Error("simulated disk busy");
    });
    persist.scheduleSave(10_000);
    const ok = persist.flushNow();
    assert.equal(ok, false);
    assert.ok((persist as any).timer != null);
    persist.clear();

    // 4. app.ts /api/settings exploration_mode: "false" & /api/strategy choices
    const s = new Settings();
    s.exploration_mode = true;
    const eng = new Engine(s, { persistenceDir: dir });
    const { app } = createApp(eng);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const rStrat = await fetch(`${baseUrl}/api/strategy`);
      const stratJson: any = await rStrat.json();
      assert.deepEqual(stratJson.choices, STRATEGY_CHOICES);

      const rSet = await fetch(`${baseUrl}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ exploration_mode: "false" }),
      });
      assert.equal(rSet.status, 200);
      assert.equal(s.exploration_mode, false);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  } finally {
    closeDb();
    if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit B: computeCorrelationMatrix computes pairwise BTC beta when BTCUSDT lacks full matrix overlap", () => {
  const store = new MarketStore(["ETHUSDT", "SOLUSDT", "BTCUSDT"]);
  const now = 1_700_000_000_000;
  for (let i = 0; i < 30; i++) {
    const t = now + i * 300_000;
    const btcC = 60000 * Math.exp(0.002 * Math.sin(i / 2));
    const ethC = 3000 * Math.exp(0.003 * Math.sin(i / 2));
    const solC = 150 * Math.exp(0.001 * Math.cos(i / 2));
    store.get("ETHUSDT").upsertBar("5", { t, o: ethC, h: ethC, l: ethC, c: ethC, v: 100, turnover: 100, closed: true });
    if (i >= 5) {
      store.get("SOLUSDT").upsertBar("5", { t, o: solC, h: solC, l: solC, c: solC, v: 100, turnover: 100, closed: true });
    }
    if (i < 25) {
      store.get("BTCUSDT").upsertBar("5", { t, o: btcC, h: btcC, l: btcC, c: btcC, v: 100, turnover: 100, closed: true });
    }
  }
  const mat = computeCorrelationMatrix(store, ["ETHUSDT", "SOLUSDT"], "5", 96, 24);
  assert.ok(Number.isFinite(mat.btc_beta.ETHUSDT));
  assert.notEqual(mat.btc_beta.ETHUSDT, 0.85);
});

test("Audit C: hasReadyAiProvider, resolveEffectiveAiProvider, startBackfill fallback routing, and setModel approved_providers sync", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-auditc-"));
  const prevEnv = {
    CALIBRAIN_DATA_DIR: process.env.CALIBRAIN_DATA_DIR,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    CTB_MODEL_PROVIDER: process.env.CTB_MODEL_PROVIDER,
    CTB_PRIMARY_PROVIDER: process.env.CTB_PRIMARY_PROVIDER,
    CTB_APPROVED_PROVIDERS: process.env.CTB_APPROVED_PROVIDERS,
  };
  process.env.CALIBRAIN_DATA_DIR = dir;
  delete process.env.GEMINI_API_KEY;
  try {
    closeDb();
    initDb();
    const s = new Settings();
    s.gemini_only_mode = false;
    s.getModelApiKey = () => "";
    s.model_provider = "gemini";
    s.primary_provider = "gemini";
    s.atr_tf = s.decision_tf;
    s.consensus_mode = "ADAPTIVE_PROVIDER";
    s.consensus_secondary_provider = "openai_compatible";
    s.secondary_ai_base_url = "https://api.example.com/v1";
    s.secondary_ai_model = "gpt-test";
    s.approved_providers = ["gemini", "openai_compatible"];

    const eng = new Engine(s, { persistenceDir: dir });
    assert.equal(eng.kairos.configured, false);
    assert.equal(eng.hasReadyAiProvider(), true);
    assert.equal(eng.resolveEffectiveAiProvider(), "openai_compatible");

    // Seed bars so startBackfill executes and verify providerOverride routes to openai_compatible
    const sym = s.symbols[0]!;
    const st = eng.store.get(sym);
    const now = Date.now() - 40 * 300_000;
    for (let i = 0; i < 40; i++) {
      const px = 50_000 + i * 10;
      st.upsertBar(s.decision_tf, { t: now + i * 300_000, o: px, h: px + 20, l: px - 20, c: px, v: 100, turnover: 5_000_000, closed: true });
    }
    const calledWith: Array<string | undefined> = [];
    (eng as any).callKairosSystemOne = async (_state: any, _qs: any, prov?: string) => {
      calledWith.push(prov);
      return { raw: { answers: {} }, latencyMs: 10, attempts: 1 };
    };
    const bf = eng.startBackfill(sym, 5);
    assert.equal(bf.ok, true);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(calledWith.length > 0 && calledWith[0] === "openai_compatible");

    // setModel validates distinct primary/secondary in DUAL_PROVIDER_REQUIRED and syncs approved_providers
    s.approved_providers = ["gemini"];
    s.consensus_mode = "DUAL_PROVIDER_REQUIRED";
    s.consensus_secondary_provider = "openai_compatible";
    await assert.rejects(() => eng.setModel("openai_compatible"), /must be distinct/);

    s.consensus_mode = "ADAPTIVE_PROVIDER";
    s.consensus_secondary_provider = "apple_bridge";
    await eng.setModel("openai_compatible");
    assert.equal(s.primary_provider, "openai_compatible");
    assert.ok(s.approved_providers.includes("openai_compatible"));
    eng.persistence.clear();
  } finally {
    closeDb();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v !== undefined) process.env[k] = v;
      else delete process.env[k];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit D: uncertain IOC fallback preserves provisional trade with cb_fb clientOrderId and halts trading", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-auditd-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    closeDb();
    initDb();
    const s = new Settings();
    s.trading_enabled = true;
    s.maker_fallback_taker = true;
    s.min_edge_r = 0;
    s.max_spread_bp = 1000;
    s.max_entry_slip_bp = 50;
    const eng = new Engine(s, { persistenceDir: dir });

    eng.privateClient = {
      getPositions: async () => [],
      placeOrder: async () => {
        throw new BinanceError(-4116, "IOC timeout", { httpStatus: 504, retryable: true, uncertain: true });
      },
    } as any;
    (eng as any).getVenueBbo = async () => ({ bid1: 50_000, ask1: 50_001 });

    const fbDec = withApprovedTestSignalContract(eng, {
      id: 77,
      run_id: 1,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "gemini",
      action: "long",
      price: 50_000,
      sl_bp: 50,
      tp_bp: 100,
      horizon_min: 30,
      decision_json: { ev_long_r: 0.4, ev_short_r: -0.2, strategy_id: "test" },
    });
    eng.decisions.unshift(fbDec as any);

    const tr = {
      id: 101,
      run_id: 1,
      decision_id: 77,
      signal_id: (fbDec.decision_json as any).signal_id,
      symbol: "BTCUSDT",
      side: "long",
      position_side: "LONG",
      mode: "strict",
      status: "opening",
      entry_mode: "maker",
      opened_ts: Date.now() / 1000,
      closed_ts: null,
      ref_price: 50_000,
      decision_price: 50_000,
      entry_price: 50_000,
      exit_price: null,
      requested_qty: 0.1,
      qty: 0,
      notional: 0,
      risk_usd: 10,
      ev_r: 0.4,
      sl_price: 49_900,
      tp_price: 50_100,
      exchange_sl_price: 49_900,
      horizon_min: 30,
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
      entry_latency_ms: 5,
      sl_order_id: null,
      tp_order_id: null,
      reconciled: false,
      protection_verified: false,
      order_state: "submitting",
      client_order_id: "cb_e77_orig",
      order_id: null,
    } as any;
    eng.trades.push(tr);
    const ok = await (eng as any).attemptMakerFallbackTaker(
      tr,
      { tickSize: "0.1", qtyStep: "0.001", minQty: 0.001, maxQty: 100, marketQtyStep: "0.001", marketMinQty: 0.001, marketMaxQty: 100, minNotional: 5, minPrice: 1, maxPrice: 1_000_000 },
      (eng as any).killEpoch,
      "maker_postonly_reject"
    );
    assert.equal(ok, false);
    assert.equal(tr.status, "opening");
    assert.equal(tr.order_state, "uncertain");
    assert.match(String(tr.client_order_id), /^cb_fb77_/);
    assert.match(String(eng.haltedReason), /Uncertain IOC fallback/);
    eng.persistence.clear();
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Audit E: post-leverage maker->market fallback resizes order against MARKET_LOT_SIZE instead of LOT_SIZE", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-audite-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    closeDb();
    initDb();
    const s = new Settings();
    s.venue = "binance-testnet";
    s.trading_enabled = true;
    s.strategy_selection_enabled = false;
    s.entry_mode = "maker";
    s.maker_allow_market_fallback = true;
    s.maker_max_book_age_s = 10;
    s.max_spread_bp = 50;
    s.risk_per_trade_pct = 1;
    s.max_open_risk_pct = 10;
    s.max_notional_usdt = 10_000;
    s.max_symbol_exposure_usdt = 20_000;
    s.max_leverage = 5;

    const eng = new Engine(s, { persistenceDir: dir });
    (eng as any).reconciliationPending = false;
    (eng as any).haltedReason = null;
    eng.riskState.halt_origin = null;
    (eng.feed as any).pollVenueTicker = async () => {};
    eng.accountState = {
      wallet: { equity: 10_000, available: 10_000, unrealized_pnl: 0 },
      daily_pnl: 0,
      positions: [],
    } as any;
    await eng.reconcileDailyAccounting({
      total: 10_000,
      available: 10_000,
      equity: 10_000,
      unrealized_pnl: 0,
    });

    const nowSec = Date.now() / 1000;
    const st = eng.store.get("BTCUSDT");
    st.ticker = { symbol: "BTCUSDT", lastPrice: "50000", markPrice: "50000", bid1Price: "50000", ask1Price: "50005" };
    st.ticker_ts = nowSec;
    st.testnet_ticker = { lastPrice: "50000", bid1Price: "50000", ask1Price: "50005" };
    st.testnet_ticker_ts = nowSec;
    st.bids = [[50_000, 10]];
    st.asks = [[50_005, 10]];
    st.book_ts = nowSec;

    const mutableBbo = { bid1: 50_000, ask1: 50_005, bookAgeS: 1, source: "orderbook" as const };
    let bboCalls = 0;
    (eng as any).getVenueBboWithAge = async () => {
      bboCalls++;
      if (bboCalls === 1) return { bid1: 50_000, ask1: 50_005, bookAgeS: 1, source: "orderbook" };
      if (bboCalls === 2) return mutableBbo;
      return { bid1: 50_000, ask1: 51_000, bookAgeS: 100, source: "orderbook" };
    };

    const placedOrders: any[] = [];
    eng.privateClient = {
      getWalletBalance: async () => ({ total: 10_000, available: 10_000, equity: 10_000, unrealized_pnl: 0 }),
      getWallet: async () => ({ total: 10_000, available: 10_000, equity: 10_000, unrealized_pnl: 0 }),
      getIncomeHistory: async () => ({ complete: true, rows: [], warning: null }),
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getSymbolLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 1_000_000 }),
      getLeverageBracket: async () => ({ maxLeverage: 20, notionalCap: 1_000_000 }),
      setLeverage: async () => {
        mutableBbo.bookAgeS = 999; // invalidates prevCheck right after setLeverage
        return { leverage: 5 };
      },
      placeOrder: async (params: any) => {
        placedOrders.push(params);
        return { order_id: "o_mkt_1", status: "Filled", executed_qty: Number(params.qty), avg_price: 50_000 };
      },
      placeProtectiveOrders: async () => ({ slOrder: { order_id: "sl1" }, tpOrder: { order_id: "tp1" }, verified: true }),
    } as any;
    (eng as any).resolveLiveFilters = async () => ({
      tickSize: "0.1",
      qtyStep: "0.001",
      minQty: 0.001,
      maxQty: 100,
      marketQtyStep: "0.1",
      marketMinQty: 0.1,
      marketMaxQty: 100,
      minNotional: 5,
      minPrice: 1,
      maxPrice: 1_000_000,
    });
    (eng as any).applyLeverageBracket = async () => 5;

    const dec: any = withApprovedTestSignalContract(eng, {
      id: 88,
      run_id: 1,
      ts: nowSec,
      symbol: "BTCUSDT",
      decision_tf: "5",
      model_provider: "gemini",
      action: "long",
      price: 50_000,
      sl_bp: 160,
      tp_bp: 200,
      horizon_min: 30,
      latency_ms: 10,
      decision_json: { ev_long_r: 0.5, ev_short_r: -0.2, exploration: false, strategy_id: "test" },
    });
    await (eng as any).executeSignal(dec);
    assert.equal(placedOrders.length, 1, `Expected order placement; diagnostics: ${JSON.stringify(eng.diagnostics.slice(0, 5))}`);
    assert.equal(placedOrders[0].orderType, "Market");
    // 100 / 0.016 = 6250 USDT / 50000 = 0.125 (maker LOT_SIZE 0.001) -> floored to MARKET_LOT_SIZE 0.1 step => "0.1"
    assert.equal(placedOrders[0].qty, "0.1");
    eng.persistence.clear();
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

