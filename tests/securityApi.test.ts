import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { createApp, attachWebSocket } from "../server/app.ts";
import { AuthManager, RateLimiter, clientIpOf, isLocalDirectRequest } from "../server/auth.ts";
import { Settings } from "../server/config.ts";
import { Engine } from "../server/engine.ts";
import { closeDb } from "../server/db.ts";
import { redactSecrets } from "../server/secrets.ts";

async function startTestServer(opts: { envToken?: string; liveVenue?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "calibrain-sec-"));
  const prevDataDir = process.env.CALIBRAIN_DATA_DIR;
  const prevTrustProxy = process.env.CALIBRAIN_TRUST_PROXY;
  process.env.CALIBRAIN_DATA_DIR = dir;
  // These tests simulate proxied remote traffic, so declare the proxy explicitly.
  process.env.CALIBRAIN_TRUST_PROXY = "1";
  closeDb();
  const s = new Settings();
  s.symbols = ["BTCUSDT"];
  s.venue = opts.liveVenue ? "binance" : "binance-testnet";
  s.binance_keys = {
    binance: ["live_key_12345678", "live_secret_abcdef12"],
    "binance-testnet": ["test_key_12345678", "test_secret_abcdef12"],
  };
  process.env.GEMINI_API_KEY = "AIzaSyMockSecretGeminiKey987654321";

  const eng = new Engine(s, { persistenceDir: dir });
  eng.privateClient = {
    closePositionMarket: async () => ({ closed: true, remainingSize: 0, order: null, prevPosition: null }),
    getPositions: async () => [],
    getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
    getOpenOrders: async () => [],
    getClosedPnl: async () => [],
    cancelAll: async () => ({ cancelledSymbols: [] }),
  } as any;

  if (opts.envToken !== undefined) {
    process.env.CALIBRAIN_ACCESS_TOKEN = opts.envToken;
  } else {
    delete process.env.CALIBRAIN_ACCESS_TOKEN;
  }

  const auth = new AuthManager({ authFilePath: path.join(dir, "auth.json"), signingSecret: "test-signing-secret-xyz" });
  const { app } = createApp(eng, { auth });
  const server = http.createServer(app);
  const wss = attachWebSocket(server, eng, auth);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    eng,
    auth,
    baseUrl,
    port: addr.port,
    close: async () => {
      delete process.env.CALIBRAIN_ACCESS_TOKEN;
      closeDb();
      if (prevDataDir !== undefined) process.env.CALIBRAIN_DATA_DIR = prevDataDir;
      else delete process.env.CALIBRAIN_DATA_DIR;
      if (prevTrustProxy !== undefined) process.env.CALIBRAIN_TRUST_PROXY = prevTrustProxy;
      else delete process.env.CALIBRAIN_TRUST_PROXY;
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("isLocalDirectRequest distinguishes direct loopback from forwarded proxy traffic", () => {
  assert.equal(isLocalDirectRequest({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3000" } }), true);
  assert.equal(
    isLocalDirectRequest({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "127.0.0.1:3000", "x-forwarded-for": "203.0.113.10" } }),
    false
  );
  assert.equal(
    isLocalDirectRequest({ socket: { remoteAddress: "127.0.0.1" }, headers: { host: "app.example.com" } }),
    false
  );
  assert.equal(isLocalDirectRequest({ socket: { remoteAddress: "10.0.0.5" }, headers: { host: "127.0.0.1:3000" } }), false);
});

test("clientIpOf ignores X-Forwarded-For unless a proxy is declared", () => {
  const req = { socket: { remoteAddress: "192.168.1.50" }, headers: { "x-forwarded-for": "9.9.9.9" } } as any;
  const prev = process.env.CALIBRAIN_TRUST_PROXY;
  const prevLegacy = process.env.TRUST_PROXY;
  delete process.env.CALIBRAIN_TRUST_PROXY;
  delete process.env.TRUST_PROXY;
  try {
    assert.equal(clientIpOf(req), "192.168.1.50");
    process.env.CALIBRAIN_TRUST_PROXY = "1";
    assert.equal(clientIpOf(req), "9.9.9.9");
  } finally {
    if (prev !== undefined) process.env.CALIBRAIN_TRUST_PROXY = prev;
    else delete process.env.CALIBRAIN_TRUST_PROXY;
    if (prevLegacy !== undefined) process.env.TRUST_PROXY = prevLegacy;
    else delete process.env.TRUST_PROXY;
  }
});

test("Remote auth lifecycle (/api/auth/claim -> /login -> Bearer -> /logout -> WS 4401) and secret masking", async () => {
  const srv = await startTestServer();
  try {
    const fwdHeaders = { "x-forwarded-for": "198.51.100.7", "x-forwarded-host": "preview.example.test", host: "preview.example.test" };

    // 1. Remote auth status shows requires_auth=true
    const statusRes = await fetch(`${srv.baseUrl}/api/auth/status`, { headers: fwdHeaders });
    const statusJson: any = await statusRes.json();
    assert.equal(statusJson.local, false);
    assert.equal(statusJson.requires_auth, true);
    assert.equal(statusJson.authenticated, false);

    // 2. Unauthenticated protected endpoints fail 401
    const unauthOv = await fetch(`${srv.baseUrl}/api/overview`, { headers: fwdHeaders });
    assert.equal(unauthOv.status, 401);

    // 3. Unauthenticated WS rejected with close code 4401
    const wsCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { headers: fwdHeaders });
      ws.on("close", (code) => resolve(code));
    });
    assert.equal(wsCode, 4401);

    // 4. Claim initial operator passcode (>=8 chars)
    const claimRes = await fetch(`${srv.baseUrl}/api/auth/claim`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "super-secure-pass-99" }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson: any = await claimRes.json();
    assert.ok(claimJson.token?.startsWith("cb1."));

    // Second claim must fail
    const reClaim = await fetch(`${srv.baseUrl}/api/auth/claim`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "another-pass-99" }),
    });
    assert.equal(reClaim.status, 400);

    // 5. Login with passcode
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "super-secure-pass-99" }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson: any = await loginRes.json();
    const token = loginJson.token;

    // 6. Authenticated /api/keys masks all secrets & hints only
    const keysRes = await fetch(`${srv.baseUrl}/api/keys`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${token}` },
    });
    assert.equal(keysRes.status, 200);
    const keysText = await keysRes.text();
    assert.equal(keysText.includes("live_key_12345678"), false);
    assert.equal(keysText.includes("test_secret_abcdef12"), false);
    assert.equal(keysText.includes("AIzaSyMockSecretGeminiKey987654321"), false);
    const keysJson = JSON.parse(keysText);
    assert.equal(keysJson.binance.api_key.hint, "…5678");

    // 7. Authenticated WS succeeds
    const wsOk = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { headers: { ...fwdHeaders, Authorization: `Bearer ${token}` } });
      ws.on("open", () => {
        ws.close();
        resolve(true);
      });
      ws.on("close", (code) => {
        if (code === 4401) resolve(false);
      });
    });
    assert.equal(wsOk, true);

    // 8. Logout revokes Bearer token
    await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { ...fwdHeaders, Authorization: `Bearer ${token}` },
    });
    const afterLogout = await fetch(`${srv.baseUrl}/api/overview`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${token}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await srv.close();
  }
});

test("CSRF protection, rate limiting, secret redaction, and live Futures typed confirmation", async () => {
  const srv = await startTestServer({ envToken: "env-operator-secret", liveVenue: true });
  try {
    const authHeaders = {
      "x-forwarded-for": "198.51.100.8",
      "x-forwarded-host": "app.calibrain.test",
      host: "app.calibrain.test",
      Authorization: "Bearer env-operator-secret",
      "content-type": "application/json",
    };

    // 1. CSRF blocks cross-site & mismatched Origin
    const crossSite = await fetch(`${srv.baseUrl}/api/trading`, {
      method: "POST",
      headers: { ...authHeaders, "sec-fetch-site": "cross-site" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(crossSite.status, 403);

    const badOrigin = await fetch(`${srv.baseUrl}/api/trading`, {
      method: "POST",
      headers: { ...authHeaders, origin: "https://evil.attacker.example" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(badOrigin.status, 403);

    // 2. Live Binance Futures requires confirm_live=true + confirmation_phrase="ENABLE LIVE FUTURES"
    const missingPhrase = await fetch(`${srv.baseUrl}/api/trading`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ enabled: true, confirm_live: true, confirmation_phrase: "WRONG" }),
    });
    assert.equal(missingPhrase.status, 400);
    assert.equal(srv.eng.s.trading_enabled, false);

    // Remote /api/kill & /api/close require confirm_live=true
    const killNoConfirm = await fetch(`${srv.baseUrl}/api/kill`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    assert.equal(killNoConfirm.status, 400);

    const enableLive = await fetch(`${srv.baseUrl}/api/trading`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ enabled: true, confirm_live: true, confirmation_phrase: "ENABLE LIVE FUTURES" }),
    });
    assert.equal(enableLive.status, 200);
    assert.equal(srv.eng.s.trading_enabled, true);

    // 3. Rate limiter triggers 429
    const limiter = new RateLimiter(60_000, 3);
    assert.equal(limiter.check("ip1", 1000).allowed, true);
    assert.equal(limiter.check("ip1", 1001).allowed, true);
    assert.equal(limiter.check("ip1", 1002).allowed, true);
    const blocked = limiter.check("ip1", 1003);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 1);

    // 4. redactSecrets scrubs API keys, signatures, Bearer tokens, and Gemini keys
    const dirty = "Failed POST https://fapi.binance.com?signature=deadbeef1234 Bearer cb1.abc.def AIzaSyMockSecretGeminiKey987654321";
    const clean = redactSecrets(dirty);
    assert.equal(clean.includes("deadbeef1234"), false);
    assert.equal(clean.includes("cb1.abc.def"), false);
    assert.equal(clean.includes("AIzaSyMockSecretGeminiKey987654321"), false);
  } finally {
    await srv.close();
  }
});

test("4-digit operator PIN claim, login, lockout after 5 failures, and /api/auth/change", async () => {
  const srv = await startTestServer();
  try {
    const fwdHeaders = { "x-forwarded-for": "198.51.100.42", "x-forwarded-host": "pin.example.test", host: "pin.example.test" };

    // Invalid short/non-4-digit passcodes rejected
    for (const bad of ["123", "123456", "abcd"]) {
      const r = await fetch(`${srv.baseUrl}/api/auth/claim`, {
        method: "POST",
        headers: { ...fwdHeaders, "content-type": "application/json" },
        body: JSON.stringify({ passcode: bad }),
      });
      assert.equal(r.status, 400);
    }

    // Valid 4-digit PIN claim succeeds & marks passcode_kind === "pin4"
    const claimRes = await fetch(`${srv.baseUrl}/api/auth/claim`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "4829" }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson: any = await claimRes.json();
    assert.equal(claimJson.passcode_kind, "pin4");

    const stRes = await fetch(`${srv.baseUrl}/api/auth/status`, { headers: fwdHeaders });
    const stJson: any = await stRes.json();
    assert.equal(stJson.passcode_kind, "pin4");

    // Login with 4-digit PIN succeeds
    const okLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "4829" }),
    });
    assert.equal(okLogin.status, 200);
    const okJson: any = await okLogin.json();
    assert.ok(okJson.token?.startsWith("cb1."));

    // Authenticated change to a new 4-digit PIN revokes old token and accepts new PIN
    const chgRes = await fetch(`${srv.baseUrl}/api/auth/change`, {
      method: "POST",
      headers: { ...fwdHeaders, Authorization: `Bearer ${okJson.token}`, "content-type": "application/json" },
      body: JSON.stringify({ current_passcode: "4829", new_passcode: "7391" }),
    });
    assert.equal(chgRes.status, 200);
    const chgJson: any = await chgRes.json();
    assert.equal(chgJson.passcode_kind, "pin4");

    const oldTokCheck = await fetch(`${srv.baseUrl}/api/overview`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${okJson.token}` },
    });
    assert.equal(oldTokCheck.status, 401);

    // 5 consecutive wrong PIN attempts from one IP trigger 429 lockout for that IP, without locking out distinct IPs
    const attackerHeaders = { "x-forwarded-for": "198.51.100.51", host: "pin.example.test", "content-type": "application/json" };
    for (let i = 1; i <= 4; i++) {
      const fail = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: "POST",
        headers: attackerHeaders,
        body: JSON.stringify({ passcode: "0000" }),
      });
      assert.equal(fail.status, 401);
    }
    const locked = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: attackerHeaders,
      body: JSON.stringify({ passcode: "0000" }),
    });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get("retry-after")) >= 1);

    const otherIp = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "x-forwarded-for": "198.51.100.99", host: "pin.example.test", "content-type": "application/json" },
      body: JSON.stringify({ passcode: "0000" }),
    });
    assert.equal(otherIp.status, 401);
  } finally {
    await srv.close();
  }
});

test("WebSocket authenticates via Sec-WebSocket-Protocol cbauth subprotocol without query token", async () => {
  const srv = await startTestServer({ envToken: "ws-proto-secret-99" });
  try {
    const fwdHeaders = { "x-forwarded-for": "198.51.100.70", "x-forwarded-host": "ws.example.test", host: "ws.example.test" };
    const encoded = Buffer.from("ws-proto-secret-99", "utf8").toString("base64url");

    const okResult = await new Promise<{ opened: boolean; protocol: string }>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, ["calibrain", `cbauth.${encoded}`], { headers: fwdHeaders });
      ws.on("open", () => {
        const protocol = ws.protocol;
        ws.close();
        resolve({ opened: true, protocol });
      });
      ws.on("close", (code) => {
        if (code === 4401) resolve({ opened: false, protocol: "" });
      });
    });
    assert.equal(okResult.opened, true);
    assert.equal(okResult.protocol, "calibrain");

    const badEncoded = Buffer.from("wrong-secret", "utf8").toString("base64url");
    const badCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, ["calibrain", `cbauth.${badEncoded}`], { headers: fwdHeaders });
      ws.on("close", (code) => resolve(code));
    });
    assert.equal(badCode, 4401);
  } finally {
    await srv.close();
  }
});

test("POST /api/symbols enforces MAX_SYMBOLS and computes symmetrize RPH budget accurately", async () => {
  const srv = await startTestServer({ envToken: "sym-test-secret" });
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: any, init?: any) => {
      const url = String(input);
      if (url.includes("/fapi/v1/exchangeInfo")) {
        return new Response(
          JSON.stringify({
            symbols: [
              { symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "BTC" },
              { symbol: "ETHUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "ETH" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const headers = {
      "x-forwarded-for": "198.51.100.71",
      "x-forwarded-host": "sym.example.test",
      host: "sym.example.test",
      Authorization: "Bearer sym-test-secret",
      "content-type": "application/json",
    };

    // Exceeding MAX_SYMBOLS is rejected immediately with 400
    const tooMany = Array.from({ length: 13 }, (_, i) => `SYM${i}USDT`);
    const maxRes = await origFetch(`${srv.baseUrl}/api/symbols`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbols: tooMany }),
    });
    assert.equal(maxRes.status, 400);

    // Symmetrized 5m bars with 2 symbols + probe_rate=0.05 -> 2 * 12 * (2 + 3*0.05) = 51.6 -> 52 RPH
    srv.eng.s.decision_tf = "5";
    srv.eng.s.symmetrize = true;
    srv.eng.probe_rate = 0.05;
    srv.eng.s.kairos_max_requests_per_hour = 40;
    const budgetRes = await origFetch(`${srv.baseUrl}/api/symbols`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbols: ["BTCUSDT", "ETHUSDT"] }),
    });
    assert.equal(budgetRes.status, 409);
    const budgetJson: any = await budgetRes.json();
    assert.equal(budgetJson.need, 52);
  } finally {
    globalThis.fetch = origFetch;
    await srv.close();
  }
});

test("POST /api/close validates side/position_side and POST /api/kill refuses killed=true when exposure remains", async () => {
  const srv = await startTestServer({ envToken: "exec-api-secret" });
  try {
    const headers = {
      "x-forwarded-for": "198.51.100.88",
      "x-forwarded-host": "exec.example.test",
      host: "exec.example.test",
      Authorization: "Bearer exec-api-secret",
      "content-type": "application/json",
    };

    const closeCalls: any[] = [];
    const remaining: any[] = [{ symbol: "BTCUSDT", side: "short", positionSide: "SHORT", size: 0.04, entry_price: 60000, mark_price: 60000, unrealised_pnl: 0 }];
    srv.eng.privateClient = {
      getWalletBalance: async () => ({ total: 1000, available: 900, equity: 1000, unrealized_pnl: 0, currency: "USDT" }),
      getPositions: async () => [...remaining],
      getOpenOrders: async () => [],
      getClosedPnl: async () => [],
      cancelAll: async () => ({ cancelledSymbols: [] }),
      closePositionMarket: async (symbol: string, _f: any, _cid: string, opts: any) => {
        closeCalls.push({ symbol, opts });
        if (opts?.preferredSide === "long") {
          return { closed: true, remainingSize: 0, order: { order_id: "cls_l", avg_price: 60000 }, prevPosition: { symbol, side: "long", positionSide: "LONG", size: 0.02, mark_price: 60000, unrealised_pnl: 0 } };
        }
        return { closed: false, remainingSize: 0.04, order: null, prevPosition: { symbol, side: "short", positionSide: "SHORT", size: 0.04, mark_price: 60000, unrealised_pnl: 0 } };
      },
    } as any;

    // 1. Invalid side or mismatched side/position_side returns 400
    const badSide = await fetch(`${srv.baseUrl}/api/close`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbol: "BTCUSDT", side: "sideways" }),
    });
    assert.equal(badSide.status, 400);

    const conflictSide = await fetch(`${srv.baseUrl}/api/close`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbol: "BTCUSDT", side: "long", position_side: "SHORT" }),
    });
    assert.equal(conflictSide.status, 400);

    // 2. Targeted LONG close forwards side/positionSide and returns metadata
    const okLong = await fetch(`${srv.baseUrl}/api/close`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbol: "BTCUSDT", side: "long", position_side: "LONG" }),
    });
    assert.equal(okLong.status, 200);
    const okJson: any = await okLong.json();
    assert.equal(okJson.closed, true);
    assert.equal(okJson.side, "long");
    assert.equal(okJson.position_side, "LONG");
    assert.equal(closeCalls[0]?.opts?.preferredSide, "long");

    // 3. Kill switch returns verified_flat=false & killed=false when exposure remains
    const killRes = await fetch(`${srv.baseUrl}/api/kill`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    assert.equal(killRes.status, 200);
    const killJson: any = await killRes.json();
    assert.equal(killJson.killed, false);
    assert.equal(killJson.verified_flat, false);
    assert.equal(killJson.remaining_positions.length, 1);
    assert.ok(killJson.failures.length >= 1);
  } finally {
    await srv.close();
  }
});


test("Session tokens are rejected in URL query strings and unknown /api routes return JSON 404", async () => {
  const srv = await startTestServer({ envToken: "url-token-secret" });
  try {
    const fwdHeaders = { "x-forwarded-for": "198.51.100.90", "x-forwarded-host": "url.example.test", host: "url.example.test" };

    // ?token= in the URL must NOT authenticate (prevents token leakage via URLs/logs)
    const viaQuery = await fetch(`${srv.baseUrl}/api/overview?token=${encodeURIComponent("url-token-secret")}`, { headers: fwdHeaders });
    assert.equal(viaQuery.status, 401);

    // The same token via the Authorization header still works
    const viaHeader = await fetch(`${srv.baseUrl}/api/overview`, {
      headers: { ...fwdHeaders, Authorization: "Bearer url-token-secret" },
    });
    assert.equal(viaHeader.status, 200);

    // Unknown API routes return JSON 404, not the SPA fallback
    const missing = await fetch(`${srv.baseUrl}/api/does-not-exist`, {
      headers: { ...fwdHeaders, Authorization: "Bearer url-token-secret" },
    });
    assert.equal(missing.status, 404);
    const missingJson: any = await missing.json();
    assert.equal(missingJson.error, "unknown API route");
  } finally {
    await srv.close();
  }
});

test("Hardening: WS origin validation, /api/health readiness, CSRF Referer/form/null-origin, logout audit, and strict passphrase mode", async () => {
  const prevReqPass = process.env.CALIBRAIN_REQUIRE_PASSPHRASE;
  const srv = await startTestServer();
  try {
    const fwdHeaders = { "x-forwarded-for": "198.51.100.95", "x-forwarded-host": "hard.example.test", host: "hard.example.test" };

    // 1. /api/health reports readiness fields without exposing secrets
    const healthRes = await fetch(`${srv.baseUrl}/api/health`, { headers: fwdHeaders });
    assert.equal(healthRes.status, 200);
    const healthJson: any = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(typeof healthJson.ready, "boolean");
    assert.equal(typeof healthJson.db_available, "boolean");
    assert.equal(typeof healthJson.halted, "boolean");
    assert.equal(typeof healthJson.reconciliation_pending, "boolean");

    // 2. Strict passphrase mode rejects 4-digit PINs when enabled
    process.env.CALIBRAIN_REQUIRE_PASSPHRASE = "1";
    const weakPin = await fetch(`${srv.baseUrl}/api/auth/claim`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "1234" }),
    });
    assert.equal(weakPin.status, 400);
    delete process.env.CALIBRAIN_REQUIRE_PASSPHRASE;

    // 3. Claim passphrase, logout revokes and records security audit event
    const claimRes = await fetch(`${srv.baseUrl}/api/auth/claim`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json" },
      body: JSON.stringify({ passcode: "strong-operator-pass" }),
    });
    assert.equal(claimRes.status, 200);
    const claimJson: any = await claimRes.json();
    assert.equal(srv.auth.revokeToken("invalid-token"), false);

    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { ...fwdHeaders, Authorization: `Bearer ${claimJson.token}` },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok(srv.eng.diagnostics.some((d) => d.category === "security" && /signed out/i.test(d.message)));

    // 4. CSRF blocks mismatched Referer, Origin: null, and form-encoded POSTs lacking custom intent
    const badReferer = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, referer: "https://attacker.example/form", "content-type": "application/json" },
      body: JSON.stringify({ passcode: "strong-operator-pass" }),
    });
    assert.equal(badReferer.status, 403);

    const nullOrigin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, origin: "null", "content-type": "application/json" },
      body: JSON.stringify({ passcode: "strong-operator-pass" }),
    });
    assert.equal(nullOrigin.status, 403);

    const formPost = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/x-www-form-urlencoded" },
      body: "passcode=strong-operator-pass",
    });
    assert.equal(formPost.status, 403);

    // 5. WebSocket rejects mismatched Origin with close code 4403
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { ...fwdHeaders, "content-type": "application/json", "x-calibrain-request": "1" },
      body: JSON.stringify({ passcode: "strong-operator-pass" }),
    });
    const loginJson: any = await loginRes.json();
    const wsBadOriginCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
        headers: { ...fwdHeaders, origin: "https://evil.example", Authorization: `Bearer ${loginJson.token}` },
      });
      ws.on("close", (code) => resolve(code));
    });
    assert.equal(wsBadOriginCode, 4403);

    // 6. /api/strategies/performance is not shadowed by /api/strategies/:id
    const perfRes = await fetch(`${srv.baseUrl}/api/strategies/performance`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(perfRes.status, 200);

    // 7. /api/market/:symbol rejects invalid / prototype keys
    const protoRes = await fetch(`${srv.baseUrl}/api/market/__proto__`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(protoRes.status, 404);

    // 8. Oversized WS payload triggers ws error handler without crashing the server
    const wsOversizeClosed = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
        headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}` },
      });
      ws.on("open", () => {
        ws.send("x".repeat(70 * 1024));
      });
      ws.on("close", () => resolve(true));
      ws.on("error", () => resolve(true));
    });
    assert.equal(wsOversizeClosed, true);
    const stillAlive = await fetch(`${srv.baseUrl}/api/health`, { headers: fwdHeaders });
    assert.equal(stillAlive.status, 200);

    // 9. Numeric validation on /api/metrics?hours and /api/strategies/:id/promote
    const badHours = await fetch(`${srv.baseUrl}/api/metrics?hours=abc`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(badHours.status, 400);
    const negHours = await fetch(`${srv.baseUrl}/api/metrics?hours=-5`, {
      headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}` },
    });
    assert.equal(negHours.status, 400);
    const badPromote = await fetch(`${srv.baseUrl}/api/strategies/test/promote`, {
      method: "POST",
      headers: { ...fwdHeaders, Authorization: `Bearer ${loginJson.token}`, "content-type": "application/json", "x-calibrain-request": "1" },
      body: JSON.stringify({ target: "APPROVED", expectancy_r: "NaN" }),
    });
    assert.equal(badPromote.status, 400);
  } finally {
    if (prevReqPass !== undefined) process.env.CALIBRAIN_REQUIRE_PASSPHRASE = prevReqPass;
    else delete process.env.CALIBRAIN_REQUIRE_PASSPHRASE;
    await srv.close();
  }
});
