// Served on the same origin (Express + Vite/static UI + /ws on port 3000).
import { setState } from "./store";

export const API_BASE = "";

const AUTH_STORAGE_KEY = "calibrain.authToken";
let authToken: string | null = (() => {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(AUTH_STORAGE_KEY);
  } catch {
    return null;
  }
})();
export const getAuthToken = () => authToken;
export const setAuthToken = (tok: string | null) => {
  authToken = tok && tok.trim() ? tok.trim() : null;
  if (typeof window !== "undefined") {
    try {
      if (authToken) localStorage.setItem(AUTH_STORAGE_KEY, authToken);
      else localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // ignore storage failures
    }
  }
};

export const WS_URL = (): string => {
  const base = `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/ws`;
  return authToken ? `${base}?token=${encodeURIComponent(authToken)}` : base;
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
  const r = await fetch(API_BASE + path, { cache: "no-store", ...opts, headers });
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
        },
      }));
    }
    const err = new Error(body.error || r.statusText) as Error & { status?: number; authRequired?: boolean; liveConfirmationRequired?: boolean };
    err.status = r.status;
    err.authRequired = !!body?.auth_required;
    err.liveConfirmationRequired = !!body?.live_confirmation_required;
    throw err;
  }
  return (r.headers.get("content-type")?.includes("json") ? r.json() : r.text()) as Promise<T>;
}

export const post = <T = any>(path: string, body?: unknown) =>
  api<T>(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });

export async function refreshAuthStatus() {
  const st = await api<{ local: boolean; authenticated: boolean; requires_auth: boolean; mode: "env_token" | "claimed" | "unclaimed" }>("/api/auth/status");
  setState({
    auth: {
      checked: true,
      requiresAuth: !!st.requires_auth,
      authenticated: !!st.authenticated,
      mode: st.mode || "unclaimed",
      local: !!st.local,
    },
  });
  return st;
}

export async function claimPasscode(passcode: string) {
  const res = await post<{ ok: boolean; token: string; expiresAt: number; mode: "env_token" | "claimed" | "unclaimed" }>("/api/auth/claim", { passcode });
  setAuthToken(res.token);
  setState((s) => ({
    auth: { ...s.auth, checked: true, authenticated: true, mode: res.mode || "claimed" },
    apiError: null,
  }));
  return res;
}

export async function loginPasscode(passcode: string) {
  const res = await post<{ ok: boolean; token: string; expiresAt: number; mode: "env_token" | "claimed" | "unclaimed" }>("/api/auth/login", { passcode });
  setAuthToken(res.token);
  setState((s) => ({
    auth: { ...s.auth, checked: true, authenticated: true, mode: res.mode || s.auth.mode },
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
    auth: { ...s.auth, authenticated: s.auth.local },
  }));
}

