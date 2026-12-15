/**
 * Orchestration-level mocked tests for runTestnetLifecycle() — exercises the
 * ACTUAL lifecycle flow through an injectable client/env/lockDir.
 * Asserts placeOrder call counts to prove no order precedes mandatory gates.
 * NO real network calls; NO orders sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  runTestnetLifecycle,
  type LifecycleClient,
} from "../scripts/testnet-lifecycle-core.ts";

const SYM = "BTCUSDT";
const ENV = {
  CTB_VENUE: "binance-testnet",
  CONFIRM_TESTNET_LIFECYCLE: "YES",
  BINANCE_BINANCE_TESTNET_API_KEY: "k",
  BINANCE_BINANCE_TESTNET_API_SECRET: "s",
} as NodeJS.ProcessEnv;

class OrchClient implements LifecycleClient {
  positions: any[] = [];
  orders: any[] = [];
  placeCalls: any[] = [];
  cancelCalls: string[] = [];
  dualMode = false;
  fail: Record<string, Error> = {};
  balance = 100;

  private maybe(name: string) {
    if (this.fail[name]) throw this.fail[name];
  }
  async syncServerTime() { this.maybe("time"); return 0; }
  async getPositions() { this.maybe("positions"); return this.positions; }
  async getOpenOrders(symbol?: string) { this.maybe("orders"); return this.orders.filter((o) => !symbol || o.symbol === symbol); }
  async getDualSidePosition() { this.maybe("dual"); return this.dualMode; }
  async getWalletBalance() { this.maybe("wallet"); return { equity: this.balance, available: this.balance }; }
  async placeOrder(order: any) {
    this.placeCalls.push(order);
    this.maybe("place");
    if (order.reduceOnly) {
      const idx = this.positions.findIndex((p) => {
        if (p.symbol !== order.symbol) return false;
        if (order.positionSide && p.positionSide !== order.positionSide) return false;
        return order.side === "Sell" ? p.side === "long" : p.side === "short";
      });
      if (idx < 0) return { order_id: `c${this.placeCalls.length}`, executed_qty: 0, status: "Filled" };
      const p = this.positions[idx];
      const mag = Math.min(Math.abs(Number(p.size)), Number(order.qty));
      p.size = p.side === "long" ? Number(p.size) - mag : Number(p.size) + mag;
      if (Math.abs(p.size) <= 1e-9) this.positions.splice(idx, 1);
      return { order_id: `c${this.placeCalls.length}`, executed_qty: mag, status: "Filled" };
    }
    const isLong = order.side === "Buy";
    const positionSide =
      order.positionSide === "LONG" || order.positionSide === "SHORT"
        ? order.positionSide
        : order.positionSide === "BOTH"
          ? "BOTH"
          : isLong
            ? "LONG"
            : "SHORT";
    this.positions.push({
      symbol: order.symbol,
      positionSide,
      side: isLong ? "long" : "short",
      size: isLong ? Number(order.qty) : -Number(order.qty),
      entry_price: 60000,
      mark_price: 60000,
    });
    return { order_id: "e1", executed_qty: order.qty, avg_price: 60000, status: "Filled" };
  }
  async setTradingStop(params: any) {
    this.maybe("stop");
    const mk = (id: string) => ({ order_id: `algo:${id}`, symbol: SYM, side: "Sell", positionSide: params.positionSide === "long" ? "LONG" : "SHORT" });
    const sl = mk("s1"), tp = mk("t1");
    this.orders.push(sl, tp);
    return { slOrder: sl, tpOrder: tp, verified: true };
  }
  async cancelOrder(_s: string, id: string) {
    this.cancelCalls.push(id);
    const i = this.orders.findIndex((o) => o.order_id === id);
    if (i >= 0) this.orders.splice(i, 1);
    return { order_id: id, status: "Cancelled" };
  }
  async getOrder() { return null; }
}

const lockDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lifecycle-lock-"));
const entryCalls = (c: OrchClient) => c.placeCalls.filter((o) => !o.reduceOnly);

test("orchestration: happy path executes entry then cleans up fully", async () => {
  const c = new OrchClient();
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, false);
  assert.equal(out.cleanupStatus, "CLEANED");
  assert.equal(out.cleanupError, null);
  assert.equal(entryCalls(c).length, 1, "exactly one entry order");
  assert.equal(c.positions.length, 0, "flat after cleanup");
  assert.equal(c.orders.length, 0, "no leftover orders");
  assert.equal(out.failures, 0);
});

test("orchestration: every mandatory-gate failure aborts with ZERO placeOrder calls", async () => {
  const cases: Array<[string, (c: OrchClient) => void]> = [
    ["server time sync", (c) => { c.fail.time = new Error("timeout"); }],
    ["position retrieval", (c) => { c.fail.positions = new Error("timeout"); }],
    ["open-order retrieval", (c) => { c.fail.orders = new Error("timeout"); }],
    ["position mode", (c) => { c.fail.dual = new Error("mode lookup failed"); }],
    ["wallet", (c) => { c.fail.wallet = new Error("auth failed"); }],
  ];
  for (const [label, setup] of cases) {
    const c = new OrchClient();
    setup(c);
    const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
    assert.equal(out.aborted, true, `${label} must abort`);
    assert.equal(c.placeCalls.length, 0, `${label}: placeOrder must never be called`);
    assert.ok(out.abortReason, `${label}: abort reason recorded`);
  }
});

test("orchestration: pre-existing LONG/SHORT position or orders abort before entry", async () => {
  for (const setup of [
    (c: OrchClient) => { c.positions = [{ symbol: SYM, positionSide: "LONG", side: "long", size: 0.01, entry_price: 1, mark_price: 1 }]; },
    (c: OrchClient) => { c.positions = [{ symbol: SYM, positionSide: "SHORT", side: "short", size: -0.01, entry_price: 1, mark_price: 1 }]; },
    (c: OrchClient) => { c.orders = [{ order_id: "x1", symbol: SYM, side: "Sell", status: "New" }]; },
    (c: OrchClient) => { c.orders = [{ order_id: "algo:x2", symbol: SYM, side: "Sell", status: "New", is_algo: true }]; },
  ]) {
    const c = new OrchClient();
    setup(c);
    const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
    assert.equal(out.aborted, true);
    assert.equal(c.placeCalls.length, 0, "pre-existing exposure must block entry");
    // Pre-existing state must be preserved
    assert.ok(c.positions.length + c.orders.length > 0, "pre-existing state untouched");
  }
});

test("orchestration: insufficient balance aborts before entry", async () => {
  const c = new OrchClient();
  c.balance = 10;
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true);
  assert.match(out.abortReason || "", /insufficient/i);
  assert.equal(c.placeCalls.length, 0);
});

test("orchestration: position mode failure never defaults to one-way", async () => {
  const c = new OrchClient();
  c.fail.dual = new Error("positionSide/dual endpoint error");
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true);
  assert.equal(c.placeCalls.length, 0);
  const dualStep = out.steps.find((s) => s.name === "position_mode_read");
  assert.equal(dualStep?.ok, false);
});

test("orchestration: concurrent runs are blocked by the lock", async () => {
  const dir = lockDir();
  const c1 = new OrchClient();
  const c2 = new OrchClient();
  // Hold the lock manually — simulates another lifecycle already running.
  const { acquireLifecycleLock } = await import("../scripts/testnet-lifecycle-core.ts");
  const release = acquireLifecycleLock(dir, "other-run", process.pid);
  try {
    const out2 = await runTestnetLifecycle({ client: c2, env: ENV, lockDir: dir, log: () => {} });
    assert.equal(out2.aborted, true);
    assert.match(out2.abortReason || "", /lock/i);
    assert.equal(c2.placeCalls.length, 0);
  } finally {
    release();
  }
  // After release, a run proceeds normally
  const out1 = await runTestnetLifecycle({ client: c1, env: ENV, lockDir: dir, log: () => {} });
  assert.equal(out1.aborted, false);
  assert.equal(entryCalls(c1).length, 1);
});

test("orchestration: entry failure skips trading stages but cleanup still verifies flat", async () => {
  const c = new OrchClient();
  c.fail.place = new Error("exchange rejected");
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, false, "entry failure is non-fatal");
  assert.equal(out.cleanupStatus, "CLEANED");
  assert.equal(entryCalls(c).length, 1);
  assert.equal(c.positions.length, 0);
  const entryStep = out.steps.find((s) => s.name === "market_entry");
  assert.equal(entryStep?.ok, false);
  // Post-entry stages must not have run
  assert.equal(out.steps.find((s) => s.name === "protective_sl_tp"), undefined);
});

test("orchestration: external position increase mid-run is CLEANUP_AMBIGUOUS and blocks close", async () => {
  const c = new OrchClient();
  // Simulate external actor: after entry fills, position grows beyond our qty
  const origPlace = c.placeOrder.bind(c);
  c.placeOrder = async (order: any) => {
    const res = await origPlace(order);
    if (!order.reduceOnly && order.orderType === "Market" && c.positions.length === 1) {
      c.positions[0].size += 0.003; // external add
    }
    return res;
  };
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true, "ambiguous cleanup is a non-success result");
  assert.equal(out.cleanupStatus, "CLEANUP_AMBIGUOUS");
  assert.match(out.cleanupError || "", /CLEANUP_AMBIGUOUS.*quantity mismatch/);
  assert.equal(out.cleanup?.closedQty ?? 0, 0, "no automatic cleanup close");
  assert.equal(c.placeCalls.filter((o) => String(o.clientOrderId || "").endsWith("_flat")).length, 0);
  assert.equal(out.steps.find((s) => s.name === "partial_reduce")?.ok, false, "partial reduce must stop on quantity mismatch");
  assert.equal(c.placeCalls.filter((o) => String(o.clientOrderId || "").endsWith("_r")).length, 0, "no automatic reduction after exposure changes");
  // Exposure remains for manual recovery; no cleanup close or further reduction was made.
  assert.ok(c.positions.length > 0, "ambiguous exposure preserved");
  const verifyStep = out.steps.find((s) => s.name === "final_flat_verify");
  assert.equal(verifyStep?.ok, false, "final verification cannot succeed after ambiguous cleanup");
});

test("orchestration: two simultaneous invocations cannot both pass the lock", async () => {
  const dir = lockDir();
  const c1 = new OrchClient();
  const c2 = new OrchClient();
  const [a, b] = await Promise.all([
    runTestnetLifecycle({ client: c1, env: ENV, lockDir: dir, log: () => {} }),
    runTestnetLifecycle({ client: c2, env: ENV, lockDir: dir, log: () => {} }),
  ]);
  const outcomes = [a, b];
  assert.equal(outcomes.filter((o) => o.aborted).length, 1, "exactly one run must be blocked");
  assert.match(outcomes.find((o) => o.aborted)?.abortReason || "", /lock/i);
  assert.equal(entryCalls(c1).length + entryCalls(c2).length, 1, "only one run may submit an entry");
  assert.ok(!fs.existsSync(path.join(dir, "testnet-lifecycle.lock")), "lock released after both finish");
});

test("orchestration: external opposite-side position after preflight is CLEANUP_AMBIGUOUS", async () => {
  const c = new OrchClient();
  c.dualMode = true; // hedge mode allows an unrelated opposite-side position to exist
  const origDual = c.getDualSidePosition.bind(c);
  c.getDualSidePosition = async () => {
    const mode = await origDual();
    // External actor opens an opposite-side position after preflight and before entry.
    c.positions.push({ symbol: SYM, positionSide: "SHORT", side: "short", size: -0.01, entry_price: 60000, mark_price: 60000 });
    return mode;
  };
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true);
  assert.equal(out.cleanupStatus, "CLEANUP_AMBIGUOUS");
  assert.match(out.cleanupError || "", /CLEANUP_AMBIGUOUS/);
  const external = c.positions.find((p) => p.positionSide === "SHORT");
  assert.ok(external, "external SHORT position must survive");
  assert.equal(external.size, -0.01, "external size unchanged");
  assert.equal(c.placeCalls.filter((o) => String(o.clientOrderId || "").endsWith("_flat")).length, 0, "no automatic close against ambiguous exposure");
});

test("orchestration: unrelated order placed after preflight is reported, never cancelled", async () => {
  const c = new OrchClient();
  const origPlace = c.placeOrder.bind(c);
  c.placeOrder = async (order: any) => {
    const res = await origPlace(order);
    if (!order.reduceOnly && order.orderType === "Market" && !c.orders.some((o) => o.order_id === "external-1")) {
      c.orders.push({ order_id: "external-1", symbol: SYM, side: "Sell", status: "New" });
    }
    return res;
  };
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.ok(out.cleanup, "cleanup ran");
  assert.ok(out.cleanup!.unrelatedOrdersLeft.includes("external-1"));
  assert.ok(c.orders.some((o) => o.order_id === "external-1"), "external order must remain open");
  assert.ok(!c.cancelCalls.includes("external-1"), "external order must not be cancelled");
});

test("orchestration: non-boolean position mode response aborts", async () => {
  const c = new OrchClient();
  c.getDualSidePosition = async () => undefined as any;
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true);
  assert.match(out.abortReason || "", /position_mode_read|boolean/i);
  assert.equal(c.placeCalls.length, 0);
});

test("orchestration: cleanup verification failure is non-success and keeps lock release safe", async () => {
  const dir = lockDir();
  const c = new OrchClient();
  // Make the cleanup reduce-only close report filled without shrinking the position.
  const origPlace = c.placeOrder.bind(c);
  c.placeOrder = async (order: any) => {
    if (order.reduceOnly && String(order.clientOrderId || "").endsWith("_flat")) {
      c.placeCalls.push(order);
      return { order_id: "lie-close", executed_qty: order.qty, status: "Filled" };
    }
    return origPlace(order);
  };
  const out = await runTestnetLifecycle({ client: c, env: ENV, lockDir: dir, log: () => {} });
  assert.equal(out.aborted, true);
  assert.equal(out.cleanupStatus, "CLEANUP_FAILED");
  assert.match(out.cleanupError || "", /CLEANUP_FAILED.*cleanup verification failed/);
  assert.ok(c.positions.length > 0, "residual exposure remains visible");
  const verifyStep = out.steps.find((s) => s.name === "final_flat_verify");
  assert.equal(verifyStep?.ok, false);
  assert.ok(!fs.existsSync(path.join(dir, "testnet-lifecycle.lock")), "lock released after cleanup failure");
});

test("orchestration: lock is released on abort and on success", async () => {
  const dir = lockDir();
  const c = new OrchClient();
  c.fail.wallet = new Error("down");
  await runTestnetLifecycle({ client: c, env: ENV, lockDir: dir, log: () => {} });
  assert.ok(!fs.existsSync(path.join(dir, "testnet-lifecycle.lock")), "lock released after abort");
  const c2 = new OrchClient();
  await runTestnetLifecycle({ client: c2, env: ENV, lockDir: dir, log: () => {} });
  assert.ok(!fs.existsSync(path.join(dir, "testnet-lifecycle.lock")), "lock released after success");
});

test("orchestration: missing client capabilities abort rather than guess", async () => {
  const c = new OrchClient();
  // Simulate an incomplete client (e.g. older module version): every method
  // except getDualSidePosition.
  const partial: any = {
    syncServerTime: () => c.syncServerTime(),
    getPositions: () => c.getPositions(),
    getOpenOrders: (s?: string) => c.getOpenOrders(s),
    getWalletBalance: () => c.getWalletBalance(),
    placeOrder: (o: any) => c.placeOrder(o),
    setTradingStop: (p: any) => c.setTradingStop(p),
    cancelOrder: (s: string, id: string) => c.cancelOrder(s, id),
    getOrder: () => c.getOrder(),
    // getDualSidePosition intentionally absent
  };
  const out = await runTestnetLifecycle({ client: partial as LifecycleClient, env: ENV, lockDir: lockDir(), log: () => {} });
  assert.equal(out.aborted, true);
  assert.match(out.abortReason || "", /getDualSidePosition/);
  assert.equal(c.placeCalls.length, 0);
});
