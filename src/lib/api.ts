// Served on the same origin (Express + Vite/static UI + /ws on port 3000).
import { setState } from "./store";
import { INITIAL_NEURAL_CORE_STATE } from "./neuralCore";

export const API_BASE = "";

type AuthKind = "pin4" | "passphrase" | "token" | null;
type AuthMode = "env_token" | "claimed" | "unclaimed";

let authToken: string | null = null;
if (typeof window !== "undefined") {
  try {
    localStorage.removeItem("calibrain.authToken");
  } catch {
    // ignore storage failures
  }
}

export const getAuthToken = () => authToken;
export const setAuthToken = (tok: string | null) => {
  authToken = tok && tok.trim() ? tok.trim() : null;
};

export const WS_URL = (): string =>
  `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;

export const WS_PROTOCOLS = (): string[] | undefined => {
  if (!authToken) return undefined;
  const bytes = new TextEncoder().encode(authToken);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64u = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return ["calibrain", `cbauth.${b64u}`];
};

export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
  const headers = new Headers(opts?.headers || {});
  if (authToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }
  const method = String(opts?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD" && !headers.has("X-Calibrain-Request")) {
    headers.set("X-Calibrain-Request", "1");
  }
  const signal =
    opts?.signal ||
    (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(30_000)
      : undefined);
  const r = await fetch(API_BASE + path, { cache: "no-store", ...opts, headers, ...(signal ? { signal } : {}) });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 && body?.auth_required) {
      authToken = null;
      setState((s) => ({
        auth: {
          ...s.auth,
          checked: true,
          requiresAuth: true,
          authenticated: false,
          local: false,
          mode: body.mode || s.auth.mode,
          passcodeKind: body.passcode_kind ?? s.auth.passcodeKind,
          requirePassphrase:
            typeof body.require_passphrase === "boolean" ? body.require_passphrase : s.auth.requirePassphrase,
        },
      }));
    }
    const err = new Error(body.error || r.statusText) as Error & { status?: number; authRequired?: boolean; liveConfirmationRequired?: boolean; retryAfterSec?: number };
    err.status = r.status;
    err.authRequired = !!body?.auth_required;
    err.liveConfirmationRequired = !!body?.live_confirmation_required;
    err.retryAfterSec = typeof body?.retry_after_sec === "number" ? body.retry_after_sec : undefined;
    throw err;
  }
  return (r.headers.get("content-type")?.includes("json") ? r.json() : r.text()) as Promise<T>;
}

export const post = <T = any>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

export async function refreshAuthStatus() {
  const st = await api<{ local: boolean; authenticated: boolean; requires_auth: boolean; mode: AuthMode; passcode_kind?: AuthKind; require_passphrase?: boolean }>("/api/auth/status");
  setState({
    auth: {
      checked: true,
      requiresAuth: !!st.requires_auth,
      authenticated: !!st.authenticated,
      mode: st.mode || "unclaimed",
      passcodeKind: st.passcode_kind ?? null,
      local: !!st.local,
      requirePassphrase: !!st.require_passphrase,
    },
  });
  return st;
}

export async function claimPasscode(passcode: string) {
  const res = await post<{ ok: boolean; token: string; expiresAt: number; mode: AuthMode; passcode_kind?: AuthKind }>("/api/auth/claim", { passcode });
  setAuthToken(res.token);
  setState((s) => ({
    auth: { ...s.auth, checked: true, authenticated: true, mode: res.mode || "claimed", passcodeKind: res.passcode_kind ?? s.auth.passcodeKind },
    apiError: null,
  }));
  return res;
}

export async function loginPasscode(passcode: string) {
  const res = await post<{ ok: boolean; token: string; expiresAt: number; mode: AuthMode; passcode_kind?: AuthKind }>("/api/auth/login", { passcode });
  setAuthToken(res.token);
  setState((s) => ({
    auth: { ...s.auth, checked: true, authenticated: true, mode: res.mode || s.auth.mode, passcodeKind: res.passcode_kind ?? s.auth.passcodeKind },
    apiError: null,
  }));
  return res;
}

export async function changePasscode(currentPasscode: string | null, newPasscode: string) {
  const res = await post<{ ok: boolean; token: string; expiresAt: number; mode: AuthMode; passcode_kind?: AuthKind }>("/api/auth/change", {
    ...(currentPasscode != null ? { current_passcode: currentPasscode } : {}),
    new_passcode: newPasscode,
  });
  setAuthToken(res.token);
  setState((s) => ({
    auth: { ...s.auth, checked: true, authenticated: true, mode: res.mode || "claimed", passcodeKind: res.passcode_kind ?? s.auth.passcodeKind },
    apiError: null,
  }));
  return res;
}

export async function logoutSession() {
  await post("/api/auth/logout").catch(() => {});
  setAuthToken(null);
  setState((s) => ({
    ov: null,
    mon: null,
    mkt: null,
    decisions: [],
    latest: {},
    news: { headlines: [], forecasts: [] },
    perf: {},
    neuralCore: INITIAL_NEURAL_CORE_STATE,
    ticks: {},
    book: null,
    auth: { ...s.auth, authenticated: s.auth.local },
  }));
}

