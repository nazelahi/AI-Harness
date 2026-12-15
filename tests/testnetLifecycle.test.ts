/**
 * Mocked tests for scripts/testnet-lifecycle-core.ts — proves the testnet
 * lifecycle never touches positions/orders it did not create.
 * NO real network calls; NO live or testnet orders.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  preflightFlat,
  newRun,
  trackProtective,
  cleanupRun,
  acquireLifecycleLock,
  CleanupError,
  CleanupAmbiguousError,
  LockError,
  type PrivateClientLike,
} from "../scripts/testnet-lifecycle-core.ts";

const SYM = "BTCUSDT";

class MockClient implements PrivateClientLike {
  positions: any[] = [];
  orders: any[] = [];
  orderLookup: Record<string, any> = {};
  placeCalls: any[] = [];
  cancelCalls: string[] = [];
  failPlace = false;
  failOrdersFetch = false;
  failPositions = false;
  failOpenOrders = false;
  failOrderLookup = false;
  failFinalPositions = false;
  failFinalOrders = false;
  positionCalls = 0;
  openOrderCalls = 0;

  async getPositions() {
    this.positionCalls++;
    if (this.failPositions || this.failOrdersFetch) throw new Error("positions fetch failed");
    if (this.failFinalPositions && this.positionCalls > 1) throw new Error("final positions timeout");
    return this.positions;
  }
  async getOpenOrders(symbol?: string) {
    this.openOrderCalls++;
    if (this.failOpenOrders || this.failOrdersFetch) throw new Error("orders fetch failed");
    if (this.failFinalOrders && this.openOrderCalls > 1) throw new Error("final orders timeout");
    return this.orders.filter((o) => !symbol || o.symbol === symbol);
  }
  async placeOrder(order: any) {
    this.placeCalls.push(order);
    if (this.failPlace) throw new Error("placeOrder failed");
    if (order.reduceOnly) {
      // reduce-only close: shrink the matching position, never create one
      const idx = this.positions.findIndex(
        (p) =>
          p.symbol === order.symbol &&
          (!order.positionSide || order.positionSide === "BOTH" || p.positionSide === order.positionSide)
      );
      if (idx < 0) return { order_id: "close-none", executed_qty: 0, status: "Filled" };
      const p = this.positions[idx];
      const dir = p.side === "long" ? 1 : -1;
      p.size = dir * Math.max(0, Math.abs(p.size) - Number(order.qty));
      const exec = Math.min(Number(order.qty), Math.abs(Number(p.size)) + Number(order.qty));
      if (Math.abs(p.size) <= 1e-9) this.positions.splice(idx, 1);
      return { order_id: `close-${this.placeCalls.length}`, executed_qty: exec, status: "Filled" };
    }
    // entry order: open a position
    const side = order.side === "Buy" ? "long" : "short";
    const size = order.side === "Buy" ? Number(order.qty) : -Number(order.qty);
    this.positions.push({
      symbol: order.symbol,
      positionSide: order.positionSide === "LONG" || order.positionSide === "SHORT" ? order.positionSide : (side === "long" ? "LONG" : "SHORT"),
      side,
      size: Math.abs(size),
      entry_price: 60000,
      mark_price: 60000,
    });
    return { order_id: "9001", executed_qty: order.qty, avg_price: 60000, status: "Filled" };
  }
  async closePositionMarket() {
    throw new Error("closePositionMarket must not be used by ownership-safe cleanup");
  }
  async setTradingStop(params: any) {
    const mk = (id: string, type: string) => ({ order_id: `algo:${id}`, order_type: type, symbol: SYM, side: "Sell", positionSide: params.positionSide === "long" ? "LONG" : "SHORT" });
    const sl = mk("7001", "StopMarket");
    const tp = mk("7002", "TakeProfitMarket");
    this.orders.push(sl, tp);
    return { slOrder: sl, tpOrder: tp, verified: true };
  }
  async cancelOrder(symbol: string, orderId: string) {
    this.cancelCalls.push(orderId);
    const idx = this.orders.findIndex((o) => o.order_id === orderId);
    if (idx >= 0) this.orders.splice(idx, 1);
    return { order_id: orderId, status: "Cancelled" };
  }
  async getOrder(_s: string, q: { clientOrderId?: string }) {
    if (this.failOrderLookup) throw new Error("order lookup timeout");
    return this.orderLookup[q.clientOrderId || ""] || null;
  }
}

const pos = (side: "LONG" | "SHORT" = "LONG", size = 0.002, sgn = 1) => ({
  symbol: SYM, positionSide: side, side: sgn > 0 ? "long" : "short", size: sgn * size, entry_price: 60000, mark_price: 60000,
});
const ord = (id: string) => ({ order_id: id, symbol: SYM, side: "Sell", order_type: "StopMarket", positionSide: "LONG", status: "New" });

test("lifecycle: preflight passes on flat account, refuses on any pre-existing exposure", async () => {
  const flat = new MockClient();
  await preflightFlat(flat, SYM);

  for (const setup of [
    () => { const c = new MockClient(); c.positions = [pos("LONG")]; return c; },
    () => { const c = new MockClient(); c.positions = [pos("SHORT")]; return c; },
    () => { const c = new MockClient(); c.orders = [ord("1001")]; return c; },
    () => { const c = new MockClient(); c.orders = [{ ...ord("algo:7001"), order_type: "TakeProfitMarket" }]; return c; },
  ]) {
    const c = setup();
    await assert.rejects(() => preflightFlat(c, SYM), /pre-existing/);
  }
});

test("lifecycle: cleanup closes only attributable qty via reduce-only order", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_1", 0.002, "run1");
  run.exclusiveWindow = true;
  c.positions = [pos("LONG", 0.001)]; // half was reduced already
  c.orders = [ord("algo:7001"), ord("algo:7002")];
  run.executedQty = 0.002;
  run.reduceExecutedQty = 0.001;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.protectiveOrderIds = ["algo:7001", "algo:7002"];

  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0.001);
  assert.equal(c.positions.length, 0);
  assert.equal(c.orders.length, 0);
  const closeCall = c.placeCalls.find((o) => o.reduceOnly);
  assert.equal(closeCall.qty, 0.001);
  assert.equal(closeCall.positionSide, "LONG");
  assert.ok(res.cancelledOrders.includes("algo:7001"));
});

test("lifecycle: external position increase after preflight is CLEANUP_AMBIGUOUS and blocks close/cancel", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_x", 0.002, "runx");
  run.exclusiveWindow = true;
  // Run executed 0.002 but position is now 0.005 — external actor added 0.003
  c.positions = [pos("LONG", 0.005)];
  c.orders = [ord("algo:7001")];
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.protectiveOrderIds = ["algo:7001"];

  await assert.rejects(
    () => cleanupRun(c, run, SYM),
    (e: any) =>
      e instanceof CleanupAmbiguousError &&
      /CLEANUP_AMBIGUOUS/.test(e.message) &&
      /symbol=BTCUSDT/.test(e.message) &&
      /side=long/.test(e.message) &&
      /clientOrderId=cb_tn_x/.test(e.message)
  );
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0, "ambiguous position must NOT be closed");
  assert.equal(c.cancelCalls.length, 0, "ambiguous protective order must NOT be cancelled");
  assert.equal(c.positions.length, 1, "exposure preserved for manual recovery");
  assert.equal(c.orders.length, 1, "protective order preserved for manual recovery");
});

test("lifecycle: external position reduction after preflight is CLEANUP_AMBIGUOUS", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.001)];
  const run = newRun("cb_tn_reduce", 0.002, "runreduce");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_AMBIGUOUS.*quantity mismatch/);
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
});

test("lifecycle: position changed to opposite side is CLEANUP_AMBIGUOUS", async () => {
  const c = new MockClient();
  c.positions = [pos("SHORT", 0.002, -1)];
  const run = newRun("cb_tn_flip", 0.002, "runflip");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_AMBIGUOUS.*unexpected BTCUSDT exposure/);
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
});

test("lifecycle: any unexpected position quantity difference blocks automatic close", async () => {
  for (const observed of [0.0015, 0.0025, 0.003]) {
    const c = new MockClient();
    c.positions = [pos("LONG", observed)];
    const run = newRun("cb_tn_diff", 0.002, `rundiff-${observed}`);
    run.executedQty = 0.002;
    run.side = "long";
    run.positionSide = "LONG";
    run.entryOrderId = "9001";
    await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_AMBIGUOUS.*quantity mismatch/);
    assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
  }
});

test("lifecycle: multiple matching or mixed positions are CLEANUP_AMBIGUOUS and block all exchange changes", async () => {
  const cases: Array<{ label: string; positions: any[]; positionSide: string; side: "long" | "short" }> = [
    {
      label: "two LONG positions in One-Way mode",
      positions: [pos("LONG", 0.002), pos("LONG", 0.002)],
      positionSide: "BOTH",
      side: "long",
    },
    {
      label: "two matching positions in Hedge mode",
      positions: [pos("LONG", 0.002), pos("LONG", 0.002)],
      positionSide: "LONG",
      side: "long",
    },
    {
      label: "tracked LONG beside foreign SHORT in Hedge mode",
      positions: [pos("LONG", 0.002), pos("SHORT", 0.01, -1)],
      positionSide: "LONG",
      side: "long",
    },
  ];
  for (const tc of cases) {
    const c = new MockClient();
    c.positions = tc.positions;
    c.orders = [ord("algo:7001")];
    const run = newRun("cb_tn_multi", 0.002, `runmulti-${tc.label}`);
    run.executedQty = 0.002;
    run.side = tc.side;
    run.positionSide = tc.positionSide;
    run.entryOrderId = "9001";
    run.protectiveOrderIds = ["algo:7001"];
    await assert.rejects(
      () => cleanupRun(c, run, SYM),
      (e: any) => e instanceof CleanupAmbiguousError && /CLEANUP_AMBIGUOUS/.test(e.message),
      tc.label
    );
    assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0, `${tc.label}: no close`);
    assert.equal(c.cancelCalls.length, 0, `${tc.label}: no cancel`);
    assert.deepEqual(c.positions, tc.positions, `${tc.label}: exposure preserved`);
    assert.equal(c.orders.length, 1, `${tc.label}: order preserved`);
  }
});

test("lifecycle: cleanup retry after an ambiguous result closes only after exact ownership is restored", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.003)]; // external add: ambiguous vs expected 0.002
  c.orders = [ord("algo:7001")];
  const run = newRun("cb_tn_retry", 0.002, "runretry");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.protectiveOrderIds = ["algo:7001"];

  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_AMBIGUOUS.*quantity mismatch/);
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0, "first attempt must not close");
  assert.equal(c.cancelCalls.length, 0, "first attempt must not cancel");
  assert.equal(c.positions.length, 1, "ambiguous exposure preserved for manual check");
  assert.equal(c.orders.length, 1, "tracked order preserved for manual check");

  // Operator resolves the excess exposure manually; retry with the same run state.
  c.positions = [pos("LONG", 0.002)];
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0.002);
  assert.equal(c.positions.length, 0);
  assert.ok(res.cancelledOrders.includes("algo:7001"));
  assert.equal(c.orders.length, 0);
});

test("lifecycle: unrelated open orders are NOT cancelled without exclusive ownership", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_y", 0.002, "runy");
  run.exclusiveWindow = false; // e.g. external activity observed
  c.orders = [ord("unrelated-1"), ord("unrelated-2")];
  const res = await cleanupRun(c, run, SYM);
  assert.deepEqual(res.unrelatedOrdersLeft.sort(), ["unrelated-1", "unrelated-2"]);
  assert.equal(c.orders.length, 2, "unrelated orders must remain");
  assert.equal(c.cancelCalls.length, 0);
});

test("lifecycle: untracked symbol orders are reported, never swept even after flat preflight", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_z", 0.002, "runz");
  run.exclusiveWindow = true;
  c.orders = [ord("leftover-1"), ord("leftover-2")];
  const res = await cleanupRun(c, run, SYM);
  assert.deepEqual(res.cancelledOrders, []);
  assert.deepEqual(res.unrelatedOrdersLeft.sort(), ["leftover-1", "leftover-2"]);
  assert.equal(c.orders.length, 2, "untracked orders must remain untouched");
  assert.equal(c.cancelCalls.length, 0);
});

test("lifecycle: cleanup never closes a position when this run executed nothing", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.005)];
  const run = newRun("cb_tn_2", 0.002, "run2");
  run.positionSide = "LONG";
  await assert.rejects(() => cleanupRun(c, run, SYM), (e) => e instanceof CleanupError && /AMBIGUOUS/.test(e.message));
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0, "ambiguous position must NOT be closed");
  assert.equal(c.positions.length, 1, "unrelated position preserved");
});

test("lifecycle: entry timeout with lost response is recovered via clientOrderId lookup", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)]; // exchange filled it; response was lost
  const run = newRun("cb_tn_3", 0.002, "run3");
  run.positionSide = "LONG";
  run.entryAttempted = true;
  c.orderLookup["cb_tn_3"] = { order_id: "9001", executed_qty: 0.002, side: "Buy", positionSide: "LONG", status: "Filled" };
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0.002);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: entry rejected leaves account untouched", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_4", 0.002, "run4");
  run.positionSide = "LONG";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0);
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: partial entry fill cleans up the partial position", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.001)];
  const run = newRun("cb_tn_5", 0.002, "run5");
  run.executedQty = 0.001;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9002";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0.001);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: position retrieval failure is CLEANUP_FAILED (UNKNOWN is not flat)", async () => {
  const c = new MockClient();
  c.failPositions = true;
  const run = newRun("cb_tn_6", 0.002, "run6");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_FAILED.*position retrieval failed/);
});

test("lifecycle: open-order retrieval failure is CLEANUP_FAILED (never zero orders)", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)];
  c.failOpenOrders = true;
  const run = newRun("cb_tn_ordersfail", 0.002, "runordersfail");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_FAILED.*final verification query failed/);
});

test("lifecycle: protective orders of this run are cancelled; verification fails if they persist", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_7", 0.002, "run7");
  run.exclusiveWindow = true;
  c.orders = [ord("algo:7001")];
  run.protectiveOrderIds = ["algo:7001"];
  const res = await cleanupRun(c, run, SYM);
  assert.ok(res.cancelledOrders.includes("algo:7001"));
  assert.equal(c.orders.length, 0);

  // Now simulate a cancel that silently fails to remove -> verification must fail
  const c2 = new MockClient();
  c2.orders = [ord("algo:7001")];
  const run2 = newRun("cb_tn_8", 0.002, "run8");
  run2.exclusiveWindow = true;
  run2.protectiveOrderIds = ["algo:7001"];
  c2.cancelOrder = async () => ({ order_id: "x", status: "Cancelled" }); // lies: order stays
  await assert.rejects(() => cleanupRun(c2, run2, SYM), /CLEANUP_FAILED.*tracked orders still open/);
});

test("lifecycle: uncertain entry lookup failure halts cleanup with manual recovery", async () => {
  const c = new MockClient();
  c.failOrderLookup = true;
  c.positions = [pos("LONG", 0.002)];
  const run = newRun("cb_tn_lookup", 0.002, "runlookup");
  run.positionSide = "LONG";
  run.entryAttempted = true;
  await assert.rejects(
    () => cleanupRun(c, run, SYM),
    (e: any) => e instanceof CleanupError && /CLEANUP_AMBIGUOUS/.test(e.message) && /symbol=BTCUSDT/.test(e.message)
  );
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
  assert.equal(c.positions.length, 1);
});

test("lifecycle: cleanup verification fails when our attributable exposure remains open", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_verify", 0.002, "runverify");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.entryAttempted = true;
  c.positions = [pos("LONG", 0.002)];
  // Simulate a close order that reports filled but does not shrink the position.
  c.placeOrder = async (order: any) => {
    c.placeCalls.push(order);
    return { order_id: "lie-close", executed_qty: order.qty, status: "Filled" };
  };
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_FAILED.*cleanup verification failed/);
  assert.equal(c.positions.length, 1, "residual position remains visible");
});

test("lifecycle: final position query failure is CLEANUP_FAILED, never flat", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)];
  c.failFinalPositions = true;
  const run = newRun("cb_tn_vp", 0.002, "runvp");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_FAILED.*final verification query failed/);
  assert.equal(c.positions.length, 0, "mock close happened but verification failed");
});

test("lifecycle: final order query failure is CLEANUP_FAILED, never zero orders", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)];
  c.failFinalOrders = true;
  c.openOrderCalls = 1; // cleanupRun itself has no earlier getOpenOrders call
  const run = newRun("cb_tn_vo", 0.002, "runvo");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  await assert.rejects(() => cleanupRun(c, run, SYM), /CLEANUP_FAILED.*final verification query failed/);
});

test("lifecycle: failed close order is visible and leaves exposure/orders untouched", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)];
  c.orders = [ord("algo:7001")];
  c.failPlace = true;
  const run = newRun("cb_tn_closefail", 0.002, "runclosefail");
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.protectiveOrderIds = ["algo:7001"];
  await assert.rejects(
    () => cleanupRun(c, run, SYM),
    (e: any) => e instanceof CleanupError && /CLEANUP_FAILED: close order submission failed/.test(e.message) && /protectiveOrderIds=\[algo:7001\]/.test(e.message)
  );
  assert.equal(c.positions.length, 1);
  assert.equal(c.orders.length, 1);
  assert.equal(c.cancelCalls.length, 0);
});

test("lifecycle: failed protective cancellation remains visible and fails verification", async () => {
  const c = new MockClient();
  c.orders = [ord("algo:7001")];
  c.cancelOrder = async (symbol: string, id: string) => {
    c.cancelCalls.push(id);
    throw new Error("cancel endpoint timeout");
  };
  const run = newRun("cb_tn_cancel", 0.002, "runcancel");
  run.protectiveOrderIds = ["algo:7001"];
  await assert.rejects(
    () => cleanupRun(c, run, SYM),
    (e: any) =>
      e instanceof CleanupError &&
      /CLEANUP_FAILED/.test(e.message) &&
      /tracked orders still open: algo:7001/.test(e.message) &&
      /failedCancels=\[algo:7001\]/.test(e.message)
  );
});

test("lifecycle: corrupt lock fails closed and is not auto-removed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lnlock-corrupt-"));
  const lockPath = path.join(dir, "testnet-lifecycle.lock");
  fs.writeFileSync(lockPath, "not-json");
  assert.throws(() => acquireLifecycleLock(dir, "run-E", process.pid), LockError);
  assert.ok(fs.existsSync(lockPath), "corrupt lock must stay for manual recovery");
});

test("lifecycle: unrelated symbols' positions and orders are never touched", async () => {
  const c = new MockClient();
  c.positions.push({ symbol: "ETHUSDT", positionSide: "LONG", side: "long", size: 1, entry_price: 3000, mark_price: 3000 });
  c.orders.push({ order_id: "eth1", symbol: "ETHUSDT", side: "Sell", order_type: "StopMarket", status: "New" });
  const run = newRun("cb_tn_9", 0.002, "run9");
  run.positionSide = "LONG";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closedQty, 0);
  assert.equal(c.placeCalls.filter((o) => o.reduceOnly).length, 0);
  assert.equal(c.positions.length, 1, "ETH position untouched");
  assert.equal(c.orders.length, 1, "ETH order untouched");
});

test("lifecycle: lock prevents concurrent runs, recovers stale, releases cleanly", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lnlock-"));
  // First acquisition owned by OUR live pid
  const release1 = acquireLifecycleLock(dir, "run-A", process.pid);
  // Second acquisition must fail — owner pid is alive
  assert.throws(() => acquireLifecycleLock(dir, "run-B", process.pid), LockError);
  release1();
  // After release, acquisition succeeds again
  const release2 = acquireLifecycleLock(dir, "run-C", process.pid);
  release2();
  // Stale lock: dead pid is recovered automatically
  const lockPath = path.join(dir, "testnet-lifecycle.lock");
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, runId: "dead", acquiredAt: 0 }));
  const release3 = acquireLifecycleLock(dir, "run-D", process.pid);
  release3();
  assert.ok(!fs.existsSync(lockPath));
});

test("lifecycle: trackProtective records sl/tp ids for cleanup", () => {
  const run = newRun("cb_tn_10", 0.002, "run10");
  trackProtective(run, { slOrder: { order_id: "algo:1" }, tpOrder: { order_id: "algo:2" } });
  assert.deepEqual(run.protectiveOrderIds, ["algo:1", "algo:2"]);
});
