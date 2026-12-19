"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { fetchDecisionDetail, loadNeuralCoreHistory, loadNeuralCoreSnapshot } from "@/lib/data";
import {
  buildExplanationView,
  deriveEdgeActive,
  formatStageShortLabel,
  mergeNeuralEvents,
  stageStatusDisplay,
  statusTone,
  summarizeNeuralEvents,
  type NeuralCoreDecisionSummary,
  type NeuralCoreEvent,
  type NeuralCoreProviderAvailability,
  type NeuralCoreStage,
  type NeuralCoreStatus,
} from "@/lib/neuralCore";
import { age, fx, hhmmss, isNum, px, sg, short } from "@/lib/format";
import { ask, useNow } from "./TopBar";
import { openDecision } from "./Monitor";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  CircleCheck,
  CircleSlash,
  Cpu,
  Download,
  FileSearch,
  History,
  Layers,
  Loader2,
  Pause,
  Play,
  Search,
  Sparkles,
  Zap,
} from "lucide-react";
import { useTheme } from "@/lib/theme";

type NodePos = {
  stage: NeuralCoreStage;
  x: number;
  y: number;
  label: string;
  r: number;
};

const SVG_W = 1164;
const SVG_H = 140;
const CORE_X = 372;
const CORE_Y = 62;

const NODES: NodePos[] = [
  { stage: "MARKET_DATA", x: 52, y: 62, label: "Market Data", r: 16 },
  { stage: "FEATURE_ENGINE", x: 162, y: 62, label: "Features", r: 16 },
  { stage: "AI_GEMINI", x: 300, y: 26, label: "Gemini AI", r: 14.5 },
  { stage: "AI_APPLE", x: 300, y: 94, label: "Apple Intel", r: 14.5 },
  { stage: "AI_CONSENSUS", x: 444, y: 62, label: "Consensus", r: 15.5 },
  { stage: "FORECAST_INTEGRITY", x: 564, y: 62, label: "Integrity", r: 16 },
  { stage: "QUANT_ANALYSIS", x: 676, y: 62, label: "Quant EV", r: 16 },
  { stage: "STRATEGY_SELECTION", x: 786, y: 62, label: "Strategy", r: 15.5 },
  { stage: "RISK_AUTHORIZATION", x: 896, y: 62, label: "Risk Gate", r: 15.5 },
  { stage: "FINAL_DECISION", x: 1004, y: 62, label: "Decision", r: 18 },
  { stage: "EXECUTION", x: 1112, y: 62, label: "Execution", r: 16 },
];

type EdgeDef = {
  id: string;
  from: NeuralCoreStage;
  to: NeuralCoreStage;
  d: string;
};

const EDGES: EdgeDef[] = [
  { id: "md-fe", from: "MARKET_DATA", to: "FEATURE_ENGINE", d: "M 68 62 C 98 62, 118 62, 146 62" },
  { id: "fe-gem", from: "FEATURE_ENGINE", to: "AI_GEMINI", d: "M 178 57 C 218 48, 246 26, 285.5 26" },
  { id: "fe-app", from: "FEATURE_ENGINE", to: "AI_APPLE", d: "M 178 67 C 218 76, 246 94, 285.5 94" },
  { id: "gem-con", from: "AI_GEMINI", to: "AI_CONSENSUS", d: "M 314.5 26 C 362 26, 392 53, 428.5 59" },
  { id: "app-con", from: "AI_APPLE", to: "AI_CONSENSUS", d: "M 314.5 94 C 362 94, 392 71, 428.5 65" },
  { id: "con-int", from: "AI_CONSENSUS", to: "FORECAST_INTEGRITY", d: "M 459.5 62 C 492 62, 518 62, 548 62" },
  { id: "int-q", from: "FORECAST_INTEGRITY", to: "QUANT_ANALYSIS", d: "M 580 62 C 608 62, 632 62, 660 62" },
  { id: "q-st", from: "QUANT_ANALYSIS", to: "STRATEGY_SELECTION", d: "M 692 62 C 720 62, 744 62, 770.5 62" },
  { id: "st-r", from: "STRATEGY_SELECTION", to: "RISK_AUTHORIZATION", d: "M 801.5 62 C 830 62, 854 62, 880.5 62" },
  { id: "r-f", from: "RISK_AUTHORIZATION", to: "FINAL_DECISION", d: "M 911.5 62 C 938 62, 960 62, 986 62" },
  { id: "f-ex", from: "FINAL_DECISION", to: "EXECUTION", d: "M 1022 62 C 1048 62, 1070 62, 1096 62" },
];

const STAGE_STATUS_OPTIONS: Array<{ value: NeuralCoreStatus; label: string }> = [
  { value: "completed", label: "Completed" },
  { value: "processing", label: "Processing" },
  { value: "blocked", label: "Blocked" },
  { value: "failed", label: "Failed" },
  { value: "authorized", label: "Authorized" },
  { value: "rejected", label: "Rejected" },
  { value: "caution", label: "Caution" },
  { value: "paper_only", label: "Paper only" },
  { value: "not_executed", label: "Not run" },
  { value: "unavailable", label: "Unavailable" },
];

function fmtDurMs(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  const v = Math.max(0, ms);
  if (v < 1000) return Math.round(v) + "ms";
  if (v < 60000) return (v / 1000).toFixed(1) + "s";
  const m = Math.floor(v / 60000);
  const s = Math.round((v % 60000) / 1000);
  return m + "m " + s + "s";
}

function actionToneClass(action: string | null | undefined): string {
  const a = (action || "").toUpperCase();
  if (a === "BUY" || a === "LONG") return "up";
  if (a === "SELL" || a === "SHORT") return "dn";
  if (a === "REVERSE") return "nc-tone-info";
  return "muted";
}

function toneHex(tone: ReturnType<typeof statusTone>): string {
  switch (tone) {
    case "ok": return "var(--up)";
    case "teal": return "var(--accent-hi)";
    case "info": return "var(--info)";
    case "warn": return "var(--warn)";
    case "bad": return "var(--down)";
    case "muted":
    default: return "var(--nc-muted-node)";
  }
}

function compactProviderLabel(rawLabel: string | null | undefined, providerId?: string | null): string {
  const txt = String(rawLabel || "").trim();
  const id = String(providerId || "").toLowerCase();
  if (!txt) {
    if (id === "gemini") return "Gemini AI";
    if (id === "openai_compatible") return "OpenAI-Compat";
    if (id === "apple_bridge") return "Apple Bridge";
    if (id === "apple") return "Apple Intel";
    return "AI Provider";
  }
  if (/ollama/i.test(txt)) return "Ollama";
  if (/lm studio/i.test(txt)) return "LM Studio";
  if (/openai-compatible/i.test(txt)) return "OpenAI-Compat";
  if (/bridge/i.test(txt)) return "Apple Bridge";
  if (/apple intelligence/i.test(txt)) return "Apple Intel";
  if (/gemini/i.test(txt)) return "Gemini AI";
  return txt.length > 14 ? txt.slice(0, 13) + "…" : txt;
}

function getDynamicNodeLabel(
  node: NodePos,
  providers: NeuralCoreProviderAvailability | null
): string {
  if (node.stage === "AI_GEMINI" || node.stage === "AI_PRIMARY") {
    return compactProviderLabel(
      providers?.primary?.providerName || providers?.gemini?.label,
      providers?.primary?.providerId || "gemini"
    );
  }
  if (node.stage === "AI_APPLE" || node.stage === "AI_SECONDARY") {
    if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) {
      return "Single Mode";
    }
    return compactProviderLabel(
      providers?.secondary?.label || providers?.apple?.label,
      providers?.secondary?.provider || "apple"
    );
  }
  return node.label;
}

function healthToneClass(state: string | undefined | null): string {
  switch (state) {
    case "AVAILABLE":
      return "up";
    case "CONFIGURED":
    case "INITIALIZING":
    case "NOT_VERIFIED":
    case "DEGRADED":
      return "amb";
    case "UNAVAILABLE":
    case "PERMISSION_DENIED":
    case "ERROR":
      return "dn";
    default:
      return "muted";
  }
}

function isOfflineHealth(state: string | undefined | null): boolean {
  return state === "NOT_CONFIGURED" || state === "UNAVAILABLE" || state === "PERMISSION_DENIED" || state === "ERROR";
}

function resolveStageStatus(
  stage: NeuralCoreStage,
  summary: NeuralCoreDecisionSummary | null,
  providers: NeuralCoreProviderAvailability | null,
  askingThis: boolean
): NeuralCoreStatus {
  const ev = summary?.stages[stage];
  if (stage === "AI_GEMINI" || stage === "AI_PRIMARY") {
    const p1 = providers?.primary;
    const active = p1 ? p1.active : providers?.gemini?.active;
    if (askingThis && active && ev?.status !== "completed" && ev?.status !== "failed") return "processing";
    if (ev) return ev.status;
    if (providers) {
      const rh = p1?.runtimeHealth || providers.gemini.runtimeHealth || (providers.gemini.available ? "AVAILABLE" : providers.gemini.configured ? "CONFIGURED" : "NOT_CONFIGURED");
      if (isOfflineHealth(rh)) return "unavailable";
      return "waiting";
    }
    return "waiting";
  }
  if (stage === "AI_APPLE" || stage === "AI_SECONDARY") {
    if (ev) return ev.status;
    if (providers && (providers.operatingMode === "SINGLE_PROVIDER" || !providers.consensusEnabled)) {
      return "not_executed";
    }
    const sec = providers?.secondary;
    const active = sec ? sec.active : providers?.apple?.active;
    if (askingThis && active) return "processing";
    if (providers) {
      const rh = sec?.runtimeHealth || providers.apple.runtimeHealth || (sec?.available || providers.apple.available ? "AVAILABLE" : (sec?.configured || providers.apple.configured) ? "CONFIGURED" : "NOT_CONFIGURED");
      if (isOfflineHealth(rh)) return "unavailable";
      return "waiting";
    }
    return "waiting";
  }
  if (stage === "AI_CONSENSUS") {
    if (ev) return ev.status;
    if (providers && !providers.consensusEnabled) return "not_executed";
    return "idle";
  }
  return ev?.status || "idle";
}

function awaitingStageMessage(
  stage: NeuralCoreStage,
  status: NeuralCoreStatus,
  providers: NeuralCoreProviderAvailability | null
): string {
  if (stage === "AI_APPLE" || stage === "AI_SECONDARY") {
    if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) {
      return "Single-provider operating mode active; no secondary provider required.";
    }
    const sec = providers?.secondary;
    const label = sec?.label || providers?.apple.label || "Secondary AI";
    if (sec?.available || (!sec && providers?.apple.available)) {
      return `Awaiting next ${label} cycle.`;
    }
    if (sec?.runtimeHealth === "CONFIGURED") {
      return `${label} is configured (${sec.model || "model set"}) — run Test Inference or wait for next cycle to verify.`;
    }
    return sec?.lastError || sec?.reason || providers?.apple.reason || `${label} unavailable.`;
  }
  if (stage === "AI_GEMINI" || stage === "AI_PRIMARY") {
    const p1 = providers?.primary;
    const label = p1?.providerName || providers?.gemini.label || "Primary AI";
    if (p1?.available || (!p1 && providers?.gemini.available)) {
      return `Awaiting next ${label} cycle.`;
    }
    if (p1?.runtimeHealth === "CONFIGURED") {
      return `${label} is configured (${p1.modelId || "default model"}) — run Test Inference or wait for next cycle to verify.`;
    }
    return p1?.lastError || p1?.reason || providers?.gemini.reason || `${label} not configured.`;
  }
  if (stage === "AI_CONSENSUS") {
    if (status === "not_executed") {
      return providers?.consensusNote || "Single-provider inference active; dual-provider consensus was not executed.";
    }
    return "Not reached in this cycle yet.";
  }
  if (stage === "STRATEGY_SELECTION") {
    return "Awaiting deterministic Strategy Registry evaluation for this cycle.";
  }
  return "Awaiting live event for this stage.";
}

function NodeIcon({ stage, color, status }: { stage: NeuralCoreStage; color: string; status: NeuralCoreStatus }) {
  const props = { fill: "none", stroke: color, strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (stage) {
    case "MARKET_DATA":
      return <polyline points="-7,2 -3,2 -1,-5 2,5 4,0 7,0" {...props} />;
    case "FEATURE_ENGINE":
      return (
        <g {...props}>
          <path d="M -6 -3 L 0 -6 L 6 -3 L 0 0 Z" />
          <path d="M -6 1 L 0 4 L 6 1" />
          <path d="M -6 4.5 L 0 7.5 L 6 4.5" opacity="0.65" />
        </g>
      );
    case "AI_GEMINI":
      return <path d="M 0 -6.5 C 1 -2, 2 -1, 6.5 0 C 2 1, 1 2, 0 6.5 C -1 2, -2 1, -6.5 0 C -2 -1, -1 -2, 0 -6.5 Z" {...props} />;
    case "AI_APPLE":
      return (
        <g {...props}>
          <circle cx="0" cy="0" r="5" />
          <circle cx="0" cy="0" r="1.6" fill={color} stroke="none" />
        </g>
      );
    case "AI_CONSENSUS":
      return (
        <g {...props}>
          <circle cx="-3" cy="0" r="3.4" opacity="0.85" />
          <circle cx="3" cy="0" r="3.4" opacity="0.85" />
        </g>
      );
    case "FORECAST_INTEGRITY":
      return (
        <g {...props}>
          <path d="M 0 -6.5 L 5.5 -4 V 0.8 C 5.5 4.2 3.1 6.1 0 7.2 C -3.1 6.1 -5.5 4.2 -5.5 0.8 V -4 Z" />
          {status === "blocked" || status === "failed" ? (
            <path d="M -2.2 -1.6 L 2.2 2.6 M 2.2 -1.6 L -2.2 2.6" />
          ) : (
            <polyline points="-2.5,0.5 -0.7,2.4 2.8,-1.5" />
          )}
        </g>
      );
    case "QUANT_ANALYSIS":
      return (
        <g {...props}>
          <line x1="-5.5" y1="5" x2="5.5" y2="5" />
          <rect x="-4.5" y="0.5" width="2.2" height="4.5" rx="0.5" />
          <rect x="-1.1" y="-3" width="2.2" height="8" rx="0.5" />
          <rect x="2.3" y="-5.5" width="2.2" height="10.5" rx="0.5" />
        </g>
      );
    case "STRATEGY_SELECTION":
      return (
        <g {...props}>
          <circle cx="0" cy="-4.5" r="2" />
          <circle cx="-4.2" cy="3.8" r="2" />
          <circle cx="4.2" cy="3.8" r="2" />
          <path d="M 0 -2.5 L -3.2 2.2 M 0 -2.5 L 3.2 2.2" />
        </g>
      );
    case "RISK_AUTHORIZATION":
      return (
        <g {...props}>
          <rect x="-4.8" y="-1" width="9.6" height="6.8" rx="1.6" />
          <path d="M -2.6 -1 V -3.4 A 2.6 2.6 0 0 1 2.6 -3.4 V -1" />
        </g>
      );
    case "FINAL_DECISION":
      if (status === "authorized") return <polyline points="-6,0.5 -1.8,4.8 6.5,-4.2" {...props} strokeWidth={2} />;
      if (status === "rejected" || status === "blocked" || status === "failed") {
        return <path d="M -4.8 -4.8 L 4.8 4.8 M 4.8 -4.8 L -4.8 4.8" {...props} strokeWidth={1.9} />;
      }
      return <polygon points="-2.5,-5.5 5.5,0 -2.5,5.5" fill={color} opacity="0.85" />;
    case "EXECUTION":
      return (
        <g {...props}>
          <path d="M -5.5 0 L 4.8 0" />
          <polyline points="1,-4.2 5.4,0 1,4.2" />
        </g>
      );
    default:
      return <circle r="3" fill={color} />;
  }
}

export const NeuralCorePanel = memo(function NeuralCorePanel({ hidden }: { hidden: boolean }) {
  const symbol = useStore((s) => s.symbol);
  const neural = useStore((s) => s.neuralCore);
  const socketConnected = useStore((s) => s.socket.connected);
  const asking = useStore((s) => s.asking);
  const tick = useStore((s) => (s.symbol ? s.ticks[s.symbol] : undefined));
  const mkt = useStore((s) => s.mkt);
  const latestDec = useStore((s) => (s.symbol ? s.latest[s.symbol] : undefined));
  const now = useNow(1000);
  const [theme] = useTheme();
  const isLight = theme === "light";

  const [collapsed, setCollapsed] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("calibrain_neural_core_collapsed") === "1";
    } catch {
      return false;
    }
  });
  const [expanded, setExpanded] = useState(false);
  const [motionOn, setMotionOn] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    try {
      return localStorage.getItem("calibrain_neural_core_motion") !== "0";
    } catch {
      return true;
    }
  });
  const [selectedStage, setSelectedStage] = useState<NeuralCoreStage | null>(null);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState<boolean>(() => (typeof document === "undefined" ? true : !document.hidden));
  const [reducedMotion, setReducedMotion] = useState(false);
  const [tickPulseKey, setTickPulseKey] = useState(0);

  // Neural Core Pro state (declared unconditionally at the top level of the component)
  const [activeTab, setActiveTab] = useState<"live" | "history" | "explain" | "telemetry" | "cycles">("live");
  const [eventQuery, setEventQuery] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [rawDecision, setRawDecision] = useState<any | null>(null);
  const [rawDecisionErr, setRawDecisionErr] = useState<string | null>(null);
  const [rawDecisionLoading, setRawDecisionLoading] = useState(false);

  const lastTickTsRef = useRef<number>(0);
  const panelRef = useRef<HTMLElement>(null);
  const historyAutoLoadedRef = useRef<Record<string, true>>({});

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("calibrain_neural_core_collapsed", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const toggleMotion = () => {
    setMotionOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("calibrain_neural_core_motion", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const el = panelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]) setInView(entries[0].isIntersecting);
      },
      { threshold: 0.05 }
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (!selectedStage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedStage(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedStage]);

  useEffect(() => {
    setSelectedDecisionId(null);
    setSelectedStage(null);
  }, [symbol]);

  const activeSym = symbol || "";
  const recentDecisions = useMemo(
    () => (activeSym ? neural.recentBySymbol[activeSym] || [] : []),
    [neural.recentBySymbol, activeSym]
  );
  const historyEvents = useMemo(
    () => (activeSym ? neural.historyBySymbol?.[activeSym] || [] : []),
    [neural.historyBySymbol, activeSym]
  );
  const historyCycles = useMemo(() => summarizeNeuralEvents(historyEvents), [historyEvents]);
  const cycles = useMemo(() => {
    const map = new Map<string, NeuralCoreDecisionSummary>();
    for (const d of historyCycles) map.set(d.decisionId, d);
    for (const d of recentDecisions) map.set(d.decisionId, d);
    return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 60);
  }, [historyCycles, recentDecisions]);

  const activeSummary: NeuralCoreDecisionSummary | null = useMemo(() => {
    if (!activeSym) return null;
    if (selectedDecisionId) {
      return cycles.find((d) => d.decisionId === selectedDecisionId) || neural.bySymbol[activeSym] || null;
    }
    return neural.bySymbol[activeSym] || cycles[0] || null;
  }, [activeSym, selectedDecisionId, cycles, neural.bySymbol]);

  const symbolEvents = useMemo(
    () => (activeSym ? neural.eventsBySymbol[activeSym] || [] : []),
    [neural.eventsBySymbol, activeSym]
  );
  const mergedSymbolEvents = useMemo(
    () => mergeNeuralEvents(symbolEvents, historyEvents),
    [symbolEvents, historyEvents]
  );
  const historyCursor = activeSym ? neural.historyCursorBySymbol?.[activeSym] : undefined;
  const historyHasMore = activeSym ? Boolean(neural.historyHasMoreBySymbol?.[activeSym]) : false;
  const historyTotal = activeSym ? (neural.historyTotalBySymbol?.[activeSym] ?? 0) : 0;

  const providers = neural.providers;
  const askingThis = Boolean(activeSym && (asking === activeSym || neural.inflightSymbols.includes(activeSym)));
  const animEnabled = !collapsed && motionOn && !hidden && inView && !reducedMotion && pageVisible;

  // Genuine WebSocket market-tick pulse on MARKET_DATA -> FEATURE_ENGINE
  useEffect(() => {
    const ts = tick?.ts ?? 0;
    if (ts > 0 && ts !== lastTickTsRef.current && ts - lastTickTsRef.current >= 900) {
      lastTickTsRef.current = ts;
      setTickPulseKey((k) => (k + 1) % 10000);
    }
  }, [tick?.ts]);

  const livePrice = tick?.last ?? (mkt?.symbol === activeSym ? mkt?.ticker?.lastPrice : null) ?? latestDec?.price ?? null;
  const pct24 = tick?.pct24h ?? (mkt?.symbol === activeSym && isNum(mkt?.ticker?.price24hPcnt) ? 100 * Number(mkt.ticker.price24hPcnt) : null);
  const tickerAge = mkt?.symbol === activeSym ? mkt?.freshness?.ticker_age_s : null;
  const isFeedStale = !socketConnected || (tickerAge != null && tickerAge > 15);

  const nodeStatuses = useMemo<Record<NeuralCoreStage, NeuralCoreStatus>>(
    () => {
      const baseMarket = resolveStageStatus("MARKET_DATA", activeSummary, providers, askingThis);
      const marketStatus: NeuralCoreStatus =
        baseMarket === "processing"
          ? "processing"
          : !socketConnected
            ? "unavailable"
            : tickerAge != null && tickerAge > 15
              ? "caution"
              : baseMarket;
      const aiPrimary = resolveStageStatus("AI_GEMINI", activeSummary, providers, askingThis);
      const aiSecondary = resolveStageStatus("AI_APPLE", activeSummary, providers, askingThis);
      return {
        MARKET_DATA: marketStatus,
        FEATURE_ENGINE: resolveStageStatus("FEATURE_ENGINE", activeSummary, providers, askingThis),
        AI_PRIMARY: aiPrimary,
        AI_SECONDARY: aiSecondary,
        AI_GEMINI: aiPrimary,
        AI_APPLE: aiSecondary,
        AI_CONSENSUS: resolveStageStatus("AI_CONSENSUS", activeSummary, providers, askingThis),
        FORECAST_INTEGRITY: resolveStageStatus("FORECAST_INTEGRITY", activeSummary, providers, askingThis),
        QUANT_ANALYSIS: resolveStageStatus("QUANT_ANALYSIS", activeSummary, providers, askingThis),
        STRATEGY_SELECTION: resolveStageStatus("STRATEGY_SELECTION", activeSummary, providers, askingThis),
        RISK_AUTHORIZATION: resolveStageStatus("RISK_AUTHORIZATION", activeSummary, providers, askingThis),
        FINAL_DECISION: resolveStageStatus("FINAL_DECISION", activeSummary, providers, askingThis),
        EXECUTION: resolveStageStatus("EXECUTION", activeSummary, providers, askingThis),
      };
    },
    [activeSummary, providers, askingThis, socketConnected, tickerAge]
  );

  const anyProcessing = Object.values(nodeStatuses).some((st) => st === "processing");
  const isSingleBypass =
    nodeStatuses.AI_CONSENSUS === "not_executed" &&
    (nodeStatuses.AI_GEMINI === "completed" || nodeStatuses.AI_APPLE === "completed");

  const inspectedStage = selectedStage;
  const inspectedEvent: NeuralCoreEvent | null = inspectedStage ? activeSummary?.stages[inspectedStage] || null : null;

  const nodeSub = (stage: NeuralCoreStage): string => {
    const ev = activeSummary?.stages[stage];
    const st = nodeStatuses[stage];
    const liveElapsed = ev && st === "processing" ? fmtDurMs(Math.max(0, now - ev.timestamp)) : null;
    if (stage === "MARKET_DATA") {
      if (!socketConnected) return "Offline";
      if (tickerAge != null && tickerAge > 15) return "Stale " + Math.round(tickerAge) + "s";
      if (livePrice != null && isNum(livePrice)) return px(livePrice);
      return "Streaming";
    }
    if (stage === "FEATURE_ENGINE") {
      const reg = (ev?.metadata?.regime as string | undefined) || (mkt?.symbol === activeSym ? mkt?.state_preview?.meta?.regime : undefined);
      return reg ? String(reg).replace(/_/g, " ") : stageStatusDisplay(st);
    }
    if (stage === "AI_GEMINI") {
      const p1 = providers?.primary;
      const rh = p1?.runtimeHealth || providers?.gemini?.runtimeHealth;
      if (st === "unavailable") return rh === "NOT_CONFIGURED" ? "Not set" : rh || "Unavailable";
      if (st === "processing") return ("Analyzing " + (liveElapsed || "")).trim();
      if (ev?.direction) return (ev.direction + " " + (ev.confidence != null ? Math.round(ev.confidence * 100) + "%" : "")).trim();
      if (rh === "AVAILABLE") return p1?.latencyMs != null ? `${Math.round(p1.latencyMs)}ms` : "Available";
      if (rh === "CONFIGURED") return "Configured";
      if (rh === "NOT_VERIFIED") return "Not verified";
      return stageStatusDisplay(st);
    }
    if (stage === "AI_APPLE") {
      if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) return "Off (Single)";
      const sec = providers?.secondary;
      const rh = sec?.runtimeHealth || providers?.apple?.runtimeHealth;
      if (st === "unavailable") return rh === "NOT_CONFIGURED" ? "Not set" : rh || "Unavailable";
      if (st === "processing") return ("Analyzing " + (liveElapsed || "")).trim();
      if (ev?.direction) return (ev.direction + " " + (ev.confidence != null ? Math.round(ev.confidence * 100) + "%" : "")).trim();
      if (rh === "AVAILABLE") return sec?.latencyMs != null ? `${Math.round(sec.latencyMs)}ms` : "Available";
      if (rh === "CONFIGURED") return "Configured";
      if (rh === "NOT_VERIFIED") return "Not verified";
      return stageStatusDisplay(st);
    }
    if (stage === "AI_CONSENSUS") return st === "not_executed" ? "Not run" : stageStatusDisplay(st);
    if (stage === "FORECAST_INTEGRITY") return ev?.integrityState || stageStatusDisplay(st);
    if (stage === "QUANT_ANALYSIS") return ev?.expectedValue != null ? (ev.expectedValue >= 0 ? "+" : "") + ev.expectedValue.toFixed(2) + "R" : stageStatusDisplay(st);
    if (stage === "STRATEGY_SELECTION") {
      const statusTxt = ev?.metadata?.selection_status ? String(ev.metadata.selection_status) : null;
      const elig = ev?.metadata?.eligible_count;
      const regN = ev?.metadata?.registered_count;
      if (statusTxt === "SELECTED" && elig != null && regN != null) return `${elig}/${regN} elig`;
      if (statusTxt === "NO_ELIGIBLE_STRATEGY") return "None elig";
      if (statusTxt === "NO_COMPETITIVE_EDGE") return "No edge";
      return stageStatusDisplay(st);
    }
    if (stage === "FINAL_DECISION") return ev?.direction ? ev.direction : stageStatusDisplay(st);
    if (stage === "EXECUTION") {
      const ordStatus = ev?.metadata?.order_status || ev?.metadata?.mode;
      return ordStatus ? String(ordStatus).replace(/_/g, " ") : stageStatusDisplay(st);
    }
    if (st === "processing" && liveElapsed) return ("Running " + liveElapsed).trim();
    return stageStatusDisplay(st);
  };

  const matchingLatestDec =
    latestDec?.symbol === activeSym &&
    (!activeSummary ||
      (activeSummary.persistedDecisionId != null && latestDec.id === activeSummary.persistedDecisionId))
      ? latestDec
      : undefined;

  const finalDir = activeSummary
    ? (activeSummary.finalAction || "—")
    : (matchingLatestDec?.action ? matchingLatestDec.action.toUpperCase() : "—");
  const finalNetEv = activeSummary
    ? (activeSummary.netEvR ?? (matchingLatestDec ? (matchingLatestDec.action === "short" ? matchingLatestDec.ev_short_r : matchingLatestDec.ev_long_r) : null))
    : (matchingLatestDec ? (matchingLatestDec.action === "short" ? matchingLatestDec.ev_short_r : matchingLatestDec.ev_long_r) : null);
  const finalConf = activeSummary
    ? (activeSummary.confidence ?? (matchingLatestDec && isNum(matchingLatestDec.p_up) ? Math.max(matchingLatestDec.p_up, 1 - matchingLatestDec.p_up) : null))
    : (matchingLatestDec && isNum(matchingLatestDec.p_up) ? Math.max(matchingLatestDec.p_up, 1 - matchingLatestDec.p_up) : null);
  const finalIntegrity = activeSummary
    ? (activeSummary.integrityState ?? (matchingLatestDec?.integrity_state ?? null))
    : (matchingLatestDec?.integrity_state ?? null);
  const finalPersistedId = activeSummary
    ? (activeSummary.persistedDecisionId ?? null)
    : (matchingLatestDec?.id ?? null);
  const signalTsSec = activeSummary
    ? activeSummary.updatedAt / 1000
    : matchingLatestDec && isNum(matchingLatestDec.ts)
      ? Number(matchingLatestDec.ts)
      : null;
  const signalAgeSec = signalTsSec != null ? Math.max(0, now / 1000 - signalTsSec) : null;
  const isSignalStale = signalAgeSec != null && signalAgeSec > 15 * 60;
  const cycleMs = activeSummary
    ? (activeSummary.durationMs ?? (matchingLatestDec && isNum(matchingLatestDec.latency_ms) ? Math.round(Number(matchingLatestDec.latency_ms)) : null))
    : (matchingLatestDec && isNum(matchingLatestDec.latency_ms) ? Math.round(Number(matchingLatestDec.latency_ms)) : null);
  const modeLabel = providers
    ? providers.operatingMode === "SINGLE_PROVIDER"
      ? "SINGLE_PROVIDER"
      : providers.operatingMode === "ADAPTIVE_PROVIDER"
        ? "ADAPTIVE_PROVIDER"
        : providers.consensusEnabled
          ? "DUAL_PROVIDER_REQUIRED"
          : "SINGLE_PROVIDER"
    : null;

  const engineStatusLabel = !neural.connected && !socketConnected
    ? "Offline"
    : neural.engineActive
      ? "Active"
      : "Halted";

  const dirClass = actionToneClass(finalDir);
  const evClass = finalNetEv != null ? (finalNetEv >= 0 ? "up" : "dn") : "muted";
  const intClass = finalIntegrity === "VALID" ? "nc-txt-teal" : finalIntegrity === "CAUTION" ? "nc-txt-warn" : finalIntegrity ? "dn" : "muted";
  const isBlockedOrFailed =
    activeSummary?.finalStatus === "blocked" ||
    activeSummary?.finalStatus === "rejected" ||
    activeSummary?.finalStatus === "failed" ||
    finalIntegrity === "INVALID" ||
    finalIntegrity === "RESTRICTED";
  const verdictTone =
    finalDir === "BUY" || finalDir === "LONG"
      ? isBlockedOrFailed ? "nc-verdict-blocked" : "nc-verdict-long"
      : finalDir === "SELL" || finalDir === "SHORT"
        ? isBlockedOrFailed ? "nc-verdict-blocked" : "nc-verdict-short"
        : finalDir === "REVERSE"
          ? "nc-verdict-reverse"
          : finalDir === "HOLD" || finalDir === "FLAT" || finalDir === "REDUCE" || finalDir === "EXIT"
            ? "nc-verdict-hold"
            : isBlockedOrFailed
              ? "nc-verdict-blocked"
              : "nc-verdict-neutral";

  // Real-time processing: which stage is currently running (if any)
  let activeStageInfo: { stage: NeuralCoreStage; index: number; event: NeuralCoreEvent | null } | null = null;
  for (let i = 0; i < NODES.length; i++) {
    if (nodeStatuses[NODES[i].stage] === "processing") {
      activeStageInfo = { stage: NODES[i].stage, index: i, event: activeSummary?.stages[NODES[i].stage] || null };
      break;
    }
  }
  const liveLatestEvent = activeSummary?.events?.[activeSummary.events.length - 1] || mergedSymbolEvents[mergedSymbolEvents.length - 1] || null;
  const eventsPerMin = mergedSymbolEvents.filter((ev) => now - ev.timestamp <= 60000).length;
  const liveProgressPct = activeStageInfo
    ? Math.round(((activeStageInfo.index + 0.5) / NODES.length) * 100)
    : activeSummary
      ? Math.round((Object.values(activeSummary.stages).filter((e) => e && e.status !== "processing" && e.status !== "waiting" && e.status !== "idle").length / NODES.length) * 100)
      : 0;

  const traceMaxDur = useMemo(
    () => Math.max(1, ...NODES.map((n) => activeSummary?.stages[n.stage]?.durationMs ?? 0)),
    [activeSummary]
  );

  // Central neural core color reflects live pipeline state
  const coreBlocked =
    nodeStatuses.FORECAST_INTEGRITY === "blocked" ||
    nodeStatuses.FORECAST_INTEGRITY === "failed" ||
    nodeStatuses.RISK_AUTHORIZATION === "blocked" ||
    nodeStatuses.FINAL_DECISION === "blocked" ||
    nodeStatuses.FINAL_DECISION === "failed" ||
    nodeStatuses.FINAL_DECISION === "rejected";
  const coreAuthorized = nodeStatuses.FINAL_DECISION === "authorized" || nodeStatuses.FINAL_DECISION === "paper_only";
  const coreColor = anyProcessing
    ? (isLight ? "#0369a1" : "#38bdf8")
    : coreBlocked
      ? (isLight ? "#c92a2a" : "#f46b65")
      : coreAuthorized
        ? (isLight ? "#087f5b" : "#2ee0a5")
        : (isLight ? "#0d7a72" : "#2dd4bf");

  // ---- Decision X-Ray: fetch the raw persisted decision (real fields only)
  const explainDecisionId = activeSummary?.persistedDecisionId ?? matchingLatestDec?.id ?? null;
  const explanation = useMemo(() => {
    if (!rawDecision || explainDecisionId == null || Number(rawDecision.id) !== explainDecisionId) return null;
    return buildExplanationView(rawDecision, activeSummary?.events || []);
  }, [rawDecision, explainDecisionId, activeSummary]);
  const finalEv = activeSummary?.stages.FINAL_DECISION || null;
  const finalEvMeta = (finalEv?.metadata || {}) as any;
  const liveReason =
    (typeof finalEvMeta.reason === "string" && finalEvMeta.reason) ||
    finalEv?.message ||
    "";

  useEffect(() => {
    if (!expanded || activeTab !== "explain") return;
    if (explainDecisionId == null) {
      setRawDecision(null);
      setRawDecisionErr(null);
      setRawDecisionLoading(false);
      return;
    }
    if (rawDecision && Number(rawDecision.id) === explainDecisionId) return;
    let cancelled = false;
    setRawDecisionLoading(true);
    setRawDecisionErr(null);
    fetchDecisionDetail(explainDecisionId)
      .then((d) => {
        if (cancelled) return;
        setRawDecision(d);
        setRawDecisionLoading(false);
      })
      .catch((e: any) => {
        if (cancelled) return;
        setRawDecisionErr(String(e?.message || e));
        setRawDecisionLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, activeTab, explainDecisionId, rawDecision]);

  // ---- Durable event history loading (SQLite-backed, survives restarts)
  async function loadHistoryPage(cursor?: { beforeTs: number; beforeSeq: number } | null) {
    if (!activeSym) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      await loadNeuralCoreHistory(activeSym, {
        limit: 100,
        beforeTs: cursor ? cursor.beforeTs : null,
        beforeSeq: cursor ? cursor.beforeSeq : null,
      });
    } catch (e: any) {
      setHistoryError(String(e?.message || e));
    } finally {
      setHistoryLoading(false);
    }
  }

  const handleLoadOlder = () => {
    if (!activeSym || historyLoading) return;
    if (historyCursor) {
      if (!historyHasMore) return;
      void loadHistoryPage(historyCursor);
    } else if (historyCursor === undefined) {
      historyAutoLoadedRef.current[activeSym] = true;
      void loadHistoryPage(null);
    }
  };

  useEffect(() => {
    if (!expanded || activeTab !== "history" || !activeSym) return;
    if (historyCursor !== undefined) return;
    if (historyAutoLoadedRef.current[activeSym]) return;
    historyAutoLoadedRef.current[activeSym] = true;
    void loadHistoryPage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, activeTab, activeSym, historyCursor]);

  // History tab shows live + persisted events merged, or the locked decision only
  const lockedDecisionEvents = useMemo(() => {
    if (!selectedDecisionId || !activeSummary) return [];
    const fromMerged = mergedSymbolEvents.filter((e) => e.decisionId === activeSummary.decisionId);
    return fromMerged.length ? fromMerged : activeSummary.events;
  }, [selectedDecisionId, activeSummary, mergedSymbolEvents]);

  const historySourceEvents = useMemo(() => {
    const src = selectedDecisionId && activeSummary ? lockedDecisionEvents : mergedSymbolEvents;
    return src.slice().sort((a, b) => b.timestamp - a.timestamp || b.seq - a.seq);
  }, [selectedDecisionId, activeSummary, lockedDecisionEvents, mergedSymbolEvents]);

  const filteredHistoryEvents = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return historySourceEvents.filter((ev) => {
      if (stageFilter && ev.stage !== stageFilter) return false;
      if (statusFilter && ev.status !== statusFilter) return false;
      if (q) {
        const hay = (ev.message + " " + ev.stage + " " + ev.status + " " + ev.symbol + " " + (ev.provider || "") + " " + ev.decisionId).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [historySourceEvents, stageFilter, statusFilter, eventQuery]);

  const exportEventsCsv = () => {
    const quote = '"';
    const cell = (v: unknown) => quote + String(v ?? "").split(quote).join(quote + quote) + quote;
    const headers = "eventId,decisionId,timestamp,symbol,stage,eventType,status,durationMs,provider,direction,confidence,expectedValue,integrityState,message\n";
    const rows = filteredHistoryEvents
      .map((e) =>
        [
          cell(e.eventId),
          cell(e.decisionId),
          String(e.timestamp),
          cell(e.symbol),
          cell(e.stage),
          cell(e.eventType),
          cell(e.status),
          String(e.durationMs ?? ""),
          cell(e.provider ?? ""),
          cell(e.direction ?? ""),
          String(e.confidence ?? ""),
          String(e.expectedValue ?? ""),
          cell(e.integrityState ?? ""),
          cell(e.message),
        ].join(",")
      )
      .join("\n");
    const blob = new Blob([headers + rows], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "neural-audit-" + (activeSym || "all") + "-" + Date.now() + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ---- Real telemetry computed from loaded events and decision cycles
  const telemetry = useMemo(() => {
    const events = mergedSymbolEvents;
    const cutoff = now - 60000;
    const lastMinute = events.filter((e) => e.timestamp >= cutoff).length;
    const spanMs = events.length > 1 ? Math.max(events[events.length - 1].timestamp - events[0].timestamp, 1000) : 0;
    const avgRate = spanMs > 0 ? events.length / (spanMs / 60000) : 0;
    const latencies = cycles
      .map((c) => c.durationMs)
      .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
    const avgLatency = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : null;
    const sortedLat = [...latencies].sort((a, b) => a - b);
    const p95Latency = sortedLat.length ? sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * 0.95))] : null;
    const stageStats = NODES.map((n) => {
      const samples = events
        .filter((e) => e.stage === n.stage && e.durationMs != null && Number.isFinite(e.durationMs) && (e.durationMs as number) >= 0)
        .map((e) => e.durationMs as number);
      const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : null;
      const max = samples.length ? Math.max(...samples) : null;
      return { stage: n.stage, label: n.label, count: samples.length, avg, max };
    });
    const maxAvg = Math.max(0, ...stageStats.map((s) => s.avg ?? 0));
    const slowest = [...stageStats].filter((s) => s.avg != null).sort((a, b) => (b.avg as number) - (a.avg as number))[0] || null;
    const providerCounts: Record<string, number> = {};
    for (const e of events) {
      if ((e.stage === "AI_GEMINI" || e.stage === "AI_APPLE" || e.stage === "AI_PRIMARY" || e.stage === "AI_SECONDARY") && e.eventType === "completed") {
        const p = (e.provider || (e.stage === "AI_GEMINI" || e.stage === "AI_PRIMARY" ? "gemini" : "secondary")).toLowerCase();
        providerCounts[p] = (providerCounts[p] || 0) + 1;
      }
    }
    return {
      totalEvents: Math.max(historyTotal, events.length),
      lastMinute,
      avgRate,
      avgLatency,
      p95Latency,
      latencySamples: latencies.length,
      stageStats,
      maxAvg,
      slowest,
      providerCounts,
    };
  }, [mergedSymbolEvents, cycles, now, historyTotal]);

  const handleOpenInspector = () => {
    if (finalPersistedId) openDecision(finalPersistedId);
  };

  return (
    <section
      ref={panelRef}
      className={"nc-panel" + (collapsed ? " nc-collapsed" : "") + (expanded && !collapsed ? " nc-expanded" : "") + (anyProcessing ? " nc-processing" : "")}
      aria-label="Real-Time Neural Core"
      data-testid="neural-core-panel"
    >
      {/* Zone 1: Clean 3-Part Header */}
      <div
        className="nc-head"
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          toggleCollapsed();
        }}
      >
        <div className="nc-head-left">
          <span className="nc-brand-wrap">
            <Sparkles size={14} strokeWidth={1.8} className={"nc-brand-ic" + (anyProcessing ? " nc-brand-live" : "")} aria-hidden="true" />
            <span className="nc-title">Neural Core</span>
            <span className="nc-pro-badge">PRO</span>
          </span>
          <span className="nc-divider-v" aria-hidden="true" />
          <span className="nc-sym mono">{activeSym ? short(activeSym) : "—"}</span>
          {livePrice != null && (
            <span className="nc-price mono">{px(livePrice)}</span>
          )}
          {pct24 != null && (
            <span className={"nc-pct mono " + (Number(pct24) >= 0 ? "up" : "dn")}>{sg(pct24, 2, "%")}</span>
          )}
        </div>

        {collapsed && (
          <div className="nc-head-mid mono nc-hide-sm">
            {anyProcessing ? (
              <span className="nc-head-analyzing">
                <Loader2 size={11} className="spin" aria-hidden="true" />
                <span>Analyzing…</span>
              </span>
            ) : (
              <>
                <span className={dirClass}>{finalDir}</span>
                <span className="nc-sep" aria-hidden="true">·</span>
                <span className={evClass}>{finalNetEv != null ? (finalNetEv >= 0 ? "+" : "") + fx(finalNetEv, 2) + "R" : "—"}</span>
                {finalIntegrity && (
                  <>
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className={intClass}>{finalIntegrity}</span>
                  </>
                )}
              </>
            )}
            <span className="nc-sep nc-hide-md" aria-hidden="true">·</span>
            <span className={"nc-hide-md " + (engineStatusLabel === "Active" ? "nc-txt-teal" : "dn")}>{engineStatusLabel}</span>
          </div>
        )}

        <div className="nc-head-right">
          {!collapsed && (
            <div className="nc-ctl-group">
              <button
                type="button"
                className={"nc-btn" + (motionOn ? " is-on" : "")}
                onClick={toggleMotion}
                aria-pressed={motionOn}
                data-tip={motionOn ? "Pause neural animations" : "Resume neural animations"}
              >
                {motionOn ? <Pause size={11} aria-hidden="true" /> : <Play size={11} aria-hidden="true" />}
                <span className="nc-hide-md">{motionOn ? "Live FX" : "Paused"}</span>
              </button>
              <button
                type="button"
                className="nc-btn nc-btn-accent"
                disabled={!!asking || !activeSym}
                onClick={() => ask(false)}
                data-tip="Run live forecast pipeline now"
              >
                {askingThis ? <Loader2 size={11} className="spin" aria-hidden="true" /> : <Zap size={11} aria-hidden="true" />}
                <span>{askingThis ? "Running" : "Run"}</span>
              </button>
              <button
                type="button"
                className={"nc-btn" + (expanded ? " is-on" : "")}
                onClick={() => {
                  if (!expanded) {
                    loadNeuralCoreSnapshot(activeSym).catch(() => {});
                    loadNeuralCoreHistory(activeSym, { limit: 100 }).catch(() => {});
                  }
                  setExpanded((x) => !x);
                }}
                aria-expanded={expanded}
                data-tip="Open Neural Core Pro views"
              >
                {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span className="nc-hide-sm">Pro</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="nc-btn"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand Neural Core panel" : "Collapse Neural Core panel"}
          >
            {collapsed ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronUp size={12} aria-hidden="true" />}
            <span>{collapsed ? "Expand" : "Hide"}</span>
          </button>
        </div>
      </div>

      {/* Organized 2-Column Command Body */}
      {!collapsed && (
        <>
          <div className="nc-body">
            {/* Primary Bay: Horizontal Neural Pipeline + Central Neural Core Visualization */}
            <div className="nc-canvas-bay" role="region" aria-label="AI signal processing pipeline">
              <div className="nc-canvas-inner">
                <svg
                  className={"nc-svg" + (animEnabled ? " nc-anim" : "")}
                  viewBox={"0 0 " + SVG_W + " " + SVG_H}
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label="Neural pipeline visualization"
                >
                  <defs>
                    <radialGradient id="nc-chamber-glow" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="var(--accent-hi)" stopOpacity="0.22" />
                      <stop offset="52%" stopColor="var(--accent)" stopOpacity="0.08" />
                      <stop offset="100%" stopColor="var(--bg)" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-core-halo" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor={coreColor} stopOpacity="0.46" />
                      <stop offset="44%" stopColor={coreColor} stopOpacity="0.16" />
                      <stop offset="100%" stopColor="var(--bg)" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-core-orb" cx="38%" cy="34%" r="68%">
                      <stop offset="0%" stopColor="#f0fdfa" stopOpacity="0.98" />
                      <stop offset="42%" stopColor={coreColor} stopOpacity="0.86" />
                      <stop offset="100%" stopColor={coreColor} stopOpacity="0.34" />
                    </radialGradient>
                    <filter id="nc-glow-soft" x="-45%" y="-45%" width="190%" height="190%">
                      <feGaussianBlur stdDeviation="2.4" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                    <filter id="nc-glow-core" x="-90%" y="-90%" width="280%" height="280%">
                      <feGaussianBlur stdDeviation="4.2" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                  </defs>

                  {/* Subtle AI Intelligence Chamber framing Gemini / Apple / Consensus */}
                  <g transform="translate(372, 60)">
                    <ellipse rx="126" ry="54" fill="url(#nc-chamber-glow)" className={animEnabled ? "nc-core-breathe" : undefined} />
                    <ellipse
                      rx="118"
                      ry="50"
                      fill="none"
                      stroke={isLight ? "rgba(13,122,114,0.2)" : "rgba(45,212,191,0.11)"}
                      strokeWidth="0.9"
                      strokeDasharray="3 6"
                    />
                  </g>

                  {/* Rotating holographic core centered behind provider split */}
                  <g transform="translate(300, 60)">
                    <circle
                      r="46"
                      fill="none"
                      stroke={isLight ? "rgba(13,122,114,0.22)" : "rgba(45,212,191,0.15)"}
                      strokeWidth="0.85"
                      strokeDasharray="2 7"
                      className={animEnabled ? (anyProcessing ? "nc-ring-spin-fast" : "nc-ring-spin") : undefined}
                    />
                    <circle
                      r="34"
                      fill="none"
                      stroke={isLight ? "rgba(3,105,161,0.26)" : "rgba(56,189,248,0.22)"}
                      strokeWidth="1"
                      strokeDasharray="14 20"
                      className={animEnabled ? (anyProcessing ? "nc-ring-spin-rev-fast" : "nc-ring-spin-rev") : undefined}
                    />
                  </g>

                  {/* Ambient horizontal guide rails split clear of the AI branch chamber */}
                  <line
                    x1="32"
                    y1="62"
                    x2="146"
                    y2="62"
                    stroke={isLight ? "rgba(13,84,88,0.13)" : "rgba(45,212,191,0.09)"}
                    strokeWidth="1"
                    strokeDasharray={animEnabled ? "14 28" : "2 6"}
                    className={animEnabled ? "nc-edge-flow-slow" : undefined}
                  />
                  <line
                    x1="460"
                    y1="62"
                    x2="1028"
                    y2="62"
                    stroke={isLight ? "rgba(13,84,88,0.13)" : "rgba(45,212,191,0.09)"}
                    strokeWidth="1"
                    strokeDasharray={animEnabled ? "14 28" : "2 6"}
                    className={animEnabled ? "nc-edge-flow-slow" : undefined}
                  />

                  {/* Central Neural Core: halo, rings and neuron ring behind the conduits */}
                  <g transform={"translate(" + CORE_X + ", " + CORE_Y + ")"} data-testid="neural-core-orb" aria-hidden="true">
                    <circle r="50" fill="url(#nc-core-halo)" className={animEnabled ? "nc-core-halo-pulse" : undefined} />
                    <circle
                      r="33"
                      fill="none"
                      stroke={coreColor}
                      strokeOpacity="0.36"
                      strokeWidth="0.9"
                      strokeDasharray="2 6"
                      className={animEnabled ? (anyProcessing ? "nc-ring-spin-fast" : "nc-ring-spin") : undefined}
                    />
                    <circle
                      r="25"
                      fill="none"
                      stroke={coreColor}
                      strokeOpacity="0.3"
                      strokeWidth="0.8"
                      strokeDasharray="10 16"
                      className={animEnabled ? (anyProcessing ? "nc-ring-spin-rev-fast" : "nc-ring-spin-rev") : undefined}
                    />
                    <g className={animEnabled ? (anyProcessing ? "nc-neuron-ring nc-neuron-fast" : "nc-neuron-ring") : undefined}>
                      {Array.from({ length: 8 }).map((_, i) => {
                        const a = (i / 8) * Math.PI * 2;
                        return (
                          <circle
                            key={i}
                            cx={Math.cos(a) * 35}
                            cy={Math.sin(a) * 27}
                            r={i % 2 === 0 ? 1.9 : 1.3}
                            fill={coreColor}
                            opacity={i % 2 === 0 ? 0.82 : 0.46}
                          />
                        );
                      })}
                    </g>
                    {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
                      <line key={deg} x1="0" y1="0" x2="16" y2="0" transform={"rotate(" + deg + ")"} stroke={coreColor} strokeOpacity={anyProcessing ? "0.36" : "0.2"} strokeWidth="0.7" />
                    ))}
                  </g>

                  {/* Honest single-provider bypass directly into Integrity when consensus did not run */}
                  {isSingleBypass && (() => {
                    const bypassPath =
                      nodeStatuses.AI_GEMINI === "completed"
                        ? "M 314.5 26 C 408 8, 496 14, 551 52"
                        : "M 314.5 94 C 408 124, 496 118, 551 72";
                    const bypassBlocked =
                      nodeStatuses.FORECAST_INTEGRITY === "blocked" || nodeStatuses.FORECAST_INTEGRITY === "failed";
                    const bypassPulse = nodeStatuses.FORECAST_INTEGRITY === "processing";
                    const bypassStroke = bypassBlocked
                      ? (isLight ? "rgba(201,42,42,0.78)" : "rgba(244,107,101,0.72)")
                      : bypassPulse
                        ? (isLight ? "rgba(3,105,161,0.92)" : "rgba(56,189,248,0.92)")
                        : (isLight ? "rgba(13,122,114,0.76)" : "rgba(45,212,191,0.72)");
                    return (
                      <g>
                        <path
                          d={bypassPath}
                          fill="none"
                          stroke={bypassStroke}
                          strokeWidth={bypassPulse ? 2 : 1.6}
                          strokeDasharray={animEnabled && !bypassBlocked ? "6 5" : undefined}
                          className={animEnabled && !bypassBlocked ? (bypassPulse ? "nc-edge-flow-fast" : "nc-edge-flow") : undefined}
                          data-edge="single-bypass"
                          data-edge-state={bypassBlocked ? "blocked" : bypassPulse ? "pulse" : "active"}
                        />
                        {animEnabled && !bypassBlocked && (
                          <circle
                            r={bypassPulse ? 3 : 2.5}
                            fill={bypassPulse ? (isLight ? "#0284c7" : "#7dd3fc") : (isLight ? "#0d7a72" : "#5eead4")}
                            filter={isLight ? undefined : "url(#nc-glow-soft)"}
                          >
                            <animateMotion dur={bypassPulse ? "1.15s" : "2.6s"} repeatCount="indefinite" path={bypassPath} />
                          </circle>
                        )}
                        {animEnabled && bypassBlocked && (
                          <circle r="2" fill={isLight ? "#c92a2a" : "#f46b65"} opacity="0.88">
                            <animateMotion dur="2.5s" repeatCount="indefinite" path={bypassPath} />
                          </circle>
                        )}
                      </g>
                    );
                  })()}

                  {/* Synaptic conduits */}
                  {EDGES.map((edge, idx) => {
                    const state = deriveEdgeActive(activeSummary, edge.from, edge.to);
                    const fromSt = nodeStatuses[edge.from];
                    const toSt = nodeStatuses[edge.to];
                    const blocked = state === "blocked";
                    const inactive =
                      state === "inactive" ||
                      fromSt === "unavailable" ||
                      toSt === "unavailable" ||
                      fromSt === "not_executed" ||
                      toSt === "not_executed";
                    const isMarketFeed = edge.id === "md-fe";
                    const liveFeed = isMarketFeed && socketConnected && !isFeedStale;
                    const stroke = blocked
                      ? (isLight ? "rgba(201,42,42,0.78)" : "rgba(244,107,101,0.72)")
                      : state === "active"
                        ? (isLight ? "rgba(13,122,114,0.88)" : "rgba(45,212,191,0.82)")
                        : state === "pulse"
                          ? (isLight ? "rgba(3,105,161,0.92)" : "rgba(56,189,248,0.92)")
                          : liveFeed
                            ? (isLight ? "rgba(13,122,114,0.62)" : "rgba(45,212,191,0.52)")
                            : inactive
                              ? (isLight ? "rgba(103,129,137,0.34)" : "rgba(91,125,133,0.26)")
                              : (isLight ? "rgba(13,84,88,0.28)" : "rgba(45,212,191,0.24)");
                    const animateFlow = animEnabled && !inactive && !blocked;
                    const showBead = animEnabled && !inactive && !blocked && (state === "pulse" || liveFeed || state === "active");
                    const beadDur = state === "pulse" ? "1.15s" : liveFeed ? "2.3s" : "3s";

                    return (
                      <g key={edge.id}>
                        <path
                          d={edge.d}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={state === "pulse" ? 2.2 : state === "active" ? 1.75 : liveFeed ? 1.55 : 1.15}
                          strokeDasharray={inactive ? "3 4" : animateFlow ? "6 7" : undefined}
                          className={
                            animateFlow
                              ? state === "pulse"
                                ? "nc-edge-flow-fast"
                                : state === "active" || liveFeed
                                  ? "nc-edge-flow"
                                  : "nc-edge-flow-slow"
                              : undefined
                          }
                          data-edge={edge.id}
                          data-edge-state={state}
                        />
                        {showBead && (
                          <circle
                            r={state === "pulse" ? 3 : 2.1}
                            fill={state === "pulse" ? (isLight ? "#0284c7" : "#7dd3fc") : (isLight ? "#0d7a72" : "#5eead4")}
                            filter={isLight ? undefined : "url(#nc-glow-soft)"}
                          >
                            <animateMotion dur={beadDur} begin={(idx * 0.22).toFixed(2) + "s"} repeatCount="indefinite" path={edge.d} />
                          </circle>
                        )}
                        {animEnabled && isMarketFeed && tickPulseKey > 0 && (
                          <circle
                            key={"tk-" + tickPulseKey}
                            r="3.2"
                            fill={isLight ? "#0f766e" : "#99f6e4"}
                            filter={isLight ? undefined : "url(#nc-glow-soft)"}
                          >
                            <animateMotion dur="0.72s" fill="freeze" path={edge.d} />
                            <animate attributeName="opacity" from="1" to="0" dur="0.72s" fill="freeze" />
                          </circle>
                        )}
                        {animEnabled && blocked && (
                          <circle r="2" fill={isLight ? "#c92a2a" : "#f46b65"} opacity="0.88">
                            <animateMotion dur="2.5s" repeatCount="indefinite" path={edge.d} />
                          </circle>
                        )}
                      </g>
                    );
                  })}

                  {/* Central Neural Core orb (above conduits, below nodes) */}
                  <g transform={"translate(" + CORE_X + ", " + CORE_Y + ")"} aria-hidden="true">
                    <circle
                      r="15.5"
                      fill="url(#nc-core-orb)"
                      stroke={coreColor}
                      strokeWidth={anyProcessing ? 2 : 1.35}
                      filter={!isLight ? "url(#nc-glow-core)" : undefined}
                      className={animEnabled && anyProcessing ? "nc-core-orb-pulse" : undefined}
                    />
                    <circle
                      r="7.4"
                      fill="none"
                      stroke={isLight ? "rgba(13,122,114,0.5)" : "rgba(236,254,255,0.55)"}
                      strokeWidth="0.8"
                      strokeDasharray="2 3"
                    />
                    <circle
                      r="5.8"
                      fill={isLight ? "#ffffff" : "#f0fdfa"}
                      opacity={isLight ? 0.92 : 0.86}
                      className={animEnabled ? "nc-core-inner-pulse" : undefined}
                    />
                    <polygon
                      points="0,-10 10,0 0,10 -10,0"
                      fill="none"
                      stroke={isLight ? "#0d7a72" : "#ecfeff"}
                      strokeWidth="1.1"
                      opacity={0.85}
                      className={
                        animEnabled
                          ? anyProcessing
                            ? "nc-core-diamond nc-core-diamond-fast"
                            : "nc-core-diamond"
                          : undefined
                      }
                    />
                  </g>

                  {/* Multi-layered Glass Pipeline Nodes with Crisp Inline Icons */}
                  {NODES.map((n) => {
                    const st = nodeStatuses[n.stage];
                    const tone = statusTone(st);
                    const color = toneHex(tone);
                    const isSel = selectedStage === n.stage;
                    const isUnavailable = st === "unavailable" || st === "not_executed";
                    const showPulseRing = animEnabled && st === "processing";

                    return (
                      <g
                        key={n.stage}
                        className="nc-node"
                        transform={"translate(" + n.x + ", " + n.y + ")"}
                        role="button"
                        tabIndex={0}
                        aria-label={n.label + ": " + stageStatusDisplay(st)}
                        data-stage={n.stage}
                        data-status={st}
                        onClick={() => setSelectedStage((prev) => (prev === n.stage ? null : n.stage))}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedStage((prev) => (prev === n.stage ? null : n.stage));
                          }
                        }}
                      >
                        {showPulseRing && (
                          <circle r={n.r + 6} fill="none" stroke={color} strokeWidth="1.4" className="nc-node-pulse" />
                        )}
                        {animEnabled && n.stage === "MARKET_DATA" && !isFeedStale && tickPulseKey > 0 && (
                          <circle key={"mr-" + tickPulseKey} r={n.r + 2} fill="none" stroke={isLight ? "#0d7a72" : "#5eead4"} strokeWidth="1.3" className="nc-tick-ripple" />
                        )}
                        {animEnabled && (st === "completed" || st === "authorized" || (n.stage === "MARKET_DATA" && socketConnected && !isFeedStale)) && (
                          <circle r={n.r + 4} fill="none" stroke={color} strokeWidth="0.9" className="nc-node-ambient-breathe" />
                        )}
                        <circle
                          r={n.r + 5.5}
                          fill="none"
                          stroke="var(--accent-hi)"
                          strokeWidth="1.1"
                          className={isSel ? "nc-node-ring-sel" : "nc-node-hover-ring"}
                        />
                        <circle
                          r={n.r}
                          fill={isUnavailable ? "var(--nc-node-bg-off)" : "var(--nc-node-bg)"}
                          stroke={color}
                          strokeWidth={st === "authorized" || st === "processing" || isSel ? 2 : 1.35}
                          strokeDasharray={isUnavailable ? "3 3" : undefined}
                          filter={!isLight && (st === "authorized" || st === "processing" || st === "completed") ? "url(#nc-glow-soft)" : undefined}
                        />
                        {!isUnavailable && (
                          <circle r={n.r - 3.2} fill="none" stroke={color} strokeWidth="0.6" opacity="0.28" />
                        )}
                        <NodeIcon stage={n.stage} color={isUnavailable ? "var(--faint)" : color} status={st} />
                        <text y={n.r + 11.5} textAnchor="middle" fill="var(--text)" fontSize="9.2" fontWeight="600" fontFamily="var(--sans)">
                          {getDynamicNodeLabel(n, providers)}
                        </text>
                        <text y={n.r + 22} textAnchor="middle" fill={tone === "muted" ? "var(--muted)" : color} fontSize="8.4" fontFamily="var(--mono)">
                          {nodeSub(n.stage).slice(0, 15)}
                        </text>
                      </g>
                    );
                  })}
                </svg>

                {/* Dynamic AI Provider Stage Bar (truthful runtime health, model, latency, error, mode) */}
                {providers && (
                  <div className="nc-prov-bar" aria-label="Configured AI providers and runtime health">
                    <span className="nc-prov-mode mono" title={providers.consensusNote || ""}>
                      {providers.operatingMode || (providers.consensusEnabled ? "DUAL_PROVIDER_REQUIRED" : "SINGLE_PROVIDER")}
                    </span>
                    {(providers.allProviders && providers.allProviders.length > 0
                      ? providers.allProviders.filter(
                          (p) =>
                            p.consensusParticipation === "primary" ||
                            p.consensusParticipation === "secondary" ||
                            p.configured ||
                            p.consensusParticipation === "approved"
                        )
                      : []
                    ).map((p) => (
                      <span
                        key={p.providerId}
                        className="nc-prov-item mono"
                        title={[
                          `${p.providerName} (${p.providerId})`,
                          p.modelId ? `Model: ${p.modelId}` : "",
                          `Config: ${p.configurationStatus}`,
                          `Health: ${p.runtimeHealth}`,
                          `Role: ${p.consensusParticipation}`,
                          p.latencyMs != null ? `Latency: ${Math.round(p.latencyMs)}ms` : "",
                          p.lastSuccessfulInferenceAt
                            ? `Last ok: ${age(Math.max(0, (now - p.lastSuccessfulInferenceAt) / 1000))} ago`
                            : "No verified inference yet",
                          p.lastError ? `Error: ${p.lastError}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      >
                        <span className="nc-prov-name">{compactProviderLabel(p.providerName, p.providerId)}</span>
                        {p.modelId && <span className="nc-prov-model muted">{p.modelId}</span>}
                        <span className="nc-prov-sep">—</span>
                        <span className={healthToneClass(p.runtimeHealth)}>{p.runtimeHealth}</span>
                        {p.latencyMs != null && <span className="muted">{Math.round(p.latencyMs)}ms</span>}
                        {p.lastSuccessfulInferenceAt != null && (
                          <span className="muted">{age(Math.max(0, (now - p.lastSuccessfulInferenceAt) / 1000))}</span>
                        )}
                        {p.lastError && <span className="dn nc-prov-err">{p.lastError}</span>}
                      </span>
                    ))}
                  </div>
                )}

                {/* Real-time processing strip: live stage, elapsed timer, progress and latest event */}
                <div className={"nc-live-strip" + (anyProcessing ? " is-active" : "")} aria-live="polite">
                  <span className={"nc-live-dot" + (anyProcessing ? " is-hot" : activeSym ? " is-on" : "")} aria-hidden="true" />
                  {activeStageInfo ? (
                    <>
                      <span className="nc-live-k">Processing</span>
                      <span className="nc-live-stage mono">{formatStageShortLabel(activeStageInfo.stage, providers)}</span>
                      <span className="nc-live-elapsed mono">
                        {activeStageInfo.event ? fmtDurMs(Math.max(0, now - activeStageInfo.event.timestamp)) : "live"}
                      </span>
                      <span className="nc-live-bar" aria-hidden="true">
                        <i style={{ width: liveProgressPct + "%" }} />
                      </span>
                      <span className="nc-live-msg" title={liveLatestEvent?.message || ""}>
                        {liveLatestEvent?.message || "Pipeline processing…"}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="nc-live-k">Latest</span>
                      <span className="nc-live-stage mono">{liveLatestEvent ? formatStageShortLabel(liveLatestEvent.stage, providers) : "Idle"}</span>
                      <span className={"nc-live-msg" + (liveLatestEvent ? "" : " is-empty")} title={liveLatestEvent?.message || ""}>
                        {liveLatestEvent ? liveLatestEvent.message : "Waiting for the next pipeline event…"}
                      </span>
                      <span className="nc-live-rate mono">{eventsPerMin}/min</span>
                    </>
                  )}
                </div>

                {/* Compact Mobile Step Grid (replaces SVG <= 780px to avoid horizontal scrolling) */}
                <div className="nc-mobile-steps" role="list" aria-label="Pipeline stages">
                  {NODES.map((n) => {
                    const st = nodeStatuses[n.stage];
                    const tone = statusTone(st);
                    const isSel = selectedStage === n.stage;
                    const dynLabel = getDynamicNodeLabel(n, providers);
                    return (
                      <button
                        key={n.stage}
                        type="button"
                        role="listitem"
                        className={"nc-m-step nc-m-tone-" + tone + (isSel ? " is-sel" : "")}
                        onClick={() => setSelectedStage((prev) => (prev === n.stage ? null : n.stage))}
                      >
                        <span className="nc-m-label">{dynLabel}</span>
                        <span className={"nc-m-sub mono nc-tone-" + tone}>{nodeSub(n.stage)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Bay: Clean Organized 2x2 Signal Verdict Card */}
            <aside
              className={"nc-verdict-bay " + verdictTone + (isSignalStale ? " nc-stale" : "")}
              data-decision={finalDir}
              data-stale={isSignalStale ? "1" : "0"}
              aria-label="Signal verdict summary"
            >
              <div className="nc-kpi-grid">
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Signal</span>
                  <b className={"nc-kpi-v mono " + dirClass}>{finalDir}</b>
                </div>
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Net EV</span>
                  <b className={"nc-kpi-v mono " + evClass}>
                    {finalNetEv != null ? (finalNetEv >= 0 ? "+" : "") + fx(finalNetEv, 2) + "R" : "—"}
                  </b>
                </div>
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Confidence</span>
                  <b className="nc-kpi-v mono">{finalConf != null ? Math.round(finalConf * 100) + "%" : "—"}</b>
                </div>
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Integrity</span>
                  <b className={"nc-kpi-v mono " + intClass}>{finalIntegrity || "—"}</b>
                </div>
              </div>

              <div className="nc-verdict-foot">
                <span className="nc-foot-meta mono muted" title={isSignalStale ? "Signal is older than 15 minutes" : undefined}>
                  <span className={engineStatusLabel === "Active" ? "nc-txt-teal" : "dn"}>{engineStatusLabel}</span>
                  {" · "}
                  {signalAgeSec != null
                    ? age(signalAgeSec) + (isSignalStale ? " stale" : " ago")
                    : tickerAge != null
                      ? "feed " + Math.round(tickerAge) + "s"
                      : socketConnected
                        ? "waiting"
                        : "offline"}
                  {cycleMs != null ? " · " + (cycleMs >= 1000 ? (cycleMs / 1000).toFixed(1) + "s" : cycleMs + "ms") : ""}
                  {modeLabel ? " · " + modeLabel : ""}
                </span>
                {finalPersistedId != null && (
                  <button type="button" className="nc-inspect-btn" onClick={handleOpenInspector}>
                    <FileSearch size={11} aria-hidden="true" />
                    <span>Inspect</span>
                  </button>
                )}
              </div>
            </aside>
          </div>

          {/* Contextual Stage Inspector Strip (appears only on click) */}
          {inspectedStage && (
            <div className="nc-stage-detail" role="region" aria-label={formatStageShortLabel(inspectedStage, providers) + " details"}>
              <div className="nc-detail-row">
                <b>{formatStageShortLabel(inspectedStage, providers)}</b>
                <span className="nc-sep" aria-hidden="true">·</span>
                <span className={"mono nc-tone-" + statusTone(nodeStatuses[inspectedStage])}>
                  {stageStatusDisplay(nodeStatuses[inspectedStage])}
                </span>
                {inspectedEvent?.durationMs != null && (
                  <>
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className="mono muted">{inspectedEvent.durationMs} ms</span>
                  </>
                )}
                {inspectedEvent?.provider && (
                  <>
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className="mono muted">{inspectedEvent.provider}</span>
                  </>
                )}
                <span className="nc-detail-inline-msg muted">
                  {inspectedEvent?.message || awaitingStageMessage(inspectedStage, nodeStatuses[inspectedStage], providers)}
                </span>
                {selectedStage && (
                  <button type="button" className="nc-btn nc-detail-close" onClick={() => setSelectedStage(null)}>
                    Close
                  </button>
                )}
              </div>
              {selectedStage && inspectedEvent?.metadata && Object.keys(inspectedEvent.metadata).length > 0 && (
                <div className="nc-detail-meta mono">
                  {Object.entries(inspectedEvent.metadata).slice(0, 10).map(([k, v]) => (
                    <span key={k}>
                      <i className="muted">{k.replace(/_/g, " ")}:</i>{" "}
                      {Array.isArray(v)
                        ? v.length
                          ? v.join(", ")
                          : "none"
                        : typeof v === "object" && v !== null
                          ? JSON.stringify(v)
                          : String(v ?? "—")}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Expanded Lower Section: Neural Core Pro Dashboard */}
          {expanded && (
            <div className="nc-expanded-wrap">
              <div className="nc-tabs-bar" role="tablist" aria-label="Neural Core Pro views">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "live"}
                  className={`nc-tab-btn${activeTab === "live" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("live")}
                >
                  <Activity size={13} aria-hidden="true" />
                  <span>Live Trace ({symbolEvents.length})</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "history"}
                  className={`nc-tab-btn${activeTab === "history" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("history")}
                >
                  <History size={13} aria-hidden="true" />
                  <span>
                    Event History ({mergedSymbolEvents.length}
                    {historyTotal > mergedSymbolEvents.length ? ` / ${historyTotal}` : ""})
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "explain"}
                  className={`nc-tab-btn${activeTab === "explain" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("explain")}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Decision X-Ray</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "telemetry"}
                  className={`nc-tab-btn${activeTab === "telemetry" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("telemetry")}
                >
                  <Cpu size={13} aria-hidden="true" />
                  <span>Telemetry</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "cycles"}
                  className={`nc-tab-btn${activeTab === "cycles" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("cycles")}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>Cycles ({cycles.length})</span>
                </button>
                <span className="grow" />
                {selectedDecisionId && (
                  <button type="button" className="nc-btn nc-sm" onClick={() => setSelectedDecisionId(null)}>
                    Clear Decision Lock
                  </button>
                )}
              </div>

              {activeTab === "live" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-pane-h">
                    <b>Live Pipeline Trace · {activeSym ? short(activeSym) : "—"}</b>
                    <span className="muted mono">
                      {activeStageInfo
                        ? `Running ${formatStageShortLabel(activeStageInfo.stage, providers)}`
                        : activeSummary
                          ? "Cycle idle"
                          : "No cycle yet"}
                      {activeSummary ? ` · ${activeSummary.decisionId}` : ""}
                    </span>
                  </div>
                  <div className="nc-trace-grid">
                    {NODES.map((n, idx) => {
                      const st = nodeStatuses[n.stage];
                      const ev = activeSummary?.stages[n.stage] || null;
                      const tone = statusTone(st);
                      const liveElapsed = ev && st === "processing" ? Math.max(0, now - ev.timestamp) : null;
                      const dur = ev?.durationMs != null ? ev.durationMs : liveElapsed;
                      const msg = ev?.message || awaitingStageMessage(n.stage, st, providers);
                      const dynLabel = getDynamicNodeLabel(n, providers);
                      return (
                        <div key={n.stage} className={`nc-trace-row${st === "processing" ? " is-active" : ""}`}>
                          <span className="nc-trace-idx mono">{String(idx + 1).padStart(2, "0")}</span>
                          <span className={`nc-trace-stage nc-tone-${tone}`}>{dynLabel}</span>
                          <span className={`nc-trace-status mono nc-tone-${tone}`}>{stageStatusDisplay(st)}</span>
                          <span className="nc-trace-dur mono">{dur != null ? fmtDurMs(dur) : "—"}</span>
                          <span className="nc-trace-msg" title={msg}>{msg}</span>
                          <span className="nc-trace-meta mono muted">
                            {ev?.provider ? ev.provider : ""}
                            {ev?.confidence != null ? ` ${Math.round(ev.confidence * 100)}%` : ""}
                            {ev?.expectedValue != null ? ` ${ev.expectedValue >= 0 ? "+" : ""}${ev.expectedValue.toFixed(2)}R` : ""}
                            {ev?.timestamp ? ` ${hhmmss(ev.timestamp / 1000)}` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="nc-pane-h" style={{ marginTop: 14 }}>
                    <b>Live Event Stream</b>
                    <span className="muted mono">
                      {symbolEvents.length} live events · {eventsPerMin}/min
                    </span>
                  </div>
                  <div className="nc-timeline scroll">
                    {symbolEvents.length === 0 ? (
                      <div className="nc-empty">
                        Live pipeline events for {activeSym || "this symbol"} stream here as the engine runs.
                      </div>
                    ) : (
                      symbolEvents
                        .slice()
                        .reverse()
                        .slice(0, 80)
                        .map((ev) => (
                          <div key={ev.eventId} className="nc-tl-row">
                            <span className="mono muted nc-tl-ts">{hhmmss(ev.timestamp / 1000)}</span>
                            <span className={`mono nc-tl-st nc-tone-${statusTone(ev.status)}`}>
                              {formatStageShortLabel(ev.stage, providers)}
                            </span>
                            <span className="nc-tl-msg">{ev.message}</span>
                            {ev.confidence != null && (
                              <span className="mono nc-txt-teal">{Math.round(ev.confidence * 100)}%</span>
                            )}
                            <span className="mono muted nc-tl-dur">{fmtDurMs(ev.durationMs)}</span>
                          </div>
                        ))
                    )}
                  </div>
                </div>
              )}

              {activeTab === "history" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-filter-toolbar">
                    <div className="nc-search-box">
                      <Search size={13} className="muted" aria-hidden="true" />
                      <input
                        type="text"
                        placeholder="Search events, stages, decisions, providers…"
                        value={eventQuery}
                        onChange={(e) => setEventQuery(e.target.value)}
                      />
                    </div>
                    <select
                      className="nc-select"
                      value={stageFilter}
                      onChange={(e) => setStageFilter(e.target.value)}
                      aria-label="Filter by stage"
                    >
                      <option value="">All stages</option>
                      {NODES.map((n) => (
                        <option key={n.stage} value={n.stage}>
                          {getDynamicNodeLabel(n, providers)}
                        </option>
                      ))}
                    </select>
                    <select
                      className="nc-select"
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                      aria-label="Filter by status"
                    >
                      <option value="">All statuses</option>
                      {STAGE_STATUS_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                    {filteredHistoryEvents.length > 0 && (
                      <button
                        type="button"
                        className="nc-btn nc-btn-accent"
                        onClick={exportEventsCsv}
                        data-tip="Export filtered event history to CSV"
                      >
                        <Download size={12} aria-hidden="true" />
                        <span>Export CSV</span>
                      </button>
                    )}
                  </div>
                  <div className="nc-history-meta mono muted">
                    {selectedDecisionId && activeSummary
                      ? `Locked to decision ${activeSummary.decisionId} · `
                      : ""}
                    Showing {filteredHistoryEvents.length} of {historySourceEvents.length} loaded events
                    {historyTotal > 0 ? ` · ${historyTotal} stored for ${activeSym}` : ""}
                    {historyCursor === undefined ? " · loading durable history…" : ""}
                  </div>
                  <div className="nc-timeline scroll">
                    {historyLoading && mergedSymbolEvents.length === 0 ? (
                      <div className="nc-empty">
                        <Loader2 size={13} className="spin" aria-hidden="true" /> Loading persisted event history…
                      </div>
                    ) : filteredHistoryEvents.length === 0 ? (
                      <div className="nc-empty">
                        {mergedSymbolEvents.length === 0
                          ? "No neural events have been recorded for this symbol yet."
                          : "No events match the active search or filters."}
                      </div>
                    ) : (
                      filteredHistoryEvents.map((ev) => (
                        <div key={ev.eventId} className="nc-tl-row">
                          <span className="mono muted nc-tl-ts">{hhmmss(ev.timestamp / 1000)}</span>
                          <span className={`mono nc-tl-st nc-tone-${statusTone(ev.status)}`}>
                            {formatStageShortLabel(ev.stage, providers)}
                          </span>
                          <span className="nc-tl-msg">{ev.message}</span>
                          <span className="mono muted nc-tl-dec" title={ev.decisionId}>
                            {ev.decisionId.length > 22 ? ev.decisionId.slice(-20) : ev.decisionId}
                          </span>
                          {ev.confidence != null && (
                            <span className="mono nc-txt-teal">{Math.round(ev.confidence * 100)}%</span>
                          )}
                          <span className="mono muted nc-tl-dur">{fmtDurMs(ev.durationMs)}</span>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="nc-history-foot">
                    {historyError && <span className="dn mono nc-history-err">{historyError}</span>}
                    <span className="muted mono nc-history-count">
                      {historyHasMore
                        ? "More persisted events are available on the server."
                        : historyCursor === undefined
                          ? ""
                          : "Beginning of persisted history reached."}
                    </span>
                    <button
                      type="button"
                      className="nc-btn"
                      disabled={historyLoading || !historyHasMore}
                      onClick={handleLoadOlder}
                    >
                      {historyLoading ? (
                        <Loader2 size={12} className="spin" aria-hidden="true" />
                      ) : (
                        <History size={12} aria-hidden="true" />
                      )}
                      <span>{historyLoading ? "Loading…" : "Load older"}</span>
                    </button>
                  </div>
                </div>
              )}

              {activeTab === "explain" && (
                <div className="nc-pane nc-pane-full">
                  {explainDecisionId == null ? (
                    <div className="nc-empty">
                      No persisted decision is attached to the current cycle yet. Run a forecast to populate the X-Ray.
                    </div>
                  ) : rawDecisionLoading && !explanation ? (
                    <div className="nc-empty">
                      <Loader2 size={13} className="spin" aria-hidden="true" /> Loading persisted decision #
                      {explainDecisionId}…
                    </div>
                  ) : rawDecisionErr ? (
                    <div className="nc-empty">
                      Could not load decision #{explainDecisionId}: {rawDecisionErr}
                    </div>
                  ) : !explanation ? (
                    <div className="nc-empty">Decision #{explainDecisionId} has no stored explanation yet.</div>
                  ) : (
                    <>
                      <div className="nc-xray-head">
                        <div className="nc-xray-title">
                          <span className="nc-pane-k mono">Decision #{explanation.decisionId}</span>
                          <b className={"nc-xray-act mono " + actionToneClass(explanation.action)}>
                            {String(explanation.action || "flat").toUpperCase()}
                          </b>
                          <span className="muted mono">
                            {explanation.symbol} · {hhmmss(explanation.ts / 1000)}
                          </span>
                        </div>
                        <div className="nc-xray-badges mono">
                          <span
                            className={
                              explanation.integrityState === "VALID"
                                ? "nc-txt-teal"
                                : explanation.integrityState
                                  ? "nc-txt-warn"
                                  : "muted"
                            }
                          >
                            {explanation.integrityState || "—"}
                          </span>
                          <span className="muted">
                            {explanation.provider}
                            {explanation.model ? " / " + explanation.model : ""}
                          </span>
                          {explanation.latencyMs != null && (
                            <span className="muted">{fmtDurMs(explanation.latencyMs)}</span>
                          )}
                          <button
                            type="button"
                            className="nc-btn nc-sm"
                            onClick={() => openDecision(explanation.decisionId)}
                          >
                            <FileSearch size={11} aria-hidden="true" />
                            <span>Open Inspector</span>
                          </button>
                        </div>
                      </div>

                      <div className="nc-explain-grid">
                        <div className="nc-exp-card">
                          <h4>Why This Decision? · Gates &amp; Reasoning</h4>
                          <div className="nc-reason-box mono">
                            {explanation.reason ||
                              liveReason ||
                              "No reasoning text was recorded for this decision."}
                          </div>
                          <div className="nc-gate-list">
                            {explanation.gateItems.length === 0 ? (
                              <div className="nc-empty nc-sm-empty">No gate decisions were recorded.</div>
                            ) : (
                              explanation.gateItems.map((g, i) => (
                                <div
                                  key={i}
                                  className={"nc-gate-row " + (g.passed ? "is-pass" : "is-block")}
                                >
                                  {g.passed ? (
                                    <CircleCheck size={13} aria-hidden="true" />
                                  ) : (
                                    <CircleSlash size={13} aria-hidden="true" />
                                  )}
                                  <span className="nc-gate-kind mono">{g.kind}</span>
                                  <span>{g.text}</span>
                                </div>
                              ))
                            )}
                          </div>
                          <dl className="nc-exp-dl mono">
                            <div>
                              <dt>Strategy</dt>
                              <dd>
                                {explanation.strategyName || explanation.strategyId || "—"}
                                {explanation.strategySelectionReason
                                  ? " · " + explanation.strategySelectionReason
                                  : ""}
                              </dd>
                            </div>
                            <div>
                              <dt>Side source</dt>
                              <dd>{explanation.sideSource || "—"}</dd>
                            </div>
                            <div>
                              <dt>Model side</dt>
                              <dd>{explanation.modelSide || "—"}</dd>
                            </div>
                            <div>
                              <dt>Strict action</dt>
                              <dd>{explanation.strictAction || "—"}</dd>
                            </div>
                            <div>
                              <dt>Exploration</dt>
                              <dd>
                                {explanation.exploration
                                  ? `yes${explanation.explorationModeClass ? " (" + explanation.explorationModeClass + ")" : ""}`
                                  : "no"}
                              </dd>
                            </div>
                            <div>
                              <dt>Model</dt>
                              <dd>
                                {explanation.provider}
                                {explanation.model ? " / " + explanation.model : ""}
                                {explanation.fallbackOccurred ? " (fallback)" : ""}
                              </dd>
                            </div>
                            <div>
                              <dt>Requested provider</dt>
                              <dd>{explanation.requestedProvider || "—"}</dd>
                            </div>
                            <div>
                              <dt>Attempts / latency</dt>
                              <dd>
                                {explanation.attempts != null ? explanation.attempts : "—"} /{" "}
                                {explanation.providerLatencyMs != null
                                  ? fmtDurMs(explanation.providerLatencyMs)
                                  : "—"}
                              </dd>
                            </div>
                            {explanation.fallbackReason && (
                              <div>
                                <dt>Fallback reason</dt>
                                <dd>{explanation.fallbackReason}</dd>
                              </div>
                            )}
                            <div>
                              <dt>Consensus</dt>
                              <dd>{explanation.consensusPerformed ? "performed" : "not performed"}</dd>
                            </div>
                            <div>
                              <dt>Symmetrized / mirror</dt>
                              <dd>
                                {explanation.symmetrized == null
                                  ? "—"
                                  : explanation.symmetrized
                                    ? "yes"
                                    : "no"}{" "}
                                /{" "}
                                {explanation.mirrorAgree == null
                                  ? "—"
                                  : explanation.mirrorAgree
                                    ? "agree"
                                    : "disagree"}
                              </dd>
                            </div>
                          </dl>
                        </div>

                        <div className="nc-exp-card">
                          <h4>Quant EV, Costs &amp; Calibration</h4>
                          <dl className="nc-exp-dl mono">
                            <div>
                              <dt>Calibrated P(up)</dt>
                              <dd
                                className={
                                  explanation.pUp != null && explanation.pUp >= 0.5 ? "up" : ""
                                }
                              >
                                {explanation.pUp != null
                                  ? (explanation.pUp * 100).toFixed(1) + "%"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Raw model P(up)</dt>
                              <dd>
                                {explanation.pUpRaw != null
                                  ? (explanation.pUpRaw * 100).toFixed(1) + "%"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>P(big move) / base</dt>
                              <dd>
                                {explanation.pBigMove != null
                                  ? (explanation.pBigMove * 100).toFixed(1) + "%"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.pBigMoveBase != null
                                  ? (explanation.pBigMoveBase * 100).toFixed(1) + "%"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Expected move</dt>
                              <dd>
                                {explanation.expectedMoveInD != null
                                  ? explanation.expectedMoveInD.toFixed(2) + "D"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>EV long (net / raw)</dt>
                              <dd
                                className={
                                  explanation.evLongR != null
                                    ? explanation.evLongR >= 0
                                      ? "up"
                                      : "dn"
                                    : ""
                                }
                              >
                                {explanation.evLongR != null
                                  ? (explanation.evLongR >= 0 ? "+" : "") +
                                    explanation.evLongR.toFixed(2) +
                                    "R"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.evLongRawR != null
                                  ? explanation.evLongRawR.toFixed(2) + "R"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>EV short (net / raw)</dt>
                              <dd
                                className={
                                  explanation.evShortR != null
                                    ? explanation.evShortR >= 0
                                      ? "up"
                                      : "dn"
                                    : ""
                                }
                              >
                                {explanation.evShortR != null
                                  ? (explanation.evShortR >= 0 ? "+" : "") +
                                    explanation.evShortR.toFixed(2) +
                                    "R"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.evShortRawR != null
                                  ? explanation.evShortRawR.toFixed(2) + "R"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Best EV / required edge</dt>
                              <dd>
                                {explanation.bestEvR != null
                                  ? (explanation.bestEvR >= 0 ? "+" : "") +
                                    explanation.bestEvR.toFixed(2) +
                                    "R"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.requiredEdgeR != null
                                  ? explanation.requiredEdgeR.toFixed(2) + "R"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Costs target / stop / time / spread</dt>
                              <dd>
                                {explanation.targetCostBp != null
                                  ? explanation.targetCostBp.toFixed(1)
                                  : "—"}{" "}
                                /{" "}
                                {explanation.stopCostBp != null
                                  ? explanation.stopCostBp.toFixed(1)
                                  : "—"}{" "}
                                /{" "}
                                {explanation.timeCostBp != null
                                  ? explanation.timeCostBp.toFixed(1)
                                  : "—"}{" "}
                                /{" "}
                                {explanation.spreadBp != null
                                  ? explanation.spreadBp.toFixed(1)
                                  : "—"}{" "}
                                bp
                              </dd>
                            </div>
                            <div>
                              <dt>SL / TP / horizon</dt>
                              <dd>
                                {explanation.slBp != null
                                  ? explanation.slBp.toFixed(1) + " bp"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.tpBp != null
                                  ? explanation.tpBp.toFixed(1) + " bp"
                                  : "—"}{" "}
                                /{" "}
                                {explanation.horizonMin != null
                                  ? explanation.horizonMin + "m"
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Regime / flow</dt>
                              <dd>
                                {explanation.regime || "—"}
                                {explanation.regimeDetail
                                  ? " · " + explanation.regimeDetail
                                  : ""}{" "}
                                /{" "}
                                {explanation.flowScore != null
                                  ? explanation.flowScore.toFixed(2)
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Setup quality</dt>
                              <dd>
                                {explanation.setupQuality != null
                                  ? explanation.setupQuality.toFixed(2)
                                  : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Coherence</dt>
                              <dd>
                                {explanation.coherence != null
                                  ? explanation.coherence.toFixed(2)
                                  : "—"}
                                {explanation.coherenceFlags.length
                                  ? " · " + explanation.coherenceFlags.join(", ")
                                  : ""}
                              </dd>
                            </div>
                            <div>
                              <dt>Price</dt>
                              <dd>
                                {explanation.price != null ? px(explanation.price) : "—"}
                              </dd>
                            </div>
                            {explanation.errorMsg && (
                              <div>
                                <dt>Error</dt>
                                <dd className="dn">{explanation.errorMsg}</dd>
                              </div>
                            )}
                          </dl>
                        </div>
                      </div>

                      {(explanation.integrityReasons.length > 0 ||
                        explanation.integrityWarnings.length > 0 ||
                        explanation.missingDimensions.length > 0) && (
                        <div className="nc-exp-card" style={{ marginTop: 12 }}>
                          <h4>Integrity &amp; Data Quality Notes</h4>
                          <div className="nc-note-list mono">
                            {explanation.missingDimensions.map((m, i) => (
                              <span key={"m" + i} className="nc-note muted">
                                missing: {m}
                              </span>
                            ))}
                            {explanation.integrityReasons.map((m, i) => (
                              <span key={"r" + i} className="nc-note dn">
                                {m}
                              </span>
                            ))}
                            {explanation.integrityWarnings.map((m, i) => (
                              <span key={"w" + i} className="nc-note nc-txt-warn">
                                {m}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {explanation.weights && Object.keys(explanation.weights).length > 0 && (
                        <>
                          <div className="nc-pane-h" style={{ marginTop: 14 }}>
                            <b>Model Feature Weights</b>
                            <span className="muted mono">
                              {Object.keys(explanation.weights).length} recorded
                            </span>
                          </div>
                          <div className="nc-feat-list">
                            {(() => {
                              const entries = Object.entries(explanation.weights);
                              const maxAbs = Math.max(
                                0.0001,
                                ...entries.map(([, v]) => Math.abs(Number(v) || 0))
                              );
                              return entries
                                .sort(
                                  (a, b) =>
                                    Math.abs(Number(b[1]) || 0) - Math.abs(Number(a[1]) || 0)
                                )
                                .slice(0, 14)
                                .map(([k, v]) => {
                                  const n = Number(v);
                                  const ok = Number.isFinite(n);
                                  const pct = ok
                                    ? Math.min(100, Math.round((Math.abs(n) / maxAbs) * 100))
                                    : 0;
                                  return (
                                    <div key={k} className="nc-feat-row">
                                      <span>{k.replace(/_/g, " ")}</span>
                                      <div className="nc-feat-bar">
                                        <div
                                          style={{
                                            width: pct + "%",
                                            background:
                                              ok && n >= 0 ? "var(--up)" : "var(--down)",
                                          }}
                                        />
                                      </div>
                                      <span className="mono">
                                        {ok
                                          ? (n >= 0 ? "+" : "") +
                                            (Math.abs(n) < 1 ? n.toFixed(3) : n.toFixed(2))
                                          : String(v ?? "—")}
                                      </span>
                                    </div>
                                  );
                                });
                            })()}
                          </div>
                        </>
                      )}

                      <div className="nc-pane-h" style={{ marginTop: 14 }}>
                        <b>Recorded Reasoning Trace</b>
                        <span className="muted mono">{explanation.events.length} notes</span>
                      </div>
                      {explanation.events.length > 0 ? (
                        <div className="nc-reason-trace mono">
                          {explanation.events.map((line, i) => (
                            <div key={i} className="nc-trace-line">
                              <span className="muted">{String(i + 1).padStart(2, "0")}</span>
                              <span>{line}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="nc-empty">No reasoning notes were persisted with this decision.</div>
                      )}
                    </>
                  )}
                </div>
              )}

              {activeTab === "telemetry" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-telemetry-grid">
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Events Loaded</span>
                      <b className="nc-tel-v mono">{telemetry.totalEvents.toLocaleString()}</b>
                      <span className="nc-tel-sub">
                        {historyTotal > 0
                          ? `${historyTotal} stored in durable history`
                          : "Live + persisted buffer"}
                      </span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Event Rate</span>
                      <b className="nc-tel-v mono">
                        {telemetry.avgRate > 0 ? telemetry.avgRate.toFixed(1) + " /min" : "—"}
                      </b>
                      <span className="nc-tel-sub">{telemetry.lastMinute} in the last 60s</span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Avg Cycle Latency</span>
                      <b className="nc-tel-v mono">
                        {telemetry.avgLatency != null ? fmtDurMs(telemetry.avgLatency) : "—"}
                      </b>
                      <span className="nc-tel-sub">
                        {telemetry.latencySamples} completed cycles sampled
                      </span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">P95 Cycle Latency</span>
                      <b className="nc-tel-v mono">
                        {telemetry.p95Latency != null ? fmtDurMs(telemetry.p95Latency) : "—"}
                      </b>
                      <span className="nc-tel-sub">
                        {telemetry.slowest
                          ? `Slowest stage: ${telemetry.slowest.label} (${fmtDurMs(telemetry.slowest.avg)} avg)`
                          : "No stage timings yet"}
                      </span>
                    </div>
                  </div>

                  <div className="nc-pane-h" style={{ marginTop: 14 }}>
                    <b>Stage Latency Waterfall</b>
                    <span className="muted mono">From recorded event durations only</span>
                  </div>
                  <div className="nc-waterfall">
                    {(() => {
                      const activeMaxDur = Math.max(
                        1,
                        ...NODES.map((n) => activeSummary?.stages[n.stage]?.durationMs ?? 0)
                      );
                      const statByStage = new Map(telemetry.stageStats.map((s) => [s.stage, s]));
                      return NODES.map((n) => {
                        const ev = activeSummary?.stages[n.stage];
                        const dur = ev?.durationMs ?? null;
                        const stat = statByStage.get(n.stage);
                        const pct = dur != null ? Math.min(100, Math.max(4, (dur / activeMaxDur) * 100)) : 0;
                        const tone = statusTone(nodeStatuses[n.stage]);
                        return (
                          <div key={n.stage} className="nc-wf-row">
                            <span className="nc-wf-label mono">{n.label}</span>
                            <div className="nc-wf-track">
                              <div
                                className="nc-wf-bar"
                                style={{
                                  width: `${pct}%`,
                                  background:
                                    tone === "ok" || tone === "teal" ? "var(--accent-hi)" : "var(--info)",
                                }}
                              />
                            </div>
                            <span className="nc-wf-dur mono">
                              {dur != null ? fmtDurMs(dur) : "—"}
                            </span>
                            <span className="nc-wf-stat mono muted" title="Average / max recorded duration">
                              {stat && stat.count > 0
                                ? `avg ${fmtDurMs(stat.avg)} · max ${fmtDurMs(stat.max)} · n=${stat.count}`
                                : "no samples"}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>

                  <div className="nc-pane-h" style={{ marginTop: 14 }}>
                    <b>Provider Completions</b>
                    <span className="muted mono">
                      {Object.keys(telemetry.providerCounts).length === 0
                        ? "none recorded"
                        : Object.entries(telemetry.providerCounts)
                            .map(([p, c]) => `${p}: ${c}`)
                            .join(" · ")}
                    </span>
                  </div>
                </div>
              )}

              {activeTab === "cycles" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-pane-h">
                    <b>Decision Cycles · {activeSym ? short(activeSym) : "—"}</b>
                    <span className="muted mono">
                      {cycles.length} available ({recentDecisions.length} live · {historyCycles.length}{" "}
                      persisted)
                    </span>
                  </div>
                  <div className="nc-recent scroll">
                    {cycles.length === 0 ? (
                      <div className="nc-empty">
                        Completed analysis cycles appear here, including persisted history from previous
                        sessions.
                      </div>
                    ) : (
                      cycles.map((d) => (
                        <div
                          key={d.decisionId}
                          className={`nc-rec-row${selectedDecisionId === d.decisionId ? " sel" : ""}`}
                          role="button"
                          tabIndex={0}
                          onClick={() =>
                            setSelectedDecisionId((prev) => (prev === d.decisionId ? null : d.decisionId))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedDecisionId((prev) =>
                                prev === d.decisionId ? null : d.decisionId
                              );
                            }
                          }}
                        >
                          <span className="mono muted">{hhmmss(d.startedAt / 1000)}</span>
                          <span className={`mono nc-rec-act ${actionToneClass(d.finalAction)}`}>
                            {d.finalAction || "RUN"}
                          </span>
                          <span className={`mono nc-tone-${statusTone(d.finalStatus)}`}>
                            {stageStatusDisplay(d.finalStatus)}
                          </span>
                          <span className="mono muted">
                            {d.netEvR != null
                              ? `${d.netEvR >= 0 ? "+" : ""}${d.netEvR.toFixed(2)}R`
                              : "—"}
                          </span>
                          <span className="mono muted nc-rec-dur">{fmtDurMs(d.durationMs)}</span>
                          {d.persistedDecisionId != null && (
                            <button
                              type="button"
                              className="nc-btn nc-ml"
                              onClick={(e) => {
                                e.stopPropagation();
                                openDecision(d.persistedDecisionId!);
                              }}
                            >
                              Inspect
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
});