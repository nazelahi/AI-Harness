"use client";
import { useCallback, useEffect, useState } from "react";
import { refreshAuthStatus } from "@/lib/api";
import { connectSocket, loadDecisions, loadMarket, loadMonitor, loadNeuralCoreSnapshot, loadNews, loadOverview, loadPerf } from "@/lib/data";
import { setState, useStore } from "@/lib/store";
import { Alerts, AppHeader, ControlBar, StatusLine } from "./TopBar";
import { AuthGate } from "./AuthGate";
import { MonitorView } from "./Monitor";
import { EvalView, LogView, NewsView, TradesView } from "./Views";
import { Modals } from "./Modals";
import { ValidationView } from "./Validation";
import { Tip } from "./Tip";
import { setExpanded } from "./ui";
import { MacOSToastContainer } from "./MacOSToasts";

/** Polls only what has no push channel; everything that moves arrives over /ws. */
function every(ms: number, fn: () => Promise<unknown>, isCancelled: () => boolean) {
  const run = () => {
    if (!isCancelled() && !document.hidden) fn().catch(() => {});
  };
  const id = setInterval(run, ms);
  const onVisibility = () => {
    if (!document.hidden) run();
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

    (async () => {
      try {
        await loadOverview();
      } catch {
        return;
      }
      if (cancelled) return;
      await Promise.all([loadMonitor(), loadMarket(), loadDecisions(), loadPerf(), loadNews(), loadNeuralCoreSnapshot()].map((p) => p.catch(() => {})));
      if (cancelled) return;
      stop = [
        connectSocket(),
        every(10_000, loadOverview, isCancelled), // settings, budgets, labelled count (account itself is pushed)
        every(5_000, loadMonitor, isCancelled), // universe map, macro, tape, headlines, sparklines (ticks are pushed)
        every(10_000, loadMarket, isCancelled), // state preview + derivatives block (candles/book are pushed)
        every(30_000, loadPerf, isCancelled),
        every(15_000, loadNews, isCancelled),
        every(60_000, loadDecisions, isCancelled), // labels land in the background
      ];
    })();

    return () => {
      cancelled = true;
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
          {view === "eval" && <EvalView />}
          {view === "valid" && <ValidationView />}
          {view === "trades" && <TradesView />}
          {view === "news" && <NewsView />}
          {view === "log" && <LogView />}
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
