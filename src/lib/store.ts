"use client";
// Tiny external store. High-frequency data (ticks, book) lives in its own slices so a tick
// re-renders only the components that read that slice, not the whole terminal.
import { useMemo, useSyncExternalStore } from "react";
import { INITIAL_NEURAL_CORE_STATE, type NeuralCoreClientState } from "./neuralCore";

export type Tick = { last?: string; mark?: string; bid?: string; ask?: string; testnet_last?: string; pct24h?: number | null; ts: number };
export type Book = { symbol: string; bids: [number, number][]; asks: [number, number][]; ts: number };
export type Bar = { symbol: string; tf: string; time: number; open: number; high: number; low: number; close: number; volume: number };

export type AuthState = {
  checked: boolean;
  requiresAuth: boolean;
  authenticated: boolean;
  mode: "env_token" | "claimed" | "unclaimed";
  passcodeKind: "pin4" | "passphrase" | "token" | null;
  local: boolean;
  requirePassphrase?: boolean;
};

export type State = {
  auth: AuthState;
  apiError: string | null;
  ov: any | null;
  mon: any | null;
  mkt: any | null;
  decisions: any[];
  latest: Record<string, any>;
  news: { forecasts: any[]; headlines: any[] };
  perf: Record<string, [number, number][]>;
  symbol: string | null;
  tf: string;
  view: "mon" | "eval" | "valid" | "trades" | "news" | "log";
  ticks: Record<string, Tick>;
  book: Book | null;
  socket: { connected: boolean; lastMsg: number; latencyMs: number | null; msgs: number };
  modal:
    | { kind: "decision" | "state" | "keys" | "help" | "info" | "tf" | "universe" | "strategy" | "config"; data?: any }
    | { kind: "confirm"; data: { title: string; message: string; confirmLabel?: string; danger?: boolean; requirePhrase?: string; onConfirm: () => void | Promise<void> } }
    | { kind: "prompt"; data: { title: string; message: string; initialValue?: string; placeholder?: string; min?: number; max?: number; onSubmit: (value: string) => void | Promise<void> } }
    | { kind: "notice"; data: { title: string; message: string; tone?: "ok" | "bad" | "warn" } }
    | null;
  cmdHint: string | null;
  asking: string | null;
  panelCustomized: boolean;
  rev: { trades: number; events: number; eval: number; diagnostics: number };
  neuralCore: NeuralCoreClientState;
};

let state: State = {
  auth: { checked: false, requiresAuth: false, authenticated: true, mode: "unclaimed", passcodeKind: null, local: true, requirePassphrase: false },
  apiError: null,
  ov: null, mon: null, mkt: null, decisions: [], latest: {}, news: { forecasts: [], headlines: [] }, perf: {},
  symbol: null, tf: "5", view: "mon", ticks: {}, book: null,
  socket: { connected: false, lastMsg: 0, latencyMs: null, msgs: 0 }, modal: null, cmdHint: null, asking: null,
  panelCustomized: false,
  rev: { trades: 0, events: 0, eval: 0, diagnostics: 0 },
  neuralCore: INITIAL_NEURAL_CORE_STATE,
};
const listeners = new Set<() => void>();

export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Subscribe to one slice. The selector must return a stable reference (a store field), not a new object. */
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state), () => sel(state));
}

/** The active Binance execution venue (Testnet or Live USDⓈ-M Futures). */
export type VenueInfo = { name: string; label: string; short: string; keysUrl: string; isLive: boolean; demo: boolean; realism: boolean };
export function venueOf(st: any): VenueInfo {
  const name = st?.venue || st?.venue_name || "binance-testnet";
  const isLive = name === "binance";
  return {
    name,
    label: st?.venue_label || (isLive ? "BINANCE FUTURES" : "BINANCE TESTNET"),
    short: isLive ? "LIVE FUTURES" : "TESTNET",
    keysUrl: st?.venue_keys_url || (isLive ? "https://www.binance.com/en/my/settings/api-management" : "https://testnet.binancefuture.com"),
    isLive,
    demo: false,
    realism: !!st?.cost_realism,
  };
}
export function useVenue(): VenueInfo {
  const st = useStore((s) => s.ov?.settings);
  return useMemo(() => venueOf(st), [st]);
}

/** Label of the active classification model ("Kairos", "Jev", ...). */
export function useModelLabel(): string {
  return useStore((s) => s.ov?.kairos?.label) || "Model";
}

export function openConfirm(data: { title: string; message: string; confirmLabel?: string; danger?: boolean; requirePhrase?: string; onConfirm: () => void | Promise<void> }) {
  setState({ modal: { kind: "confirm", data } });
}
export function openPrompt(data: { title: string; message: string; initialValue?: string; placeholder?: string; min?: number; max?: number; onSubmit: (value: string) => void | Promise<void> }) {
  setState({ modal: { kind: "prompt", data } });
}
export function showNotice(title: string, message: string, tone: "ok" | "bad" | "warn" = "bad") {
  setState({ modal: { kind: "notice", data: { title, message, tone } } });
}
export function safeHref(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw, "https://localhost");
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : undefined;
  } catch {
    return undefined;
  }
}

// Bars go straight to the chart (no React render): the chart registers a sink.
type BarSink = (b: Bar) => void;
let barSink: BarSink | null = null;
export const setBarSink = (fn: BarSink | null) => (barSink = fn);
export const pushBar = (b: Bar) => barSink?.(b);
