/**
 * Testable core for scripts/testnet-lifecycle.ts.
 *
 * Safety contract:
 * - Refuses to run unless venue is Binance Futures Testnet AND
 *   CONFIRM_TESTNET_LIFECYCLE=YES is set.
 * - Preflight requires a completely flat BTCUSDT account (no positions, no
 *   regular or algo open orders) — anything pre-existing aborts the run.
 * - Cleanup closes ONLY when observed position side and quantity match the
 *   tracked run exactly. Matching quantity does not mathematically prove
 *   ownership. Any unexpected exposure or quantity change halts with
 *   CLEANUP_AMBIGUOUS and manual recovery instructions. The local lock does
 *   not prevent external/manual trading; use a dedicated isolated Testnet
 *   account and stop if that isolation cannot be established.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LIFECYCLE_SYMBOL = "BTCUSDT";

export class PreflightError extends Error {}
export class CleanupError extends Error {}
export class CleanupAmbiguousError extends CleanupError {}
export class LockError extends Error {}
export class LifecycleAbort extends Error {}

function recoveryInfo(run: LifecycleRun, symbol: string): string {
  return (
    `Manual recovery required: symbol=${symbol} side=${run.side || "unknown"} ` +
    `positionSide=${run.positionSide || "unknown"} clientOrderId=${run.clientOrderId} ` +
    `entryOrderId=${run.entryOrderId || "none"} ` +
    `protectiveOrderIds=[${run.protectiveOrderIds.join(",") || "none"}] ` +
    `reduceOrderIds=[${run.reduceOrderIds.join(",") || "none"}]. ` +
    "Inspect Binance Futures Testnet and close or cancel manually."
  );
}

export interface PrivateClientLike {
  getPositions(includeOrders?: boolean): Promise<any[]>;
  getOpenOrders(symbol?: string): Promise<any[]>;
  placeOrder(order: any, filters?: any): Promise<any>;
  closePositionMarket?(symbol: string, filters?: any, clientPrefix?: string, opts?: any): Promise<any>;
  setTradingStop(params: any): Promise<{ slOrder: any; tpOrder: any; verified: boolean }>;
  cancelOrder(symbol: string, orderId: string): Promise<any>;
  getOrder?(symbol: string, query: { orderId?: string; clientOrderId?: string }): Promise<any>;
  getDualSidePosition?(): Promise<boolean>;
}

export interface LifecycleRun {
  runId: string;
  clientOrderId: string;
  entryOrderId: string | null;
  side: "long" | "short" | null;
  positionSide: string | null; // "LONG" | "SHORT" | "BOTH"
  requestedQty: number;
  executedQty: number;
  reduceExecutedQty: number;
  protectiveOrderIds: string[];
  reduceOrderIds: string[];
  /** True immediately before this run calls placeOrder for its entry. */
  entryAttempted: boolean;
  /** Kept for compatibility; untracked orders are never swept. */
  exclusiveWindow: boolean;
}

export function newRun(clientOrderId: string, requestedQty: number, runId = ""): LifecycleRun {
  return {
    runId: runId || `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    clientOrderId,
    entryOrderId: null,
    side: null,
    positionSide: null,
    requestedQty,
    executedQty: 0,
    reduceExecutedQty: 0,
    protectiveOrderIds: [],
    reduceOrderIds: [],
    entryAttempted: false,
    exclusiveWindow: false,
  };
}

/* ------------------------------------------------------------------ */
/* Exclusive lifecycle lock                                            */
/* ------------------------------------------------------------------ */

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Acquire an exclusive lifecycle lock. The lock file records the owning pid
 * and run id. A lock whose owner pid is dead is stale and may be recovered;
 * a live owner's lock is NEVER removed. Returns a release function that only
 * removes the file while it still belongs to this run.
 */
export function acquireLifecycleLock(lockDir: string, runId: string, pid: number = process.pid): () => void {
  fs.mkdirSync(lockDir, { recursive: true });
  const lockPath = path.join(lockDir, "testnet-lifecycle.lock");
  const payload = () => JSON.stringify({ pid, runId, acquiredAt: Date.now() / 1000 });

  const tryCreate = (): boolean => {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, payload());
      fs.closeSync(fd);
      return true;
    } catch {
      return false;
    }
  };

  if (!tryCreate()) {
    // Lock exists — inspect owner before deciding anything. An unreadable lock
    // cannot prove the owner is dead, so it fails closed for manual recovery.
    let owner: any = null;
    try {
      owner = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
    } catch {
      throw new LockError(
        `Lifecycle lock at ${lockPath} is unreadable; refusing to remove it. ` +
          "Confirm no lifecycle run is active, then remove the lock file manually."
      );
    }
    const ownerPid = Number(owner?.pid);
    const ownerAlive = Number.isInteger(ownerPid) && ownerPid > 0 ? pidAlive(ownerPid) : null;
    if (ownerAlive !== false) {
      throw new LockError(
        ownerAlive === true
          ? `Lifecycle lock held by live process pid=${ownerPid} run=${owner?.runId || "?"} — refusing concurrent run`
          : `Lifecycle lock at ${lockPath} has invalid owner pid=${String(owner?.pid)} — refusing concurrent run`
      );
    }
    // Owner pid is dead: stale lock may be recovered once.
    try { fs.unlinkSync(lockPath); } catch { /* raced */ }
    if (!tryCreate()) {
      // Someone else won the race — re-check liveness once more.
      let owner2: any = null;
      try { owner2 = JSON.parse(fs.readFileSync(lockPath, "utf-8")); } catch { /* ignore */ }
      const pid2 = Number(owner2?.pid);
      if (Number.isInteger(pid2) && pid2 > 0 && pidAlive(pid2)) {
        throw new LockError(`Lifecycle lock held by live process pid=${pid2} — refusing concurrent run`);
      }
      throw new LockError("Lifecycle lock acquisition failed (contended stale lock)");
    }
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const cur = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
      if (cur?.runId === runId && cur?.pid === pid) fs.unlinkSync(lockPath);
    } catch { /* already gone or unreadable — nothing safe to remove */ }
  };
}

/** Venue + confirmation + credential sanity. Throws PreflightError on any failure. */
export function assertTestnetConfig(env: NodeJS.ProcessEnv = process.env): { apiKey: string; apiSecret: string } {
  // This gate cannot prove account isolation. The operator must use a dedicated
  // Testnet account, with no manual trading or other automation, and must stop
  // if isolation cannot be established.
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
export function assertFlatExposure(positions: any, orders: any, symbol: string = LIFECYCLE_SYMBOL): { positions: any[]; orders: any[] } {
  if (!Array.isArray(positions)) throw new PreflightError("position retrieval returned unreadable data");
  if (!Array.isArray(orders)) throw new PreflightError("open-order retrieval returned unreadable data");
  const pos = positions.filter((p) => symPos(p, symbol));
  const ord = orders.filter((o) => String(o?.symbol || "").toUpperCase() === symbol);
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

export async function preflightFlat(client: PrivateClientLike, symbol: string = LIFECYCLE_SYMBOL): Promise<{ positions: any[]; orders: any[] }> {
  const [positions, orders] = await Promise.all([client.getPositions(false), client.getOpenOrders(symbol)]);
  return assertFlatExposure(positions, orders, symbol);
}

/** Record a placed protective order id for later cleanup. */
export function trackProtective(run: LifecycleRun, res: { slOrder?: any; tpOrder?: any } | null | undefined) {
  for (const o of [res?.slOrder, res?.tpOrder]) {
    if (o?.order_id) run.protectiveOrderIds.push(String(o.order_id));
  }
}

/**
 * Cleanup result and safety contract.
 *
 * Matching position quantity does not mathematically prove ownership. Cleanup
 * therefore requires exact agreement between the observed position side and
 * the run's tracked executed-minus-reduced quantity. Any unexpected exposure,
 * unknown direction, multiple matching positions, or uncertain ownership HALTS
 * with instructions — it never closes an ambiguous position.
 */
export interface CleanupResult {
  closedQty: number;
  cancelledOrders: string[];
  /** Cancellation calls that failed; still-visible open orders also fail verification. */
  failedCancels: string[];
  /** Open order ids left behind that this run did NOT create (reported, not cancelled). */
  unrelatedOrdersLeft: string[];
  /** Always 0 on successful cleanup; non-zero exposure causes an ambiguity halt. */
  externalResidualQty: number;
  notes: string[];
}

const QTY_EPS = 1e-6;

function posSideMatches(p: any, run: LifecycleRun): boolean {
  if (run.positionSide === "LONG" || run.positionSide === "SHORT") {
    return String(p?.positionSide || "").toUpperCase() === run.positionSide;
  }
  // One-Way (BOTH): the net position must agree with the run's direction.
  const size = Number(p?.size ?? p?.positionAmt ?? 0);
  if (run.side === "long") return size > 0;
  if (run.side === "short") return size < 0;
  return true; // direction unknown — caller treats as ambiguous if size>0
}

/**
 * Strict ownership-safe cleanup.
 *
 * Binance aggregates positions by symbol and position side. A flat preflight
 * and local lock cannot prove ownership after preflight. Cleanup closes ONLY
 * when the observed position side AND quantity match this run's tracked fill
 * exactly within QTY_EPS. Any unexpected position or quantity is reported as
 * CLEANUP_AMBIGUOUS and nothing is closed or cancelled.
 */
export async function cleanupRun(client: PrivateClientLike, run: LifecycleRun, symbol: string = LIFECYCLE_SYMBOL): Promise<CleanupResult> {
  const notes: string[] = [];
  const cancelledOrders: string[] = [];
  const failedCancels: string[] = [];
  const unrelatedOrdersLeft: string[] = [];
  const trackedOrderIds = new Set<string>([
    ...run.protectiveOrderIds.map(String),
    ...run.reduceOrderIds.filter(Boolean).map(String),
  ]);
  if (run.entryOrderId) trackedOrderIds.add(String(run.entryOrderId));

  // 1. Resolve an uncertain entry by its exact clientOrderId. A lookup error
  // means ownership is unknown, so stop before cancelling or closing anything.
  if (run.executedQty <= 0 && client.getOrder) {
    let ord: any;
    try {
      ord = await client.getOrder(symbol, { clientOrderId: run.clientOrderId });
    } catch (err: any) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: could not verify entry order clientOrderId=${run.clientOrderId} (${err?.message || err}). ` +
          `Not closing or cancelling anything (run=${run.runId}). ${recoveryInfo(run, symbol)}`
      );
    }
    if (ord) {
      const execQty = Number(ord.executed_qty ?? ord.executedQty ?? 0);
      if (execQty > 0) {
        run.executedQty = execQty;
        if (!run.entryOrderId && ord.order_id) run.entryOrderId = String(ord.order_id);
        run.side = run.side || (String(ord.side || "").toLowerCase().includes("buy") ? "long" : "short");
        run.positionSide = run.positionSide || (ord.positionSide && ord.positionSide !== "BOTH" ? ord.positionSide : null);
        notes.push(`entry recovered via clientOrderId lookup: order ${ord.order_id} executed ${execQty}`);
      }
      if (["New", "PartiallyFilled"].includes(String(ord.status)) && ord.order_id && client.cancelOrder) {
        try {
          await client.cancelOrder(symbol, String(ord.order_id));
          cancelledOrders.push(String(ord.order_id));
          notes.push(`cancelled unfilled entry order ${ord.order_id}`);
        } catch (err: any) {
          failedCancels.push(String(ord.order_id));
          notes.push(`entry order ${ord.order_id} cancel failed: ${err?.message || err}`);
        }
      }
    } else {
      notes.push(`entry order lookup returned no order for clientOrderId=${run.clientOrderId} (not accepted)`);
    }
    if (run.entryOrderId) trackedOrderIds.add(String(run.entryOrderId));
  }

  // 2. Resolve current positions. A query failure is CLEANUP_FAILED, never flat.
  let positions: any;
  try {
    positions = await client.getPositions(false);
  } catch (err: any) {
    throw new CleanupError(`CLEANUP_FAILED: position retrieval failed: ${err?.message || err}. ${recoveryInfo(run, symbol)}`);
  }
  if (!Array.isArray(positions)) {
    throw new CleanupError(`CLEANUP_FAILED: position retrieval returned unreadable data. ${recoveryInfo(run, symbol)}`);
  }
  const symPositions = positions.filter((p) => symPos(p, symbol));
  const expectedRemaining = Math.max(0, run.executedQty - run.reduceExecutedQty);
  let closedQty = 0;
  const externalResidualQty = 0;

  if (symPositions.length === 0 && expectedRemaining <= QTY_EPS) {
    notes.push("no position exposure expected or observed");
  } else {
    if (symPositions.length > 1 && run.positionSide === "BOTH") {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: multiple ${symbol} positions visible in One-Way mode (run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    const trackedMatches = symPositions.filter((p) => posSideMatches(p, run));
    if (trackedMatches.length > 1) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: multiple ${symbol} positions match side ${run.positionSide || run.side} (run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    const tracked = trackedMatches[0];
    const foreign = symPositions.filter((p) => p !== tracked);
    if (foreign.length) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: unexpected ${symbol} exposure exists beside the tracked position ` +
          `(${foreign.map((p) => `${p.positionSide || p.side}:${p.size}`).join(",")}; run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    if (!tracked) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: expected remaining qty ${expectedRemaining} on ${symbol} but no matching position ` +
          `was found (observed: ${symPositions.map((p) => `${p.positionSide || p.side}:${p.size}`).join(",") || "none"}; run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    const posSize = Math.abs(Number(tracked.size));
    if (run.executedQty <= 0) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: ${symbol} position size=${posSize} (${tracked.positionSide || tracked.side}) exists but this run ` +
          `recorded no execution (run=${run.runId}). No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    if (!run.side) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: entry side is unknown for ${symbol} position size=${posSize} (run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    if (expectedRemaining <= QTY_EPS) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: ${symbol} position size=${posSize} exists but expected remaining qty is zero ` +
          `(executed=${run.executedQty}, reduced=${run.reduceExecutedQty}, run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    if ((run.positionSide === "LONG" && run.side !== "long") || (run.positionSide === "SHORT" && run.side !== "short")) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: positionSide ${run.positionSide} conflicts with entry side ${run.side} (run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    if (Math.abs(posSize - expectedRemaining) > QTY_EPS) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: ${symbol} position quantity mismatch. observed=${posSize} expected=${expectedRemaining} ` +
          `tolerance=${QTY_EPS} (side=${run.positionSide || run.side}, run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    const qty = Math.floor(expectedRemaining * 1e6) / 1e6;
    if (qty <= QTY_EPS) {
      throw new CleanupAmbiguousError(
        `CLEANUP_AMBIGUOUS: ${symbol} attributable quantity ${qty} is below executable precision (run=${run.runId}). ` +
          `No automatic close or cancel. ${recoveryInfo(run, symbol)}`
      );
    }
    const closeSide: "Buy" | "Sell" = run.side === "short" ? "Buy" : "Sell";
    const hedgeSide = run.positionSide === "LONG" || run.positionSide === "SHORT" ? run.positionSide : undefined;
    let res: any;
    try {
      res = await client.placeOrder({
        symbol,
        side: closeSide,
        orderType: "Market",
        qty,
        reduceOnly: true,
        positionSide: hedgeSide,
        clientOrderId: `${run.clientOrderId}_flat`.slice(0, 36),
      });
    } catch (err: any) {
      throw new CleanupError(
        `CLEANUP_FAILED: close order submission failed for ${symbol} qty=${qty} side=${closeSide}: ${err?.message || err}. ${recoveryInfo(run, symbol)}`
      );
    }
    const reportedQty = Number(res?.executed_qty ?? qty);
    if (!Number.isFinite(reportedQty) || reportedQty < 0) {
      throw new CleanupError(
        `CLEANUP_FAILED: close order returned unreadable executed quantity for ${symbol} (run=${run.runId}). ${recoveryInfo(run, symbol)}`
      );
    }
    closedQty = reportedQty;
    notes.push(`closed exact attributable qty ${closedQty} (position matched expected remaining ${expectedRemaining})`);
  }

  // 3. Cancel ONLY this run's tracked protective orders, and only after quantity
  // ownership was proven above. A failed cancel stays visible in failedCancels.
  for (const id of run.protectiveOrderIds) {
    try {
      await client.cancelOrder(symbol, id);
      cancelledOrders.push(id);
    } catch (err: any) {
      failedCancels.push(id);
      notes.push(`protective order ${id} cancel failed: ${err?.message || err}`);
    }
  }

  // 4. Final verification. Query failures are failures, never empty/flat.
  let finalPos: any;
  let finalOrders: any;
  try {
    [finalPos, finalOrders] = await Promise.all([client.getPositions(false), client.getOpenOrders(symbol)]);
  } catch (err: any) {
    throw new CleanupError(`CLEANUP_FAILED: final verification query failed: ${err?.message || err}. ${recoveryInfo(run, symbol)}`);
  }
  if (!Array.isArray(finalPos)) {
    throw new CleanupError(`CLEANUP_FAILED: final position retrieval returned unreadable data. ${recoveryInfo(run, symbol)}`);
  }
  if (!Array.isArray(finalOrders)) {
    throw new CleanupError(`CLEANUP_FAILED: final open-order retrieval returned unreadable data. ${recoveryInfo(run, symbol)}`);
  }
  const finalSym = finalPos.filter((p) => symPos(p, symbol));
  if (finalSym.length) {
    throw new CleanupError(
      `CLEANUP_FAILED: cleanup verification failed; ${symbol} exposure remains ` +
        `(${finalSym.map((p) => `${p.positionSide || p.side}:${p.size}`).join(",")}; run=${run.runId}). ${recoveryInfo(run, symbol)}`
    );
  }
  const localOrders = finalOrders.filter((o) => String(o?.symbol || "").toUpperCase() === symbol);
  const trackedOrdersLeft = localOrders.filter((o) => trackedOrderIds.has(String(o.order_id)));
  if (trackedOrdersLeft.length) {
    throw new CleanupError(
      `CLEANUP_FAILED: cleanup verification failed; tracked orders still open: ` +
        `${trackedOrdersLeft.map((o) => o.order_id).join(", ")}. ` +
        `failedCancels=[${failedCancels.join(",") || "none"}]. ${recoveryInfo(run, symbol)}`
    );
  }
  for (const o of localOrders) {
    const id = String(o.order_id);
    if (!unrelatedOrdersLeft.includes(id)) unrelatedOrdersLeft.push(id);
  }
  if (unrelatedOrdersLeft.length) {
    notes.push(`UNRELATED orders left untouched (not proven ours): ${unrelatedOrdersLeft.join(", ")}`);
  }
  return { closedQty, cancelledOrders, failedCancels, unrelatedOrdersLeft, externalResidualQty, notes };
}

/* ------------------------------------------------------------------ */
/* Fail-closed orchestration                                            */
/* ------------------------------------------------------------------ */

export interface LifecycleClient extends PrivateClientLike {
  syncServerTime?(): Promise<number>;
  getWalletBalance?(): Promise<{ equity?: number; available?: number; total?: number }>;
  getDualSidePosition?(forceRefresh?: boolean): Promise<boolean>;
}

export interface LifecycleDeps {
  client: LifecycleClient;
  env?: NodeJS.ProcessEnv;
  symbol?: string;
  qty?: number;
  /** Directory for the exclusive lock file. Default: os.tmpdir(). */
  lockDir?: string;
  /** Injectable for tests; defaults to process.pid. */
  pid?: number;
  log?: (msg: string) => void;
}

export interface StepResult {
  name: string;
  ok: boolean;
  value?: unknown;
  error?: string;
  fatal: boolean;
}

export type CleanupStatus = "NOT_RUN" | "CLEANED" | "CLEANUP_AMBIGUOUS" | "CLEANUP_FAILED";

export interface LifecycleOutcome {
  runId: string;
  aborted: boolean;
  abortReason: string | null;
  steps: StepResult[];
  failures: number;
  cleanup: CleanupResult | null;
  cleanupError: string | null;
  cleanupStatus: CleanupStatus;
}

/**
 * Run the full supervised lifecycle with explicit prerequisite gates.
 *
 * MANDATORY (fatal — any failure aborts before a single order is sent):
 *   config, lock, server-time sync, position retrieval, open-order retrieval,
 *   flat-account preflight, position-mode retrieval, wallet/balance check.
 *
 * POST-ENTRY stages are non-fatal but always followed by ownership-safe
 * cleanup. The position mode is NEVER guessed — a failed lookup aborts.
 */
export async function runTestnetLifecycle(deps: LifecycleDeps): Promise<LifecycleOutcome> {
  const symbol = (deps.symbol || LIFECYCLE_SYMBOL).toUpperCase();
  const qty = deps.qty ?? 0.002;
  const env = deps.env || process.env;
  const log = deps.log || (() => {});
  const steps: StepResult[] = [];
  let failures = 0;

  const record = (name: string, fatal: boolean, ok: boolean, value?: unknown, error?: string) => {
    steps.push({ name, ok, value, error, fatal });
    if (!ok) {
      failures++;
      log(`${ok ? "PASS" : "FAIL"} ${name}${error ? `: ${error}` : ""}`);
    } else {
      log(`PASS ${name}`);
    }
  };

  const must = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
    try {
      const v = await fn();
      record(name, true, true, v);
      return v;
    } catch (err: any) {
      const msg = String(err?.message || err);
      record(name, true, false, undefined, msg);
      throw new LifecycleAbort(`${name} failed: ${msg}`);
    }
  };

  const may = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      const v = await fn();
      record(name, false, true, v);
      return v;
    } catch (err: any) {
      record(name, false, false, undefined, String(err?.message || err));
      return null;
    }
  };

  const outcome = (
    aborted: boolean,
    abortReason: string | null,
    run: LifecycleRun | null,
    release: (() => void) | null,
    cleanup: CleanupResult | null,
    cleanupError: string | null,
    cleanupStatus: CleanupStatus
  ): LifecycleOutcome => {
    release?.();
    return { runId: run?.runId || "", aborted, abortReason, steps, failures, cleanup, cleanupError, cleanupStatus };
  };

  // ---- Stage 0: configuration (fatal) ----
  let cfg: { apiKey: string; apiSecret: string };
  try {
    cfg = assertTestnetConfig(env);
    record("config_gate", true, true, { venue: "binance-testnet", confirmed: true });
    void cfg; // credentials already inside client; config proven, not re-logged
  } catch (err: any) {
    record("config_gate", true, false, undefined, String(err?.message || err));
    return outcome(true, `config gate: ${err?.message || err}`, null, null, null, null, "NOT_RUN");
  }

  // ---- Stage 0b: client capability gate (fatal) — never guess ----
  {
    const required = ["syncServerTime", "getPositions", "getOpenOrders", "getDualSidePosition",
      "getWalletBalance", "placeOrder", "setTradingStop", "cancelOrder", "getOrder"] as const;
    const missing = required.filter((m) => typeof (deps.client as any)[m] !== "function");
    if (missing.length) {
      const reason = `client missing required capabilities: ${missing.join(", ")}`;
      record("client_capabilities", true, false, undefined, reason);
      return outcome(true, reason, null, null, null, null, "NOT_RUN");
    }
    record("client_capabilities", true, true, { checked: required.length });
  }

  // ---- Stage 1: exclusive lock (fatal) ----
  const runId = `tn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const run = newRun(`cb_tn_${runId}`, qty, runId);
  let release: (() => void) | null = null;
  try {
    release = acquireLifecycleLock(deps.lockDir || os.tmpdir(), runId, deps.pid ?? process.pid);
    record("lifecycle_lock", true, true, { runId });
  } catch (err: any) {
    record("lifecycle_lock", true, false, undefined, String(err?.message || err));
    return outcome(true, `lock: ${err?.message || err}`, run, null, null, null, "NOT_RUN");
  }

  let cleanup: CleanupResult | null = null;
  let cleanupError: string | null = null;
  let cleanupStatus: CleanupStatus = "NOT_RUN";
  let aborted = false;
  let abortReason: string | null = null;
  let preflightPassed = false;
  let positionModeVerified = false;
  let walletVerified = false;
  let dual = false;

  try {
    // ---- Mandatory prerequisites — ALL fatal and explicitly separated ----
    await must("server_time_sync", async () => {
      if (typeof deps.client.syncServerTime !== "function") throw new Error("client lacks syncServerTime");
      return deps.client.syncServerTime!();
    });

    const positions = await must("account_positions_read", async () => {
      if (typeof deps.client.getPositions !== "function") throw new Error("client lacks getPositions");
      return deps.client.getPositions!(false);
    });

    const openOrders = await must("open_orders_read", async () => {
      if (typeof deps.client.getOpenOrders !== "function") throw new Error("client lacks getOpenOrders");
      return deps.client.getOpenOrders!(symbol);
    });

    await must("preflight_flat", async () => {
      assertFlatExposure(positions, openOrders, symbol);
      preflightPassed = true;
      return { flat: true };
    });

    dual = await must("position_mode_read", async () => {
      if (typeof deps.client.getDualSidePosition !== "function") throw new Error("client lacks getDualSidePosition");
      // forceRefresh: never accept a stale cached mode for a verification run
      const mode = await deps.client.getDualSidePosition!(true);
      if (typeof mode !== "boolean") throw new Error("position mode response was not boolean");
      return mode;
    });
    positionModeVerified = true;
    run.positionSide = dual ? "LONG" : "BOTH"; // provisional; corrected on entry fill

    await must("wallet_balance", async () => {
      if (typeof deps.client.getWalletBalance !== "function") throw new Error("client lacks getWalletBalance");
      const b = await deps.client.getWalletBalance!();
      if (!b) throw new Error("wallet response was empty");
      const avail = Number(b?.available ?? b?.total ?? b?.equity ?? 0);
      if (!Number.isFinite(avail)) throw new Error("wallet balance unreadable");
      if (avail < 50) throw new LifecycleAbort(`insufficient testnet available balance (${avail} < 50 USDT)`);
      walletVerified = true;
      return { equity: b?.equity, available: avail };
    });

    // Hard prerequisite guard: no future refactor may reach entry without all gates.
    if (!preflightPassed || !positionModeVerified || !walletVerified) {
      throw new LifecycleAbort("entry blocked: mandatory prerequisites were not proven");
    }
    run.exclusiveWindow = true;

    // ---- Entry (non-fatal: failure skips trading stages, cleanup still runs) ----
    const order: any = await may("market_entry", async () => {
      if (!preflightPassed || !positionModeVerified || !walletVerified) {
        throw new Error("mandatory prerequisites not proven");
      }
      run.entryAttempted = true;
      const res = await deps.client.placeOrder({
        symbol,
        side: "Buy",
        orderType: "Market",
        qty,
        positionSide: dual ? "LONG" : "BOTH",
        clientOrderId: run.clientOrderId,
      });
      run.entryOrderId = res.order_id;
      run.executedQty = Number(res.executed_qty || 0);
      run.side = "long";
      run.positionSide = dual ? "LONG" : "BOTH";
      return { order_id: res.order_id, executed_qty: res.executed_qty, avg_price: res.avg_price };
    });

    if (order) {
      const pos: any = await may("position_confirmed", async () => {
        const positions = await deps.client.getPositions(false);
        const p = positions.find(
          (x) =>
            String(x.symbol || "").toUpperCase() === symbol &&
            Math.abs(Number(x.size)) > 0 &&
            (run.positionSide === "BOTH" || String(x.positionSide || "").toUpperCase() === run.positionSide)
        );
        if (!p) throw new Error("position not visible after entry");
        return { side: p.side, size: p.size, entry: p.entry_price, positionSide: p.positionSide };
      });

      if (pos) {
        const entry = Number((pos as any).entry) || 0;
        const side = (pos as any).side;
        const sl = side === "long" ? entry * 0.97 : entry * 1.03;
        const tp = side === "long" ? entry * 1.03 : entry * 0.97;
        await may("protective_sl_tp", async () => {
          if (typeof deps.client.setTradingStop !== "function") throw new Error("client lacks setTradingStop");
          const res = await deps.client.setTradingStop!({
            symbol,
            positionSide: side,
            stopLoss: sl,
            takeProfit: tp,
            slTriggerBy: "LastPrice",
            tpTriggerBy: "LastPrice",
          });
          trackProtective(run, res);
          return { sl_order: res.slOrder?.order_id ?? null, tp_order: res.tpOrder?.order_id ?? null, verified: res.verified };
        });

        await may("open_orders_verify", async () => {
          const orders = await deps.client.getOpenOrders(symbol);
          return { open_orders: orders.length, ids: orders.map((o) => o.order_id) };
        });

        await may("partial_reduce", async () => {
          const positions = await deps.client.getPositions(false);
          const p = positions.find(
            (x) =>
              String(x.symbol || "").toUpperCase() === symbol &&
              Math.abs(Number(x.size)) > 0 &&
              (run.positionSide === "BOTH" || String(x.positionSide || "").toUpperCase() === run.positionSide)
          );
          if (!p) throw new Error("no position to reduce");
          // Reduce only half of THIS RUN's exact attributable remaining
          // quantity. A size or direction change means the exchange position
          // may include external exposure, so skip the reduction and let
          // ownership-safe cleanup report the ambiguity.
          const observed = Number(p.size);
          const expected = Math.max(0, run.executedQty - run.reduceExecutedQty);
          if (!Number.isFinite(observed) || !run.side) {
            throw new Error("position quantity or direction unreadable before partial reduce");
          }
          if ((run.side === "long" && observed <= 0) || (run.side === "short" && observed >= 0)) {
            throw new Error(`position direction changed before partial reduce (side=${run.side})`);
          }
          if (expected <= 1e-6 || Math.abs(Math.abs(observed) - expected) > 1e-6) {
            throw new Error(
              `position quantity mismatch before partial reduce (observed=${Math.abs(observed)} expected=${expected}); skipping automatic reduction`
            );
          }
          const half = Math.floor((expected / 2) * 1e6) / 1e6;
          if (half <= 0) return { skipped: "qty too small to halve" };
          const res = await deps.client.placeOrder({
            symbol,
            side: run.side === "long" ? "Sell" : "Buy",
            orderType: "Market",
            qty: half,
            reduceOnly: true,
            positionSide: p.positionSide === "BOTH" ? undefined : p.positionSide,
            clientOrderId: `${run.clientOrderId}_r`.slice(0, 36),
          });
          run.reduceOrderIds.push(res.order_id);
          run.reduceExecutedQty += Number(res.executed_qty || 0);
          return { reduced_qty: res.executed_qty };
        });
      }
    }
  } catch (err: any) {
    if (err instanceof LifecycleAbort) {
      aborted = true;
      abortReason = err.message;
      log(`ABORTED: ${err.message}`);
    } else {
      aborted = true;
      abortReason = `unexpected: ${err?.message || err}`;
      record("orchestration", true, false, undefined, abortReason);
    }
  } finally {
    // Cleanup runs while the lock is held, but ONLY after this run actually
    // attempted an entry. A failed prerequisite never reaches cleanup/trading.
    if (run.entryAttempted) {
      try {
        cleanup = await cleanupRun(deps.client, run, symbol);
        cleanupStatus = "CLEANED";
        record("emergency_flatten", false, true, cleanup);
      } catch (err: any) {
        cleanupError = String(err?.message || err);
        cleanupStatus = err instanceof CleanupAmbiguousError ? "CLEANUP_AMBIGUOUS" : "CLEANUP_FAILED";
        aborted = true;
        if (!abortReason) abortReason = cleanupError;
        record("emergency_flatten", false, false, undefined, cleanupError);
      }
    }
  }

  // Final verification only applies after an entry was attempted. A failed or
  // ambiguous cleanup can never report final verification success.
  if (run.entryAttempted) {
    await may("final_flat_verify", async () => {
      if (cleanupStatus === "CLEANUP_AMBIGUOUS" || cleanupStatus === "CLEANUP_FAILED" || cleanupError) {
        throw new Error(`cleanup not proven: status=${cleanupStatus}${cleanupError ? ` error=${cleanupError}` : ""}`);
      }
      if (cleanupStatus !== "CLEANED") throw new Error(`cleanup status is ${cleanupStatus}, not CLEANED`);
      const positions = await deps.client.getPositions(false);
      if (!Array.isArray(positions)) throw new Error("position retrieval returned unreadable data");
      const open = positions.filter((p) => String(p.symbol || "").toUpperCase() === symbol && Math.abs(Number(p.size)) > 0);
      if (open.length > 0) {
        throw new Error(`residual ${symbol} exposure after cleanup: ${open.map((p) => `${p.positionSide || p.side}:${p.size}`).join(",")}`);
      }
      const orders = await deps.client.getOpenOrders(symbol);
      if (!Array.isArray(orders)) throw new Error("open-order retrieval returned unreadable data");
      const ord = orders.filter((o) => String(o.symbol || "").toUpperCase() === symbol);
      const trackedIds = new Set<string>([
        ...run.protectiveOrderIds.map(String),
        ...run.reduceOrderIds.filter(Boolean).map(String),
      ]);
      if (run.entryOrderId) trackedIds.add(String(run.entryOrderId));
      const trackedLeft = ord.filter((o) => trackedIds.has(String(o.order_id)));
      if (trackedLeft.length) {
        throw new Error(`tracked orders still open: ${trackedLeft.map((o) => o.order_id).join(", ")}`);
      }
      const unrelated = ord.filter((o) => !trackedIds.has(String(o.order_id)));
      return { flat_for_run: true, external_positions: 0, open_orders: unrelated.length };
    });
  }

  return outcome(aborted, abortReason, run, release, cleanup, cleanupError, cleanupStatus);
}
