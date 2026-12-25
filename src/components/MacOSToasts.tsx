"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Bell,
  ChevronRight,
  Minus,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
  Zap,
} from "lucide-react";
import {
  clearAllToasts,
  dismissToast,
  getNotifyFlatSignals,
  getNotifyScope,
  getSignalDirectionFilter,
  getToasts,
  MacOSToast,
  NotifyScope,
  pauseAllToasts,
  resumeAllToasts,
  setNotifyFlatSignals,
  setNotifyScope,
  setSignalDirectionFilter,
  SignalDirectionFilter,
  subscribeToasts,
  testErrorNotification,
  testSignalNotification,
  testTradeNotification,
} from "@/lib/notifications";
import { sound } from "@/lib/sound";
import { CoinLogo } from "./ui";

function formatToastAge(ts: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 5) return "now";
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  return `${Math.floor(min / 60)}h`;
}

export function MacOSToastContainer() {
  const [toasts, setToasts] = useState<MacOSToast[]>([]);
  const [soundEnabled, setSoundEnabled] = useState(sound.isEnabled());

  useEffect(() => {
    setToasts(getToasts());
    const unsubToasts = subscribeToasts(() => setToasts([...getToasts()]));
    const unsubSound = sound.subscribe(() => setSoundEnabled(sound.isEnabled()));
    return () => {
      unsubToasts();
      unsubSound();
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      className="macos-toast-stack"
      onMouseEnter={pauseAllToasts}
      onMouseLeave={resumeAllToasts}
      aria-live="polite"
    >
      <div className="macos-toast-header-bar">
        <span className="macos-stack-title">
          <Bell size={13} strokeWidth={2} aria-hidden="true" />
          <span>Notifications ({toasts.length})</span>
        </span>
        <div className="macos-stack-actions">
          <button
            type="button"
            className={`macos-sound-btn ${soundEnabled ? "on" : "off"}`}
            onClick={() => sound.toggle()}
            title={soundEnabled ? "Sound enabled (click to mute)" : "Sound muted (click to enable)"}
            aria-label={soundEnabled ? "Mute alert sounds" : "Enable alert sounds"}
          >
            {soundEnabled ? <Volume2 size={13} aria-hidden="true" /> : <VolumeX size={13} aria-hidden="true" />}
          </button>
          {toasts.length > 1 && (
            <button
              type="button"
              className="macos-clear-all-btn"
              onClick={clearAllToasts}
              title="Clear all notifications"
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      <div className="macos-toast-list">
        {toasts.map((toast) => (
          <ToastCard key={toast.id} toast={toast} />
        ))}
      </div>
    </div>
  );
}

function ToastCard({ toast }: { toast: MacOSToast }) {
  const isUp = toast.action === "long" || toast.action === "buy";
  const isDn = toast.action === "short" || toast.action === "sell" || toast.type === "error";
  const isErr = toast.type === "error";
  const isTrade = toast.type === "trade";
  const progressPct = toast.duration > 0 ? Math.max(0, Math.min(100, (toast.remainingMs / toast.duration) * 100)) : 0;

  const Icon = isErr ? AlertTriangle : isTrade ? Zap : isUp ? TrendingUp : toast.action === "short" || toast.action === "sell" ? TrendingDown : Minus;

  const progressTone = isErr ? "dn" : isUp ? "up" : isDn ? "dn" : "trade";

  return (
    <div
      className={`macos-toast-card macos-toast-${toast.type} ${isUp ? "act-up" : isDn ? "act-dn" : "act-flat"}${toast.onClick ? " clickable" : ""}`}
      tabIndex={toast.onClick ? 0 : undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest(".macos-toast-close")) return;
        toast.onClick?.();
      }}
      onKeyDown={(e) => {
        if (!toast.onClick) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toast.onClick();
        }
      }}
      role={isErr ? "alert" : "status"}
    >
      {/* Top Header Row in macOS style */}
      <div className="macos-toast-head">
        <div className="macos-toast-app">
          <span className={`macos-app-icon${isErr ? " err" : ""}`}>
            <Icon size={12} strokeWidth={2.4} aria-hidden="true" />
          </span>
          <span className="macos-app-name">AI HARNESS</span>
          <span className="macos-app-tag">· {toast.tag}</span>
        </div>
        <div className="macos-toast-meta">
          <span className="macos-toast-time">{toast.paused ? "paused" : formatToastAge(toast.ts)}</span>
          <button
            type="button"
            className="macos-toast-close"
            onClick={(e) => {
              e.stopPropagation();
              dismissToast(toast.id);
            }}
            aria-label="Dismiss notification"
          >
            <X size={12} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Main Content Body */}
      <div className="macos-toast-body">
        <div className="macos-toast-left">
          {toast.symbol ? (
            <div className="macos-coin-wrap">
              <CoinLogo symbol={toast.symbol} size={28} />
            </div>
          ) : (
            <div className={`macos-badge-icon ${isUp ? "up" : isDn ? "dn" : "flat"}`}>
              <Icon size={16} strokeWidth={2} aria-hidden="true" />
            </div>
          )}
        </div>

        <div className="macos-toast-content">
          <div className="macos-toast-title-row">
            <span className="macos-toast-title">{toast.title}</span>
            {toast.action && (
              <span className={`macos-action-pill ${isUp ? "up" : isDn ? "dn" : "flat"}`}>
                {toast.action.toUpperCase()}
              </span>
            )}
          </div>

          <div className="macos-toast-headline">{toast.headline}</div>

          {toast.details.length > 0 && (
            <div className="macos-toast-pills">
              {toast.details.map((d, i) => (
                <div key={i} className={`macos-detail-pill tone-${d.tone || "normal"}`}>
                  <span className="pill-lbl">{d.label}</span>
                  <span className="pill-val">{d.value}</span>
                </div>
              ))}
            </div>
          )}

          {toast.reason && <div className="macos-toast-reason">{toast.reason}</div>}
        </div>

        {toast.onClick && (
          <div className="macos-toast-arrow" title="Inspect">
            <ChevronRight size={15} strokeWidth={2} aria-hidden="true" />
          </div>
        )}
      </div>

      {/* Countdown Progress Bar */}
      <div className="macos-toast-progress">
        <div
          className={`macos-progress-bar ${progressTone}`}
          style={{ width: `${progressPct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Quick Audio & Alert Controls Widget for ControlBar
 */
export function SoundControls() {
  const [enabled, setEnabled] = useState(sound.isEnabled());
  const [volume, setVolume] = useState(sound.getVolume());
  const [notifyFlat, setNotifyFlat] = useState(getNotifyFlatSignals());
  const [scope, setScope] = useState<NotifyScope>(getNotifyScope());
  const [direction, setDirection] = useState<SignalDirectionFilter>(getSignalDirectionFilter());
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const unsubSound = sound.subscribe(() => {
      setEnabled(sound.isEnabled());
      setVolume(sound.getVolume());
    });
    const unsubToasts = subscribeToasts(() => {
      setNotifyFlat(getNotifyFlatSignals());
      setScope(getNotifyScope());
      setDirection(getSignalDirectionFilter());
    });
    return () => {
      unsubSound();
      unsubToasts();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="sound-ctl-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`btn sm sound-toggle-btn ${enabled ? "sound-on" : "sound-off"}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        data-tip={enabled ? "Audio & notifications active (click for options)" : "Audio muted (click for options)"}
        aria-label="Sound and notification settings"
      >
        {enabled ? <Volume2 size={14} strokeWidth={1.8} aria-hidden="true" /> : <VolumeX size={14} strokeWidth={1.8} aria-hidden="true" />}
        <span>{enabled ? "Sound on" : "Muted"}</span>
      </button>

      {open && (
        <div className="sound-popover" role="dialog" aria-label="Audio and alert notifications">
          <div className="sound-popover-title">
            <Sparkles size={14} aria-hidden="true" />
            <b>Audio &amp; Alert Notifications</b>
          </div>

          <div className="sound-popover-row">
            <span>In-app sound chimes</span>
            <button
              type="button"
              className={`mini ${enabled ? "on primary" : ""}`}
              onClick={() => {
                sound.resume();
                sound.toggle();
              }}
            >
              {enabled ? "Enabled" : "Muted"}
            </button>
          </div>

          <div className="sound-popover-row">
            <span>Chime volume</span>
            <div className="sound-vol-ctl">
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(volume * 100)}
                disabled={!enabled}
                aria-label="Chime volume"
                onChange={(e) => {
                  sound.resume();
                  sound.setVolume(Number(e.target.value) / 100);
                }}
              />
              <span className="sound-vol-pct">{Math.round(volume * 100)}%</span>
            </div>
          </div>

          <div className="sound-popover-row">
            <span>Alert filter</span>
            <div className="seg sound-seg" role="group" aria-label="Alert filter">
              <button
                type="button"
                className={scope === "signals_only" ? "on" : ""}
                onClick={() => setNotifyScope("signals_only")}
                title="Show only Long and Short signals (hide flat, order updates, and events)"
              >
                Signals only
              </button>
              <button
                type="button"
                className={scope === "all" ? "on" : ""}
                onClick={() => setNotifyScope("all")}
                title="Show signals plus trade fills and risk alerts"
              >
                All alerts
              </button>
            </div>
          </div>

          <div className="sound-popover-row">
            <span>Signal side</span>
            <div className="seg sound-seg" role="group" aria-label="Signal direction filter">
              <button
                type="button"
                className={direction === "both" ? "on" : ""}
                onClick={() => setSignalDirectionFilter("both")}
              >
                Long &amp; Short
              </button>
              <button
                type="button"
                className={direction === "long" ? "on" : ""}
                onClick={() => setSignalDirectionFilter("long")}
              >
                Long
              </button>
              <button
                type="button"
                className={direction === "short" ? "on" : ""}
                onClick={() => setSignalDirectionFilter("short")}
              >
                Short
              </button>
            </div>
          </div>

          {scope === "all" && (
            <div className="sound-popover-row">
              <span>Neutral (flat) signals</span>
              <button
                type="button"
                className={`mini ${notifyFlat ? "on primary" : ""}`}
                onClick={() => setNotifyFlatSignals(!notifyFlat)}
              >
                {notifyFlat ? "Shown" : "Hidden"}
              </button>
            </div>
          )}

          <div className="sound-popover-divider" />

          <div className="sound-popover-tests">
            <span className="sound-test-label">Test alerts:</span>
            <div className="sound-test-buttons">
              <button
                type="button"
                className="mini"
                onClick={() => {
                  sound.resume();
                  testSignalNotification("long");
                }}
                title="Play Long signal chime & test macOS toast"
              >
                <TrendingUp size={12} className="up" aria-hidden="true" /> Long Signal
              </button>
              <button
                type="button"
                className="mini"
                onClick={() => {
                  sound.resume();
                  testSignalNotification("short");
                }}
                title="Play Short signal chime & test macOS toast"
              >
                <TrendingDown size={12} className="dn" aria-hidden="true" /> Short Signal
              </button>
              <button
                type="button"
                className="mini"
                onClick={() => {
                  sound.resume();
                  testTradeNotification();
                }}
                title="Play Auto-trade execution chime & test macOS toast"
              >
                <Zap size={12} className="amb" aria-hidden="true" /> Auto Trade
              </button>
              <button
                type="button"
                className="mini"
                onClick={() => {
                  sound.resume();
                  testErrorNotification();
                }}
                title="Play Error alert chime & test macOS toast"
              >
                <AlertTriangle size={12} className="dn" aria-hidden="true" /> Error Alert
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
