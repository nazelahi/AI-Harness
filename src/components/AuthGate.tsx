"use client";
import { useState, type FormEvent } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { claimPasscode, loginPasscode } from "@/lib/api";
import { useStore } from "@/lib/store";

export function AuthGate({ onAuthenticated }: { onAuthenticated: () => void }) {
  const mode = useStore((s) => s.auth.mode);
  const isClaim = mode === "unclaimed";
  const [passcode, setPasscode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = passcode.trim();
    if (!clean) {
      setErr("Enter an operator passcode.");
      return;
    }
    if (isClaim) {
      if (clean.length < 8) {
        setErr("Passcode must be at least 8 characters.");
        return;
      }
      if (clean !== confirm.trim()) {
        setErr("Passcodes do not match.");
        return;
      }
    }
    setBusy(true);
    setErr(null);
    try {
      if (isClaim) await claimPasscode(clean);
      else await loginPasscode(clean);
      if (!remember && typeof window !== "undefined") {
        try { localStorage.removeItem("calibrain.authToken"); } catch {}
      }
      setPasscode("");
      setConfirm("");
      onAuthenticated();
    } catch (e2: any) {
      setErr(String(e2?.message || e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="auth-stage">
      <section className="pnl auth-card" aria-label="Operator authentication">
        <div className="ph">
          {isClaim ? <ShieldCheck className="ph-icon" size={16} /> : <Lock className="ph-icon" size={16} />}
          <span className="ph-title">{isClaim ? "Set operator passcode" : "Remote operator authentication"}</span>
          <span className="ph-r">{mode === "env_token" ? "token protected" : isClaim ? "first-time setup" : "protected"}</span>
        </div>
        <form className="pb auth-body" onSubmit={submit}>
          <p className="auth-copy">
            {isClaim
              ? "Remote access requires an operator passcode before trading controls, diagnostics, or keys can be viewed. Choose a strong passcode (at least 8 characters) to claim this terminal."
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
              onChange={(e) => setPasscode(e.target.value)}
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
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter passcode"
              />
            </label>
          )}
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "12px", color: "var(--text-2)", margin: "8px 0 12px", cursor: "pointer" }}>
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} style={{ accentColor: "var(--accent)" }} />
            Remember this device (skip passcode on return)
          </label>
          {err && <div className="keymsg bad" role="alert">{err}</div>}
          <div className="keyactions">
            <button className="btn primary" type="submit" disabled={busy}>
              {busy ? "Verifying…" : isClaim ? "Claim & unlock terminal" : "Unlock terminal"}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
