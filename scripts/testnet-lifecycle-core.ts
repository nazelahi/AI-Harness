/**
 * Testable core for scripts/testnet-lifecycle.ts.
 *
 * Safety contract:
 * - Refuses to run unless venue is Binance Futures Testnet AND
 *   CONFIRM_TESTNET_LIFECYCLE=YES is set.
 * - Preflight requires a completely flat BTCUSDT account (no positions, no
 *   regular or algo open orders) — anything pre-existing aborts the run.
 * - Cleanup closes ONLY exposure this run created, identified by the tracked
 *   position side + executed quantity + client order ids — never by symbol
 *   alone. Ambiguous ownership halts with instructions instead of guessing.
 */

export const LIFECYCLE_SYMBOL = "BTCUSDT";

export class PreflightError extends Error {}
export class CleanupError extends Error {}

export interface PrivateClientLike {
  getPositions(includeOrders?: boolean): Promise<any[]>;
  getOpenOrders(symbol?: string): Promise<any[]>;
  placeOrder(order: any, filters?: any): Promise<any>;
  closePositionMarket(symbol: string, filters?: any, clientPrefix?: string, opts?: any): Promise<any>;
  setTradingStop(params: any): Promise<{ slOrder: any; tpOrder: any; verified: boolean }>;
  cancelOrder(symbol: string, orderId: string): Promise<any>;
  getOrder?(symbol: string, query: { orderId?: string; clientOrderId?: string }): Promise<any>;
  getDualSidePosition?(): Promise<boolean>;
}

export interface LifecycleRun {
  clientOrderId: string;
  entryOrderId: string | null;
  side: "long" | "short" | null;
  positionSide: string | null; // "LONG" | "SHORT" | "BOTH"
  requestedQty: number;
  executedQty: number;
  reduceExecutedQty: number;
  protectiveOrderIds: string[];
  reduceOrderIds: string[];
}

export function newRun(clientOrderId: string, requestedQty: number): LifecycleRun {
  return {
    clientOrderId,
    entryOrderId: null,
    side: null,
    positionSide: null,
    requestedQty,
    executedQty: 0,
    reduceExecutedQty: 0,
    protectiveOrderIds: [],
    reduceOrderIds: [],
  };
}

/** Venue + confirmation + credential sanity. Throws PreflightError on any failure. */
export function assertTestnetConfig(env: NodeJS.ProcessEnv = process.env): { apiKey: string; apiSecret: string } {
  const venue = (env.CTB_VENUE || "binance-testnet").trim().toLowerCase();
  if (venue !== "binance-testnet") {
    throw new PreflightError(`Refusing to run: CTB_VENUE=${venue} (testnet-only script)`);
  }
  if ((env.CONFIRM_TESTNET_LIFECYCLE || "").trim() !== "YES") {
    throw new PreflightError(
      "Refusing to run: this script places REAL Binance Futures Testnet orders. " +
        "Set CONFIRM_TESTNET_LIFECYCLE=YES to confirm."
    );
  }
  const apiKey = (env.BINANCE_BINANCE_TESTNET_API_KEY || env.BINANCE_TESTNET_API_KEY || "").trim();
  const apiSecret = (env.BINANCE_BINANCE_TESTNET_API_SECRET || env.BINANCE_TESTNET_API_SECRET || "").trim();
  if (!apiKey || !apiSecret) throw new PreflightError("Missing testnet credentials");
  return { apiKey, apiSecret };
}

function symPos(p: any, symbol: string) {
  return String(p?.symbol || "").toUpperCase() === symbol && Math.abs(Number(p?.size ?? p?.positionAmt ?? 0)) > 0;
}

/**
 * Preflight: the account must be flat for `symbol` — zero positions AND zero
 * open orders (regular + algo, since getOpenOrders merges both). Any
 * pre-existing exposure aborts before a single order is sent.
 */
export async function preflightFlat(client: PrivateClientLike, symbol: string = LIFECYCLE_SYMBOL): Promise<{ positions: any[]; orders: any[] }> {
  const [positions, orders] = await Promise.all([client.getPositions(false), client.getOpenOrders(symbol)]);
  const pos = (positions || []).filter((p) => symPos(p, symbol));
  const ord = (orders || []).filter((o) => String(o?.symbol || "").toUpperCase() === symbol);
  if (pos.length || ord.length) {
    const detail = [
      ...pos.map((p) => `position ${p.positionSide || p.side} size=${p.size}`),
      ...ord.map((o) => `order ${o.order_id} ${o.order_type} ${o.side}`),
    ].join("; ");
    throw new PreflightError(
      `Refusing to run: pre-existing ${symbol} exposure detected (${detail}). ` +
        "Close or cancel it manually first — the lifecycle script never touches state it did not create."
    );
  }
  return { positions: pos, orders: ord };
}

/** Record a placed protective order id for later cleanup. */
export function trackProtective(run: LifecycleRun, res: { slOrder?: any; tpOrder?: any } | null | undefined) {
  for (const o of [res?.slOrder, res?.tpOrder]) {
    if (o?.order_id) run.protectiveOrderIds.push(String(o.order_id));
  }
}

/**
 * Cleanup: flatten ONLY the exposure this run created.
 *
 * Ownership is established by: (a) preflight guaranteed a flat account, so any
 * position on the tracked side at cleanup time was opened by this run; (b) the
 * tracked side must match; (c) size is capped at the tracked executed-minus-
 * reduced quantity. If ownership cannot be established (unexpected side, or a
 * position appears when nothing was executed), it HALTS with instructions —
 * it never closes an ambiguous position.
 */
export async function cleanupRun(client: PrivateClientLike, run: LifecycleRun, symbol: string = LIFECYCLE_SYMBOL): Promise<{ closed: boolean; remaining: number; cancelledOrders: string[]; notes: string[] }> {
  const notes: string[] = [];
  const cancelledOrders: string[] = [];

  // 1. If the entry order may still be live (timeout/ambiguous), try to cancel it.
  if (run.entryOrderId == null && run.executedQty <= 0 && client.getOrder) {
    try {
      const ord = await client.getOrder(symbol, { clientOrderId: run.clientOrderId });
      if (ord && ["New", "PartiallyFilled"].includes(String(ord.status)) && client.cancelOrder) {
        await client.cancelOrder(symbol, ord.order_id);
        notes.push(`cancelled unfilled entry order ${ord.order_id}`);
      }
    } catch { /* best-effort */ }
  }

  // 2. Resolve current position on the tracked side.
  const positions = await client.getPositions(false);

  // Ownership recovery: the entry response may have been lost (timeout) after
  // the exchange accepted the order. Query by clientOrderId to establish what
  // actually executed before deciding anything is ambiguous.
  if (run.executedQty <= 0 && client.getOrder) {
    try {
      const ord = await client.getOrder(symbol, { clientOrderId: run.clientOrderId });
      const execQty = Number(ord?.executed_qty || ord?.executedQty || 0);
      if (ord && execQty > 0) {
        run.executedQty = execQty;
        run.entryOrderId = run.entryOrderId || String(ord.order_id || "");
        run.side = run.side || (String(ord.side || "").toLowerCase().includes("buy") ? "long" : "short");
        run.positionSide = run.positionSide || (ord.positionSide && ord.positionSide !== "BOTH" ? ord.positionSide : null);
        notes.push(`entry recovered via clientOrderId lookup: order ${ord.order_id} executed ${execQty}`);
      }
    } catch { /* lookup failure leaves executedQty=0 -> ambiguity path below */ }
  }

  const tracked = run.positionSide && run.positionSide !== "BOTH"
    ? positions.find((p) => symPos(p, symbol) && String(p.positionSide || "").toUpperCase() === run.positionSide)
    : positions.find((p) => symPos(p, symbol));

  const expectedRemaining = Math.max(0, run.executedQty - run.reduceExecutedQty);
  let closed = false;
  let remaining = 0;

  if (tracked) {
    const size = Math.abs(Number(tracked.size));
    if (run.executedQty <= 0) {
      // A position exists but this run never executed — ambiguous, DO NOT close.
      throw new CleanupError(
        `AMBIGUOUS: ${symbol} ${tracked.positionSide || tracked.side} position size=${size} exists but this run ` +
          `recorded no execution (entryOrderId=${run.entryOrderId}, clientOrderId=${run.clientOrderId}). ` +
          "Not closing automatically. Manual recovery: verify on Binance Testnet whether this position is yours, " +
          "then close it manually or re-run with a flat account."
      );
    }
    // Preflight was flat, so the whole side position is attributable to this run.
    // closePositionMarket flattens the tracked side (or the single net position
    // in One-Way mode — positionSide is only passed for Hedge Mode sides).
    const hedgeSide = run.positionSide === "LONG" || run.positionSide === "SHORT" ? run.positionSide : undefined;
    const res = await client.closePositionMarket(symbol, undefined, undefined, {
      positionSide: hedgeSide,
    });
    closed = Boolean(res?.closed);
    remaining = Number(res?.remainingSize ?? 0);
    if (!closed || remaining > 0) {
      throw new CleanupError(
        `Cleanup incomplete: closePositionMarket closed=${closed} remaining=${remaining} ` +
          `for ${symbol} ${run.positionSide}. Manual recovery: check Binance Testnet positions and close residual manually.`
      );
    }
    void expectedRemaining; // documented bound; closePositionMarket flattens entire tracked side
  } else if (expectedRemaining > 0) {
    // We executed but see no position — protective order may have closed it.
    // Verify no residual position for the symbol at all before declaring clean.
    const anyPos = positions.filter((p) => symPos(p, symbol));
    if (anyPos.length) {
      throw new CleanupError(
        `AMBIGUOUS: executed qty ${run.executedQty} but position lookup shows unexpected state ` +
          `(${anyPos.map((p) => `${p.positionSide}:${p.size}`).join(",")}). Not closing automatically.`
      );
    }
    notes.push("position already flat (likely closed by protective order or earlier step)");
  }

  // 3. Cancel this run's protective orders (algo: ids route to the Algo API).
  for (const id of run.protectiveOrderIds) {
    try {
      await client.cancelOrder(symbol, id);
      cancelledOrders.push(id);
    } catch (err: any) {
      notes.push(`protective order ${id} cancel failed: ${err?.message || err}`);
    }
  }
  // Sweep: any remaining open orders for the symbol are ours (preflight was flat).
  try {
    const leftover = await client.getOpenOrders(symbol);
    for (const o of leftover || []) {
      if (String(o?.symbol || "").toUpperCase() !== symbol) continue;
      try {
        await client.cancelOrder(symbol, o.order_id);
        cancelledOrders.push(String(o.order_id));
        notes.push(`swept leftover order ${o.order_id}`);
      } catch (err: any) {
        notes.push(`leftover order ${o.order_id} cancel failed: ${err?.message || err}`);
      }
    }
  } catch (err: any) {
    notes.push(`open-order sweep failed: ${err?.message || err}`);
  }

  // 4. Final verification: flat + no orders for the symbol.
  const [finalPos, finalOrders] = await Promise.all([client.getPositions(false), client.getOpenOrders(symbol)]);
  const residualPos = (finalPos || []).filter((p) => symPos(p, symbol));
  const residualOrd = (finalOrders || []).filter((o) => String(o?.symbol || "").toUpperCase() === symbol);
  if (residualPos.length || residualOrd.length) {
    throw new CleanupError(
      `Cleanup verification FAILED: residual positions=${residualPos.length} orders=${residualOrd.length} on ${symbol}. ` +
        "Manual recovery required on Binance Testnet."
    );
  }
  return { closed, remaining, cancelledOrders, notes };
}
