"use client";
import { useEffect, useState } from "react";
import { api, changePasscode, post } from "@/lib/api";
import { loadOverview } from "@/lib/data";
import { fx } from "@/lib/format";
import { useStore } from "@/lib/store";
import { ModelLogo, VenueLogo } from "./ui";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Lock,
  ShieldCheck,
} from "lucide-react";

type DialogComponent = React.ComponentType<{ className?: string; children: React.ReactNode }>;
type PhIconComponent = React.ComponentType<{ code: string }>;
type KeyResult = { ok: boolean; text: string } | null;

function SecretInput({
  value,
  onChange,
  placeholder,
  autoComplete = "off",
  inputMode,
  disabled,
}: {
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
  disabled?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="keys-inputwrap">
      <input
        type={visible ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        spellCheck={false}
        inputMode={inputMode}
        disabled={disabled}
      />
      <button
        type="button"
        className="keys-eye"
        onClick={() => setVisible((v) => !v)}
        aria-label={visible ? "Hide value" : "Show value"}
        tabIndex={-1}
      >
        {visible ? <EyeOff size={14} strokeWidth={1.7} /> : <Eye size={14} strokeWidth={1.7} />}
      </button>
    </div>
  );
}

function AccordionCard({
  logo,
  title,
  subtitle,
  statusText,
  statusTone,
  activeLabel,
  defaultOpen,
  children,
}: {
  logo: React.ReactNode;
  title: string;
  subtitle: string;
  statusText: string;
  statusTone: "ok" | "bad" | "warn" | "muted";
  activeLabel?: string;
  defaultOpen: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={`keys-acc${open ? " open" : ""}`}>
      <button
        type="button"
        className="keys-acc-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className="prov-logo" aria-hidden="true">{logo}</span>
        <span className="keys-acc-title">
          <b>
            {title}
            {activeLabel && <span className="keys-active-dot">· {activeLabel}</span>}
          </b>
          <span>{subtitle}</span>
        </span>
        <span className={`keys-acc-state tone-${statusTone}`}>{statusText}</span>
        <span className="keys-acc-chev" aria-hidden="true">
          {open ? <ChevronDown size={16} strokeWidth={1.8} /> : <ChevronRight size={16} strokeWidth={1.8} />}
        </span>
      </button>
      {open && <div className="keys-acc-body">{children}</div>}
    </section>
  );
}

function GeminiCard({
  k,
  active,
  onSaved,
}: {
  k: any;
  active: boolean;
  onSaved: () => void;
}) {
  const [val, setVal] = useState("");
  const [msg, setMsg] = useState<KeyResult>(null);
  const [busy, setBusy] = useState(false);
  const st = k?.gemini || {};

  const saveKey = async () => {
    const trimmed = val.trim();
    if (!trimmed) {
      setMsg({ ok: false, text: "Please enter a Gemini API key." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/keys/gemini", { api_key: trimmed });
      setVal("");
      setMsg({
        ok: true,
        text: `Gemini API key verified & saved (${r.model || st.model_id || "gemini"}, ${r.latency_ms} ms).`,
      });
      onSaved();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/keys/gemini/test");
      setMsg(
        r.ok
          ? { ok: true, text: `Gemini reachable in ${r.latency_ms} ms (${r.model || st.model_id || ""}).` }
          : { ok: false, text: String(r.error || "Connection test failed.") }
      );
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const statusText = st.set ? `Saved ${st.hint || ""}`.trim() : "Not set";
  const statusTone = st.set ? "ok" : "warn";

  return (
    <AccordionCard
      logo={<ModelLogo provider="gemini" size={24} />}
      title="Gemini AI"
      subtitle={`Google · ${st.model_id || "gemini-3.5-flash-lite"}`}
      activeLabel={active ? "In use" : undefined}
      statusText={statusText}
      statusTone={statusTone}
      defaultOpen={!st.set}
    >
      <p>
        Create an API key at{" "}
        <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noopener noreferrer">
          aistudio.google.com
        </a>
        . New keys are verified against Gemini before saving so a typo never overwrites a working key.
      </p>
      <label className="fld">
        Gemini API key
        <SecretInput
          value={val}
          onChange={setVal}
          placeholder={st.set ? `Saved ${st.hint} — paste to replace` : "AIzaSy..."}
          disabled={busy}
        />
      </label>
      <div className="keyactions">
        <button className="btn primary" type="button" disabled={busy || !val.trim()} onClick={saveKey}>
          {busy ? "Verifying…" : "Verify & save"}
        </button>
        <button className="btn" type="button" disabled={busy || !st.set} onClick={runTest}>
          Test connection
        </button>
        <span className="muted">Used for forecasts, brackets, and catalyst analysis.</span>
      </div>
      {msg && (
        <div className={`keys-banner ${msg.ok ? "ok" : "bad"}`} role="status">
          {msg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <span>{msg.text}</span>
        </div>
      )}
    </AccordionCard>
  );
}

function BinanceCard({
  venue,
  k,
  onSaved,
  refreshAllViews,
  waitForRestart,
}: {
  venue: "binance" | "binance-testnet";
  k: any;
  onSaved: () => void;
  refreshAllViews: () => Promise<void>;
  waitForRestart: (onFail: (m: string) => void) => void;
}) {
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [msg, setMsg] = useState<KeyResult>(null);
  const [busy, setBusy] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);

  const kv = k?.binance_venues?.[venue] || k?.bybit_venues?.[venue] || {};
  const active = !!kv?.active;
  const connObj = k?.binance || k?.bybit || {};
  const connected = active && !!connObj?.connected;
  const openTrades = Number(k?.open_trades || 0);
  const isMain = venue === "binance";
  const hasSaved = !!kv?.api_key?.set;

  const statusText = !hasSaved
    ? "Not set"
    : active
      ? connected
        ? `Connected · ${kv.api_key?.hint || ""}`
        : `Error · ${kv.api_key?.hint || ""}`
      : `Saved ${kv.api_key?.hint || ""}`;
  const statusTone = !hasSaved ? (active ? "warn" : "muted") : active ? (connected ? "ok" : "bad") : "ok";

  const saveCredentials = async () => {
    const a = apiKey.trim();
    const b = apiSecret.trim();
    if (!a || !b) {
      setMsg({ ok: false, text: "Both API key and API secret are required." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/keys/binance", { api_key: a, api_secret: b, venue });
      setApiKey("");
      setApiSecret("");
      setMsg({
        ok: true,
        text: `Verified & saved. ${isMain ? "Live Futures" : "Testnet"} equity ${fx(r.equity)} USDT${r.active ? " (connected now)." : ` (ready when switching to ${isMain ? "Live Futures" : "Testnet"}).`}`,
      });
      onSaved();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const executeVenueSwitch = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await post("/api/config", { venue, ...(isMain ? { confirm_live: true } : {}) });
      setConfirmSwitch(false);
      if (r?.restarting) {
        setMsg({ ok: true, text: `Switching to ${isMain ? "Binance Futures" : "Binance Testnet"}, reconnecting…` });
        waitForRestart((errText) => setMsg({ ok: false, text: errText }));
        return;
      }
      await refreshAllViews();
      onSaved();
      setMsg({
        ok: true,
        text: `Switched active venue to ${isMain ? "Binance Futures (LIVE)" : "Binance Testnet"}. Auto-trade switched off.`,
      });
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AccordionCard
      logo={<VenueLogo size={22} />}
      title={isMain ? "Binance Futures" : "Binance Testnet"}
      subtitle={isMain ? "USDⓈ-M Futures live account" : "USDⓈ-M Futures testnet sandbox"}
      activeLabel={active ? "In use" : undefined}
      statusText={statusText}
      statusTone={statusTone}
      defaultOpen={active && !hasSaved}
    >
      {isMain ? (
        <p>
          Create keys at{" "}
          <a
            href={kv?.keys_url || "https://www.binance.com/en/my/settings/api-management"}
            target="_blank"
            rel="noopener noreferrer"
          >
            binance.com › API Management
          </a>
          . Enable <b>Futures</b> permissions and keep withdrawals disabled.
        </p>
      ) : (
        <p>
          Create testnet keys at{" "}
          <a href={kv?.keys_url || "https://testnet.binancefuture.com"} target="_blank" rel="noopener noreferrer">
            testnet.binancefuture.com
          </a>
          . Enable Futures trading permissions.
        </p>
      )}
      <div className="keys-grid2">
        <label className="fld">
          API key
          <SecretInput
            value={apiKey}
            onChange={setApiKey}
            placeholder={hasSaved ? `Saved ${kv.api_key?.hint} — paste to replace` : `${venue} API key`}
            disabled={busy}
          />
        </label>
        <label className="fld">
          API secret
          <SecretInput
            value={apiSecret}
            onChange={setApiSecret}
            placeholder={kv?.api_secret?.set ? `Saved ${kv.api_secret?.hint} — paste to replace` : `${venue} API secret`}
            disabled={busy}
          />
        </label>
      </div>
      <div className="keyactions">
        <button
          className="btn primary"
          type="button"
          disabled={busy || !apiKey.trim() || !apiSecret.trim()}
          onClick={saveCredentials}
        >
          {busy ? "Checking…" : "Verify & save"}
        </button>
        {!active && !confirmSwitch && (
          <button
            className="btn"
            type="button"
            disabled={busy || !hasSaved || openTrades > 0}
            data-tip={
              !hasSaved
                ? "Save keys for this venue first"
                : openTrades > 0
                  ? `Close ${openTrades} open trade${openTrades === 1 ? "" : "s"} before switching venues`
                  : "Switch execution to this venue"
            }
            onClick={() => {
              setMsg(null);
              setConfirmSwitch(true);
            }}
          >
            Switch to {isMain ? "Live Futures" : "Testnet"}
          </button>
        )}
        <span className="muted">
          {openTrades > 0 && !active
            ? `Venue switch locked while ${openTrades} trade${openTrades === 1 ? "" : "s"} remain open.`
            : `Checked live against ${isMain ? "Binance Futures" : "Testnet"} before saving.`}
        </span>
      </div>
      {confirmSwitch && !active && (
        <div className={`keys-confirm${isMain ? " danger" : ""}`}>
          <div className="keys-confirm-text">
            <AlertTriangle size={15} />
            <div>
              <b>
                {isMain
                  ? "Confirm switch to Binance Futures (LIVE)"
                  : "Confirm switch to Binance Testnet"}
              </b>
              <span>
                {isMain
                  ? "Orders will route to your real USDⓈ-M Futures wallet. A new run starts and Auto-trade turns off."
                  : "Orders will route to the Testnet sandbox wallet. A new run starts and Auto-trade turns off."}
              </span>
            </div>
          </div>
          <div className="keys-confirm-btns">
            <button
              type="button"
              className={`btn sm ${isMain ? "danger" : "primary"}`}
              disabled={busy}
              onClick={executeVenueSwitch}
            >
              {busy ? "Switching…" : isMain ? "Confirm Live Futures" : "Confirm Testnet"}
            </button>
            <button
              type="button"
              className="btn sm ghost"
              disabled={busy}
              onClick={() => setConfirmSwitch(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {(msg || (active && connObj?.error)) && (
        <div className={`keys-banner ${msg ? (msg.ok ? "ok" : "bad") : "bad"}`} role="status">
          {msg?.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>{msg?.text || connObj?.error}</span>
            {String(msg?.text || connObj?.error || "").includes("-2015") && (
              <ul style={{ margin: "4px 0 0 16px", padding: 0, fontSize: 11.5, lineHeight: 1.45 }}>
                <li><b>Venue match:</b> If created on <i>testnet.binancefuture.com</i>, paste under <b>Binance Testnet</b>. If created on <i>binance.com</i>, paste under <b>Binance Futures</b>.</li>
                <li><b>Futures permission:</b> In Binance API Management, check <b>&quot;Enable Futures&quot;</b>.</li>
                <li><b>IP Access:</b> In Binance API settings, ensure IP access is set to <b>&quot;Unrestricted&quot;</b>.</li>
                <li><b>Key formatting:</b> Ensure the entire API Key and Secret were copied with no extra spaces.</li>
              </ul>
            )}
          </div>
        </div>
      )}
    </AccordionCard>
  );
}

function OperatorPinCard() {
  const auth = useStore((s) => s.auth);
  const [cur, setCur] = useState("");
  const [nextPin, setNextPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<KeyResult>(null);

  if (auth.mode === "env_token") return null;

  const needsCurrent = auth.mode === "claimed" && !auth.local;
  const pinOnlyMode = /^\d*$/.test(nextPin);

  const save = async () => {
    const cleanNext = nextPin.trim();
    if (!/^\d{4}$/.test(cleanNext) && cleanNext.length < 8) {
      setMsg({ ok: false, text: "Enter a 4-digit numeric PIN or a passphrase of 8+ characters." });
      return;
    }
    if (cleanNext !== confirmPin.trim()) {
      setMsg({ ok: false, text: "Confirmation does not match the new PIN or passphrase." });
      return;
    }
    if (needsCurrent && !cur.trim()) {
      setMsg({ ok: false, text: "Enter your current passcode first." });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const res = await changePasscode(needsCurrent ? cur.trim() : null, cleanNext);
      setCur("");
      setNextPin("");
      setConfirmPin("");
      setMsg({
        ok: true,
        text: `Updated remote auth to ${res.passcode_kind === "pin4" ? "4-digit PIN" : "passphrase"}.`,
      });
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const statusText =
    auth.mode === "claimed" ? (auth.passcodeKind === "pin4" ? "4-digit PIN" : "Passphrase") : "Unclaimed";
  const statusTone = auth.mode === "claimed" ? "ok" : "warn";

  return (
    <AccordionCard
      logo={<Lock size={15} />}
      title="Remote Operator Passcode"
      subtitle={
        auth.mode === "claimed"
          ? auth.passcodeKind === "pin4"
            ? "4-digit numeric PIN active (5-attempt lockout)"
            : "Text passphrase active"
          : "First remote operator sets credential"
      }
      statusText={statusText}
      statusTone={statusTone}
      defaultOpen={false}
    >
      <p>
        Set or update your remote operator access credential. Supports a 4-digit numeric PIN (with exponential lockout
        after 5 failed attempts) or an 8+ character passphrase.
      </p>
      {needsCurrent && (
        <label className="fld">
          Current PIN / passphrase
          <SecretInput
            value={cur}
            onChange={setCur}
            placeholder="Current credential"
            autoComplete="current-password"
            disabled={busy}
          />
        </label>
      )}
      <div className="keys-grid2">
        <label className="fld">
          New 4-digit PIN or 8+ char passphrase
          <SecretInput
            value={nextPin}
            onChange={setNextPin}
            placeholder="e.g. 4829"
            autoComplete="new-password"
            inputMode={pinOnlyMode ? "numeric" : "text"}
            disabled={busy}
          />
        </label>
        <label className="fld">
          Confirm new credential
          <SecretInput
            value={confirmPin}
            onChange={setConfirmPin}
            placeholder="Re-enter PIN or passphrase"
            autoComplete="new-password"
            inputMode={pinOnlyMode ? "numeric" : "text"}
            disabled={busy}
          />
        </label>
      </div>
      <div className="keyactions">
        <button className="btn primary" type="button" disabled={busy || !nextPin.trim()} onClick={save}>
          {busy ? "Saving…" : "Save operator credential"}
        </button>
      </div>
      {msg && (
        <div className={`keys-banner ${msg.ok ? "ok" : "bad"}`} role="status">
          {msg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <span>{msg.text}</span>
        </div>
      )}
    </AccordionCard>
  );
}

function ModelProviderCard({ openTrades, onSaved }: { openTrades: number; onSaved: () => void }) {
  const models = useStore((s) => s.ov?.settings?.models || {});
  const activeModel = useStore((s) => s.ov?.settings?.model_provider || "gemini");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<KeyResult>(null);

  const switchModel = async (provider: string) => {
    setBusy(provider);
    setMsg(null);
    try {
      await post("/api/model", { provider });
      await loadOverview();
      onSaved();
      setMsg({ ok: true, text: `Switched active model to ${models?.[provider]?.label || provider}.` });
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(null);
    }
  };

  const testModel = async (provider: string) => {
    setBusy(`test:${provider}`);
    setMsg(null);
    try {
      const endpoint = provider === "apple" ? "/api/keys/apple/test" : "/api/keys/gemini/test";
      const r: any = await post(endpoint);
      setMsg(
        r.ok
          ? { ok: true, text: `${models?.[provider]?.label || provider} reachable in ${r.latency_ms} ms.` }
          : { ok: false, text: String(r.error || "Connection test failed.") }
      );
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <AccordionCard
      logo={<ModelLogo provider={activeModel} size={24} />}
      title="Model Provider"
      subtitle={`Active: ${models?.[activeModel]?.label || activeModel}`}
      statusText={models?.[activeModel]?.configured ? "Ready" : "Needs setup"}
      statusTone={models?.[activeModel]?.configured ? "ok" : "warn"}
      defaultOpen={activeModel === "apple" || !models?.[activeModel]?.configured}
    >
      <p>Choose the forecasting model. Apple Intelligence runs locally on macOS 26+ and needs no API key.</p>
      <div className="keys-stack" style={{ gap: 8 }}>
        {Object.entries(models || {}).map(([provider, m]: [string, any]) => {
          const isLockedByTrades = openTrades > 0 && activeModel !== provider;
          const statusSub = m?.configured
            ? provider === "apple"
              ? "Ready (on-device)"
              : "Ready"
            : m?.reason || (provider === "gemini" ? "API key not set" : "Not available");
          return (
            <div key={provider} className="keys-row" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <ModelLogo provider={provider} size={20} />
              <div style={{ flex: 1, minWidth: 160 }}>
                <b>{m?.label || provider}</b>
                <div className="muted" style={{ fontSize: 12 }}>
                  {m?.vendor || ""} · {statusSub}
                </div>
              </div>
              <button
                className="btn sm"
                type="button"
                disabled={busy !== null || activeModel === provider || !m?.configured || isLockedByTrades}
                data-tip={isLockedByTrades ? `Close ${openTrades} open trade(s) before switching model` : undefined}
                onClick={() => switchModel(provider)}
              >
                {activeModel === provider ? "In use" : "Use"}
              </button>
              <button
                className="btn sm"
                type="button"
                disabled={busy !== null || !m?.configured}
                onClick={() => testModel(provider)}
              >
                {busy === `test:${provider}` ? "Testing…" : "Test"}
              </button>
            </div>
          );
        })}
      </div>
      {msg && (
        <div className={`keys-banner ${msg.ok ? "ok" : "bad"}`} role="status">
          {msg.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <span>{msg.text}</span>
        </div>
      )}
    </AccordionCard>
  );
}

export function KeysModal({
  Dialog,
  PhIcon,
  refreshAllViews,
  waitForRestart,
}: {
  Dialog: DialogComponent;
  PhIcon: PhIconComponent;
  refreshAllViews: () => Promise<void>;
  waitForRestart: (onFail: (m: string) => void) => void;
}) {
  const [k, setK] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const activeModel = useStore((s) => s.ov?.settings.model_provider) || "gemini";
  const auth = useStore((s) => s.auth);

  const load = () =>
    api("/api/keys").then((r) => {
      setK(r);
      setErr(null);
    });

  useEffect(() => {
    load().catch((e) => setErr(String(e?.message || e)));
  }, []);

  const saved = () => {
    load().catch(() => {});
    loadOverview().catch(() => {});
  };

  const gem = k?.gemini || {};
  const usedReq = Number(gem.requests_last_hour ?? 0);
  const maxReq = Math.max(1, Number(gem.budget_per_hour ?? 60));
  const quotaPct = Math.min(100, Math.round((usedReq / maxReq) * 100));

  const binance = k?.binance || k?.bybit || {};
  const isLiveVenue = binance.venue === "binance";
  const openTrades = Number(k?.open_trades || 0);

  const authLabel =
    auth.mode === "env_token"
      ? "Env Token"
      : auth.mode === "claimed"
        ? auth.passcodeKind === "pin4"
          ? "4-digit PIN"
          : "Passphrase"
        : "Unclaimed";

  return (
    <Dialog className="keys keys-sheet">
      <div className="ph">
        <PhIcon code="KEYS" />
        API keys &amp; vault security
        <span className="ph-r">AES-256-GCM encrypted local vault</span>
      </div>
      {err ? (
        <div className="empty">
          <p className="dn">{err}</p>
          <button className="btn sm" type="button" onClick={() => load().catch((e) => setErr(String(e?.message || e)))}>
            Retry
          </button>
        </div>
      ) : !k ? (
        <div className="empty">Loading credential status…</div>
      ) : (
        <div className="keys-body">
          <div className="keys-hero">
            <div className="keys-hcard">
              <div className="keys-htop">
                <span>{activeModel === "apple" ? "Apple Intelligence" : "Gemini AI Model"}</span>
                {activeModel === "apple" ? (
                  <b className={k?.apple?.configured ? "up" : "amb"}>
                    {k?.apple?.configured ? "On-device Ready" : "Unavailable"}
                  </b>
                ) : (
                  <b className={gem.set ? "up" : "amb"}>{gem.set ? `Saved ${gem.hint || ""}` : "Missing key"}</b>
                )}
              </div>
              <div className="keys-hmain">
                {activeModel === "apple" ? "apple-intelligence (macOS)" : gem.model_id || "gemini-3.5-flash-lite"}
              </div>
              <div className="keys-qrow">
                <div className="keys-qbar">
                  <div style={{ width: `${quotaPct}%` }} />
                </div>
                <span className="mono">
                  {usedReq}/{maxReq} req/h
                </span>
              </div>
            </div>

            <div className="keys-hcard">
              <div className="keys-htop">
                <span>Execution Venue</span>
                <b className={binance.connected ? "up" : binance.api_key?.set ? "dn" : "amb"}>
                  {binance.connected ? "Connected" : binance.api_key?.set ? "Check error" : "Needs keys"}
                </b>
              </div>
              <div className="keys-hmain">{isLiveVenue ? "Binance Futures (LIVE)" : "Binance Testnet"}</div>
              <div className="keys-hsub mono">
                {binance.equity != null
                  ? `Eq ${fx(binance.equity)} · Avail ${fx(binance.available)} USDT`
                  : binance.error || "Connect keys to load wallet balance"}
              </div>
            </div>

            <div className="keys-hcard">
              <div className="keys-htop">
                <span>Vault &amp; Access</span>
                <b className={auth.mode === "claimed" || auth.mode === "env_token" ? "up" : "amb"}>{authLabel}</b>
              </div>
              <div className="keys-hmain">
                <ShieldCheck size={14} className="up" style={{ verticalAlign: -2, marginRight: 5 }} />
                Encrypted at rest
              </div>
              <div className={`keys-hsub${openTrades > 0 ? " amb" : ""}`}>
                {openTrades > 0
                  ? `${openTrades} open trade${openTrades === 1 ? "" : "s"} — venue switch locked`
                  : "0 open trades — safe to switch venue"}
              </div>
            </div>
          </div>

          <div className="keys-stack">
            <ModelProviderCard openTrades={openTrades} onSaved={saved} />
            <GeminiCard k={k} active={activeModel === "gemini"} onSaved={saved} />
            <BinanceCard
              venue="binance"
              k={k}
              onSaved={saved}
              refreshAllViews={refreshAllViews}
              waitForRestart={waitForRestart}
            />
            <BinanceCard
              venue="binance-testnet"
              k={k}
              onSaved={saved}
              refreshAllViews={refreshAllViews}
              waitForRestart={waitForRestart}
            />
            <OperatorPinCard />
          </div>
        </div>
      )}
    </Dialog>
  );
}
