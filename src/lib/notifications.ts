"use client";

import { sound } from "./sound";
import { selectSymbol } from "./data";
import { openDecision } from "@/components/Monitor";
import { setState } from "./store";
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
  action?: "long" | "short" | "flat" | "buy" | "sell" | "maker" | "close" | string;
  headline: string;
  details: ToastDetail[];
  reason?: string;
  ts: number;
  duration: number; // in milliseconds
  remainingMs: number;
  paused: boolean;
  onClick?: () => void;
};

let toasts: MacOSToast[] = [];
const listeners = new Set<() => void>();
const recentIds = new Set<string>();

function notifyChange() {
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

// Timer tick every 100ms for smooth progress bar countdown and auto-dismiss
if (typeof window !== "undefined") {
  setInterval(() => {
    let changed = false;
    const now = Date.now();
    toasts = toasts.filter((t) => {
      if (t.paused) return true;
      t.remainingMs -= 100;
      if (t.remainingMs <= 0) {
        changed = true;
        return false;
      }
      return true;
    });
    if (changed) notifyChange();
  }, 100);
}

function recordRecent(key: string, ttlMs = 4000): boolean {
  if (recentIds.has(key)) return false;
  recentIds.add(key);
  setTimeout(() => recentIds.delete(key), ttlMs);
  return true;
}

/**
 * Trigger Signal Notification + macOS Chime
 */
export function notifySignal(dec: any) {
  if (!dec || !dec.symbol) return;
  const dedupKey = `sig_${dec.id || ""}_${dec.symbol}_${dec.action}_${Math.floor((dec.ts || Date.now() / 1000) / 10)}`;
  if (!recordRecent(dedupKey)) return;

  const action = (dec.action || "flat").toLowerCase();
  const symbol = dec.symbol;

  // Play macOS Signal Glass Chime
  sound.playSignalSound(action);

  // Compute metrics
  const isUp = action === "long";
  const isDn = action === "short";
  const slPct = dec.sl_bp ? dec.sl_bp / 100 : null;
  const tpPct = dec.tp_bp ? dec.tp_bp / 100 : null;
  const evVal = isUp ? dec.ev_long_r : isDn ? dec.ev_short_r : Math.max(dec.ev_long_r || 0, dec.ev_short_r || 0);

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
    tag: "GEMINI SIGNAL",
    title: `${short(symbol)} · ${action.toUpperCase()}`,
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
export function notifyTrade(tr: any) {
  if (!tr || !tr.symbol) return;
  const dedupKey = `trd_${tr.id || ""}_${tr.order_id || ""}_${tr.symbol}_${tr.status || "open"}`;
  if (!recordRecent(dedupKey)) return;

  const isClosed = tr.status === "closed" || tr.close_reason;
  const action = tr.side ? tr.side.toLowerCase() : "buy";
  const isMaker = !!tr.is_maker;

  // Play macOS Trade Execution Chime
  sound.playTradeSound(isClosed ? "close" : "open");

  const details: ToastDetail[] = [];
  if (tr.qty) {
    details.push({ label: "Qty", value: String(tr.qty) });
  }
  if (tr.price || tr.entry_price) {
    details.push({ label: "Price", value: px(tr.price || tr.entry_price) });
  }
  if (isClosed && tr.pnl_usdt != null) {
    const pnl = Number(tr.pnl_usdt);
    details.push({
      label: "PnL",
      value: `${pnl >= 0 ? "+" : ""}$${usd(pnl)}`,
      tone: pnl >= 0 ? "up" : "dn",
    });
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
    tag: "AUTO TRADE TRIGGERED",
    title: `${short(tr.symbol)} · ${isClosed ? "CLOSED" : action.toUpperCase()}`,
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
 * Handle server events (e.g. trade_open, trade_close, maker_fallback)
 */
export function notifyEvent(ev: any) {
  if (!ev) return;
  if (ev.kind === "trade_open" || ev.kind === "maker_fallback") {
    const dedupKey = `ev_${ev.kind}_${ev.symbol}_${Math.floor((ev.ts || Date.now() / 1000) / 3)}`;
    if (!recordRecent(dedupKey)) return;
    sound.playTradeSound("open");
    const toast: MacOSToast = {
      id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "trade",
      tag: "AUTO TRADE",
      title: `${short(ev.symbol || "BTCUSDT")} · ORDER FILLED`,
      symbol: ev.symbol,
      action: "buy",
      headline: ev.msg || "Auto-trade order executed",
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
  } else if (ev.kind === "trade_close") {
    const dedupKey = `ev_${ev.kind}_${ev.symbol}_${Math.floor((ev.ts || Date.now() / 1000) / 3)}`;
    if (!recordRecent(dedupKey)) return;
    sound.playTradeSound("close");
    const toast: MacOSToast = {
      id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: "trade",
      tag: "POSITION CLOSED",
      title: `${short(ev.symbol || "BTCUSDT")} · POSITION EXIT`,
      symbol: ev.symbol,
      action: "close",
      headline: ev.msg || "Position closed",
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
  }
}

/**
 * Interactive test triggers for user verification
 */
export function testSignalNotification(action: "long" | "short" = "long") {
  notifySignal({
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
  });
}

export function testTradeNotification() {
  notifyTrade({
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
  });
}
