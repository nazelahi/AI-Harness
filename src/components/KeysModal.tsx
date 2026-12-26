"use client";
import { useEffect, useRef, useState } from "react";
import { api, changePasscode, post, refreshAuthStatus } from "@/lib/api";
import {
  fetchProviderCalibration,
  fetchProviders,
  loadOverview,
  saveProviderConfig,
  testProviderConnection,
  testProviderInference,
} from "@/lib/data";
import { age, fx } from "@/lib/format";
import { useStore } from "@/lib/store";
import { ModelLogo, VenueLogo } from "./ui";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FlaskConical,
  Lock,
  RefreshCw,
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
      title="Gemini API key"
      subtitle="Google AI Studio credential"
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
  const unresolvedEmergencies = Number(k?.unresolved_emergencies || 0);
  const switchBlocked = openTrades > 0 || unresolvedEmergencies > 0;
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
            disabled={busy || !hasSaved || switchBlocked}
            data-tip={
              !hasSaved
                ? "Save keys for this venue first"
                : openTrades > 0
                  ? `Close ${openTrades} open trade${openTrades === 1 ? "" : "s"} before switching venues`
                  : unresolvedEmergencies > 0
                    ? `Resolve ${unresolvedEmergencies} pending emergency failure${unresolvedEmergencies === 1 ? "" : "s"} before switching venues`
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
            : unresolvedEmergencies > 0 && !active
              ? `Venue switch locked while ${unresolvedEmergencies} emergency failure${unresolvedEmergencies === 1 ? "" : "s"} remain unresolved.`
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
      await refreshAuthStatus().catch(() => {});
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

function healthBadgeTone(state: string): string {
  if (state === "AVAILABLE") return "up";
  if (state === "CONFIGURED" || state === "NOT_VERIFIED" || state === "INITIALIZING" || state === "DEGRADED") return "amb";
  if (state === "UNAVAILABLE" || state === "ERROR" || state === "PERMISSION_DENIED") return "dn";
  return "muted";
}

function healthLabel(state?: string): string {
  switch (state) {
    case "AVAILABLE": return "Ready";
    case "CONFIGURED": return "Configured";
    case "NOT_VERIFIED": return "Not verified";
    case "NOT_CONFIGURED": return "Not set";
    case "INITIALIZING": return "Starting";
    case "DEGRADED": return "Degraded";
    case "UNAVAILABLE": return "Unavailable";
    case "PERMISSION_DENIED": return "Denied";
    case "ERROR": return "Error";
    default: return "Not verified";
  }
}

function modeLabel(mode?: string): string {
  switch (mode) {
    case "DUAL_PROVIDER_REQUIRED": return "Dual check";
    case "ADAPTIVE_PROVIDER": return "Adaptive";
    case "SINGLE_PROVIDER": return "Single provider";
    default: return "Single provider";
  }
}

function providerShortLabel(id?: string): string {
  switch (id) {
    case "gemini": return "Gemini";
    case "openai_compatible": return "OpenAI-Compatible";
    case "apple_bridge": return "Apple Bridge";
    case "apple": return "Apple Intelligence";
    case "auto": return "Auto";
    default: return id || "Auto";
  }
}

const MODE_OPTIONS = [
  {
    id: "DUAL_PROVIDER_REQUIRED",
    label: "Dual check",
    desc: "Two AI models must agree before live trades.",
    min: 2,
  },
  {
    id: "ADAPTIVE_PROVIDER",
    label: "Adaptive",
    desc: "Ranks allowed models by health, calibration, and latency, and promotes standby models automatically on failure.",
    min: 1,
  },
  {
    id: "SINGLE_PROVIDER",
    label: "Single model",
    desc: "Runs on your primary model only.",
    min: 1,
  },
] as const;

function UniversalProvidersCard({
  openTrades,
  k,
  provSnap,
  calSnap,
  onRefresh,
}: {
  openTrades: number;
  k: any;
  provSnap: any;
  calSnap: any;
  onRefresh: () => void;
}) {
  const [primaryProvider, setPrimaryProvider] = useState<string>("gemini");
  const [secondaryMode, setSecondaryMode] = useState<string>("auto");
  const [operatingMode, setOperatingMode] = useState<string>("SINGLE_PROVIDER");
  const [approvedProviders, setApprovedProviders] = useState<string[]>(["gemini"]);
  const [minProviders, setMinProviders] = useState<number>(1);
  const [allowSingleLive, setAllowSingleLive] = useState<boolean>(true);
  const [confirmWeaken, setConfirmWeaken] = useState<boolean>(false);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [geminiModel, setGeminiModel] = useState<string>("");
  const [geminiKeyInput, setGeminiKeyInput] = useState<string>("");
  const [secBaseUrl, setSecBaseUrl] = useState<string>("");
  const [secModel, setSecModel] = useState<string>("");
  const [secAllowLocal, setSecAllowLocal] = useState<boolean>(false);
  const [secApiKeyInput, setSecApiKeyInput] = useState<string>("");

  const [bridgeUrl, setBridgeUrl] = useState<string>("");
  const [bridgeAllowLocal, setBridgeAllowLocal] = useState<boolean>(false);
  const [bridgeTokenInput, setBridgeTokenInput] = useState<string>("");

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [msg, setMsg] = useState<KeyResult>(null);
  const [testResults, setTestResults] = useState<Record<string, any>>({});

  const hydratedRef = useRef(false);

  useEffect(() => {
    if (!provSnap || hydratedRef.current) return;
    hydratedRef.current = true;
    setPrimaryProvider(provSnap.primaryProvider || "gemini");
    setSecondaryMode(provSnap.secondaryMode || "auto");
    setOperatingMode(provSnap.operatingMode || "SINGLE_PROVIDER");
    setApprovedProviders(Array.isArray(provSnap.approvedProviders) ? provSnap.approvedProviders : [provSnap.primaryProvider || "gemini"]);
    setMinProviders(Number(provSnap.minProviders || 1));
    setAllowSingleLive(provSnap.allowSingleProviderLive !== false);
    setConfirmWeaken(false);

    const byId = Object.fromEntries((provSnap.providers || []).map((p: any) => [p.identity?.providerId, p]));
    setGeminiModel(byId.gemini?.identity?.modelId || "gemini-3.5-flash-lite");
    setSecBaseUrl(byId.openai_compatible?.endpointUrl || "");
    setSecModel(byId.openai_compatible?.identity?.modelId || "");
    setSecAllowLocal(Boolean(byId.openai_compatible?.configuration?.details?.allowLocalEndpoint));
    setBridgeUrl(byId.apple_bridge?.endpointUrl || "");
    setBridgeAllowLocal(Boolean(byId.apple_bridge?.configuration?.details?.allowLocalEndpoint));
  }, [provSnap]);

  const isGeminiOnly = provSnap?.geminiOnlyMode !== false;
  const savedOperatingMode = isGeminiOnly ? "SINGLE_PROVIDER" : (provSnap?.operatingMode || "SINGLE_PROVIDER");
  const savedAllowSingleLive = provSnap?.allowSingleProviderLive !== false;
  const isWeakeningAuth = !isGeminiOnly && (
    (savedOperatingMode === "DUAL_PROVIDER_REQUIRED" && operatingMode !== "DUAL_PROVIDER_REQUIRED") ||
    (savedOperatingMode === "ADAPTIVE_PROVIDER" && operatingMode === "SINGLE_PROVIDER") ||
    (!savedAllowSingleLive && allowSingleLive)
  );

  const locked = busyAction !== null || openTrades > 0;
  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === (isGeminiOnly ? "SINGLE_PROVIDER" : operatingMode)) || MODE_OPTIONS[2];
  const needsSecondProvider = !isGeminiOnly && operatingMode !== "SINGLE_PROVIDER";
  const showOpenAIFieldsInline =
    !isGeminiOnly && (primaryProvider === "openai_compatible" || (needsSecondProvider && secondaryMode === "openai_compatible"));
  const showBridgeFieldsInline =
    !isGeminiOnly && (primaryProvider === "apple_bridge" || (needsSecondProvider && secondaryMode === "apple_bridge"));
  const showGeminiFieldInline =
    !isGeminiOnly && (primaryProvider === "gemini" || (needsSecondProvider && secondaryMode === "gemini"));

  const toggleApproved = (id: string) => {
    setApprovedProviders((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (next.length > 0 && minProviders > next.length) {
        setMinProviders(next.length);
      }
      return next;
    });
  };

  const selectMode = (nextMode: string, defaultMin: number) => {
    setOperatingMode(nextMode);
    setMinProviders(defaultMin);
    setConfirmWeaken(false);
    if (nextMode !== "SINGLE_PROVIDER") {
      setApprovedProviders((prev) => {
        const nextSet = new Set(prev);
        nextSet.add(primaryProvider);
        if (nextSet.size < 2) {
          const secondCandidate =
            secondaryMode !== "auto" && secondaryMode !== primaryProvider
              ? secondaryMode
              : primaryProvider === "gemini"
                ? "openai_compatible"
                : "gemini";
          nextSet.add(secondCandidate);
        }
        return Array.from(nextSet);
      });
    }
  };

  const handleSave = async () => {
    if (isWeakeningAuth && !confirmWeaken) {
      setMsg({
        ok: false,
        text: "Please check the confirmation box before reducing consensus checks.",
      });
      return;
    }
    setBusyAction("save");
    setMsg(null);
    try {
      await saveProviderConfig(
        isGeminiOnly
          ? {
              primary_provider: "gemini",
              secondary_mode: "disabled",
              operating_mode: "SINGLE_PROVIDER",
              approved_providers: ["gemini"],
              min_providers: 1,
              gemini_model: geminiModel.trim() || undefined,
            }
          : {
              primary_provider: primaryProvider,
              secondary_mode: secondaryMode,
              operating_mode: operatingMode,
              approved_providers: approvedProviders,
              min_providers: minProviders,
              allow_single_provider_live: allowSingleLive,
              confirm_weaken_authorization: isWeakeningAuth ? confirmWeaken : true,
              gemini_model: geminiModel.trim() || undefined,
              secondary_ai_base_url: secBaseUrl.trim(),
              secondary_ai_model: secModel.trim(),
              secondary_ai_allow_local: secAllowLocal,
              ...(secApiKeyInput.trim() ? { secondary_ai_api_key: secApiKeyInput.trim() } : {}),
              apple_bridge_url: bridgeUrl.trim(),
              apple_bridge_allow_local: bridgeAllowLocal,
              ...(bridgeTokenInput.trim() ? { apple_bridge_token: bridgeTokenInput.trim() } : {}),
            }
      );
      setSecApiKeyInput("");
      setBridgeTokenInput("");
      setConfirmWeaken(false);
      hydratedRef.current = false;
      setMsg({
        ok: true,
        text: isGeminiOnly
          ? `Saved Gemini model (${geminiModel.trim() || "default"}).`
          : `Saved (${modeLabel(operatingMode)}).`,
      });
      onRefresh();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusyAction(null);
    }
  };

  const runConnTest = async (id: string) => {
    setBusyAction(`conn:${id}`);
    setMsg(null);
    try {
      const r = await testProviderConnection(id);
      setTestResults((prev) => ({ ...prev, [id]: { kind: "connectivity", ...r } }));
      setMsg(
        r.ok
          ? { ok: true, text: `${r.identity?.providerName || id} connected (${r.health?.latencyMs ?? "—"} ms).` }
          : { ok: false, text: `${r.identity?.providerName || id}: ${r.health?.lastError || healthLabel(r.health?.state)}` }
      );
      onRefresh();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusyAction(null);
    }
  };

  const runInfTest = async (id: string) => {
    setBusyAction(`inf:${id}`);
    setMsg(null);
    try {
      const r = await testProviderInference(id);
      setTestResults((prev) => ({ ...prev, [id]: { kind: "inference", ...r } }));
      setMsg(
        r.ok
          ? { ok: true, text: `${r.providerName || id} is ready (${r.latencyMs} ms).` }
          : { ok: false, text: `${r.providerName || id} test failed: ${r.error || healthLabel(r.state)}` }
      );
      onRefresh();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusyAction(null);
    }
  };

  const providerList: any[] = (Array.isArray(provSnap?.providers) ? provSnap.providers : []).filter(
    (p: any) => !isGeminiOnly || p.identity?.providerId === "gemini"
  );
  const calRows: any[] = (Array.isArray(calSnap?.activeModels) ? calSnap.activeModels : []).filter(
    (r: any) => !isGeminiOnly || r.providerId === "gemini"
  );
  const extraCalRows: any[] = (Array.isArray(calSnap?.records) ? calSnap.records : []).filter(
    (r: any) => (!isGeminiOnly || r.providerId === "gemini") && !calRows.some((a: any) => a.calibrationKey === r.calibrationKey)
  );
  const allCalRows = [...calRows, ...extraCalRows];

  const gemKeySt = k?.gemini || {};
  const saveGeminiApiKey = async () => {
    const trimmed = geminiKeyInput.trim();
    if (!trimmed) {
      setMsg({ ok: false, text: "Please enter a Gemini API key." });
      return;
    }
    setBusyAction("save-gemini-key");
    setMsg(null);
    try {
      const r: any = await post("/api/keys/gemini", { api_key: trimmed });
      setGeminiKeyInput("");
      setMsg({
        ok: true,
        text: `Gemini API key verified & saved (${r.model || gemKeySt.model_id || "gemini"}, ${r.latency_ms} ms).`,
      });
      onRefresh();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusyAction(null);
    }
  };

  const runGeminiKeyTest = async () => {
    setBusyAction("test-gemini-key");
    setMsg(null);
    try {
      const r: any = await post("/api/keys/gemini/test");
      setMsg(
        r.ok
          ? { ok: true, text: `Gemini reachable in ${r.latency_ms} ms (${r.model || gemKeySt.model_id || ""}).` }
          : { ok: false, text: String(r.error || "Connection test failed.") }
      );
      onRefresh();
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message || e) });
    } finally {
      setBusyAction(null);
    }
  };

  const activeProviderEntry = providerList.find((p) => p.identity?.providerId === (isGeminiOnly ? "gemini" : primaryProvider));
  const visibleProviders = needsSecondProvider ? providerList : (activeProviderEntry ? [activeProviderEntry] : providerList.slice(0, 1));
  const availableCount = visibleProviders.filter((p) => p.health?.state === "AVAILABLE").length;
  const activeReady = activeProviderEntry?.health?.state === "AVAILABLE";
  const statusText = isGeminiOnly
    ? activeReady
      ? gemKeySt.set
        ? `Ready · ${gemKeySt.hint || ""}`.trim()
        : "Ready"
      : gemKeySt.set
        ? `${healthLabel(activeProviderEntry?.health?.state)} · ${gemKeySt.hint || ""}`.trim()
        : "API key not set"
    : needsSecondProvider
      ? `${availableCount}/${visibleProviders.length || 0} ready`
      : activeReady
        ? "Ready"
        : healthLabel(activeProviderEntry?.health?.state);
  const statusTone = needsSecondProvider
    ? (availableCount >= 2 ? "ok" : availableCount >= 1 ? "warn" : "bad")
    : (activeReady ? "ok" : (activeProviderEntry?.health?.state === "CONFIGURED" || gemKeySt.set) ? "warn" : "bad");
  const subtitle = isGeminiOnly
    ? "Google AI Studio credential, model & calibration · single provider"
    : needsSecondProvider
      ? `${providerShortLabel(provSnap?.primaryProvider || "gemini")} + ${providerShortLabel(provSnap?.secondaryMode || provSnap?.secondaryProvider || "auto")} · ${modeLabel(savedOperatingMode)}`
      : `${providerShortLabel(primaryProvider)} · single provider`;

  const renderOpenAIFields = () => (
    <div className="keys-inline-group">
      <div className="keys-inline-title">OpenAI-Compatible (Ollama / LM Studio / API)</div>
      <div className="keys-grid2">
        <label className="fld">
          Endpoint URL
          <input
            type="text"
            value={secBaseUrl}
            onChange={(e) => setSecBaseUrl(e.target.value)}
            placeholder="http://127.0.0.1:11434/v1"
            disabled={locked}
          />
        </label>
        <label className="fld">
          Model ID
          <input
            type="text"
            value={secModel}
            onChange={(e) => setSecModel(e.target.value)}
            placeholder="qwen2.5:14b"
            disabled={locked}
          />
        </label>
      </div>
      <div className="keys-grid2" style={{ marginTop: 8 }}>
        <label className="fld">
          API key (optional for local)
          <SecretInput
            value={secApiKeyInput}
            onChange={setSecApiKeyInput}
            placeholder="Leave blank to keep existing key"
            disabled={locked}
          />
        </label>
        <div className="keys-check-align">
          <label className="keys-check">
            <input
              type="checkbox"
              checked={secAllowLocal}
              onChange={(e) => setSecAllowLocal(e.target.checked)}
              disabled={locked}
            />
            <span>Allow local address</span>
          </label>
        </div>
      </div>
    </div>
  );

  const renderBridgeFields = () => (
    <div className="keys-inline-group">
      <div className="keys-inline-title">Apple Intelligence Remote Bridge</div>
      <div className="keys-grid2">
        <label className="fld">
          Bridge URL
          <input
            type="text"
            value={bridgeUrl}
            onChange={(e) => setBridgeUrl(e.target.value)}
            placeholder="https://mac-studio.tailnet.ts.net:8787"
            disabled={locked}
          />
        </label>
        <label className="fld">
          Bearer token (optional)
          <SecretInput
            value={bridgeTokenInput}
            onChange={setBridgeTokenInput}
            placeholder="Leave blank to keep existing token"
            disabled={locked}
          />
        </label>
      </div>
      <div className="keys-prov-checkrow">
        <label className="keys-check">
          <input
            type="checkbox"
            checked={bridgeAllowLocal}
            onChange={(e) => setBridgeAllowLocal(e.target.checked)}
            disabled={locked}
          />
          <span>Allow local network address</span>
        </label>
      </div>
    </div>
  );

  return (
    <AccordionCard
      logo={isGeminiOnly ? <ModelLogo provider="gemini" size={24} /> : <Activity size={18} strokeWidth={1.8} />}
      title={isGeminiOnly ? "Google Gemini (AI Provider)" : needsSecondProvider ? "AI Providers & Consensus" : "AI Provider"}
      subtitle={subtitle}
      activeLabel={isGeminiOnly ? "In use" : undefined}
      statusText={statusText}
      statusTone={statusTone}
      defaultOpen={true}
    >
      {/* Simple single-provider selector */}
      <div className="keys-simple-block">
        {isGeminiOnly ? (() => {
          const rawHealth = provSnap?.providerHealth;
          const activeHealthState =
            (typeof rawHealth === "string" ? rawHealth : rawHealth?.state) ||
            activeProviderEntry?.health?.state ||
            "NOT_VERIFIED";
          const activeModelId =
            (typeof provSnap?.modelIdentity === "string" ? provSnap.modelIdentity : undefined) ||
            (typeof rawHealth === "object" && rawHealth?.modelId ? String(rawHealth.modelId) : undefined) ||
            activeProviderEntry?.identity?.modelId ||
            geminiModel ||
            "—";
          const latencyMs =
            typeof rawHealth === "object" && rawHealth?.latencyMs != null
              ? `${Math.round(Number(rawHealth.latencyMs))} ms`
              : activeProviderEntry?.health?.latencyMs != null
                ? `${Math.round(Number(activeProviderEntry.health.latencyMs))} ms`
                : null;
          const lastSuccessAt = provSnap?.lastSuccessfulInferenceAt ?? (typeof rawHealth === "object" ? rawHealth?.lastSuccessfulInferenceAt : null);
          const lastFailureAt = provSnap?.lastInferenceFailureAt ?? (typeof rawHealth === "object" ? rawHealth?.lastFailureAt : null);
          const lastErr = provSnap?.lastInferenceError ?? (typeof rawHealth === "object" ? rawHealth?.lastError : null);
          const calObj = typeof provSnap?.calibrationStatus === "object" ? provSnap.calibrationStatus : null;
          const calCalibrated = Boolean(calObj?.calibrated && calObj?.sufficient);
          const calSampleText =
            calObj && calObj.sampleSize != null && calObj.minRequired != null
              ? `${calObj.sampleSize}/${calObj.minRequired} samples`
              : null;
          const calMsg =
            typeof provSnap?.calibrationStatus === "string"
              ? provSnap.calibrationStatus
              : calObj?.message ||
                "Insufficient Gemini calibration data — raw probabilities uncalibrated; safe-entry policy active.";

          return (
            <div className="keys-gem-wrap">
              {/* 1. Architecture & Runtime Health Telemetry Strip */}
              <div className="keys-gem-stats">
                <div className="keys-gem-tile">
                  <span className="keys-gem-k">Provider Mode</span>
                  <b className="keys-gem-v">{String(provSnap?.providerMode || "SINGLE_PROVIDER")}</b>
                  <span className="keys-gem-s">Gemini only · consensus off</span>
                </div>
                <div className="keys-gem-tile">
                  <span className="keys-gem-k">Health</span>
                  <b className={`keys-gem-v ${healthBadgeTone(activeHealthState)}`}>{healthLabel(activeHealthState)}</b>
                  <span className="keys-gem-s">{latencyMs ? `${activeHealthState} · ${latencyMs}` : activeHealthState}</span>
                </div>
                <div className="keys-gem-tile">
                  <span className="keys-gem-k">Last Inference</span>
                  <b className="keys-gem-v">{lastSuccessAt ? `${age(Math.max(0, (Date.now() - lastSuccessAt) / 1000))} ago` : "Never"}</b>
                  <span className="keys-gem-s" title={activeModelId}>{activeModelId}</span>
                </div>
                <div className="keys-gem-tile">
                  <span className="keys-gem-k">Last Failure</span>
                  <b className={`keys-gem-v ${lastFailureAt ? "dn" : "up"}`}>
                    {lastFailureAt ? `${age(Math.max(0, (Date.now() - lastFailureAt) / 1000))} ago` : "None"}
                  </b>
                  <span className="keys-gem-s">{lastFailureAt ? "See diagnostic below" : "No recent errors"}</span>
                </div>
              </div>

              {/* 2. Calibration Status Strip */}
              <div className="keys-gem-calbar">
                <div className="keys-gem-calmain">
                  <span className={`keys-gem-caltag ${calCalibrated ? "up" : "amb"}`}>
                    {calCalibrated ? "Calibrated" : "Uncalibrated"}
                  </span>
                  <span>{calMsg}</span>
                </div>
                {calSampleText && <span className="mono muted">{calSampleText}</span>}
              </div>

              {lastErr && (
                <div className="keys-banner bad" style={{ marginTop: 0 }} role="status">
                  <AlertTriangle size={14} />
                  <span>{String(lastErr)}</span>
                </div>
              )}

              {/* 3. Google AI Studio Credential Panel */}
              <div className="keys-prov-section keys-gem-pane">
                <div className="keys-gem-pane-head">
                  <b>Google AI Studio API Key</b>
                  <a
                    className="keys-gem-link"
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Create key at aistudio.google.com ↗
                  </a>
                </div>
                <div className="keys-gem-inputrow">
                  <SecretInput
                    value={geminiKeyInput}
                    onChange={setGeminiKeyInput}
                    placeholder={gemKeySt.set ? `Saved ${gemKeySt.hint} — paste to replace` : "AIzaSy..."}
                    disabled={busyAction !== null}
                  />
                  <button
                    className="btn primary"
                    type="button"
                    disabled={busyAction !== null || !geminiKeyInput.trim()}
                    onClick={saveGeminiApiKey}
                  >
                    {busyAction === "save-gemini-key" ? "Verifying…" : "Verify & save"}
                  </button>
                  <button
                    className="btn"
                    type="button"
                    disabled={busyAction !== null || !gemKeySt.set}
                    onClick={runGeminiKeyTest}
                  >
                    {busyAction === "test-gemini-key" ? "Testing…" : "Test key"}
                  </button>
                </div>
                <p className="keys-gem-note">
                  Keys are verified against Gemini before saving so an invalid key never overwrites a working credential.
                </p>
              </div>

              {/* 4. Forecasting Model & Inference Verification Panel */}
              <div className="keys-prov-section keys-gem-pane">
                <div className="keys-gem-pane-head">
                  <b>Forecasting Model</b>
                  <span className="keys-gem-subhint">Used for direction, brackets, regimes &amp; invalidation checks</span>
                </div>
                <div className="keys-gem-inputrow">
                  <input
                    type="text"
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    placeholder="gemini-3.5-flash-lite"
                    disabled={locked}
                  />
                  <button
                    className="btn primary"
                    type="button"
                    disabled={locked || !geminiModel.trim()}
                    onClick={handleSave}
                  >
                    {busyAction === "save" ? "Saving…" : "Save model"}
                  </button>
                  <button
                    className="btn"
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => runInfTest("gemini")}
                  >
                    <FlaskConical size={12} aria-hidden="true" />
                    {busyAction === "inf:gemini" ? "Testing…" : "Test inference"}
                  </button>
                </div>
                {openTrades > 0 && (
                  <p className="keys-gem-note amb">
                    Close {openTrades} open trade(s) before changing model settings.
                  </p>
                )}
              </div>
            </div>
          );
        })() : (
          <>
            <div className={needsSecondProvider ? "keys-grid2" : ""}>
              <label className="fld">
                {needsSecondProvider ? "Primary model" : "Active AI model"}
                <select
                  value={primaryProvider}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPrimaryProvider(next);
                    if (!needsSecondProvider) {
                      setApprovedProviders([next]);
                      setMinProviders(1);
                    } else {
                      setApprovedProviders((prev) => {
                        const nextSet = new Set(prev);
                        nextSet.add(next);
                        if (nextSet.size < 2) {
                          const secondCandidate =
                            secondaryMode !== "auto" && secondaryMode !== next
                              ? secondaryMode
                              : next === "gemini"
                                ? "openai_compatible"
                                : "gemini";
                          nextSet.add(secondCandidate);
                        }
                        return Array.from(nextSet);
                      });
                    }
                  }}
                  disabled={locked}
                >
                  <option value="gemini">Google Gemini</option>
                  <option value="openai_compatible">OpenAI-Compatible (Ollama / LM Studio / API)</option>
                  <option value="apple_bridge">Apple Remote Bridge</option>
                  <option value="apple">Apple Intelligence (macOS)</option>
                </select>
              </label>
              {needsSecondProvider && (
                <label className="fld">
                  Second model
                  <select
                    value={secondaryMode}
                    onChange={(e) => setSecondaryMode(e.target.value)}
                    disabled={locked}
                  >
                    <option value="auto">Auto (best available)</option>
                    <option value="gemini">Google Gemini</option>
                    <option value="openai_compatible">OpenAI-Compatible (Ollama / LM Studio / API)</option>
                    <option value="apple_bridge">Apple Remote Bridge</option>
                    <option value="apple">Apple Intelligence (macOS)</option>
                  </select>
                </label>
              )}
            </div>

            {showGeminiFieldInline && (
              <div className="keys-inline-group">
                <label className="fld">
                  Gemini model
                  <input
                    type="text"
                    value={geminiModel}
                    onChange={(e) => setGeminiModel(e.target.value)}
                    placeholder="gemini-3.5-flash-lite"
                    disabled={locked}
                  />
                </label>
              </div>
            )}
            {showOpenAIFieldsInline && renderOpenAIFields()}
            {showBridgeFieldsInline && renderBridgeFields()}

            {isWeakeningAuth && (
              <div className="keys-confirm danger" style={{ marginTop: 10 }}>
                <div className="keys-confirm-text">
                  <AlertTriangle size={15} />
                  <div>
                    <b>Confirm reduced consensus check</b>
                    <span>Fewer independent models will verify live trades before entry.</span>
                  </div>
                </div>
                <label className="keys-check" style={{ fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={confirmWeaken}
                    onChange={(e) => setConfirmWeaken(e.target.checked)}
                    disabled={busyAction !== null}
                  />
                  <span>I confirm this change</span>
                </label>
              </div>
            )}

            <div className="keyactions" style={{ marginTop: 12 }}>
              <button
                className="btn primary"
                type="button"
                disabled={locked}
                onClick={handleSave}
              >
                {busyAction === "save" ? "Saving…" : "Save settings"}
              </button>
              {openTrades > 0 && (
                <span className="muted">Close {openTrades} open trade(s) before changing providers.</span>
              )}
            </div>
          </>
        )}
      </div>

      {/* Compact provider status rows (multi-provider mode only; Gemini-only already shows unified status above) */}
      {!isGeminiOnly && visibleProviders.length > 0 && (
        <div className="keys-prov-list">
          {visibleProviders.map((p: any) => {
            const id = p.identity?.providerId || "";
            const health = p.health || {};
            const lastTest = testResults[id];
            const errLine = health.lastError || lastTest?.error || "";
            const metaParts = [
              p.identity?.modelId || "",
              health.latencyMs != null ? `${Math.round(health.latencyMs)} ms` : "",
              health.lastSuccessAt ? `checked ${age(Math.max(0, (Date.now() - health.lastSuccessAt) / 1000))} ago` : "",
            ].filter(Boolean);
            return (
              <div key={id} className="keys-prov-card">
                <div className="keys-prov-top">
                  <ModelLogo provider={id} size={18} />
                  <div className="keys-prov-info">
                    <b>{p.identity?.providerName || providerShortLabel(id)}</b>
                    {metaParts.length > 0 && (
                      <span className="muted mono">{metaParts.join(" · ")}</span>
                    )}
                  </div>
                  <span className={`keys-prov-state ${healthBadgeTone(health.state)}`}>
                    {healthLabel(health.state)}
                  </span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busyAction !== null}
                    onClick={() => runInfTest(id)}
                  >
                    <FlaskConical size={11} aria-hidden="true" />
                    {busyAction === `inf:${id}` ? "Testing…" : "Test"}
                  </button>
                </div>
                {errLine && (
                  <div className="keys-prov-err">{errLine}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Collapsible Advanced settings for power users */}
      <div className="keys-adv-wrap">
        <button
          type="button"
          className="keys-adv-toggle"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? <ChevronDown size={14} strokeWidth={1.8} /> : <ChevronRight size={14} strokeWidth={1.8} />}
          <span>Advanced settings &amp; calibration</span>
        </button>

        {showAdvanced && (
          <div className="keys-adv-body">
            {!isGeminiOnly && (
              <>
                <div className="keys-prov-section">
                  <div className="keys-inline-title" style={{ marginBottom: 8 }}>Provider mode (optional)</div>
                  <div className="keys-mode-row" role="radiogroup" aria-label="Consensus mode" style={{ marginBottom: 8 }}>
                    {MODE_OPTIONS.map((opt) => {
                      const active = operatingMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          className={`keys-mode-btn${active ? " on" : ""}`}
                          disabled={locked}
                          onClick={() => selectMode(opt.id, opt.min)}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  <p className="keys-simple-desc" style={{ marginBottom: 10 }}>{activeModeMeta.desc}</p>
                  <div className="keys-grid2">
                    <label className="fld">
                      Minimum healthy models
                      <select
                        value={minProviders}
                        onChange={(e) => setMinProviders(Number(e.target.value))}
                        disabled={locked || !needsSecondProvider}
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <option
                            key={n}
                            value={n}
                            disabled={operatingMode === "ADAPTIVE_PROVIDER" && n > Math.max(1, approvedProviders.length)}
                          >
                            {n === 1 ? "1 model" : `${n} models`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="keys-check-align">
                      <label className="keys-check">
                        <input
                          type="checkbox"
                          checked={allowSingleLive}
                          onChange={(e) => {
                            setAllowSingleLive(e.target.checked);
                            setConfirmWeaken(false);
                          }}
                          disabled={locked}
                        />
                        <span>Allow single-model live entries</span>
                      </label>
                    </div>
                  </div>

                  <div className="keys-prov-checkrow">
                    <span className="muted" style={{ fontSize: 12 }}>Allowed:</span>
                    {[
                      { id: "gemini", label: "Gemini" },
                      { id: "openai_compatible", label: "OpenAI-Compatible" },
                      { id: "apple_bridge", label: "Apple Bridge" },
                      { id: "apple", label: "Apple Native" },
                    ].map((item) => (
                      <label key={item.id} className="keys-check">
                        <input
                          type="checkbox"
                          checked={approvedProviders.includes(item.id)}
                          onChange={() => toggleApproved(item.id)}
                          disabled={locked}
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>

                {(!showGeminiFieldInline || !showOpenAIFieldsInline || !showBridgeFieldsInline) && (
                  <div className="keys-prov-section">
                    <div className="keys-inline-title" style={{ marginBottom: 8 }}>Other provider endpoints</div>
                    {!showGeminiFieldInline && (
                      <div style={{ marginBottom: 10 }}>
                        <label className="fld">
                          Gemini model
                          <input
                            type="text"
                            value={geminiModel}
                            onChange={(e) => setGeminiModel(e.target.value)}
                            placeholder="gemini-3.5-flash-lite"
                            disabled={locked}
                          />
                        </label>
                      </div>
                    )}
                    {!showOpenAIFieldsInline && renderOpenAIFields()}
                    {!showBridgeFieldsInline && renderBridgeFields()}
                  </div>
                )}
              </>
            )}

            {!isGeminiOnly && providerList.length > 0 && (
              <div className="keys-prov-section">
                <div className="keys-inline-title" style={{ marginBottom: 8 }}>Quick connection checks</div>
                <div className="keys-adv-checks">
                  {providerList.map((p: any) => {
                    const id = p.identity?.providerId || "";
                    return (
                      <button
                        key={id}
                        type="button"
                        className="btn sm"
                        disabled={busyAction !== null}
                        onClick={() => runConnTest(id)}
                      >
                        <RefreshCw size={11} className={busyAction === `conn:${id}` ? "spin" : ""} aria-hidden="true" />
                        {busyAction === `conn:${id}` ? "Checking…" : providerShortLabel(id)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="keys-prov-section">
              <div className="keys-adv-cal-head">
                <b>Model calibration</b>
                <span className="muted mono">
                  min {calSnap?.minCalibrationSamples ?? 20} samples · required live: {calSnap?.requireCalibrationForLive ? "yes" : "no"}
                </span>
              </div>
              {allCalRows.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>No calibration records yet.</div>
              ) : (
                <div className="table-scroll">
                  <div className="keys-cal-table mono">
                    <div className="keys-cal-row keys-cal-head">
                      <span>Provider / Model</span>
                      <span>Samples</span>
                      <span>Status</span>
                      <span>Acc / Brier</span>
                      <span>ECE</span>
                    </div>
                    {allCalRows.map((row: any) => {
                      const st = row.stats || row;
                      const cal = Boolean(row.calibrated);
                      const n = Number(row.sampleSize ?? st?.sampleSize ?? 0);
                      const acc = st?.directionAccuracy != null ? `${Math.round(st.directionAccuracy * 100)}%` : "—";
                      const brier = st?.brierScore != null ? Number(st.brierScore).toFixed(3) : "—";
                      const ece = st?.calibrationError != null ? Number(st.calibrationError).toFixed(3) : "—";
                      return (
                        <div key={row.calibrationKey} className="keys-cal-row">
                          <span title={row.calibrationKey}>
                            {row.providerId} · {row.modelId || "(legacy)"}
                          </span>
                          <span>
                            {n}/{row.minRequired ?? calSnap?.minCalibrationSamples ?? 20}
                          </span>
                          <span className={cal ? "up" : "amb"}>{cal ? "ready" : row.status || "collecting"}</span>
                          <span>
                            {acc} / {brier}
                          </span>
                          <span>{ece}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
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
  const [provSnap, setProvSnap] = useState<any>(null);
  const [calSnap, setCalSnap] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const auth = useStore((s) => s.auth);

  const load = async () => {
    const [kr, pr, cal] = await Promise.all([
      api("/api/keys"),
      fetchProviders().catch(() => null),
      fetchProviderCalibration().catch(() => null),
    ]);
    setK(kr);
    setProvSnap(pr);
    setCalSnap(cal);
    setErr(null);
  };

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

  const primaryId = provSnap?.primaryProvider || k?.active_model || "gemini";
  const primaryEntry = (provSnap?.providers || []).find((p: any) => p.identity?.providerId === primaryId);
  const primaryState = primaryEntry?.health?.state || (primaryId === "gemini" && gem.set ? "CONFIGURED" : "NOT_CONFIGURED");
  const primaryTitle = primaryEntry?.identity?.providerName || (primaryId === "apple" ? "Apple Intelligence" : "Gemini AI");
  const primaryModelName = primaryEntry?.identity?.modelId || gem.model_id || primaryId;

  const binance = k?.binance || k?.bybit || {};
  const isLiveVenue = binance.venue === "binance";
  const openTrades = Number(k?.open_trades || 0);
  const unresolvedEmergencies = Number(k?.unresolved_emergencies || 0);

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
        <span className="ph-title">API keys, AI provider &amp; vault security</span>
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
                <span>{primaryTitle}</span>
                <b className={healthBadgeTone(primaryState)}>{healthLabel(primaryState)}</b>
              </div>
              <div className="keys-hmain">
                {primaryModelName}
              </div>
              {primaryId === "gemini" ? (
                <div className="keys-qrow">
                  <div className="keys-qbar">
                    <div style={{ width: `${quotaPct}%` }} />
                  </div>
                  <span className="mono">
                    {usedReq}/{maxReq} req/h
                  </span>
                </div>
              ) : (
                <div className="keys-hsub mono">
                  {primaryEntry?.health?.latencyMs != null
                    ? `Last latency ${primaryEntry.health.latencyMs} ms`
                    : "Active primary provider"}
                </div>
              )}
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
              <div className={`keys-hsub${openTrades > 0 || unresolvedEmergencies > 0 ? " amb" : ""}`}>
                {openTrades > 0
                  ? `${openTrades} open trade${openTrades === 1 ? "" : "s"} — config locked`
                  : unresolvedEmergencies > 0
                    ? `${unresolvedEmergencies} unresolved emergenc${unresolvedEmergencies === 1 ? "y" : "ies"} — venue switch locked`
                    : "0 open trades — safe to modify"}
              </div>
            </div>
          </div>

          <div className="keys-stack">
            <UniversalProvidersCard
              openTrades={openTrades}
              k={k}
              provSnap={provSnap}
              calSnap={calSnap}
              onRefresh={saved}
            />
            {provSnap?.geminiOnlyMode === false &&
              (primaryId === "gemini" ||
                (provSnap?.operatingMode !== "SINGLE_PROVIDER" &&
                  (provSnap?.secondaryMode === "gemini" || provSnap?.secondaryMode === "auto"))) && (
              <GeminiCard k={k} active={primaryId === "gemini"} onSaved={saved} />
            )}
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
