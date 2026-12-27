"use client";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { refreshAuthStatus } from "@/lib/api";
import { connectSocket, loadDecisions, loadMarket, loadMonitor, loadNeuralCoreSnapshot, loadNews, loadOverview, loadPerf } from "@/lib/data";
import { getState, setState, useStore } from "@/lib/store";
import { Alerts, AppHeader, ControlBar, StatusLine } from "./TopBar";
import { AuthGate } from "./AuthGate";
import { MonitorView } from "./Monitor";
import { Modals } from "./Modals";
import { Tip } from "./Tip";
import { setExpanded } from "./ui";
import { MacOSToastContainer } from "./MacOSToasts";

const EvalView = lazy(() => import("./Views").then((m) => ({ default: m.EvalView })));
const TradesView = lazy(() => import("./Views").then((m) => ({ default: m.TradesView })));
const NewsView = lazy(() => import("./Views").then((m) => ({ default: m.NewsView })));
const LogView = lazy(() => import("./Views").then((m) => ({ default: m.LogView })));
const ValidationView = lazy(() => import("./Validation").then((m) => ({ default: m.ValidationView })));

/** Polls only what has no push channel or falls back when /ws is disconnected. */
function every(
  ms: number,
  fn: () => Promise<unknown>,
  isCancelled: () => boolean,
  opts: { skipWhenWs?: boolean; wsMs?: number } = {}
) {
  let lastRunAt = Date.now();
  const run = (force = false) => {
    if (isCancelled() || document.hidden) return;
    const wsConnected = getState().socket.connected;
    if (opts.skipWhenWs && wsConnected) return;
    if (!force && wsConnected && opts.wsMs && Date.now() - lastRunAt < opts.wsMs) return;
    lastRunAt = Date.now();
    fn().catch(() => {});
  };
  const id = setInterval(() => run(false), ms);
  const onVisibility = () => {
    if (!document.hidden) run(true);
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(id);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

export default function Terminal() {
  const view = useStore((s) => s.view);
  const ready = useStore((s) => !!s.ov);
  const auth = useStore((s) => s.auth);
  const apiError = useStore((s) => s.apiError);
  const [reloadNonce, setReloadNonce] = useState(0);

  const retryConnect = useCallback(() => {
    setState({ apiError: null });
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    refreshAuthStatus()
      .catch(() => {
        if (!cancelled) {
          setState((s) => ({
            auth: { ...s.auth, checked: true },
            apiError: "Unable to reach the trading engine API.",
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [reloadNonce]);

  useEffect(() => {
    if (!auth.checked || (auth.requiresAuth && !auth.authenticated)) return;
    let cancelled = false;
    let stop: (() => void)[] = [];
    const isCancelled = () => cancelled;

    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryMs = 2_000;

    const boot = async () => {
      try {
        await loadOverview();
      } catch (e: any) {
        if (cancelled || e?.authRequired) return;
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!cancelled) void boot();
        }, retryMs);
        retryMs = Math.min(retryMs * 2, 15_000);
        return;
      }
      if (cancelled) return;
      await Promise.all([loadMonitor(), loadMarket(), loadDecisions(), loadPerf(), loadNews(), loadNeuralCoreSnapshot()].map((p) => p.catch(() => {})));
      if (cancelled) return;
      stop = [
        connectSocket(),
        every(10_000, loadOverview, isCancelled, { wsMs: 30_000 }), // settings, budgets (account/settings push via /ws)
        every(5_000, loadMonitor, isCancelled, { wsMs: 20_000 }), // universe map, macro, sparklines (ticks/context push via /ws)
        every(10_000, loadMarket, isCancelled), // state preview + derivatives block (candles/book are pushed)
        every(30_000, loadPerf, isCancelled),
        every(15_000, loadNews, isCancelled, { wsMs: 45_000 }),
        every(60_000, loadDecisions, isCancelled, { skipWhenWs: true }), // decision/probe/labels all push via /ws
      ];
    };

    void boot();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      stop.forEach((f) => f());
      stop = [];
    };
  }, [auth.checked, auth.requiresAuth, auth.authenticated, reloadNonce]);

  const locked = auth.checked && auth.requiresAuth && !auth.authenticated;

  useEffect(() => {
    if (document.body.classList.contains("has-expanded") || document.querySelector(".pnl.expanded")) {
      setExpanded(null);
    }
  }, [view, locked]);

  useEffect(() => () => {
    if (document.body.classList.contains("has-expanded") || document.querySelector(".pnl.expanded")) {
      setExpanded(null);
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dialogOpen = !!document.querySelector("dialog[open]");
      if (e.key === "Escape" && !dialogOpen && (document.body.classList.contains("has-expanded") || document.querySelector(".pnl.expanded"))) {
        e.preventDefault();
        setExpanded(null);
        return;
      }
      if (dialogOpen) return;
      const tag = (document.activeElement as HTMLElement | null)?.tagName || "";
      if (/INPUT|SELECT|TEXTAREA/.test(tag)) return;
      const fk = ({ F1: "mon", F2: "eval", F3: "trades", F4: "news", F5: "log", F6: "valid" } as const)[e.key as "F1"];
      if (fk) {
        e.preventDefault();
        setState({ view: fk });
        return;
      }
      if (e.key === "/" || e.key === "`") {
        e.preventDefault();
        (document.getElementById("cmd") as HTMLInputElement | null)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <>
      <AppHeader />
      {!locked && <ControlBar />}
      {!locked && <Alerts onRetry={retryConnect} />}
      {locked ? (
        <AuthGate onAuthenticated={() => setReloadNonce((n) => n + 1)} />
      ) : ready ? (
        <>
          <MonitorView hidden={view !== "mon"} />
          <Suspense fallback={<div className="empty">Loading view…</div>}>
            {view === "eval" && <EvalView />}
            {view === "valid" && <ValidationView />}
            {view === "trades" && <TradesView />}
            {view === "news" && <NewsView />}
            {view === "log" && <LogView />}
          </Suspense>
        </>
      ) : apiError ? (
        <div className="empty">
          <p className="dn" style={{ marginBottom: 10 }}>{apiError}</p>
          <button type="button" className="btn primary" onClick={retryConnect}>Retry connection</button>
        </div>
      ) : (
        <div className="empty">Connecting to the harness engine…</div>
      )}
      <div className="expand-backdrop" onClick={() => setExpanded(null)} aria-hidden="true" />
      <StatusLine />
      <Modals />
      <Tip />
      <MacOSToastContainer />
    </>
  );
}
