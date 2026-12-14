"use client";

import { useEffect, useState } from "react";
import {
  Bell,
  CheckCircle2,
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
  getToasts,
  MacOSToast,
  pauseAllToasts,
  resumeAllToasts,
  subscribeToasts,
  testSignalNotification,
  testTradeNotification,
} from "@/lib/notifications";
import { sound } from "@/lib/sound";
import { CoinLogo } from "./ui";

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
          <Bell size={13} strokeWidth={2} />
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
            {soundEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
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
  const isDn = toast.action === "short" || toast.action === "sell";
  const isTrade = toast.type === "trade";
  const progressPct = Math.max(0, Math.min(100, (toast.remainingMs / toast.duration) * 100));

  const Icon = isTrade ? Zap : isUp ? TrendingUp : isDn ? TrendingDown : Minus;

  return (
    <div
      className={`macos-toast-card macos-toast-${toast.type} ${isUp ? "act-up" : isDn ? "act-dn" : "act-flat"}`}
      onClick={(e) => {
        // If user clicked close button, don't trigger card action
        if ((e.target as HTMLElement).closest(".macos-toast-close")) return;
        toast.onClick?.();
      }}
      role="alert"
    >
      {/* Top Header Row in macOS style */}
      <div className="macos-toast-head">
        <div className="macos-toast-app">
          <span className="macos-app-icon">
            <Icon size={12} strokeWidth={2.4} />
          </span>
          <span className="macos-app-name">CALIBRAIN</span>
          <span className="macos-app-tag">· {toast.tag}</span>
        </div>
        <div className="macos-toast-meta">
          <span className="macos-toast-time">now</span>
          <button
            type="button"
            className="macos-toast-close"
            onClick={(e) => {
              e.stopPropagation();
              dismissToast(toast.id);
            }}
            aria-label="Dismiss notification"
          >
            <X size={12} strokeWidth={2.2} />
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
              <Icon size={16} strokeWidth={2} />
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

        <div className="macos-toast-arrow" title="Inspect">
          <ChevronRight size={15} strokeWidth={2} />
        </div>
      </div>

      {/* Countdown Progress Bar */}
      <div className="macos-toast-progress">
        <div
          className={`macos-progress-bar ${isUp ? "up" : isDn ? "dn" : "trade"}`}
          style={{ width: `${progressPct}%` }}
        />
      </div>
    </div>
  );
}

/**
 * Quick Audio & Alert Controls Widget for ControlBar / TopBar
 */
export function SoundControls() {
  const [enabled, setEnabled] = useState(sound.isEnabled());
  const [open, setOpen] = useState(false);

  useEffect(() => {
    return sound.subscribe(() => setEnabled(sound.isEnabled()));
  }, []);

  return (
    <div className="sound-ctl-wrap">
      <button
        type="button"
        className={`btn sm sound-toggle-btn ${enabled ? "sound-on" : "sound-off"}`}
        onClick={() => setOpen(!open)}
        data-tip={enabled ? "Audio & notifications active (click for options)" : "Audio muted (click for options)"}
        aria-label="Sound notification settings"
      >
        {enabled ? <Volume2 size={14} strokeWidth={1.8} /> : <VolumeX size={14} strokeWidth={1.8} />}
        <span>{enabled ? "Sound on" : "Muted"}</span>
      </button>

      {open && (
        <div className="sound-popover" onMouseLeave={() => setOpen(false)}>
          <div className="sound-popover-title">
            <Sparkles size={14} />
            <b>Audio &amp; Alert Notifications</b>
          </div>

          <div className="sound-popover-row">
            <span>In-app sound chimes</span>
            <button
              type="button"
              className={`mini ${enabled ? "on primary" : ""}`}
              onClick={() => sound.toggle()}
            >
              {enabled ? "Enabled" : "Muted"}
            </button>
          </div>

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
                <TrendingUp size={12} className="up" /> Long Signal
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
                <TrendingDown size={12} className="dn" /> Short Signal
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
                <Zap size={12} className="amb" /> Auto Trade
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
