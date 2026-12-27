"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Delete, Eye, EyeOff, Lock, ShieldCheck } from "lucide-react";
import { claimPasscode, loginPasscode } from "@/lib/api";
import { useStore } from "@/lib/store";

const KEYPAD = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "CLR", "0", "DEL"] as const;

export function AuthGate({ onAuthenticated }: { onAuthenticated: () => void }) {
  const mode = useStore((s) => s.auth.mode);
  const passcodeKind = useStore((s) => s.auth.passcodeKind);
  const requirePassphrase = useStore((s) => Boolean(s.auth.requirePassphrase));
  const isClaim = mode === "unclaimed";

  const [usePin4, setUsePin4] = useState(() => !requirePassphrase && mode !== "env_token" && passcodeKind !== "passphrase");
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [claimStep, setClaimStep] = useState<"enter" | "confirm">("enter");
  const [showDigits, setShowDigits] = useState(false);

  const [passcode, setPasscode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  const pinInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const claimTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearClaimTimer = useCallback(() => {
    if (claimTimerRef.current) {
      clearTimeout(claimTimerRef.current);
      claimTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearClaimTimer, [clearClaimTimer]);

  useEffect(() => {
    if (requirePassphrase || mode === "env_token" || passcodeKind === "passphrase") {
      setUsePin4(false);
    } else if (passcodeKind === "pin4" || mode === "unclaimed") {
      setUsePin4(true);
    }
  }, [mode, passcodeKind, requirePassphrase]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setInterval(() => setCooldown((c) => (c > 1 ? c - 1 : 0)), 1000);
    return () => clearInterval(t);
  }, [cooldown]);

  const submitValue = useCallback(
    async (raw: string, claiming: boolean) => {
      if (submittingRef.current) return;
      submittingRef.current = true;
      setBusy(true);
      setErr(null);
      try {
        if (claiming) await claimPasscode(raw);
        else await loginPasscode(raw);
        setPin("");
        setConfirmPin("");
        setPasscode("");
        setConfirm("");
        setClaimStep("enter");
        onAuthenticated();
      } catch (e2: any) {
        const retrySec = Number(e2?.retryAfterSec || 0);
        if (retrySec > 0) setCooldown(retrySec);
        setErr(String(e2?.message || e2));
        if (claiming) {
          setConfirmPin("");
        } else {
          setPin("");
        }
      } finally {
        submittingRef.current = false;
        setBusy(false);
      }
    },
    [onAuthenticated]
  );

  const activePin = isClaim && claimStep === "confirm" ? confirmPin : pin;

  const setActiveDigits = useCallback(
    (nextRaw: string) => {
      const digits = nextRaw.replace(/\D/g, "").slice(0, 4);
      setErr(null);

      if (isClaim) {
        clearClaimTimer();
        if (claimStep === "enter") {
          setPin(digits);
          if (digits.length === 4) {
            claimTimerRef.current = setTimeout(() => {
              claimTimerRef.current = null;
              setClaimStep("confirm");
              setConfirmPin("");
            }, 130);
          }
        } else {
          setConfirmPin(digits);
          if (digits.length === 4) {
            if (digits !== pin) {
              claimTimerRef.current = setTimeout(() => {
                claimTimerRef.current = null;
                setErr("PINs do not match — re-enter confirmation.");
                setConfirmPin("");
              }, 120);
            } else {
              void submitValue(digits, true);
            }
          }
        }
        return;
      }

      setPin(digits);
      if (digits.length === 4 && cooldown <= 0) {
        void submitValue(digits, false);
      }
    },
    [claimStep, clearClaimTimer, cooldown, isClaim, pin, submitValue]
  );

  const pressKey = useCallback(
    (k: (typeof KEYPAD)[number]) => {
      if (busy || cooldown > 0) return;
      if (k === "CLR") {
        clearClaimTimer();
        setErr(null);
        if (isClaim && claimStep === "confirm") setConfirmPin("");
        else setPin("");
        return;
      }
      if (k === "DEL") {
        clearClaimTimer();
        setErr(null);
        if (isClaim && claimStep === "confirm") {
          if (confirmPin.length > 0) setConfirmPin(confirmPin.slice(0, -1));
          else {
            setClaimStep("enter");
            setPin((p) => p.slice(0, -1));
          }
        } else {
          setPin((p) => p.slice(0, -1));
        }
        return;
      }
      if (activePin.length < 4) {
        setActiveDigits(activePin + k);
      }
    },
    [activePin, busy, claimStep, clearClaimTimer, confirmPin, cooldown, isClaim, setActiveDigits]
  );

  const submitPassphrase = async (e: FormEvent) => {
    e.preventDefault();
    const clean = passcode.trim();
    if (!clean) {
      setErr("Enter an operator passcode.");
      return;
    }
    if (isClaim) {
      if (requirePassphrase) {
        if (clean.length < 8) {
          setErr("Operator passphrase must be at least 8 characters.");
          return;
        }
      } else if (!/^\d{4}$/.test(clean) && clean.length < 8) {
        setErr("Use a 4-digit PIN or at least 8 characters.");
        return;
      }
      if (clean !== confirm.trim()) {
        setErr("Passcodes do not match.");
        return;
      }
    }
    await submitValue(clean, isClaim);
  };

  const titleText = isClaim
    ? usePin4
      ? "Set 4-digit operator PIN"
      : "Set operator passcode"
    : "Remote operator authentication";

  const badgeText =
    mode === "env_token"
      ? "token protected"
      : isClaim
        ? "first-time setup"
        : usePin4
          ? "4-digit PIN"
          : "protected";

  return (
    <main className="auth-stage">
      <section className="pnl auth-card" aria-label="Operator authentication">
        <div className="ph">
          {isClaim ? <ShieldCheck className="ph-icon" size={16} /> : <Lock className="ph-icon" size={16} />}
          <span className="ph-title">{titleText}</span>
          <span className="ph-r">{badgeText}</span>
        </div>

        {usePin4 && mode !== "env_token" ? (
          <div className="pb auth-body">
            <p className="auth-copy">
              {isClaim
                ? claimStep === "enter"
                  ? "Choose a 4-digit numeric PIN to lock remote trading controls, diagnostics, and keys."
                  : "Re-enter the same 4-digit PIN to confirm setup."
                : "Enter your 4-digit operator PIN to unlock this remote trading session."}
            </p>

            {isClaim && (
              <div className="pin-stepbar">
                <span className={claimStep === "enter" ? "on" : "done"}>1. Enter PIN</span>
                <span className="pin-step-sep">·</span>
                <span className={claimStep === "confirm" ? "on" : ""}>2. Confirm PIN</span>
                {claimStep === "confirm" && (
                  <button
                    type="button"
                    className="pin-link ml-auto"
                    onClick={() => {
                      clearClaimTimer();
                      setClaimStep("enter");
                      setConfirmPin("");
                      setPin("");
                      setErr(null);
                      pinInputRef.current?.focus();
                    }}
                  >
                    <ArrowLeft size={12} /> Change PIN
                  </button>
                )}
              </div>
            )}

            <div
              className={`pin-stage${err ? " has-err" : ""}`}
              onClick={() => pinInputRef.current?.focus()}
            >
              <input
                ref={pinInputRef}
                className="pin-hidden-input"
                type={showDigits ? "text" : "password"}
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete={isClaim ? "new-password" : "one-time-code"}
                maxLength={4}
                aria-label={isClaim && claimStep === "confirm" ? "Confirm 4-digit PIN" : "4-digit operator PIN"}
                value={activePin}
                disabled={busy || cooldown > 0}
                onChange={(e) => setActiveDigits(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Backspace" && activePin.length === 0 && isClaim && claimStep === "confirm") {
                    e.preventDefault();
                    clearClaimTimer();
                    setClaimStep("enter");
                    setPin((p) => p.slice(0, -1));
                  } else if (e.key === "Escape") {
                    pressKey("CLR");
                  }
                }}
                autoFocus
              />

              <div className="pin-boxes" role="group" aria-label="PIN digits">
                {[0, 1, 2, 3].map((idx) => {
                  const char = activePin[idx];
                  const active = idx === Math.min(activePin.length, 3) && activePin.length < 4 && !busy && cooldown <= 0;
                  return (
                    <div
                      key={idx}
                      className={`pin-cell${char ? " filled" : ""}${active ? " active" : ""}`}
                    >
                      {char ? (showDigits ? char : <span className="pin-dot" />) : <span className="pin-dash" />}
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="pin-eye"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowDigits((v) => !v);
                  }}
                  aria-label={showDigits ? "Hide digits" : "Show digits"}
                  title={showDigits ? "Hide digits" : "Show digits"}
                >
                  {showDigits ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            </div>

            <div className="pin-keypad" role="group" aria-label="Numeric keypad">
              {KEYPAD.map((k) => {
                const isAction = k === "CLR" || k === "DEL";
                return (
                  <button
                    key={k}
                    type="button"
                    className={`pin-key${isAction ? " fn" : ""}`}
                    disabled={busy || cooldown > 0}
                    onClick={() => pressKey(k)}
                    aria-label={k === "DEL" ? "Backspace" : k === "CLR" ? "Clear" : `Digit ${k}`}
                  >
                    {k === "DEL" ? <Delete size={16} strokeWidth={1.7} /> : k === "CLR" ? "Clear" : k}
                  </button>
                );
              })}
            </div>

            {err && (
              <div className="keymsg bad mt-2_5" role="alert">
                {cooldown > 0 ? `Too many failed attempts — retry in ${cooldown}s` : err}
              </div>
            )}

            <div className="pin-footer">
              <span className="text-xs-muted">
                {busy
                  ? "Verifying…"
                  : cooldown > 0
                    ? `Locked for ${cooldown}s`
                    : "Session stays in browser memory only"}
              </span>
              <button
                type="button"
                className="pin-link"
                onClick={() => {
                  clearClaimTimer();
                  setUsePin4(false);
                  if (cooldown <= 0) setErr(null);
                  setPin("");
                  setConfirmPin("");
                  setPasscode("");
                  setConfirm("");
                  setClaimStep("enter");
                }}
              >
                Use text passcode instead
              </button>
            </div>
          </div>
        ) : (
          <form className="pb auth-body" onSubmit={submitPassphrase}>
            <p className="auth-copy">
              {isClaim
                ? requirePassphrase
                  ? "Remote access requires a strong operator passphrase (at least 8 characters) before trading controls, diagnostics, or keys can be viewed."
                  : "Remote access requires an operator passcode before trading controls, diagnostics, or keys can be viewed. Choose a strong passcode (at least 8 characters) or switch to a 4-digit PIN."
                : mode === "env_token"
                  ? "Enter the configured operator access token to unlock this remote session."
                  : "Enter your operator passcode to unlock the trading terminal."}
            </p>
            <label className="fld">
              {mode === "env_token" ? "Access token" : "Operator passcode"}
              <input
                type="password"
                autoComplete={isClaim ? "new-password" : "current-password"}
                value={passcode}
                disabled={busy || cooldown > 0}
                onChange={(e) => {
                  setPasscode(e.target.value);
                  if (err && cooldown <= 0) setErr(null);
                }}
                placeholder={isClaim ? "Minimum 8 characters" : "Enter passcode"}
                autoFocus
              />
            </label>
            {isClaim && (
              <label className="fld">
                Confirm passcode
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  disabled={busy || cooldown > 0}
                  onChange={(e) => {
                    setConfirm(e.target.value);
                    if (err && cooldown <= 0) setErr(null);
                  }}
                  placeholder="Re-enter passcode"
                />
              </label>
            )}
            {err && (
              <div className="keymsg bad" role="alert">
                {cooldown > 0 ? `Too many failed attempts — retry in ${cooldown}s` : err}
              </div>
            )}
            <div className="keyactions justify-between items-center">
              <button className="btn primary" type="submit" disabled={busy || cooldown > 0}>
                {busy ? "Verifying…" : cooldown > 0 ? `Locked (${cooldown}s)` : isClaim ? "Claim & unlock terminal" : "Unlock terminal"}
              </button>
              {mode !== "env_token" && !requirePassphrase && (
                <button
                  type="button"
                  className="pin-link"
                  onClick={() => {
                    setUsePin4(true);
                    if (cooldown <= 0) setErr(null);
                    setPasscode("");
                    setConfirm("");
                    setPin("");
                    setConfirmPin("");
                    setClaimStep("enter");
                  }}
                >
                  Use 4-digit PIN keypad
                </button>
              )}
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
