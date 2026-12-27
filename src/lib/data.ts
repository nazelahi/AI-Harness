"use client";
// Loaders (REST, for slow-changing data) and the live socket (/ws, for everything that moves).
import { api, post, setAuthToken, WS_PROTOCOLS, WS_URL } from "./api";
import { getState, pushBar, setState, type Tick } from "./store";
import { applyNeuralCoreEvent, applyNeuralCoreHistory, applyNeuralCoreSnapshot, INITIAL_NEURAL_CORE_STATE, type NeuralCoreHistoryResponse, type NeuralCoreSnapshot } from "./neuralCore";
import { clearReadings, loadReadings, onReadingEvent, currentChartType } from "./readings";

const CHART_TFS = new Set(["1", "5", "15", "60", "240"]);
import { notifyEvent, notifySignal, notifyTrade } from "./notifications";

export async function loadOverview() {
  try {
    const ov = await api("/api/overview");
    if (!ov || typeof ov !== "object" || !ov.settings) {
      throw new Error("Invalid overview response from server");
    }
    const syms: string[] = Array.isArray(ov.settings.symbols) ? ov.settings.symbols : [];
    const prevSym = getState().symbol;
    const nextSym = prevSym && syms.includes(prevSym) ? prevSym : syms[0] || null;
    setState((s) => ({
      ov,
      apiError: null,
      symbol: nextSym,
      mkt: s.mkt && s.mkt.symbol === nextSym ? s.mkt : null,
      tf: s.ov ? s.tf : CHART_TFS.has(String(ov.settings.decision_tf_minutes)) ? String(ov.settings.decision_tf_minutes) : s.tf,
    }));
    if (prevSym && nextSym && prevSym !== nextSym) {
      sendWatch();
      loadMarket().catch(() => {});
      loadNeuralCoreSnapshot(nextSym).catch(() => {});
      clearReadings();
      if (currentChartType() !== "candles") loadReadings().catch(() => {});
    }
  } catch (e: any) {
    if (!e?.authRequired) setState({ apiError: String(e?.message || e) });
    throw e;
  }
}
export async function loadMonitor() {
  const mon = await api("/api/monitor");
  if (!mon || typeof mon !== "object" || !Array.isArray(mon.rows)) {
    throw new Error("Invalid monitor response from server");
  }
  setState({ mon, apiError: null });
}
export async function loadMarket() {
  const { symbol, tf } = getState();
  if (!symbol) return;
  const mkt = await api(`/api/market/${encodeURIComponent(symbol)}?tf=${encodeURIComponent(tf)}`);
  if (!mkt || typeof mkt !== "object" || !mkt.symbol) return;
  // drop a stale response if the user switched symbol/timeframe meanwhile
  if (getState().symbol === mkt.symbol && getState().tf === mkt.tf) setState({ mkt });
}
export async function loadDecisions() {
  const decisions = await api<any[]>("/api/decisions?limit=400");
  if (!Array.isArray(decisions)) return;
  const latest: Record<string, any> = {};
  for (const d of decisions) if (!latest[d.symbol] && !d.probe) latest[d.symbol] = d;
  setState({ decisions, latest });
}
export async function loadPerf() {
  const perf = await api("/api/perf");
  if (!perf || typeof perf !== "object" || Array.isArray(perf)) return;
  setState({ perf });
}
export async function loadNews() {
  const news = await api("/api/news");
  if (!news || typeof news !== "object") return;
  setState({ news });
}
export async function loadNeuralCoreSnapshot(symbol?: string | null) {
  const sym = (symbol ?? getState().symbol ?? "").toUpperCase();
  const qs = sym ? `?symbol=${encodeURIComponent(sym)}` : "";
  const snap = await api<NeuralCoreSnapshot>(`/api/neural-core/snapshot${qs}`);
  if (!snap || typeof snap !== "object" || !Array.isArray(snap.events)) return;
  const activeSym = (getState().symbol ?? "").toUpperCase();
  if (sym && activeSym && sym !== activeSym) return;
  setState((s) => ({ neuralCore: applyNeuralCoreSnapshot(s.neuralCore, snap) }));
}

export async function loadNeuralCoreHistory(
  symbol?: string | null,
  opts: {
    beforeTs?: number | null;
    beforeSeq?: number | null;
    limit?: number;
    stage?: string | null;
    status?: string | null;
    decisionId?: string | null;
  } = {}
) {
  const sym = String(symbol ?? getState().symbol ?? "").toUpperCase();
  const q = new URLSearchParams();
  if (sym) q.set("symbol", sym);
  if (opts.limit != null) q.set("limit", String(opts.limit));
  if (opts.beforeTs != null && opts.beforeSeq != null) {
    q.set("beforeTs", String(opts.beforeTs));
    q.set("beforeSeq", String(opts.beforeSeq));
  }
  if (opts.stage) q.set("stage", opts.stage);
  if (opts.status) q.set("status", opts.status);
  if (opts.decisionId) q.set("decisionId", opts.decisionId);
  const page = await api<NeuralCoreHistoryResponse>(`/api/neural-core/history?${q.toString()}`);
  if (!page || typeof page !== "object" || !Array.isArray(page.events) || !sym) return page;
  setState((s) => ({
    neuralCore: applyNeuralCoreHistory(
      s.neuralCore,
      sym,
      page.events,
      Boolean(page.hasMore),
      page.nextCursor ?? null,
      Number.isFinite(Number(page.total)) ? Number(page.total) : undefined
    ),
  }));
  return page;
}

export async function fetchDecisionDetail(id: number) {
  return api<any>(`/api/decision/${id}`);
}

export async function fetchProviders() {
  return api<any>("/api/providers");
}

export async function fetchProviderCapabilities() {
  return api<any>("/api/providers/capabilities");
}

export async function fetchProvidersHealth() {
  return api<any>("/api/providers/health");
}

export async function testProviderConnection(providerId: string) {
  return post<any>(`/api/providers/${encodeURIComponent(providerId)}/test`, {});
}

export async function testProviderInference(providerId: string) {
  return post<any>(`/api/providers/${encodeURIComponent(providerId)}/test-inference`, {});
}

export async function fetchProviderCalibration(cutoffTs?: number) {
  const qs = cutoffTs ? `?cutoffTs=${encodeURIComponent(String(cutoffTs))}` : "";
  return api<any>(`/api/providers/calibration${qs}`);
}

export async function saveProviderConfig(payload: Record<string, any>) {
  return post<any>("/api/providers/config", payload);
}

export function selectSymbol(symbol: string) {
  setState({ symbol, mkt: null, book: null });
  sendWatch();
  loadMarket().catch((e: any) => setState({ apiError: String(e?.message || e) }));
  loadNeuralCoreSnapshot(symbol).catch(() => {});
  clearReadings();
  if (currentChartType() !== "candles") loadReadings().catch(() => {});
}
export function selectTf(tf: string) {
  setState({ tf });
  sendWatch();
  loadMarket().catch((e: any) => setState({ apiError: String(e?.message || e) }));
}

let ws: WebSocket | null = null;
function sendWatch() {
  const { symbol, tf } = getState();
  if (ws?.readyState === WebSocket.OPEN && symbol) ws.send(JSON.stringify({ op: "watch", symbol, tf }));
}

const debounced = new Map<string, ReturnType<typeof setTimeout>>();
function soon(key: string, fn: () => Promise<unknown>, ms = 150) {
  clearTimeout(debounced.get(key));
  debounced.set(key, setTimeout(() => {
    debounced.delete(key);
    fn().catch(() => {});
  }, ms));
}

export function connectSocket() {
  let retry = 500;
  let closed = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (closed) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      ws.onclose = null;
      ws.close();
    }
    const protos = WS_PROTOCOLS();
    const sock = protos ? new WebSocket(WS_URL(), protos) : new WebSocket(WS_URL());
    ws = sock;
    sock.onopen = () => {
      if (closed) {
        sock.close();
        return;
      }
      retry = 500;
      setState((s) => ({ socket: { ...s.socket, connected: true } }));
      sendWatch();
      loadNeuralCoreSnapshot().catch(() => {});
    };
    sock.onmessage = (e) => {
      if (closed) return;
      let msg: any;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      const now = Date.now();
      if (msg.kind === "market") {
        const d = msg.data;
        const latencyMs = d.ts ? Math.max(0, now - d.ts * 1000) : null;
        setState((s) => {
          const patch: any = { socket: { connected: true, lastMsg: now, latencyMs, msgs: s.socket.msgs + 1 } };
          if (d.ticks) {
            const ticks = { ...s.ticks };
            for (const [sym, t] of Object.entries<Tick>(d.ticks)) ticks[sym] = { ...ticks[sym], ...t, ts: now };
            patch.ticks = ticks;
          }
          if (d.book && d.book.symbol === s.symbol) patch.book = { ...d.book, ts: now };
          return patch;
        });
        if (d.bar) pushBar(d.bar);
        return;
      }
      setState((s) => ({ socket: { ...s.socket, lastMsg: now, msgs: s.socket.msgs + 1 } }));
      const kind: string = msg.kind;
      if (kind === "account") setState((s) => (s.ov ? { ov: { ...s.ov, account: msg.data } } : {}));
      else if (kind === "decision" || kind === "probe" || kind === "labels") {
        if (kind === "decision" && msg.data) {
          notifySignal(msg.data);
        }
        soon("dec", loadDecisions);
        setState((s) => ({ rev: { ...s.rev, eval: s.rev.eval + 1 } }));
      } else if (kind === "trade") {
        if (msg.data) {
          notifyTrade(msg.data);
        }
        soon("ov", loadOverview);
        setState((s) => ({ rev: { ...s.rev, trades: s.rev.trades + 1, eval: s.rev.eval + 1 } }));
      } else if (kind === "news") soon("news", loadNews, 500);
      else if (kind === "context") {
        soon("mon", loadMonitor, 300);
        if (msg.data?.kind === "news") soon("news", loadNews, 300);
      }
      else if (kind === "settings") {
        soon("ov", loadOverview);
        soon("mon", loadMonitor);
        soon("nc", () => loadNeuralCoreSnapshot());
      }
      else if (kind === "reading" || kind === "readings_backfill") onReadingEvent(msg.data?.symbol);
      else if (kind === "event") {
        const ev = msg.data;
        if (
          ev?.level === "trade" ||
          ev?.level === "error" ||
          (ev?.kind && (String(ev.kind).startsWith("trade_") || ev.kind === "halt" || ev.kind === "order_error" || ev.kind === "emergency"))
        ) {
          notifyEvent(ev);
        }
        setState((s) => ({ rev: { ...s.rev, events: s.rev.events + 1 } }));
      } else if (kind === "diagnostic") setState((s) => ({ rev: { ...s.rev, diagnostics: s.rev.diagnostics + 1 } }));
      else if (kind === "neural_core" && msg.data) {
        setState((s) => ({ neuralCore: applyNeuralCoreEvent(s.neuralCore, msg.data) }));
      }
    };
    sock.onclose = (ev) => {
      if (ws === sock) ws = null;
      setState((s) => ({
        socket: { ...s.socket, connected: false },
        neuralCore: { ...s.neuralCore, connected: false },
      }));
      if (closed) return;
      if (ev.code === 4401) {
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
          auth: { ...s.auth, checked: true, requiresAuth: true, authenticated: false },
        }));
        return;
      }
      if (ev.code === 4403) {
        setState({ apiError: "Live stream rejected (4403): origin not allowed." });
        return;
      }
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(open, retry);
      retry = Math.min(retry * 2, 8000);
    };
    sock.onerror = () => {
      if (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING) {
        sock.close();
      }
    };
  };
  open();
  return () => {
    closed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    for (const timer of debounced.values()) clearTimeout(timer);
    debounced.clear();
    if (ws) {
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
  };
}
