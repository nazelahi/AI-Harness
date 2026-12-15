/**
 * Mocked tests for scripts/testnet-lifecycle-core.ts — proves the testnet
 * lifecycle script never touches positions/orders it did not create.
 * NO real network calls; NO live or testnet orders.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  assertTestnetConfig,
  preflightFlat,
  newRun,
  trackProtective,
  cleanupRun,
  PreflightError,
  CleanupError,
  type PrivateClientLike,
} from "../scripts/testnet-lifecycle-core.ts";

const SYM = "BTCUSDT";

class MockClient implements PrivateClientLike {
  positions: any[] = [];
  orders: any[] = [];
  orderLookup: Record<string, any> = {};
  closeCalls: any[] = [];
  cancelCalls: string[] = [];
  failClose = false;
  failOrdersFetch = false;
  placeBehavior: "fill" | "reject" | "timeout-fill" = "fill";

  async getPositions() {
    if (this.failOrdersFetch) throw new Error("positions fetch failed");
    return this.positions;
  }
  async getOpenOrders(symbol?: string) {
    if (this.failOrdersFetch) throw new Error("orders fetch failed");
    return this.orders.filter((o) => !symbol || o.symbol === symbol);
  }
  async placeOrder(order: any) {
    if (this.placeBehavior === "reject") throw new Error("Binance -2010 insufficient margin");
    if (this.placeBehavior === "timeout-fill") {
      // Exchange filled it, but the response was lost — simulate by recording
      // the order AND the position, then throwing.
      this.positions.push({ symbol: SYM, positionSide: order.positionSide === "LONG" ? "LONG" : "SHORT", side: "long", size: order.qty, entry_price: 60000, mark_price: 60000 });
      throw new Error("request timeout");
    }
    this.positions.push({ symbol: SYM, positionSide: order.positionSide === "LONG" ? "LONG" : "SHORT", side: "long", size: order.qty, entry_price: 60000, mark_price: 60000 });
    return { order_id: "9001", executed_qty: order.qty, avg_price: 60000, status: "Filled" };
  }
  async closePositionMarket(symbol: string, _f?: any, _p?: string, opts?: any) {
    this.closeCalls.push({ symbol, opts });
    if (this.failClose) return { closed: false, remainingSize: 0.002 };
    const idx = this.positions.findIndex((p) => p.symbol === symbol && (!opts?.positionSide || p.positionSide === opts.positionSide));
    if (idx >= 0) this.positions.splice(idx, 1);
    return { closed: true, remainingSize: 0 };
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
    return this.orderLookup[q.clientOrderId || ""] || null;
  }
}

const pos = (side: "LONG" | "SHORT" = "LONG", size = 0.002) => ({
  symbol: SYM, positionSide: side, side: side === "LONG" ? "long" : "short", size, entry_price: 60000, mark_price: 60000,
});
const ord = (id: string) => ({ order_id: id, symbol: SYM, side: "Sell", order_type: "StopMarket", positionSide: "LONG", status: "New" });

test("lifecycle: config gate requires testnet venue + explicit confirmation", () => {
  assert.throws(() => assertTestnetConfig({ CTB_VENUE: "binance", CONFIRM_TESTNET_LIFECYCLE: "YES", BINANCE_BINANCE_TESTNET_API_KEY: "k", BINANCE_BINANCE_TESTNET_API_SECRET: "s" }), PreflightError);
  assert.throws(() => assertTestnetConfig({ CTB_VENUE: "binance-testnet", BINANCE_BINANCE_TESTNET_API_KEY: "k", BINANCE_BINANCE_TESTNET_API_SECRET: "s" }), /CONFIRM_TESTNET_LIFECYCLE/);
  assert.throws(() => assertTestnetConfig({ CTB_VENUE: "binance-testnet", CONFIRM_TESTNET_LIFECYCLE: "YES" }), /credentials/);
  const ok = assertTestnetConfig({ CTB_VENUE: "binance-testnet", CONFIRM_TESTNET_LIFECYCLE: "YES", BINANCE_BINANCE_TESTNET_API_KEY: "k", BINANCE_BINANCE_TESTNET_API_SECRET: "s" });
  assert.equal(ok.apiKey, "k");
});

test("lifecycle: preflight passes on flat account, refuses on any pre-existing exposure", async () => {
  const flat = new MockClient();
  await preflightFlat(flat, SYM);

  const longPos = new MockClient();
  longPos.positions = [pos("LONG")];
  await assert.rejects(() => preflightFlat(longPos, SYM), /pre-existing/);

  const shortPos = new MockClient();
  shortPos.positions = [pos("SHORT")];
  await assert.rejects(() => preflightFlat(shortPos, SYM), /pre-existing/);

  const regOrder = new MockClient();
  regOrder.orders = [ord("1001")];
  await assert.rejects(() => preflightFlat(regOrder, SYM), /pre-existing/);

  const algoOrder = new MockClient();
  algoOrder.orders = [{ ...ord("algo:7001"), order_type: "TakeProfitMarket" }];
  await assert.rejects(() => preflightFlat(algoOrder, SYM), /pre-existing/);
});

test("lifecycle: cleanup closes only run-created exposure and cancels its orders", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_1", 0.002);
  // Simulate: entry filled, protective orders placed, half reduced
  c.positions = [pos("LONG", 0.001)];
  c.orders = [ord("algo:7001"), ord("algo:7002")];
  run.executedQty = 0.002;
  run.reduceExecutedQty = 0.001;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9001";
  run.protectiveOrderIds = ["algo:7001", "algo:7002"];

  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closed, true);
  assert.equal(res.remaining, 0);
  assert.deepEqual(c.closeCalls[0].opts.positionSide, "LONG");
  assert.equal(c.positions.length, 0);
  assert.equal(c.orders.length, 0);
  assert.ok(res.cancelledOrders.includes("algo:7001"));
});

test("lifecycle: cleanup never closes a position when this run executed nothing", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.005)]; // pre-existing (preflight would have blocked, but belt-and-suspenders)
  const run = newRun("cb_tn_2", 0.002); // nothing executed
  run.positionSide = "LONG";
  await assert.rejects(() => cleanupRun(c, run, SYM), (e) => e instanceof CleanupError && /AMBIGUOUS/.test(e.message));
  assert.equal(c.closeCalls.length, 0, "ambiguous position must NOT be closed");
  assert.equal(c.positions.length, 1, "unrelated position preserved");
});

test("lifecycle: entry timeout with lost response is recovered via clientOrderId lookup", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)]; // exchange filled it; response was lost
  const run = newRun("cb_tn_3", 0.002);
  run.positionSide = "LONG";
  // Entry threw after filling; executedQty still 0; position exists.
  c.orderLookup["cb_tn_3"] = { order_id: "9001", executed_qty: 0.002, side: "Buy", positionSide: "LONG", status: "Filled" };
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closed, true);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: entry rejected leaves account untouched", async () => {
  const c = new MockClient();
  c.placeBehavior = "reject";
  const run = newRun("cb_tn_4", 0.002);
  run.positionSide = "LONG";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closed, false);
  assert.equal(c.closeCalls.length, 0);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: partial entry fill cleans up the partial position", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.001)]; // only half filled
  const run = newRun("cb_tn_5", 0.002);
  run.executedQty = 0.001;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9002";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closed, true);
  assert.equal(c.positions.length, 0);
});

test("lifecycle: cleanup failure is reported, not hidden", async () => {
  const c = new MockClient();
  c.positions = [pos("LONG", 0.002)];
  c.failClose = true;
  const run = newRun("cb_tn_6", 0.002);
  run.executedQty = 0.002;
  run.side = "long";
  run.positionSide = "LONG";
  run.entryOrderId = "9003";
  await assert.rejects(() => cleanupRun(c, run, SYM), CleanupError);
});

test("lifecycle: residual orders after cleanup trigger verification failure", async () => {
  const c = new MockClient();
  const run = newRun("cb_tn_7", 0.002); // flat run, but an order appears
  c.orders = [ord("9999")];
  // cancelOrder removes it, so simulate an uncancellable order by making orders persist
  const origCancel = c.cancelOrder.bind(c);
  c.cancelOrder = async () => ({ order_id: "x", status: "Cancelled" }); // lie: don't remove
  void origCancel;
  await assert.rejects(() => cleanupRun(c, run, SYM), /Cleanup verification FAILED/);
});

test("lifecycle: unrelated symbols' positions and orders are never touched", async () => {
  const c = new MockClient();
  // ETH position + order exist; BTC run is flat
  c.positions.push({ symbol: "ETHUSDT", positionSide: "LONG", side: "long", size: 1, entry_price: 3000, mark_price: 3000 });
  c.orders.push({ order_id: "eth1", symbol: "ETHUSDT", side: "Sell", order_type: "StopMarket", status: "New" });
  const run = newRun("cb_tn_8", 0.002);
  run.positionSide = "LONG";
  const res = await cleanupRun(c, run, SYM);
  assert.equal(res.closed, false);
  assert.equal(c.closeCalls.length, 0);
  assert.equal(c.positions.length, 1, "ETH position untouched");
  assert.equal(c.orders.length, 1, "ETH order untouched");
});

test("lifecycle: trackProtective records sl/tp ids for cleanup", () => {
  const run = newRun("cb_tn_9", 0.002);
  trackProtective(run, { slOrder: { order_id: "algo:1" }, tpOrder: { order_id: "algo:2" } });
  assert.deepEqual(run.protectiveOrderIds, ["algo:1", "algo:2"]);
  trackProtective(run, null);
  assert.equal(run.protectiveOrderIds.length, 2);
});
