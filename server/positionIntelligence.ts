export type UnifiedAction = "BUY" | "SELL" | "HOLD" | "REDUCE" | "EXIT" | "REVERSE" | "FLAT";

export type MarketExecutionMode = "spot" | "futures_one_way" | "futures_hedge";

export type PositionLifecycleState =
  | "FLAT"
  | "OPENING"
  | "OPEN"
  | "PARTIALLY_CLOSED"
  | "REDUCING"
  | "CLOSING"
  | "RECONCILING"
  | "ERROR";

export interface PositionIntent {
  unifiedAction: UnifiedAction;
  marketMode: MarketExecutionMode;
  positionIntent: "OPEN_LONG" | "OPEN_SHORT" | "MAINTAIN" | "REDUCE_LONG" | "REDUCE_SHORT" | "CLOSE_LONG" | "CLOSE_SHORT" | "REVERSE_TO_LONG" | "REVERSE_TO_SHORT" | "NO_POSITION";
  executionIntent: {
    placeOrder: boolean;
    orderSide: "Buy" | "Sell" | null;
    positionSide: "BOTH" | "LONG" | "SHORT" | null;
    reduceOnly: boolean;
    requireTwoStepReverse: boolean;
    preventDuplicateEntry: boolean;
  };
  allowed: boolean;
  reason: string;
}

const VALID_TRANSITIONS: Record<PositionLifecycleState, ReadonlySet<PositionLifecycleState>> = {
  FLAT: new Set(["OPENING", "RECONCILING", "ERROR"]),
  OPENING: new Set(["OPEN", "FLAT", "PARTIALLY_CLOSED", "RECONCILING", "ERROR"]),
  OPEN: new Set(["REDUCING", "PARTIALLY_CLOSED", "CLOSING", "RECONCILING", "ERROR"]),
  PARTIALLY_CLOSED: new Set(["REDUCING", "CLOSING", "FLAT", "OPEN", "RECONCILING", "ERROR"]),
  REDUCING: new Set(["PARTIALLY_CLOSED", "OPEN", "CLOSING", "FLAT", "RECONCILING", "ERROR"]),
  CLOSING: new Set(["FLAT", "PARTIALLY_CLOSED", "RECONCILING", "ERROR"]),
  RECONCILING: new Set(["FLAT", "OPENING", "OPEN", "PARTIALLY_CLOSED", "REDUCING", "CLOSING", "ERROR"]),
  ERROR: new Set(["RECONCILING", "CLOSING", "FLAT"]),
};

export function canTransitionPositionState(from: PositionLifecycleState, to: PositionLifecycleState): boolean {
  if (from === to) return true;
  return VALID_TRANSITIONS[from]?.has(to) ?? false;
}

export function transitionPositionState(
  from: PositionLifecycleState,
  to: PositionLifecycleState,
  reason = ""
): { ok: boolean; state: PositionLifecycleState; from: PositionLifecycleState; to: PositionLifecycleState; reason: string } {
  if (!canTransitionPositionState(from, to)) {
    return {
      ok: false,
      state: from,
      from,
      to,
      reason: `illegal position state transition ${from} -> ${to}${reason ? ` (${reason})` : ""}`,
    };
  }
  return { ok: true, state: to, from, to, reason };
}

export function legacyActionToUnifiedAction(
  legacy: "long" | "short" | "flat",
  currentSide: "long" | "short" | null
): UnifiedAction {
  if (legacy === "flat") return currentSide ? "HOLD" : "FLAT";
  if (currentSide == null) return legacy === "long" ? "BUY" : "SELL";
  if (currentSide === legacy) return "HOLD";
  return "REVERSE";
}

export function resolvePositionIntent(input: {
  action: UnifiedAction;
  marketMode: MarketExecutionMode;
  currentSide: "long" | "short" | null;
  currentQty: number;
  targetSide?: "long" | "short";
}): PositionIntent {
  const { action, marketMode, currentSide, currentQty } = input;
  const hasPos = currentSide != null && Number.isFinite(currentQty) && currentQty > 0;
  const isHedge = marketMode === "futures_hedge";
  const isSpot = marketMode === "spot";

  if (action === "FLAT") {
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: "NO_POSITION",
      executionIntent: {
        placeOrder: false,
        orderSide: null,
        positionSide: null,
        reduceOnly: false,
        requireTwoStepReverse: false,
        preventDuplicateEntry: true,
      },
      allowed: true,
      reason: hasPos ? "signal FLAT while position open (no new entry; keep existing protection)" : "no position, no action",
    };
  }

  if (action === "HOLD") {
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: "MAINTAIN",
      executionIntent: {
        placeOrder: false,
        orderSide: null,
        positionSide: hasPos ? (isHedge ? (currentSide === "long" ? "LONG" : "SHORT") : "BOTH") : null,
        reduceOnly: false,
        requireTwoStepReverse: false,
        preventDuplicateEntry: true,
      },
      allowed: hasPos,
      reason: hasPos ? "hold existing position without duplicate orders" : "cannot HOLD when flat",
    };
  }

  if (action === "BUY") {
    if (hasPos && currentSide === "long") {
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "MAINTAIN",
        executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: false, preventDuplicateEntry: true },
        allowed: false,
        reason: "already LONG — blocked duplicate BUY entry",
      };
    }
    if (hasPos && currentSide === "short" && !isHedge) {
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "REVERSE_TO_LONG",
        executionIntent: { placeOrder: false, orderSide: null, positionSide: "BOTH", reduceOnly: false, requireTwoStepReverse: true, preventDuplicateEntry: true },
        allowed: false,
        reason: "One-Way mode has open SHORT; must use explicit safe REVERSE sequence",
      };
    }
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: "OPEN_LONG",
      executionIntent: {
        placeOrder: true,
        orderSide: "Buy",
        positionSide: isSpot ? null : isHedge ? "LONG" : "BOTH",
        reduceOnly: false,
        requireTwoStepReverse: false,
        preventDuplicateEntry: true,
      },
      allowed: true,
      reason: `open LONG in ${marketMode}`,
    };
  }

  if (action === "SELL") {
    if (isSpot) {
      if (!hasPos || currentSide !== "long") {
        return {
          unifiedAction: action,
          marketMode,
          positionIntent: "NO_POSITION",
          executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: false, preventDuplicateEntry: true },
          allowed: false,
          reason: "Spot SELL cannot open a short position",
        };
      }
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "CLOSE_LONG",
        executionIntent: { placeOrder: true, orderSide: "Sell", positionSide: null, reduceOnly: false, requireTwoStepReverse: false, preventDuplicateEntry: true },
        allowed: true,
        reason: "Spot SELL closes existing LONG inventory",
      };
    }
    if (hasPos && currentSide === "short") {
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "MAINTAIN",
        executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: false, preventDuplicateEntry: true },
        allowed: false,
        reason: "already SHORT — blocked duplicate SELL entry",
      };
    }
    if (hasPos && currentSide === "long" && !isHedge) {
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "REVERSE_TO_SHORT",
        executionIntent: { placeOrder: false, orderSide: null, positionSide: "BOTH", reduceOnly: false, requireTwoStepReverse: true, preventDuplicateEntry: true },
        allowed: false,
        reason: "One-Way mode has open LONG; must use explicit safe REVERSE sequence",
      };
    }
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: "OPEN_SHORT",
      executionIntent: {
        placeOrder: true,
        orderSide: "Sell",
        positionSide: isHedge ? "SHORT" : "BOTH",
        reduceOnly: false,
        requireTwoStepReverse: false,
        preventDuplicateEntry: true,
      },
      allowed: true,
      reason: `open SHORT in ${marketMode}`,
    };
  }

  if (action === "REDUCE" || action === "EXIT") {
    if (!hasPos) {
      return {
        unifiedAction: action,
        marketMode,
        positionIntent: "NO_POSITION",
        executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: false, preventDuplicateEntry: true },
        allowed: false,
        reason: `cannot ${action} when flat`,
      };
    }
    const orderSide: "Buy" | "Sell" = currentSide === "long" ? "Sell" : "Buy";
    return {
      unifiedAction: action,
      marketMode,
      positionIntent:
        action === "REDUCE"
          ? currentSide === "long"
            ? "REDUCE_LONG"
            : "REDUCE_SHORT"
          : currentSide === "long"
            ? "CLOSE_LONG"
            : "CLOSE_SHORT",
      executionIntent: {
        placeOrder: true,
        orderSide,
        positionSide: isSpot ? null : isHedge ? (currentSide === "long" ? "LONG" : "SHORT") : "BOTH",
        reduceOnly: !isSpot,
        requireTwoStepReverse: false,
        preventDuplicateEntry: true,
      },
      allowed: true,
      reason: `${action} existing ${currentSide.toUpperCase()} in ${marketMode}`,
    };
  }

  // REVERSE
  const nextSide = input.targetSide ?? (currentSide === "long" ? "short" : "long");
  if (!hasPos) {
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: nextSide === "long" ? "OPEN_LONG" : "OPEN_SHORT",
      executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: true, preventDuplicateEntry: true },
      allowed: false,
      reason: "cannot REVERSE when flat; use BUY or SELL",
    };
  }
  if (isSpot && nextSide === "short") {
    return {
      unifiedAction: action,
      marketMode,
      positionIntent: "CLOSE_LONG",
      executionIntent: { placeOrder: false, orderSide: null, positionSide: null, reduceOnly: false, requireTwoStepReverse: true, preventDuplicateEntry: true },
      allowed: false,
      reason: "Spot cannot REVERSE into SHORT; only EXIT is permitted",
    };
  }
  return {
    unifiedAction: action,
    marketMode,
    positionIntent: nextSide === "long" ? "REVERSE_TO_LONG" : "REVERSE_TO_SHORT",
    executionIntent: {
      placeOrder: false, // NEVER execute reverse in a single blind order!
      orderSide: null,
      positionSide: isHedge ? (currentSide === "long" ? "LONG" : "SHORT") : "BOTH",
      reduceOnly: true,
      requireTwoStepReverse: true,
      preventDuplicateEntry: true,
    },
    allowed: true,
    reason: "safe multi-step REVERSE authorized: verify -> close -> confirm flat -> reconcile -> re-evaluate -> authorize new entry",
  };
}

export interface ReverseSequenceDeps {
  verifyCurrentPosition(): Promise<{ side: "long" | "short" | null; qty: number }>;
  closeCurrentPosition(side: "long" | "short", qty: number): Promise<{ ok: boolean; error?: string }>;
  confirmFlat(): Promise<boolean>;
  reconcileAccount(): Promise<{ ok: boolean; error?: string }>;
  reevaluateNewSignal(): Promise<{ authorized: boolean; reason: string }>;
  openNewPosition(side: "long" | "short"): Promise<{ ok: boolean; error?: string }>;
}

/**
 * Execute safe 6-step reversal: never submits a blind opposite order.
 */
export async function executeSafeReverse(
  targetSide: "long" | "short",
  deps: ReverseSequenceDeps
): Promise<{
  ok: boolean;
  stepsCompleted: string[];
  abortedAt: string | null;
  reason: string;
}> {
  const steps: string[] = [];

  // 1. Verify existing position
  const cur = await deps.verifyCurrentPosition();
  steps.push("verify_position");
  if (!cur.side || !Number.isFinite(cur.qty) || cur.qty <= 0) {
    return { ok: false, stepsCompleted: steps, abortedAt: "verify_position", reason: "no open position to reverse" };
  }
  if (cur.side === targetSide) {
    return { ok: false, stepsCompleted: steps, abortedAt: "verify_position", reason: `already ${targetSide.toUpperCase()}` };
  }

  // 2. Close existing position
  const closeRes = await deps.closeCurrentPosition(cur.side, cur.qty);
  steps.push("close_existing");
  if (!closeRes.ok) {
    return { ok: false, stepsCompleted: steps, abortedAt: "close_existing", reason: closeRes.error || "failed to close existing position" };
  }

  // 3. Confirm FLAT on exchange
  const isFlat = await deps.confirmFlat();
  steps.push("confirm_flat");
  if (!isFlat) {
    return { ok: false, stepsCompleted: steps, abortedAt: "confirm_flat", reason: "position not verified flat after close; aborting reversal" };
  }

  // 4. Reconcile account & orders
  const rec = await deps.reconcileAccount();
  steps.push("reconcile");
  if (!rec.ok) {
    return { ok: false, stepsCompleted: steps, abortedAt: "reconcile", reason: rec.error || "reconciliation failed; aborting reversal" };
  }

  // 5. Re-evaluate signal & authorize separately
  const reeval = await deps.reevaluateNewSignal();
  steps.push("reevaluate_and_authorize");
  if (!reeval.authorized) {
    return { ok: false, stepsCompleted: steps, abortedAt: "reevaluate_and_authorize", reason: `reversal closed cleanly, new entry blocked: ${reeval.reason}` };
  }

  // 6. Open new position
  const openRes = await deps.openNewPosition(targetSide);
  steps.push("open_new_position");
  if (!openRes.ok) {
    return { ok: false, stepsCompleted: steps, abortedAt: "open_new_position", reason: openRes.error || "new entry failed after verified close" };
  }

  return { ok: true, stepsCompleted: steps, abortedAt: null, reason: `reversed safely to ${targetSide.toUpperCase()}` };
}
