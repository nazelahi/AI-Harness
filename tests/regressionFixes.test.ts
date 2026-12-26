import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../server/app.ts";
import { AuthLockoutError, AuthManager } from "../server/auth.ts";
import { BinancePrivateClient, BinancePrivateStream } from "../server/binancePrivate.ts";
import { Settings } from "../server/config.ts";
import { closeDb, initDb, writeKvToDb } from "../server/db.ts";
import { Engine } from "../server/engine.ts";
import { bracketGeometry } from "../server/quant.ts";
import { MarketStore } from "../server/store.ts";
import { AdaptiveStrategyManager } from "../server/adaptiveStrategy.ts";
import { GeminiProviderAdapter } from "../server/providerAdapters.ts";
import { detectPlatformCapabilities } from "../server/providerSecurity.ts";

test("Regression: BinancePrivateStream.seedPositions preserves existing UPNL across partial ACCOUNT_UPDATE", async () => {
  const wallets: any[] = [];
  const stream = new BinancePrivateStream(
    "k",
    "sec",
    { private_rest: "https://example.invalid", private_ws: "wss://example.invalid" },
    {
      onStatus: () => {},
      onWallet: (w) => wallets.push(w[0]),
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
    json: async () => ({ listenKey: "lk_seed_1" }),
  });

  // Seed pre-existing ETHUSDT position from REST before any WS position update arrives
  stream.seedPositions([
    { symbol: "ETHUSDT", positionSide: "BOTH", size: 2, unrealised_pnl: -15 },
  ]);

  await stream.start();
  wsEvents.open?.();
  // Partial ACCOUNT_UPDATE only mentions BTCUSDT (+25); ETHUSDT (-15) must remain accounted for
  wsEvents.message?.(
    Buffer.from(
      JSON.stringify({
        e: "ACCOUNT_UPDATE",
        a: {
          B: [{ a: "USDT", wb: "1000", cw: "900" }],
          P: [{ s: "BTCUSDT", ps: "BOTH", pa: "0.05", up: "25" }],
        },
      })
    )
  );
  assert.equal(wallets.at(-1).totalPerpUPL, 10);
  assert.equal(wallets.at(-1).totalEquity, 1010);
  stream.stop();
});

test("Regression: AuthManager async methods work and persist lockouts across restarts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-auth-persist-"));
  const authFile = path.join(dir, "auth.json");
  try {
    const auth1 = new AuthManager({ authFilePath: authFile, signingSecret: "b".repeat(32) });
    const claimed = await auth1.claimAsync("4321");
    assert.ok(auth1.verifyToken(claimed.token));

    const ip = "203.0.113.9";
    for (let i = 0; i < 4; i++) {
      await assert.rejects(() => auth1.loginAsync("0000", ip), /Invalid/);
    }
    await assert.rejects(() => auth1.loginAsync("0000", ip), AuthLockoutError);

    // Simulate process restart by instantiating a new AuthManager pointing to the same auth file
    const auth2 = new AuthManager({ authFilePath: authFile, signingSecret: "b".repeat(32) });
    await assert.rejects(() => auth2.loginAsync("4321", ip), AuthLockoutError);

    // Updating passcode via changePasscodeAsync works and clears lockouts
    const rotated = await auth2.changePasscodeAsync("4321", "8765", true, ip);
    assert.ok(auth2.verifyToken(rotated.token));
    const okLogin = await auth2.loginAsync("8765", ip);
    assert.ok(auth2.verifyToken(okLogin.token));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Regression: /api/trading blocks clear_halt with unresolved emergencyFailures & ?run= validation rejects invalid IDs", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-api-reg-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    closeDb();
    initDb();
    const s = new Settings();
    const eng = new Engine(s, { persistenceDir: dir });
    eng.privateClient = new BinancePrivateClient("k", "s", s.venue_spec);
    eng.haltedReason = "Emergency protection failure";
    eng.emergencyFailures.push({
      id: 1,
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      side: "long",
      position_side: "BOTH",
      remaining_size: 0.1,
      context: "protective_order_failure",
      error: "test error",
      resolved: false,
    });

    const { app } = createApp(eng);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      const rBlocked = await fetch(`${baseUrl}/api/trading`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, clear_halt: true }),
      });
      assert.equal(rBlocked.status, 409);

      eng.emergencyFailures[0].resolved = true;
      const rOk = await fetch(`${baseUrl}/api/trading`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, clear_halt: true }),
      });
      assert.equal(rOk.status, 200);

      for (const route of ["/api/metrics", "/api/validation", "/api/report", "/api/accounting", "/api/trades"]) {
        const res = await fetch(`${baseUrl}${route}?run=abc`);
        assert.equal(res.status, 400, `${route}?run=abc should return 400`);
      }

      const rSet = await fetch(`${baseUrl}/api/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ probe_rate: 0.25 }),
      });
      assert.equal(rSet.status, 200);
      assert.equal(eng.probe_rate, 0.25);
      assert.equal(s.probe_rate, 0.25);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      eng.persistence.clear();
    }
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Regression: Settings respects explicit env vars over settings_env while restoring unset keys, and bracketGeometry produces directional costs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-cfg-reg-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  const prevProbe = process.env.CTB_PROBE_RATE;
  const prevMaxPos = process.env.CTB_MAX_POSITIONS;
  process.env.CALIBRAIN_DATA_DIR = dir;
  process.env.CTB_PROBE_RATE = "0.18";
  delete process.env.CTB_MAX_POSITIONS;

  try {
    closeDb();
    initDb();
    writeKvToDb(
      "settings_env",
      JSON.stringify({
        CTB_PROBE_RATE: "0.02",
        CTB_MAX_POSITIONS: "4",
      })
    );
    const s = new Settings();
    assert.equal(s.probe_rate, 0.18);
    assert.equal(s.max_positions, 4);

    // Directional funding costs in bracketGeometry: positive funding penalizes longs only
    const store = new MarketStore(["BTCUSDT"]);
    const st = store.get("BTCUSDT");
    st.ticker = { lastPrice: "50000", fundingRate: "0.001", bid1Price: "49999", ask1Price: "50001" };
    s.market_type = "futures";
    s.decision_tf = "15";
    s.horizon_bars = 16; // 16 * 15m = 240m = half of 8h window
    const brk = bracketGeometry(st, s);
    assert.ok(brk.costs_long.funding_bp > 0);
    assert.equal(brk.costs_short.funding_bp, 0);
    assert.ok(brk.costs_long.target_bp > brk.costs_short.target_bp);
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    if (prevProbe !== undefined) process.env.CTB_PROBE_RATE = prevProbe;
    else delete process.env.CTB_PROBE_RATE;
    if (prevMaxPos !== undefined) process.env.CTB_MAX_POSITIONS = prevMaxPos;
    else delete process.env.CTB_MAX_POSITIONS;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Regression: switchVenueRiskState isolates peak_equity/haltedReason across venues & setStrategy syncs approved_providers", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-venue-risk-"));
  const prevDir = process.env.CALIBRAIN_DATA_DIR;
  process.env.CALIBRAIN_DATA_DIR = dir;
  try {
    closeDb();
    initDb();
    const s = new Settings();
    s.venue = "binance-testnet";
    s.max_drawdown_pct = 20;
    const eng = new Engine(s, { persistenceDir: dir });

    await eng.reconcileDailyAccounting({ total: 100_000, available: 100_000, equity: 100_000, unrealized_pnl: 0 });
    assert.equal(eng.riskState.peak_equity, 100_000);
    eng.haltTrading("Testnet drawdown", "halt", null, "drawdown");

    s.venue = "binance";
    eng.switchVenueRiskState("binance-testnet", "binance");
    assert.equal(eng.riskState.peak_equity, 0);
    assert.equal(eng.haltedReason, null);

    await eng.reconcileDailyAccounting({ total: 5_000, available: 5_000, equity: 5_000, unrealized_pnl: 0 });
    assert.equal(eng.riskState.peak_equity, 5_000);
    assert.equal(eng.haltedReason, null);

    // Switching back restores testnet state cleanly
    s.venue = "binance-testnet";
    eng.switchVenueRiskState("binance", "binance-testnet");
    assert.equal(eng.riskState.peak_equity, 100_000);
    assert.equal(eng.haltedReason, "Testnet drawdown");

    // setStrategy expands approved_providers when enabling ADAPTIVE_PROVIDER and blocks unconfirmed weakening
    eng.s.gemini_only_mode = false;
    eng.s.consensus_mode = "SINGLE_PROVIDER";
    eng.s.approved_providers = ["gemini"];
    await eng.setStrategy({ consensus_mode: "ADAPTIVE_PROVIDER" });
    assert.ok(eng.s.approved_providers.length >= 2);
    await assert.rejects(() => eng.setStrategy({ consensus_mode: "SINGLE_PROVIDER" }), /confirm_weaken_authorization=true/);
    await eng.setStrategy({ consensus_mode: "SINGLE_PROVIDER", confirm_weaken_authorization: true });
    assert.equal(eng.s.consensus_mode, "SINGLE_PROVIDER");
    eng.persistence.clear();
  } finally {
    closeDb();
    if (prevDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDir;
    else delete process.env.CALIBRAIN_DATA_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Regression: evaluateStrategies computes drawdown chronologically, testInference avoids double-counting, and auto_horizon updates minSl", async () => {
  // 1. Chronological equity curve: +1000 then -190 ending at 1810 equity => peak 2000, dd 190/2000 = 9.5% (<10% suspend threshold)
  const mgr = new AdaptiveStrategyManager();
  const strat = mgr.listStrategies()[0]!;
  const newestFirstTrades: any[] = [
    { id: 2, run_id: 1, symbol: "BTCUSDT", side: "long", status: "closed", strategy_id: strat.strategy_id, opened_ts: 2000, closed_ts: 2100, qty: 1, notional: 1000, risk_usd: 200, initial_risk_usd: 200, pnl_usdt: -190, fees: 0, funding_usdt: 0, entry_slip_bp: 1, reconciled: true },
    { id: 1, run_id: 1, symbol: "BTCUSDT", side: "long", status: "closed", strategy_id: strat.strategy_id, opened_ts: 1000, closed_ts: 1100, qty: 1, notional: 1000, risk_usd: 200, initial_risk_usd: 200, pnl_usdt: 1000, fees: 0, funding_usdt: 0, entry_slip_bp: 1, reconciled: true },
  ];
  const evalRes = mgr.evaluateStrategies(newestFirstTrades, [], { persist: false, equityUsdt: 1810 }).find((e) => e.strategy.strategy_id === strat.strategy_id)!;
  assert.equal(evalRes.health.status, "DEGRADED");

  // 2. testInference rejects partial 7Q without incrementing totalSuccesses or double-counting totalFailures
  const prevGemKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "AIzaTestFakeKey123456789";
  try {
    const s = new Settings();
    s.require_all_seven_questions = false;
    const adapter = new GeminiProviderAdapter(s, {
      platformCapabilities: detectPlatformCapabilities({ platform: "linux", isBrowserOnly: false }),
      geminiConnectivityFn: async () => ({ ok: true, latencyMs: 10, modelFound: true }),
      geminiForecastFn: async () => ({
        raw: {
          answers: {
            direction: { type: "p", p: 0.6 },
            long_bracket: { type: "probs", probs: { target_first: 0.5, stop_first: 0.3, neither: 0.2 } },
            short_bracket: { type: "probs", probs: { target_first: 0.3, stop_first: 0.5, neither: 0.2 } },
          },
        },
        actualModel: "gemini-2.5-flash",
        latencyMs: 25,
        attempts: 1,
        provider: "gemini",
        requestedProvider: "gemini",
        actualProvider: "gemini",
        fallbackOccurred: false,
        fallbackReason: null,
        responseStatus: "success",
      }),
    });
    const inf = await adapter.testInference();
    assert.equal(inf.ok, false);
    assert.equal(inf.health.totalRequests, 1);
    assert.equal(inf.health.totalSuccesses, 0);
    assert.equal(inf.health.totalFailures, 1);
  } finally {
    if (prevGemKey !== undefined) process.env.GEMINI_API_KEY = prevGemKey;
    else delete process.env.GEMINI_API_KEY;
  }

  // 3. bracketGeometry auto_horizon updates minSl using extended horizon costs
  const sQuant = new Settings();
  sQuant.bracket_mode = "vol";
  sQuant.auto_horizon = true;
  sQuant.horizon_bars = 4;
  sQuant.decision_tf = "60";
  sQuant.max_horizon_mult = 4;
  sQuant.min_sl_bp_vol = 5;
  sQuant.max_sl_bp = 2000;
  sQuant.max_cost_r = 0.2;
  sQuant.market_type = "futures";
  const store = new MarketStore(["BTCUSDT"]);
  const sym = store.get("BTCUSDT");
  sym.ticker = { lastPrice: "50000", fundingRate: "0.005", bid1Price: "49995", ask1Price: "50005" };
  const baseT = Date.now() - 40 * 3600_000;
  for (let i = 0; i < 40; i++) {
    const px = 50000 + (i % 2 === 0 ? 15 : -15);
    sym.bars["60"].push({ t: baseT + i * 3600_000, o: px, h: px + 20, l: px - 20, c: px, v: 100, turnover: 1000, closed: true });
  }
  const brk = bracketGeometry(sym, sQuant);
  assert.ok(brk.extended);
  assert.ok(brk.sl_bp + 0.1 >= brk.costs.stop_bp / sQuant.max_cost_r);
});

