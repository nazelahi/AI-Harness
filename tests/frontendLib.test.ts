/**
 * Phase 7 — frontend library unit tests (node environment, no DOM).
 * Covers the pure/logic modules the UI depends on: formatting rules, venue
 * mapping, URL safety, the tiny store, and the API client's auth/CSRF headers.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { fx, sg, usd, px, age, short, TFL, isNum } from "../src/lib/format.ts";
import { venueOf, safeHref, getState, setState, openConfirm, openPrompt, showNotice } from "../src/lib/store.ts";
import { api, post, setAuthToken, getAuthToken, WS_PROTOCOLS, WS_URL } from "../src/lib/api.ts";

// ---------- format.ts ----------

test("format: unknown values render em-dash, never 0 or NaN", () => {
  for (const bad of [null, undefined, "", "abc", NaN, Infinity]) {
    assert.equal(fx(bad), "—");
    assert.equal(usd(bad), "—");
    assert.equal(sg(bad), "—");
  }
  assert.equal(isNum("12.5"), true);
  assert.equal(isNum(""), false);
});

test("format: fx/sg/usd/px produce stable, signed output", () => {
  assert.equal(fx(1234.5), "1,234.50");
  assert.equal(fx("0.00001234", 8), "0.00001234");
  assert.equal(sg(1.234, 2, "%"), "+1.23%");
  assert.equal(sg(-1.234, 2, "%"), "−1.23%"); // U+2212 minus per design system
  assert.equal(sg(0, 2, "%"), "0.00%");
  assert.equal(usd(0), "0");
  assert.equal(usd(-5), "−5"); // compact, U+2212 minus, no $ sign
  assert.equal(usd(1500), "1.5K");
  assert.equal(px("65000.1"), "65,000.1");
  assert.equal(short("BTCUSDT"), "BTC");
  assert.equal(age(30), "30s");
  assert.equal(age(125), "2m");
  assert.equal(age(7200), "2.0h");
  assert.deepEqual(TFL["240"], "4H");
});

// ---------- store.ts ----------

test("store: venueOf maps venue names to labels without trusting client input", () => {
  const live = venueOf({ venue: "binance" });
  assert.equal(live.isLive, true);
  assert.equal(live.short, "LIVE FUTURES");
  const test = venueOf({ venue: "binance-testnet" });
  assert.equal(test.isLive, false);
  assert.equal(test.short, "TESTNET");
  // Unknown/missing venue defaults to testnet (safe)
  const unknown = venueOf({});
  assert.equal(unknown.isLive, false);
  assert.equal(unknown.name, "binance-testnet");
  // Server-provided overrides win
  const custom = venueOf({ venue: "binance-testnet", venue_label: "PAPER", venue_keys_url: "https://example.test/keys" });
  assert.equal(custom.label, "PAPER");
  assert.equal(custom.keysUrl, "https://example.test/keys");
});

test("store: safeHref allowlists http/https only", () => {
  assert.equal(safeHref("https://binance.com/x"), "https://binance.com/x");
  assert.equal(safeHref("http://example.com"), "http://example.com/");
  assert.equal(safeHref("javascript:alert(1)"), undefined);
  assert.equal(safeHref("data:text/html,<script>"), undefined);
  assert.equal(safeHref("file:///etc/passwd"), undefined);
  assert.equal(safeHref(""), undefined);
  assert.equal(safeHref(null), undefined);
});

test("store: modal open/close helpers update state and can be cleared", () => {
  setState({ modal: null });
  let confirmed = 0;
  openConfirm({ title: "t", message: "m", onConfirm: () => { confirmed++; } });
  assert.equal(getState().modal?.kind, "confirm");
  openPrompt({ title: "p", message: "m", onSubmit: () => {} });
  assert.equal(getState().modal?.kind, "prompt");
  showNotice("n", "msg", "ok");
  assert.equal(getState().modal?.kind, "notice");
  setState({ modal: null });
  assert.equal(getState().modal, null);
  assert.equal(confirmed, 0);
});

// ---------- api.ts ----------

test("api: Bearer token + CSRF header attached; token cleared on 401 auth_required", async () => {
  const calls: { url: string; headers: Headers }[] = [];
  const origFetch = globalThis.fetch;
  let failNext = true;
  globalThis.fetch = (async (input: any, init?: any) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    if (failNext) {
      failNext = false;
      return new Response(JSON.stringify({ error: "auth required", auth_required: true, mode: "claimed" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;

  try {
    setAuthToken("test-token-123");
    assert.equal(getAuthToken(), "test-token-123");

    // First call: 401 auth_required -> token cleared, auth state flipped
    await assert.rejects(() => api("/api/overview"), (e: any) => e.status === 401 && e.authRequired === true);
    assert.equal(getAuthToken(), null);
    assert.equal(getState().auth.authenticated, false);
    assert.equal(getState().auth.requiresAuth, true);

    // Second call without token: no Authorization header, but CSRF header present on POST
    await api("/api/ping");
    await post("/api/act", { x: 1 });

    const getCall = calls.find((c) => c.url.endsWith("/api/ping"))!;
    const postCall = calls.find((c) => c.url.endsWith("/api/act"))!;
    assert.equal(getCall.headers.get("Authorization"), null);
    assert.equal(getCall.headers.get("X-Calibrain-Request"), null); // GET: no CSRF header needed
    assert.equal(postCall.headers.get("X-Calibrain-Request"), "1");
    assert.equal(postCall.headers.get("Content-Type"), "application/json");
  } finally {
    globalThis.fetch = origFetch;
    setAuthToken(null);
    setState({ auth: { checked: false, requiresAuth: false, authenticated: false, local: true, mode: "unclaimed", passcodeKind: null } });
  }
});

test("api: Authorization header is sent when a token is configured", async () => {
  const calls: Headers[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: any, init?: any) => {
    calls.push(new Headers(init?.headers));
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as any;
  try {
    setAuthToken("secret-token");
    await api("/api/overview");
    assert.equal(calls[0].get("Authorization"), "Bearer secret-token");
    // WS auth rides the Sec-WebSocket-Protocol subprotocol, never the URL
    const protos = WS_PROTOCOLS()!;
    assert.equal(protos[0], "calibrain");
    assert.ok(protos[1].startsWith("cbauth."));
    const decoded = Buffer.from(protos[1].slice("cbauth.".length).replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
    assert.equal(decoded, "secret-token");
    (globalThis as any).window = { location: { protocol: "http:", host: "localhost:3000" } };
    try {
      assert.equal(WS_URL(), "ws://localhost:3000/ws");
      assert.ok(!WS_URL().includes("token"));
    } finally {
      delete (globalThis as any).window;
    }
  } finally {
    globalThis.fetch = origFetch;
    setAuthToken(null);
  }
});
