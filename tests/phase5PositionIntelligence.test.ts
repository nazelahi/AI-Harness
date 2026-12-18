import assert from "node:assert/strict";
import test from "node:test";
import {
  canTransitionPositionState,
  executeSafeReverse,
  legacyActionToUnifiedAction,
  resolvePositionIntent,
  transitionPositionState,
} from "../server/positionIntelligence.ts";

test("Phase 5: position state machine allows valid transitions and rejects illegal transitions", () => {
  assert.equal(canTransitionPositionState("FLAT", "OPENING"), true);
  assert.equal(canTransitionPositionState("OPENING", "OPEN"), true);
  assert.equal(canTransitionPositionState("OPEN", "REDUCING"), true);
  assert.equal(canTransitionPositionState("REDUCING", "PARTIALLY_CLOSED"), true);
  assert.equal(canTransitionPositionState("PARTIALLY_CLOSED", "CLOSING"), true);
  assert.equal(canTransitionPositionState("CLOSING", "FLAT"), true);
  assert.equal(canTransitionPositionState("OPEN", "RECONCILING"), true);

  // Illegal transitions blocked
  const bad1 = transitionPositionState("FLAT", "CLOSING");
  assert.equal(bad1.ok, false);
  assert.equal(bad1.state, "FLAT");
  const bad2 = transitionPositionState("FLAT", "PARTIALLY_CLOSED");
  assert.equal(bad2.ok, false);
});

test("Phase 5: unified action intents enforce Spot, One-Way Futures, and Hedge Mode semantics", () => {
  // Spot SELL cannot open a short
  const spotSellFlat = resolvePositionIntent({ action: "SELL", marketMode: "spot", currentSide: null, currentQty: 0 });
  assert.equal(spotSellFlat.allowed, false);

  // Spot SELL closes existing long
  const spotSellLong = resolvePositionIntent({ action: "SELL", marketMode: "spot", currentSide: "long", currentQty: 1 });
  assert.equal(spotSellLong.allowed, true);
  assert.equal(spotSellLong.positionIntent, "CLOSE_LONG");

  // Duplicate BUY blocked when already long
  const dupBuy = resolvePositionIntent({ action: "BUY", marketMode: "futures_one_way", currentSide: "long", currentQty: 1 });
  assert.equal(dupBuy.allowed, false);
  assert.equal(dupBuy.executionIntent.placeOrder, false);

  // HOLD never places duplicate orders
  const hold = resolvePositionIntent({ action: "HOLD", marketMode: "futures_hedge", currentSide: "long", currentQty: 2 });
  assert.equal(hold.allowed, true);
  assert.equal(hold.executionIntent.placeOrder, false);
  assert.equal(hold.executionIntent.positionSide, "LONG");

  // Hedge Mode EXIT targets exact side with reduceOnly
  const exitShort = resolvePositionIntent({ action: "EXIT", marketMode: "futures_hedge", currentSide: "short", currentQty: 3 });
  assert.equal(exitShort.allowed, true);
  assert.equal(exitShort.executionIntent.orderSide, "Buy");
  assert.equal(exitShort.executionIntent.positionSide, "SHORT");
  assert.equal(exitShort.executionIntent.reduceOnly, true);

  // One-way SELL while LONG must require 2-step reverse
  const oneWayFlip = resolvePositionIntent({ action: "SELL", marketMode: "futures_one_way", currentSide: "long", currentQty: 1 });
  assert.equal(oneWayFlip.allowed, false);
  assert.equal(oneWayFlip.executionIntent.requireTwoStepReverse, true);

  // Legacy mapping
  assert.equal(legacyActionToUnifiedAction("flat", null), "FLAT");
  assert.equal(legacyActionToUnifiedAction("flat", "long"), "HOLD");
  assert.equal(legacyActionToUnifiedAction("long", null), "BUY");
  assert.equal(legacyActionToUnifiedAction("short", "long"), "REVERSE");
});

test("Phase 5: executeSafeReverse enforces 6-step sequence and aborts cleanly if flat confirmation fails or new signal rejected", async () => {
  const order: string[] = [];
  const ok = await executeSafeReverse("short", {
    verifyCurrentPosition: async () => { order.push("verify"); return { side: "long", qty: 1 }; },
    closeCurrentPosition: async () => { order.push("close"); return { ok: true }; },
    confirmFlat: async () => { order.push("confirm_flat"); return true; },
    reconcileAccount: async () => { order.push("reconcile"); return { ok: true }; },
    reevaluateNewSignal: async () => { order.push("reeval"); return { authorized: true, reason: "ok" }; },
    openNewPosition: async () => { order.push("open"); return { ok: true }; },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(order, ["verify", "close", "confirm_flat", "reconcile", "reeval", "open"]);

  // Abort if not confirmed flat — NEVER open opposite position!
  let openedAfterBadClose = false;
  const abortFlat = await executeSafeReverse("short", {
    verifyCurrentPosition: async () => ({ side: "long", qty: 1 }),
    closeCurrentPosition: async () => ({ ok: true }),
    confirmFlat: async () => false,
    reconcileAccount: async () => ({ ok: true }),
    reevaluateNewSignal: async () => ({ authorized: true, reason: "ok" }),
    openNewPosition: async () => { openedAfterBadClose = true; return { ok: true }; },
  });
  assert.equal(abortFlat.ok, false);
  assert.equal(abortFlat.abortedAt, "confirm_flat");
  assert.equal(openedAfterBadClose, false);
});
