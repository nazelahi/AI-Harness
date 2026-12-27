"use client";

import { sound } from "./sound";
import { selectSymbol } from "./data";
import { openDecision } from "@/components/Monitor";
import { getState, setState } from "./store";
import { fx, px, sg, short, usd } from "./format";

export type ToastType = "signal" | "trade" | "info" | "warn" | "error";

export type ToastDetail = {
  label: string;
  value: string;
  tone?: "up" | "dn" | "amb" | "muted" | "ok";
};

export type MacOSToast = {
  id: string;
  type: ToastType;
  tag: string;
  title: string;
  symbol?: string;
  action?: "long" | "short" | "flat" | "buy" | "sell" | "maker" | "close" | "error" | string;
  headline: string;
  details: ToastDetail[];
  reason?: string;
  ts: number;
  duration: number; // in milliseconds
  remainingMs: number;
  paused: boolean;
  onClick?: () => void;
};

export type NotifyScope = "signals_only" | "all";
export type SignalDirectionFilter = "both" | "long" | "short";

const FLAT_PREF_KEY = "calibrain_notify_flat";
const SCOPE_PREF_KEY = "calibrain_notify_scope";
const DIR_PREF_KEY = "calibrain_notify_dir";

let notifyFlatSignals = false;
let notifyScope: NotifyScope = "signals_only";
let signalDirectionFilter: SignalDirectionFilter = "both";

if (typeof window !== "undefined") {
  try {
    notifyFlatSignals = localStorage.getItem(FLAT_PREF_KEY) === "true";
    const savedScope = localStorage.getItem(SCOPE_PREF_KEY);
    if (savedScope === "all" || savedScope === "signals_only") {
      notifyScope = savedScope;
    }
    const savedDir = localStorage.getItem(DIR_PREF_KEY);
    if (savedDir === "both" || savedDir === "long" || savedDir === "short") {
      signalDirectionFilter = savedDir;
    }
  } catch {
    // ignore storage errors
  }
}

export function getNotifyFlatSignals(): boolean {
  return notifyFlatSignals;
}

export function setNotifyFlatSignals(val: boolean): void {
  notifyFlatSignals = Boolean(val);
  try {
    localStorage.setItem(FLAT_PREF_KEY, String(notifyFlatSignals));
  } catch {
    // ignore storage errors
  }
  listeners.forEach((fn) => fn());
}

export function getNotifyScope(): NotifyScope {
  return notifyScope;
}

export function setNotifyScope(scope: NotifyScope): void {
  notifyScope = scope;
  try {
    localStorage.setItem(SCOPE_PREF_KEY, scope);
  } catch {
    // ignore storage errors
  }
  listeners.forEach((fn) => fn());
}

export function getSignalDirectionFilter(): SignalDirectionFilter {
  return signalDirectionFilter;
}

export function setSignalDirectionFilter(dir: SignalDirectionFilter): void {
  signalDirectionFilter = dir;
  try {
    localStorage.setItem(DIR_PREF_KEY, dir);
  } catch {
    // ignore storage errors
  }
  listeners.forEach((fn) => fn());
}

let toasts: MacOSToast[] = [];
const listeners = new Set<() => void>();
const recentIds = new Set<string>();

let tickTimer: ReturnType<typeof setInterval> | null = null;

function syncTickTimer() {
  if (typeof window === "undefined") return;
  if (toasts.length > 0 && !tickTimer) {
    tickTimer = setInterval(() => {
      let changed = false;
      const next: MacOSToast[] = [];
      for (const t of toasts) {
        if (t.paused) {
          next.push(t);
          continue;
        }
        const rem = Math.max(0, t.remainingMs - 250);
        changed = true;
        if (rem > 0) {
          next.push({ ...t, remainingMs: rem });
        }
      }
      toasts = next;
      if (toasts.length === 0 && tickTimer) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      if (changed) {
        listeners.forEach((fn) => fn());
      }
    }, 250);
  } else if (toasts.length === 0 && tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function notifyChange() {
  syncTickTimer();
  listeners.forEach((fn) => fn());
}

export function subscribeToasts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getToasts(): MacOSToast[] {
  return toasts;
}

export function dismissToast(id: string) {
  toasts = toasts.filter((t) => t.id !== id);
  notifyChange();
}

export function clearAllToasts() {
  toasts = [];
  notifyChange();
}

export function pauseAllToasts() {
  toasts = toasts.map((t) => ({ ...t, paused: true }));
  notifyChange();
}

export function resumeAllToasts() {
  toasts = toasts.map((t) => ({ ...t, paused: false }));
  notifyChange();
}

const MAX_RECENT_IDS = 500;
function recordRecent(key: string, ttlMs = 4000): boolean {
  if (recentIds.has(key)) return false;
  if (recentIds.size >= MAX_RECENT_IDS) {
    const oldest = recentIds.values().next().value;
    if (oldest !== undefined) recentIds.delete(oldest);
  }
  recentIds.add(key);
  setTimeout(() => recentIds.delete(key), ttlMs);
  return true;
}

function signalTagFor(dec: any): string {
  const raw = String(dec?.model_provider || getState().ov?.kairos?.provider || "").trim().toLowerCase();
  if (raw === "apple") return "APPLE SIGNAL";
  if (raw === "gemini") return "GEMINI SIGNAL";
  const label = String(getState().ov?.kairos?.label || "").trim().toUpperCase();
  return label ? `${label} SIGNAL` : "MODEL SIGNAL";
}

/**
 * Trigger Signal Notification + macOS Chime
 */
export function notifySignal(dec: any, opts?: { force?: boolean }) {
  if (!dec || !dec.symbol) return;
  const action = (dec.action || "flat").toLowerCase();
  if (!opts?.force) {
    if (notifyScope === "signals_only") {
      if (action !== "long" && action !== "short") return;
    } else if (action === "flat" && !notifyFlatSignals) {
      return;
    }
    if (action === "long" && signalDirectionFilter === "short") return;
    if (action === "short" && signalDirectionFilter === "long") return;
  }

  const dedupKey = `sig_${dec.id || ""}_${dec.symbol}_${action}_${Math.floor((dec.ts || Date.now() / 1000) / 10)}`;
  if (!recordRecent(dedupKey)) return;

  const symbol = dec.symbol;

  // Play macOS Signal Glass Chime
  sound.playSignalSound(action);

  // Compute metrics
  const isUp = action === "long";
  const isDn = action === "short";
  const slPct = dec.sl_bp ? dec.sl_bp / 100 : null;
  const tpPct = dec.tp_bp ? dec.tp_bp / 100 : null;
  const flatEvCandidates = [dec.ev_long_r, dec.ev_short_r].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const evVal = isUp ? dec.ev_long_r : isDn ? dec.ev_short_r : flatEvCandidates.length ? Math.max(...flatEvCandidates) : null;

  const details: ToastDetail[] = [];
  if (dec.price) {
    details.push({ label: "Price", value: px(dec.price) });
  }
  if (evVal != null) {
    details.push({
      label: "EV",
      value: `${sg(evVal, 2)}R`,
      tone: evVal > 0 ? "up" : evVal < 0 ? "dn" : "muted",
    });
  }
  if (dec.p_up != null) {
    details.push({
      label: "P(up)",
      value: `${(dec.p_up * 100).toFixed(0)}%`,
      tone: dec.p_up >= 0.52 ? "up" : dec.p_up <= 0.48 ? "dn" : "muted",
    });
  }
  if (slPct != null && tpPct != null) {
    details.push({
      label: "SL/TP",
      value: `${fx(slPct, 2)}% / ${fx(tpPct, 2)}%`,
    });
  }
  if (dec.setup_quality != null) {
    details.push({
      label: "Setup",
      value: `${fx(dec.setup_quality, 1)}/4`,
      tone: dec.setup_quality >= 3 ? "up" : "muted",
    });
  }

  const toast: MacOSToast = {
    id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: "signal",
    tag: signalTagFor(dec),
    title: short(symbol),
    symbol,
    action,
    headline: action === "flat" ? "Neutral: No trade on this bar" : `${action.toUpperCase()} Signal Generated`,
    details,
    reason: dec.reason ? String(dec.reason).split(";")[0]?.trim() : undefined,
    ts: Date.now(),
    duration: 7000,
    remainingMs: 7000,
    paused: false,
    onClick: () => {
      selectSymbol(symbol);
      if (dec.id) openDecision(dec.id);
    },
  };

  toasts = [toast, ...toasts.slice(0, 3)];
  notifyChange();
}

/**
 * Trigger Auto-Trade Notification + macOS Execution Chime
 */
export function notifyTrade(tr: any, opts?: { force?: boolean }) {
  if (!tr || !tr.symbol) return;
  if (!opts?.force && notifyScope === "signals_only") return;
  const isClosed = tr.status === "closed" || Boolean(tr.close_reason) || Boolean(tr.reason);
  const dedupKey = `trd_${tr.id || ""}_${tr.order_id || ""}_${tr.symbol}_${tr.status || "open"}`;
  if (!recordRecent(dedupKey)) return;
  // Also mark cross-source trade/event key so companion `event` frame does not trigger a duplicate toast
  recordRecent(`trd_ev_${tr.symbol}_${isClosed ? "close" : "open"}`, 2500);

  const action = tr.side ? tr.side.toLowerCase() : "buy";
  const isMaker = Boolean(tr.is_maker) || tr.entry_mode === "maker";

  // Play macOS Trade Execution Chime
  sound.playTradeSound(isClosed ? "close" : "open");

  const details: ToastDetail[] = [];
  if (tr.qty) {
    details.push({ label: "Qty", value: String(tr.qty) });
  }
  if (tr.price || tr.entry_price) {
    details.push({ label: "Price", value: px(tr.price || tr.entry_price) });
  }
  const rawPnl = tr.net_pnl_usdt ?? tr.pnl_usdt;
  if (isClosed && rawPnl != null) {
    const pnl = Number(rawPnl);
    if (Number.isFinite(pnl)) {
      const absPnl = Math.abs(pnl);
      details.push({
        label: "PnL",
        value: `${pnl >= 0 ? "+$" : "−$"}${absPnl < 1000 ? fx(absPnl, 2) : usd(absPnl)}`,
        tone: pnl >= 0 ? "up" : "dn",
      });
    }
  }
  if (!isClosed && (tr.sl_price || tr.sl)) {
    details.push({ label: "Stop", value: px(tr.sl_price || tr.sl), tone: "dn" });
  }
  if (!isClosed && (tr.tp_price || tr.tp)) {
    details.push({ label: "Target", value: px(tr.tp_price || tr.tp), tone: "up" });
  }

  const headline = isClosed
    ? `Position Closed (${tr.close_reason || "exit"})`
    : isMaker
    ? `Placed Maker Order (${action.toUpperCase()})`
    : `Executed ${action.toUpperCase()} Order`;

  const toast: MacOSToast = {
    id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: "trade",
    tag: isClosed ? "POSITION CLOSED" : "AUTO TRADE",
    title: short(tr.symbol),
    symbol: tr.symbol,
    action: isClosed ? "close" : action,
    headline,
    details,
    reason: tr.close_reason ? `Closed: ${tr.close_reason}` : isMaker ? "Resting maker order placed on book" : "Order executed on exchange",
    ts: Date.now(),
    duration: 8000,
    remainingMs: 8000,
    paused: false,
    onClick: () => {
      selectSymbol(tr.symbol);
      setState({ view: "trades" });
    },
  };

  toasts = [toast, ...toasts.slice(0, 3)];
  notifyChange();
}

/**
 * Handle server events (trade_open, trade_close, maker_fallback, halt, order_error, error)
 */
export function notifyEvent(ev: any, opts?: { force?: boolean }) {
  if (!ev) return;
  if (!opts?.force && notifyScope === "signals_only") return;
  const kind = String(ev.kind || "");
  const level = String(ev.level || "");

  if (kind === "trade_open" || kind === "maker_fallback") {
    if (ev.symbol && !recordRecent(`trd_ev_${ev.symbol}_open`, 2500)) return;
    const dedupKey = `ev_${kind}_${ev.symbol || "global"}_${Math.floor((ev.ts || Date.now() / 1000) / 3)}`;
    if (!recordRecent(dedupKey)) return;
    const msgStr = String(ev.msg || ev.message || "");
    const inferredAction = /\bshort\b|\bsell\b/i.test(msgStr) ? "short" : /\blong\b|\bbuy\b/i.test(msgStr) ? "long" : "trade";
    sound.playTradeSound("open");
    const toast: MacOSToast = {
      id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "trade",
      tag: "AUTO TRADE",
      title: ev.symbol ? short(ev.symbol) : "HARNESS",
      symbol: ev.symbol,
      action: inferredAction,
      headline: msgStr || "Auto-trade order executed",
      details: [{ label: "Status", value: "Filled", tone: "up" }],
      ts: Date.now(),
      duration: 7500,
      remainingMs: 7500,
      paused: false,
      onClick: () => {
        if (ev.symbol) selectSymbol(ev.symbol);
        setState({ view: "trades" });
      },
    };
    toasts = [toast, ...toasts.slice(0, 3)];
    notifyChange();
  } else if (kind === "trade_close") {
    if (ev.symbol && !recordRecent(`trd_ev_${ev.symbol}_close`, 2500)) return;
    const dedupKey = `ev_${kind}_${ev.symbol || "global"}_${Math.floor((ev.ts || Date.now() / 1000) / 3)}`;
    if (!recordRecent(dedupKey)) return;
    const msgStr = String(ev.msg || ev.message || "");
    sound.playTradeSound("close");
    const toast: MacOSToast = {
      id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "trade",
      tag: "POSITION CLOSED",
      title: ev.symbol ? short(ev.symbol) : "HARNESS",
      symbol: ev.symbol,
      action: "close",
      headline: msgStr || "Position closed",
      details: [{ label: "Status", value: "Exit", tone: "amb" }],
      ts: Date.now(),
      duration: 7500,
      remainingMs: 7500,
      paused: false,
      onClick: () => {
        if (ev.symbol) selectSymbol(ev.symbol);
        setState({ view: "trades" });
      },
    };
    toasts = [toast, ...toasts.slice(0, 3)];
    notifyChange();
  } else if (level === "error" || kind === "halt" || kind === "order_error" || kind === "emergency") {
    const dedupKey = `ev_err_${kind}_${ev.symbol || "global"}_${Math.floor((ev.ts || Date.now() / 1000) / 5)}`;
    if (!recordRecent(dedupKey)) return;
    const msgStr = String(ev.msg || ev.message || "Execution or risk alert triggered");
    sound.playTradeSound("error");
    const isHalt = kind === "halt" || /halt/i.test(msgStr);
    const toast: MacOSToast = {
      id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "error",
      tag: isHalt ? "RISK HALT" : "ENGINE ALERT",
      title: ev.symbol ? short(ev.symbol) : "HARNESS",
      symbol: ev.symbol,
      action: "error",
      headline: msgStr,
      details: [{ label: "Severity", value: isHalt ? "Halted" : "Error", tone: "dn" }],
      ts: Date.now(),
      duration: 9500,
      remainingMs: 9500,
      paused: false,
      onClick: () => {
        if (ev.symbol) selectSymbol(ev.symbol);
        setState({ view: "log" });
      },
    };
    toasts = [toast, ...toasts.slice(0, 3)];
    notifyChange();
  }
}

/**
 * Interactive test triggers for user verification
 */
export function testSignalNotification(action: "long" | "short" = "long") {
  notifySignal(
    {
      id: "test_" + Date.now(),
      ts: Date.now() / 1000,
      symbol: "BTCUSDT",
      action,
      price: 94350.25,
      ev_long_r: action === "long" ? 1.62 : -0.74,
      ev_short_r: action === "short" ? 1.48 : -0.85,
      p_up: action === "long" ? 0.68 : 0.32,
      sl_bp: 120,
      tp_bp: 250,
      setup_quality: 3.8,
      reason: action === "long" ? "Strong taker volume burst + 4h trend alignment above EMA50" : "Bearish order book delta divergence + rejection at 24h high",
    },
    { force: true }
  );
}

export function testTradeNotification() {
  notifyTrade(
    {
      id: "test_trd_" + Date.now(),
      order_id: "ord_1001",
      symbol: "BTCUSDT",
      side: "buy",
      qty: "0.250",
      price: 94350.25,
      is_maker: false,
      status: "open",
      sl: 93215.0,
      tp: 96700.0,
    },
    { force: true }
  );
}

export function testErrorNotification() {
  notifyEvent(
    {
      kind: "order_error",
      level: "error",
      symbol: "BTCUSDT",
      ts: Date.now() / 1000,
      msg: "Order rejected: margin check failed — automation paused",
    },
    { force: true }
  );
}
