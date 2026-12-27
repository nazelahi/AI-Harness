"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "@/lib/store";
import { fetchDecisionDetail, loadNeuralCoreHistory, loadNeuralCoreSnapshot } from "@/lib/data";
import {
  buildExplanationView,
  deriveEdgeActive,
  formatStageShortLabel,
  getStageEvent,
  isPrimaryAiStage,
  isSecondaryAiStage,
  mergeNeuralEvents,
  stageMatches,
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
  X,
  Zap,
} from "lucide-react";
import { useTheme } from "@/lib/theme";

type NodePos = {
  stage: NeuralCoreStage;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  label: string;
  hero?: boolean;
};

const SVG_W = 1220;
const SVG_H = 172;
const PIPE_Y = 74;

const PHASE_GROUPS = [
  { label: "INGEST", x1: 86, x2: 244, cx: 165 },
  { label: "GEMINI AI", x1: 274, x2: 354, cx: 314 },
  { label: "VALIDATION", x1: 386, x2: 834, cx: 610 },
  { label: "EXECUTION", x1: 866, x2: 1122, cx: 994 },
] as const;

const NODES: NodePos[] = [
  { stage: "MARKET_DATA", x: 74, y: 24, w: 88, h: 132, cx: 118, cy: PIPE_Y, label: "Market Data" },
  { stage: "FEATURE_ENGINE", x: 168, y: 24, w: 88, h: 132, cx: 212, cy: PIPE_Y, label: "Feature Engine" },
  { stage: "AI_GEMINI", x: 266, y: 20, w: 96, h: 138, cx: 314, cy: PIPE_Y, label: "Gemini AI", hero: true },
  { stage: "FORECAST_VALIDATION", x: 374, y: 24, w: 88, h: 132, cx: 418, cy: PIPE_Y, label: "Forecast Val" },
  { stage: "CALIBRATION", x: 470, y: 24, w: 88, h: 132, cx: 514, cy: PIPE_Y, label: "Calibration" },
  { stage: "STRATEGY_SELECTION", x: 566, y: 24, w: 88, h: 132, cx: 610, cy: PIPE_Y, label: "Strategy" },
  { stage: "QUANT_ANALYSIS", x: 662, y: 24, w: 88, h: 132, cx: 706, cy: PIPE_Y, label: "Quant EV" },
  { stage: "FORECAST_INTEGRITY", x: 758, y: 24, w: 88, h: 132, cx: 802, cy: PIPE_Y, label: "Integrity" },
  { stage: "RISK_AUTHORIZATION", x: 856, y: 24, w: 88, h: 132, cx: 900, cy: PIPE_Y, label: "Risk Gate" },
  { stage: "FINAL_DECISION", x: 950, y: 24, w: 88, h: 132, cx: 994, cy: PIPE_Y, label: "Decision" },
  { stage: "EXECUTION", x: 1042, y: 24, w: 88, h: 132, cx: 1086, cy: PIPE_Y, label: "Execution" },
];

type EdgeDef = {
  id: string;
  from: NeuralCoreStage;
  to: NeuralCoreStage;
  x1: number;
  x2: number;
  d: string;
  grad: string;
};

const EDGES: EdgeDef[] = [
  { id: "md-fe", from: "MARKET_DATA", to: "FEATURE_ENGINE", x1: 146, x2: 184, d: `M 146 ${PIPE_Y} L 184 ${PIPE_Y}`, grad: "url(#nc-edge-teal-cyan)" },
  { id: "fe-gem", from: "FEATURE_ENGINE", to: "AI_GEMINI", x1: 240, x2: 280, d: `M 240 ${PIPE_Y} L 280 ${PIPE_Y}`, grad: "url(#nc-edge-cyan-ice)" },
  { id: "gem-fv", from: "AI_GEMINI", to: "FORECAST_VALIDATION", x1: 348, x2: 390, d: `M 348 ${PIPE_Y} L 390 ${PIPE_Y}`, grad: "url(#nc-edge-ice-teal)" },
  { id: "fv-cal", from: "FORECAST_VALIDATION", to: "CALIBRATION", x1: 446, x2: 486, d: `M 446 ${PIPE_Y} L 486 ${PIPE_Y}`, grad: "url(#nc-edge-teal-amber)" },
  { id: "cal-st", from: "CALIBRATION", to: "STRATEGY_SELECTION", x1: 542, x2: 582, d: `M 542 ${PIPE_Y} L 582 ${PIPE_Y}`, grad: "url(#nc-edge-amber-teal)" },
  { id: "st-q", from: "STRATEGY_SELECTION", to: "QUANT_ANALYSIS", x1: 638, x2: 678, d: `M 638 ${PIPE_Y} L 678 ${PIPE_Y}`, grad: "url(#nc-edge-teal-cyan)" },
  { id: "q-int", from: "QUANT_ANALYSIS", to: "FORECAST_INTEGRITY", x1: 734, x2: 774, d: `M 734 ${PIPE_Y} L 774 ${PIPE_Y}`, grad: "url(#nc-edge-cyan-teal)" },
  { id: "int-r", from: "FORECAST_INTEGRITY", to: "RISK_AUTHORIZATION", x1: 830, x2: 870, d: `M 830 ${PIPE_Y} L 870 ${PIPE_Y}`, grad: "url(#nc-edge-teal-coral)" },
  { id: "r-f", from: "RISK_AUTHORIZATION", to: "FINAL_DECISION", x1: 930, x2: 966, d: `M 930 ${PIPE_Y} L 966 ${PIPE_Y}`, grad: "url(#nc-edge-coral-amber)" },
  { id: "f-ex", from: "FINAL_DECISION", to: "EXECUTION", x1: 1022, x2: 1058, d: `M 1022 ${PIPE_Y} L 1058 ${PIPE_Y}`, grad: "url(#nc-edge-amber-slate)" },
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

function compactModeLabel(providers: NeuralCoreProviderAvailability | null): string | null {
  if (!providers) return null;
  if (providers.operatingMode === "SINGLE_PROVIDER" || providers.consensusEnabled === false) return "Gemini Only";
  if (providers.operatingMode === "ADAPTIVE_PROVIDER") return "Adaptive";
  return "Dual AI";
}

function compactHealthLabel(state: string | undefined | null): string {
  switch (state) {
    case "AVAILABLE": return "Ready";
    case "CONFIGURED": return "Configured";
    case "INITIALIZING": return "Init";
    case "NOT_VERIFIED": return "Unverified";
    case "DEGRADED": return "Degraded";
    case "UNAVAILABLE": return "Offline";
    case "PERMISSION_DENIED": return "Denied";
    case "ERROR": return "Error";
    case "NOT_CONFIGURED": return "Unset";
    default: return state ? state.replace(/_/g, " ") : "Unknown";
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
  const ev = getStageEvent(summary, stage);
  if (isPrimaryAiStage(stage)) {
    const p1 = providers?.primary;
    const active = p1 ? p1.active : providers?.gemini?.active;
    if (askingThis && active && ev?.status !== "completed" && ev?.status !== "failed") return "processing";
    if (ev) return ev.status;
    if (providers) {
      const rh = p1
        ? p1.runtimeHealth
        : providers.gemini.runtimeHealth || (providers.gemini.available ? "AVAILABLE" : providers.gemini.configured ? "CONFIGURED" : "NOT_CONFIGURED");
      if (isOfflineHealth(rh)) return "unavailable";
      return "waiting";
    }
    return "waiting";
  }
  if (isSecondaryAiStage(stage)) {
    if (ev) return ev.status;
    if (providers && (providers.operatingMode === "SINGLE_PROVIDER" || !providers.consensusEnabled)) {
      return "not_executed";
    }
    const sec = providers?.secondary;
    const active = sec ? sec.active : providers?.apple?.active;
    if (askingThis && active) return "processing";
    if (providers) {
      const rh = sec
        ? sec.runtimeHealth
        : providers.apple.runtimeHealth || (providers.apple.available ? "AVAILABLE" : providers.apple.configured ? "CONFIGURED" : "NOT_CONFIGURED");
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
      return "Bypassed in single-provider mode";
    }
    const sec = providers?.secondary;
    const label = sec?.label || providers?.apple.label || "Secondary AI";
    if (sec?.available || (!sec && providers?.apple.available)) {
      return `Ready · ${label}`;
    }
    if (sec?.runtimeHealth === "CONFIGURED") {
      return `Configured (${sec.model || "default"}) · unverified`;
    }
    return sec?.lastError || sec?.reason || providers?.apple.reason || `${label} unavailable`;
  }
  if (stage === "AI_GEMINI" || stage === "AI_PRIMARY") {
    const p1 = providers?.primary;
    const label = p1?.providerName || providers?.gemini.label || "Primary AI";
    if (p1?.available || (!p1 && providers?.gemini.available)) {
      return `Ready · ${label}`;
    }
    if (p1?.runtimeHealth === "CONFIGURED") {
      return `Configured (${p1.modelId || "default"}) · unverified`;
    }
    return p1?.lastError || p1?.reason || providers?.gemini.reason || `${label} not configured`;
  }
  if (stage === "AI_CONSENSUS") {
    if (status === "not_executed") {
      return "Bypassed · single provider";
    }
    return "Awaiting cycle";
  }
  if (stage === "FORECAST_VALIDATION") {
    return "Awaiting Gemini forecast schema check";
  }
  if (stage === "CALIBRATION") {
    return "Awaiting Gemini-specific calibration check";
  }
  return "Awaiting cycle";
}

/** Builds a crisp machined SVG gear path with symmetrical trapezoidal teeth */
function buildGearPath(cx: number, cy: number, outerR: number, innerR: number, teeth: number, rotDeg = 0): string {
  const pts: string[] = [];
  const step = (Math.PI * 2) / teeth;
  const rot = (rotDeg * Math.PI) / 180;
  for (let i = 0; i < teeth; i++) {
    const a0 = rot + i * step;
    const a1 = a0 + step * 0.16;
    const a2 = a0 + step * 0.34;
    const a3 = a0 + step * 0.56;
    const a4 = a0 + step * 0.74;
    pts.push(`${(cx + Math.cos(a0) * innerR).toFixed(1)},${(cy + Math.sin(a0) * innerR).toFixed(1)}`);
    pts.push(`${(cx + Math.cos(a1) * outerR).toFixed(1)},${(cy + Math.sin(a1) * outerR).toFixed(1)}`);
    pts.push(`${(cx + Math.cos(a2) * outerR).toFixed(1)},${(cy + Math.sin(a2) * outerR).toFixed(1)}`);
    pts.push(`${(cx + Math.cos(a3) * innerR).toFixed(1)},${(cy + Math.sin(a3) * innerR).toFixed(1)}`);
    pts.push(`${(cx + Math.cos(a4) * innerR).toFixed(1)},${(cy + Math.sin(a4) * innerR).toFixed(1)}`);
  }
  return `M ${pts.join(" L ")} Z`;
}

/** Sweeping sculpted curved metallic visor frame framing the calm dark holographic viewport */
function CurvedVisorFrame({ isLight, isCrimson, coreBlocked, finalDir }: { isLight: boolean; isCrimson: boolean; coreBlocked: boolean; finalDir: string }) {
  if (isLight) return null;
  const rim = isCrimson ? "#67e8f9" : "#7ecbd4";
  const rimDark = isCrimson ? "#164e63" : "#1f424a";
  const dir = finalDir.toUpperCase();
  const decGlow = dir === "BUY" || dir === "LONG" ? "#2dd4bf" : dir === "SELL" || dir === "SHORT" ? "#f97066" : "#ef6c5b";
  return (
    <g aria-hidden="true" pointerEvents="none">
      {/* Calm localized radial stage halos inside deep matte slate interior */}
      <ellipse cx="118" cy={PIPE_Y + 2} rx="68" ry="48" fill="url(#nc-glow-cyan-soft)" opacity="0.58" />
      <ellipse cx="212" cy={PIPE_Y + 2} rx="60" ry="44" fill="url(#nc-glow-teal-soft)" opacity="0.34" />
      <ellipse cx="314" cy={PIPE_Y} rx="98" ry="62" fill="url(#nc-core-halo)" opacity="0.86" />
      <ellipse cx="314" cy={PIPE_Y} rx="135" ry="12" fill="url(#nc-core-flare)" opacity="0.45" />
      <ellipse cx="418" cy={PIPE_Y + 2} rx="64" ry="46" fill="url(#nc-glow-cyan-soft)" opacity="0.42" />
      <ellipse cx="514" cy={PIPE_Y + 2} rx="72" ry="48" fill="url(#nc-cal-halo)" opacity="0.54" />
      <ellipse cx="610" cy={PIPE_Y + 2} rx="68" ry="48" fill="url(#nc-glow-teal-soft)" opacity="0.38" />
      <ellipse cx="706" cy={PIPE_Y + 2} rx="68" ry="48" fill="url(#nc-glow-cyan-soft)" opacity="0.44" />
      <ellipse cx="802" cy={PIPE_Y + 2} rx="74" ry="52" fill="url(#nc-glow-cyan-soft)" opacity="0.58" />
      <ellipse cx="900" cy={PIPE_Y + 2} rx="78" ry="54" fill="url(#nc-risk-halo)" opacity={coreBlocked ? "0.72" : "0.52"} />
      <ellipse cx="994" cy={PIPE_Y + 2} rx="64" ry="44" fill={decGlow} opacity="0.14" filter="url(#nc-blur-md)" />
      <ellipse cx="1086" cy={PIPE_Y + 2} rx="66" ry="40" fill="url(#nc-glow-cyan-soft)" opacity="0.36" />

      {/* Left sculpted curved visor arc & vertical bevel pillar */}
      <path
        d="M 10 6 C 30 22, 42 52, 42 86 C 42 120, 30 150, 10 166"
        fill="none"
        stroke={rimDark}
        strokeWidth="12"
        strokeLinecap="round"
        opacity="0.72"
      />
      <path
        d="M 22 4 C 46 24, 58 54, 58 86 C 58 118, 46 148, 22 168"
        fill="none"
        stroke="url(#nc-visor-edge)"
        strokeWidth="1.6"
        opacity="0.74"
      />
      <path
        d="M 30 4 C 52 24, 65 54, 65 86 C 65 118, 52 148, 30 168"
        fill="none"
        stroke={rim}
        strokeWidth="0.75"
        opacity="0.28"
      />
      {/* Left accent metallic side bracket */}
      <path
        d="M 6 24 C 14 42, 18 64, 18 86 C 18 108, 14 130, 6 148"
        fill="none"
        stroke={rim}
        strokeWidth="1.15"
        opacity="0.38"
      />

      {/* Right sculpted curved visor arc & vertical bevel pillar */}
      <path
        d="M 1210 6 C 1190 22, 1178 52, 1178 86 C 1178 120, 1190 150, 1210 166"
        fill="none"
        stroke={rimDark}
        strokeWidth="12"
        strokeLinecap="round"
        opacity="0.72"
      />
      <path
        d="M 1198 4 C 1174 24, 1162 54, 1162 86 C 1162 118, 1174 148, 1198 168"
        fill="none"
        stroke="url(#nc-visor-edge)"
        strokeWidth="1.6"
        opacity="0.74"
      />
      <path
        d="M 1190 4 C 1168 24, 1155 54, 1155 86 C 1155 118, 1168 148, 1190 168"
        fill="none"
        stroke={rim}
        strokeWidth="0.75"
        opacity="0.28"
      />
      {/* Right accent metallic side bracket */}
      <path
        d="M 1214 24 C 1206 42, 1202 64, 1202 86 C 1202 108, 1206 130, 1214 148"
        fill="none"
        stroke={rim}
        strokeWidth="1.15"
        opacity="0.38"
      />

      {/* Subtle sweeping recessed bottom lip curve */}
      <path
        d="M 22 168 H 1198"
        fill="none"
        stroke={rim}
        strokeWidth="0.8"
        opacity="0.22"
      />
    </g>
  );
}

function StageArtwork({
  stage,
  color,
  status,
  coreColor,
  animEnabled,
  anyProcessing,
  isLight,
  evVal,
  finalDir,
}: {
  stage: NeuralCoreStage;
  color: string;
  status: NeuralCoreStatus;
  coreColor: string;
  animEnabled: boolean;
  anyProcessing: boolean;
  isLight: boolean;
  evVal?: number | null;
  finalDir?: string;
}) {
  const isOff = status === "unavailable" || status === "not_executed";
  const teal = isOff ? "var(--faint)" : isLight ? "#0d7a72" : "#2dd4bf";
  const cyan = isOff ? "var(--faint)" : isLight ? "#0284c7" : "#38bdf8";
  const ice = isOff ? "var(--faint)" : isLight ? "#0369a1" : "#bff6ff";
  const amber = isOff ? "var(--faint)" : isLight ? "#b45309" : "#f59e0b";
  const gold = isOff ? "var(--faint)" : isLight ? "#d97706" : "#fde047";
  const coral = isOff ? "var(--faint)" : isLight ? "#dc2626" : "#f97066";
  const stroke = isOff ? "var(--faint)" : color;

  switch (stage) {
    case "MARKET_DATA":
      return (
        <g transform="translate(0, 2)">
          {/* Soft crystal prism aura */}
          {!isLight && <ellipse cx="0" cy="-2" rx="22" ry="26" fill={cyan} opacity="0.16" filter="url(#nc-blur-md)" />}
          {/* Faceted translucent cyan crystal diamond prism */}
          <path
            d="M 0 -29 L 15 -8 L 0 21 L -15 -8 Z"
            fill={isLight ? "rgba(14,165,233,0.16)" : "url(#nc-crystal-fill)"}
            stroke={ice}
            strokeWidth="1.25"
            strokeLinejoin="round"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          {/* Inner crystal facets */}
          <path d="M 0 -29 L -6 -8 L 0 21 M 0 -29 L 6 -8 L 0 21" fill="none" stroke={ice} strokeWidth="0.7" opacity="0.58" />
          <path d="M -15 -8 L -6 -8 L 6 -8 L 15 -8" fill="none" stroke={ice} strokeWidth="0.75" opacity="0.52" />
          <path d="M 0 -29 L -6 -8 L 6 -8 Z" fill="rgba(255,255,255,0.18)" />
          {/* Rising glowing candlesticks around crystal */}
          <g strokeLinecap="round">
            <line x1="-18" y1="8" x2="-18" y2="-2" stroke={teal} strokeWidth="0.9" opacity="0.82" />
            <rect x="-19.5" y="1" width="3" height="5" rx="0.5" fill={teal} />
            <line x1="-11" y1="6" x2="-11" y2="-7" stroke={coral} strokeWidth="0.9" opacity="0.85" />
            <rect x="-12.5" y="-4" width="3" height="6" rx="0.5" fill={coral} />
            <line x1="-2" y1="4" x2="-2" y2="-13" stroke={teal} strokeWidth="0.9" />
            <rect x="-3.5" y="-9" width="3" height="8" rx="0.5" fill={teal} />
            <line x1="7" y1="2" x2="7" y2="-16" stroke={coral} strokeWidth="0.9" opacity="0.9" />
            <rect x="5.5" y="-12" width="3" height="7" rx="0.5" fill={coral} />
            <line x1="15" y1="-2" x2="15" y2="-21" stroke={ice} strokeWidth="0.95" />
            <rect x="13.5" y="-17" width="3" height="8" rx="0.5" fill={teal} />
            <line x1="22" y1="-7" x2="22" y2="-24" stroke={ice} strokeWidth="0.95" />
            <rect x="20.5" y="-21" width="3" height="8" rx="0.5" fill={ice} filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          </g>
          {/* Sweeping rising trend arc + crisp arrowhead */}
          <path
            d="M -21 12 C -8 10, 4 0, 21 -21"
            fill="none"
            stroke={isLight ? "#0f766e" : "#99f6e4"}
            strokeWidth="1.45"
            strokeLinecap="round"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          <polyline points="16,-21 21,-21 21,-16" fill="none" stroke={isLight ? "#0f766e" : "#ecfeff"} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      );

    case "FEATURE_ENGINE":
      return (
        <g transform="translate(0, 1)">
          {/* Outer faint technical calibration arc */}
          <path d="M -23 -12 A 26 26 0 0 1 12 -24" fill="none" stroke={cyan} strokeWidth="0.9" opacity="0.45" strokeDasharray="3 3" />
          <path d="M 24 8 A 26 26 0 0 1 -10 24" fill="none" stroke={teal} strokeWidth="0.9" opacity="0.42" strokeDasharray="3 3" />
          <g className={animEnabled ? (anyProcessing ? "nc-ring-spin-fast" : undefined) : undefined}>
            {/* Large central-left machined gear */}
            <path
              d={buildGearPath(-8, 1, 16, 12.2, 10, 8)}
              fill={isLight ? "#cbd5e1" : "url(#nc-gear-steel)"}
              stroke={ice}
              strokeWidth="1.15"
              strokeLinejoin="round"
              filter={isLight ? undefined : "url(#nc-glow-soft)"}
            />
            <circle cx="-8" cy="1" r="7.2" fill={isLight ? "#f1f5f9" : "#071b22"} stroke={cyan} strokeWidth="1.1" />
            <circle cx="-8" cy="1" r="3.4" fill="none" stroke={ice} strokeWidth="1" opacity="0.78" />
          </g>
          {/* Upper-right interlocking gear */}
          <g>
            <path
              d={buildGearPath(12, -10, 11.5, 8.6, 8, 22)}
              fill={isLight ? "#94a3b8" : "url(#nc-gear-steel)"}
              stroke={cyan}
              strokeWidth="1.05"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="-10" r="4.8" fill={isLight ? "#f1f5f9" : "#071b22"} stroke={ice} strokeWidth="0.95" />
            <circle cx="12" cy="-10" r="1.9" fill={ice} opacity="0.72" />
          </g>
          {/* Lower-right small interlocking gear */}
          <g>
            <path
              d={buildGearPath(12, 11, 8.8, 6.4, 7, 14)}
              fill={isLight ? "#cbd5e1" : "url(#nc-gear-steel)"}
              stroke={teal}
              strokeWidth="1"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="11" r="3.2" fill={isLight ? "#f1f5f9" : "#071b22"} stroke={teal} strokeWidth="0.9" />
          </g>
        </g>
      );

    case "AI_PRIMARY":
    case "AI_GEMINI":
      return (
        <g data-testid="neural-core-orb">
          {/* Luminous plasma aura */}
          <circle r="40" fill="url(#nc-core-halo)" className={animEnabled ? "nc-core-breathe" : undefined} />
          {/* Tilted swirling cosmic galaxy orbital ellipses */}
          <g className={animEnabled ? (anyProcessing ? "nc-ring-spin-fast" : "nc-ring-spin") : undefined}>
            <ellipse rx="34" ry="11.5" fill="none" stroke={cyan} strokeWidth="2.8" strokeOpacity="0.22" transform="rotate(-24)" />
            <ellipse rx="34" ry="11.5" fill="none" stroke={ice} strokeWidth="1.45" strokeOpacity="0.9" transform="rotate(-24)" />
            <ellipse rx="32" ry="11" fill="none" stroke={teal} strokeWidth="2.4" strokeOpacity="0.2" transform="rotate(26)" />
            <ellipse rx="32" ry="11" fill="none" stroke={cyan} strokeWidth="1.35" strokeOpacity="0.86" transform="rotate(26)" />
            {/* Sparkling orbital stardust beads */}
            <circle cx="-26" cy="-12" r="1.9" fill="#ffffff" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
            <circle cx="25" cy="13" r="1.8" fill={ice} filter={isLight ? undefined : "url(#nc-glow-soft)"} />
            <circle cx="18" cy="-13" r="1.4" fill="#e0f2fe" />
            <circle cx="-18" cy="12" r="1.3" fill={teal} />
            <circle cx="3" cy="-17" r="1.2" fill="#ffffff" opacity="0.85" />
            <circle cx="-5" cy="17" r="1.1" fill={cyan} opacity="0.82" />
          </g>
          {/* Translucent glossy central plasma sphere */}
          <circle r="19" fill="url(#nc-core-orb)" fillOpacity={isLight ? 0.56 : 0.8} stroke={ice} strokeWidth="1.2" strokeOpacity="0.72" />
          {/* Crisp incandescent 4-point Gemini star core */}
          <path
            d="M 0 -10.5 C 1.5 -3, 3 -1.5, 10.5 0 C 3 1.5, 1.5 3, 0 10.5 C -1.5 3, -3 1.5, -10.5 0 C -3 -1.5, -1.5 -3, 0 -10.5 Z"
            fill="#ffffff"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          <circle r="3.4" fill="#ffffff" />
        </g>
      );

    case "AI_SECONDARY":
    case "AI_APPLE":
      return (
        <g>
          <circle r="16" fill="none" stroke={stroke} strokeWidth="1.4" strokeOpacity="0.65" />
          <circle r="4" fill={stroke} />
        </g>
      );

    case "FORECAST_VALIDATION":
      return (
        <g transform="translate(0, 4)">
          {/* Soft triangular glow */}
          {!isLight && <polygon points="0,-27 23,12 -23,12" fill={cyan} opacity="0.16" filter="url(#nc-blur-md)" />}
          {/* Isometric glowing glass base plate */}
          <path d="M 0 3 L 23 12 L 0 21 L -23 12 Z" fill={isLight ? "rgba(14,165,233,0.14)" : "rgba(45,212,191,0.16)"} stroke={cyan} strokeWidth="1" strokeOpacity="0.7" />
          {/* Translucent 3D holographic glass pyramid */}
          <path d="M 0 -27 L -20 12 L 0 18 Z" fill={isLight ? "rgba(56,189,248,0.22)" : "url(#nc-pyr-left)"} stroke={ice} strokeWidth="1.1" strokeLinejoin="round" />
          <path d="M 0 -27 L 20 12 L 0 18 Z" fill={isLight ? "rgba(13,148,136,0.16)" : "url(#nc-pyr-right)"} stroke={cyan} strokeWidth="1.1" strokeLinejoin="round" />
          {/* Faint internal edge ridge */}
          <line x1="0" y1="-27" x2="0" y2="18" stroke={ice} strokeWidth="0.95" opacity="0.7" />
          {/* Bright ascending amber-gold forecast line & arrow */}
          <polyline
            points="-18,8 -7,-2 1,2 10,-9 21,-20"
            fill="none"
            stroke={isLight ? "#d97706" : "#fde68a"}
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          <polyline points="15.5,-20 21,-20 21,-14.5" fill="none" stroke={isLight ? "#d97706" : "#fef08a"} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="-7" cy="-2" r="1.5" fill="#fde68a" />
          <circle cx="10" cy="-9" r="1.6" fill="#fef08a" />
        </g>
      );

    case "CALIBRATION":
      return (
        <g>
          {/* Warm golden ambient halo */}
          <circle r="32" fill="url(#nc-cal-halo)" opacity={isLight ? 0.25 : 0.78} />
          {/* 3 delicate golden-amber atomic/astrolabe orbital ellipses */}
          <g className={animEnabled ? (anyProcessing ? "nc-ring-spin-rev-fast" : "nc-ring-spin-rev") : undefined}>
            <ellipse rx="25" ry="9.5" fill="none" stroke={gold} strokeWidth="1.35" strokeOpacity="0.9" transform="rotate(-28)" />
            <ellipse rx="25" ry="9.5" fill="none" stroke={amber} strokeWidth="1.25" strokeOpacity="0.82" transform="rotate(30)" />
            <ellipse rx="24" ry="8.5" fill="none" stroke="#fef08a" strokeWidth="1.05" strokeOpacity="0.68" transform="rotate(90)" />
            {/* Glowing orbiting electron pearls */}
            <circle cx="19" cy="-9" r="2.2" fill="#fffbeb" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
            <circle cx="-18" cy="9" r="1.9" fill={gold} />
            <circle cx="0" cy="-24" r="1.8" fill="#fef3c7" />
          </g>
          {/* Outer delicate crosshair ticks */}
          <g stroke={gold} strokeWidth="0.9" opacity="0.48">
            <line x1="-29" y1="0" x2="-24" y2="0" />
            <line x1="24" y1="0" x2="29" y2="0" />
          </g>
          {/* Brushed-gold metallic core sphere */}
          <circle r="7.5" fill="url(#nc-gold-orb)" stroke="#fef08a" strokeWidth="0.8" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <circle cx="-2" cy="-2" r="2.2" fill="#fffdf2" opacity="0.9" />
        </g>
      );

    case "STRATEGY_SELECTION":
      return (
        <g transform="translate(0, 6)">
          {/* Soft cool-teal canopy glow */}
          {!isLight && <ellipse cx="0" cy="-14" rx="26" ry="20" fill={teal} opacity="0.16" filter="url(#nc-blur-md)" />}
          {/* Symmetrical glowing cyber-tree roots */}
          <g fill="none" stroke={teal} strokeWidth="1.05" strokeLinecap="round" opacity="0.72">
            <path d="M -2 12 C -5 15, -10 17, -14 19" />
            <path d="M 0 12 C 0 16, -2 18, -3 20" />
            <path d="M 0 12 C 0 16, 2 18, 3 20" />
            <path d="M 2 12 C 5 15, 10 17, 14 19" />
          </g>
          {/* Intertwined luminous tree trunk */}
          <path d="M 0 13 C -2 6, -1 -2, 0 -8" fill="none" stroke={ice} strokeWidth="2.1" strokeLinecap="round" />
          <path d="M -2 12 C 1 5, 2 -1, 0 -8" fill="none" stroke={teal} strokeWidth="1.4" strokeLinecap="round" opacity="0.82" />
          {/* Dense symmetrical curved branches */}
          <g fill="none" strokeLinecap="round" strokeWidth="1.15">
            {/* Left canopy */}
            <path d="M 0 2 C -8 0, -16 -3, -22 -9" stroke={teal} />
            <path d="M -11 -2 C -15 -7, -19 -11, -24 -17" stroke={cyan} />
            <path d="M 0 -5 C -8 -8, -14 -14, -18 -23" stroke={ice} />
            <path d="M -9 -11 C -11 -17, -12 -22, -11 -27" stroke={cyan} />
            <path d="M 0 -8 C -4 -14, -6 -21, -5 -29" stroke={ice} />
            <path d="M -13 -1 C -17 1, -22 1, -26 -2" stroke={teal} opacity="0.8" />
            {/* Right canopy (warm amber accents) */}
            <path d="M 0 2 C 8 0, 16 -3, 22 -9" stroke={amber} />
            <path d="M 11 -2 C 15 -7, 19 -11, 24 -17" stroke={gold} />
            <path d="M 0 -5 C 8 -8, 14 -14, 18 -23" stroke={ice} />
            <path d="M 9 -11 C 11 -17, 12 -22, 11 -27" stroke={gold} />
            <path d="M 0 -8 C 4 -14, 6 -21, 5 -29" stroke={ice} />
            <path d="M 13 -1 C 17 1, 22 1, 26 -2" stroke={amber} opacity="0.8" />
          </g>
          {/* Glowing spherical leaf nodes (cyan/white left, warm amber-gold right) */}
          <circle cx="-26" cy="-2" r="2.1" fill={teal} />
          <circle cx="-22" cy="-9" r="2.3" fill={cyan} />
          <circle cx="-24" cy="-17" r="2.2" fill={ice} />
          <circle cx="-18" cy="-23" r="2.4" fill={ice} filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <circle cx="-11" cy="-27" r="2.2" fill={cyan} />
          <circle cx="-5" cy="-29" r="2.3" fill="#ffffff" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <circle cx="5" cy="-29" r="2.3" fill="#ffffff" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <circle cx="11" cy="-27" r="2.2" fill={gold} />
          <circle cx="18" cy="-23" r="2.4" fill="#fde68a" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <circle cx="24" cy="-17" r="2.2" fill={amber} />
          <circle cx="22" cy="-9" r="2.3" fill={gold} />
          <circle cx="26" cy="-2" r="2.1" fill={amber} />
        </g>
      );

    case "QUANT_ANALYSIS": {
      const evNeg = evVal != null && evVal < 0;
      const bars = [
        { x: -14.5, h: 11, front: teal, side: "#0f766e", top: "#99f6e4" },
        { x: -8.2, h: 16, front: cyan, side: "#0369a1", top: "#bae6fd" },
        { x: -1.9, h: 13, front: "#60a5fa", side: "#1d4ed8", top: "#dbeafe" },
        { x: 4.4, h: 20, front: evNeg ? "#fb923c" : amber, side: "#c2410c", top: "#fed7aa" },
        { x: 10.7, h: 24, front: evNeg ? coral : "#f59e0b", side: evNeg ? "#9f1239" : "#b45309", top: evNeg ? "#fecaca" : "#fef08a" },
      ];
      return (
        <g transform="translate(0, 5)">
          {/* Soft ambient cylinder bloom */}
          {!isLight && <ellipse cx="0" cy="-6" rx="26" ry="20" fill={cyan} opacity="0.16" filter="url(#nc-blur-md)" />}
          {/* Lower pedestal reflection ring */}
          <ellipse cx="0" cy="14" rx="22" ry="7.8" fill={isLight ? "rgba(56,189,248,0.12)" : "rgba(6,36,48,0.58)"} stroke={cyan} strokeWidth="1" strokeOpacity="0.6" />
          {/* Curved translucent cyan glass cylinder body */}
          <path
            d="M -21 -18 V 11 A 21 7.8 0 0 0 21 11 V -18"
            fill={isLight ? "rgba(56,189,248,0.1)" : "url(#nc-glass-cyl)"}
            stroke={cyan}
            strokeWidth="1.05"
            strokeOpacity="0.72"
          />
          {/* Subtle grid curves inside drum */}
          <path d="M -20 -4 A 21 7.5 0 0 0 20 -4" fill="none" stroke={ice} strokeWidth="0.6" opacity="0.28" strokeDasharray="2 2" />
          {/* Vertical 3D histogram bars (teal/blue left -> amber/coral right) */}
          {bars.map((b, i) => {
            const topY = 12 - b.h;
            return (
              <g key={i}>
                <rect x={b.x} y={topY} width="4" height={b.h} fill={b.front} fillOpacity="0.94" />
                <path d={`M ${b.x + 4} ${topY} L ${b.x + 5.4} ${topY - 1.2} V ${10.8} L ${b.x + 4} 12 Z`} fill={b.side} fillOpacity="0.88" />
                <path d={`M ${b.x} ${topY} L ${b.x + 1.4} ${topY - 1.2} H ${b.x + 5.4} L ${b.x + 4} ${topY} Z`} fill={b.top} filter={!isLight && i >= 3 ? "url(#nc-glow-soft)" : undefined} />
              </g>
            );
          })}
          {/* Specular glass streak */}
          {!isLight && (
            <path d="M -15 -14 V 7" stroke="rgba(255,255,255,0.26)" strokeWidth="2.4" strokeLinecap="round" />
          )}
          {/* Cylinder top glowing rim */}
          <ellipse cx="0" cy="-18" rx="21" ry="7.8" fill={isLight ? "rgba(56,189,248,0.08)" : "rgba(165,243,252,0.1)"} stroke={ice} strokeWidth="1.2" strokeOpacity="0.82" />
        </g>
      );
    }

    case "FORECAST_INTEGRITY": {
      const bad = status === "blocked" || status === "failed";
      const shCol = bad ? coral : cyan;
      const shRim = bad ? "#fecaca" : ice;
      return (
        <g transform="translate(0, 1)">
          {/* Soft electric halo */}
          {!isLight && <circle r="28" fill={shCol} opacity="0.22" filter="url(#nc-blur-md)" />}
          {/* Faceted geodesic wireframe polyhedron web enclosing the shield */}
          <g fill="none" stroke={shCol} strokeWidth="0.85" strokeOpacity="0.62" strokeLinejoin="round">
            <polygon points="0,-29 21,-17 26,3 12,23 -12,23 -26,3 -21,-17" />
            <polygon points="0,-24 18,-10 14,15 -14,15 -18,-10" opacity="0.55" />
            <path d="M 0 -29 L 0 -24 M 21 -17 L 18 -10 M 26 3 L 14 15 M 12 23 L 14 15 M -12 23 L -14 15 M -26 3 L -14 15 M -21 -17 L -18 -10" />
            <path d="M -21 -17 L 0 -24 L 21 -17 M -26 3 L -18 -10 M 26 3 L 18 -10 M -12 23 L 0 18 L 12 23" opacity="0.48" />
          </g>
          {/* Central 3D sculpted brushed-steel & glowing cyan security shield */}
          <path
            d="M 0 -17 L 13.5 -11.5 V -1 C 13.5 7 7 12.5 0 15.5 C -7 12.5 -13.5 7 -13.5 -1 V -11.5 Z"
            fill={bad ? "rgba(244,63,94,0.34)" : isLight ? "#dbeafe" : "url(#nc-shield-steel)"}
            stroke={shRim}
            strokeWidth="1.65"
            strokeLinejoin="round"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          {/* Split two-tone 3D steel bevel ridge */}
          <path
            d="M 0 -14.5 L 10.5 -10 V -1.2 C 10.5 5 5.4 9.5 0 12.2 Z"
            fill={bad ? "rgba(190,18,60,0.3)" : "rgba(6,38,52,0.42)"}
            pointerEvents="none"
          />
          {!isLight && (
            <path d="M -10.5 -9.5 L 0 -14 L 0 12 C -5.4 9.5 -10.5 5 -10.5 -1.2 Z" fill="rgba(224,247,255,0.22)" pointerEvents="none" />
          )}
          {bad && (
            <path d="M -4.2 -6 L 4.2 2.4 M 4.2 -6 L -4.2 2.4" stroke="#fee2e2" strokeWidth="2.1" strokeLinecap="round" />
          )}
        </g>
      );
    }

    case "RISK_AUTHORIZATION": {
      const blocked = status === "blocked" || status === "failed" || status === "rejected";
      const ok = status === "authorized" || status === "completed";
      const rc = isOff ? "var(--faint)" : ok ? teal : coral;
      return (
        <g transform="translate(0, 3)">
          {/* Dramatic neon containment glow */}
          <circle cx="0" cy="-2" r="34" fill={blocked ? "url(#nc-risk-halo)" : rc} opacity={isLight ? 0.14 : blocked ? 0.85 : 0.25} />
          {/* Stacked neon glowing base laser rings */}
          <ellipse cx="0" cy="14" rx="26" ry="8.8" fill={isLight ? "rgba(220,38,38,0.08)" : "rgba(46,10,14,0.62)"} stroke={rc} strokeWidth="1.5" strokeOpacity="0.92" />
          <ellipse cx="0" cy="11" rx="22" ry="7.2" fill="none" stroke={rc} strokeWidth="1.15" strokeOpacity="0.72" />
          {/* Curved translucent vertical glass containment cylinder */}
          <path
            d="M -22 -18 V 11 A 22 7.2 0 0 0 22 11 V -18"
            fill={ok ? "rgba(45,212,191,0.16)" : "rgba(249,112,102,0.16)"}
            stroke={rc}
            strokeWidth="1.1"
            strokeOpacity="0.78"
          />
          {/* Subtle top specular cylinder laser ring */}
          <ellipse cx="0" cy="-18" rx="22" ry="7.2" fill={ok ? "rgba(45,212,191,0.08)" : "rgba(249,112,102,0.1)"} stroke={ok ? "#99f6e4" : "#fecaca"} strokeWidth="1.4" strokeOpacity="0.9" />
          {/* Floating neon sparks inside containment cylinder */}
          <circle cx="-13" cy="-5" r="1.2" fill={ok ? "#a7f3d0" : "#fecaca"} opacity="0.85" />
          <circle cx="14" cy="2" r="1.1" fill={ok ? "#a7f3d0" : "#fecaca"} opacity="0.8" />
          {/* Solid bright glowing padlock suspended inside */}
          <rect x="-8.5" y="-5" width="17" height="13.5" rx="2.6" fill={ok ? "#a7f3d0" : "#ffebe8"} stroke={rc} strokeWidth="1" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          <path
            d={ok ? "M -5.2 -5 V -11.5 A 5.2 5.2 0 0 1 5.2 -11.5" : "M -5.2 -5 V -11 A 5.2 5.2 0 0 1 5.2 -11 V -5"}
            fill="none"
            stroke={ok ? "#a7f3d0" : "#ffebe8"}
            strokeWidth="2.8"
            strokeLinecap="round"
          />
          <circle cx="0" cy="0.5" r="1.9" fill={ok ? "#064e3b" : "#7f1d1d"} />
          <rect x="-0.9" y="1" width="1.8" height="4" rx="0.6" fill={ok ? "#064e3b" : "#7f1d1d"} />
        </g>
      );
    }

    case "FINAL_DECISION": {
      const dir = (finalDir || "").toUpperCase();
      const rc = isOff
        ? "var(--faint)"
        : dir === "BUY" || dir === "LONG"
          ? teal
          : dir === "SELL" || dir === "SHORT"
            ? coral
            : "#f06a5b";
      return (
        <g transform="translate(0, 1)">
          {/* Soft radial target glow */}
          {!isLight && <circle r="28" fill={rc} opacity="0.22" filter="url(#nc-blur-md)" />}
          {/* Notched outer segmented targeting arcs */}
          <g fill="none" stroke={rc} strokeWidth="2.1" strokeLinecap="round">
            <path d="M -20 -6 A 21 21 0 0 1 -6 -20" />
            <path d="M 6 -20 A 21 21 0 0 1 20 -6" />
            <path d="M 20 6 A 21 21 0 0 1 6 20" />
            <path d="M -6 20 A 21 21 0 0 1 -20 6" />
          </g>
          {/* Inner precision ring */}
          <circle r="13.5" fill={isLight ? "rgba(241,245,249,0.7)" : "rgba(28,12,14,0.68)"} stroke={rc} strokeWidth="1.45" />
          {/* 4 bold cardinal crosshair spikes */}
          <g stroke={isLight ? rc : "#ffd8d2"} strokeWidth="2.1" strokeLinecap="round" filter={isLight ? undefined : "url(#nc-glow-soft)"}>
            <line x1="-26" y1="0" x2="-15" y2="0" />
            <line x1="15" y1="0" x2="26" y2="0" />
            <line x1="0" y1="-26" x2="0" y2="-15" />
            <line x1="0" y1="15" x2="0" y2="26" />
          </g>
          {/* Crisp center icon: X for FLAT/HOLD/SELL, chevron/check for BUY/LONG */}
          {dir === "BUY" || dir === "LONG" ? (
            <polyline points="-5.5,0 -1.5,4.2 6,-4.5" fill="none" stroke={isLight ? rc : "#ecfeff"} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          ) : (
            <path d="M -5 -5 L 5 5 M 5 -5 L -5 5" stroke={isLight ? rc : "#ffebe8"} strokeWidth="2.4" strokeLinecap="round" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
          )}
        </g>
      );
    }

    case "EXECUTION": {
      const activeExec = status === "completed" || status === "authorized" || status === "processing";
      const headCol = activeExec ? teal : ice;
      return (
        <g transform="translate(0, 1)">
          {/* Speed glow trail */}
          {!isLight && <ellipse cx="4" cy="0" rx="28" ry="12" fill={headCol} opacity="0.22" filter="url(#nc-blur-md)" />}
          {/* Sweeping luminous velocity speed ribbons trailing behind arrow */}
          <g fill="none" strokeLinecap="round">
            <path d="M -28 -6 C -14 -4, -4 -2, 8 -2" stroke="url(#nc-exec-trail)" strokeWidth="1.2" opacity="0.72" />
            <path d="M -30 0 H 12" stroke="url(#nc-exec-trail)" strokeWidth="2.8" filter={isLight ? undefined : "url(#nc-glow-soft)"} />
            <path d="M -28 6 C -14 4, -4 2, 8 2" stroke="url(#nc-exec-trail)" strokeWidth="1.2" opacity="0.72" />
            <path d="M -22 -10 C -8 -6, 2 -3, 12 -3" stroke={cyan} strokeWidth="0.9" opacity="0.48" />
            <path d="M -22 10 C -8 6, 2 3, 12 3" stroke={cyan} strokeWidth="0.9" opacity="0.48" />
          </g>
          {/* Faceted crystalline velocity arrowhead */}
          <path
            d="M 27 0 L 4 -12 L 10 0 L 4 12 Z"
            fill={isLight ? "#0d9488" : "url(#nc-crystal-fill)"}
            stroke={isLight ? "#0f766e" : "#ecfeff"}
            strokeWidth="1.35"
            strokeLinejoin="round"
            filter={isLight ? undefined : "url(#nc-glow-soft)"}
          />
          <line x1="10" y1="0" x2="27" y2="0" stroke="#ffffff" strokeWidth="1.3" opacity="0.9" />
          {/* Tiny velocity sparks */}
          <circle cx="-12" cy="-5" r="1" fill="#fde68a" opacity="0.85" />
          <circle cx="-6" cy="5.5" r="0.9" fill={ice} opacity="0.8" />
        </g>
      );
    }

    default:
      return <circle r="5" fill={stroke} />;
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
  const isCrimson = theme === "crimson";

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
        FORECAST_VALIDATION: resolveStageStatus("FORECAST_VALIDATION", activeSummary, providers, askingThis),
        CALIBRATION: resolveStageStatus("CALIBRATION", activeSummary, providers, askingThis),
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

  const inspectedStage = selectedStage;
  const inspectedEvent: NeuralCoreEvent | null = inspectedStage ? getStageEvent(activeSummary, inspectedStage) || null : null;

  const nodeSub = (stage: NeuralCoreStage): string => {
    const ev = getStageEvent(activeSummary, stage);
    const st = nodeStatuses[stage];
    const liveElapsed = ev && st === "processing" ? fmtDurMs(Math.max(0, now - ev.timestamp)) : null;
    if (stage === "MARKET_DATA") {
      if (!socketConnected) return "Offline";
      if (tickerAge != null && tickerAge > 15) return "Stale " + Math.round(tickerAge) + "s";
      if (livePrice != null && isNum(livePrice)) return px(livePrice);
      return "Live";
    }
    if (stage === "FEATURE_ENGINE") {
      const reg = (ev?.metadata?.regime as string | undefined) || (mkt?.symbol === activeSym ? mkt?.state_preview?.meta?.regime : undefined);
      return reg ? String(reg).replace(/_/g, " ") : stageStatusDisplay(st);
    }
    if (isPrimaryAiStage(stage)) {
      const p1 = providers?.primary;
      const rh = p1 ? p1.runtimeHealth : providers?.gemini?.runtimeHealth;
      if (st === "failed") return "Failed";
      if (st === "unavailable") return compactHealthLabel(rh);
      if (st === "processing") return (liveElapsed || "Running");
      if (ev?.direction) return (ev.direction + " " + (ev.confidence != null ? Math.round(ev.confidence * 100) + "%" : "")).trim();
      if (rh === "AVAILABLE") return p1?.latencyMs != null ? `${Math.round(p1.latencyMs)}ms` : "Ready";
      return compactHealthLabel(rh);
    }
    if (isSecondaryAiStage(stage)) {
      if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) return "Disabled";
      const sec = providers?.secondary;
      const rh = sec ? sec.runtimeHealth : providers?.apple?.runtimeHealth;
      if (st === "unavailable") return compactHealthLabel(rh);
      if (st === "processing") return (liveElapsed || "Running");
      if (ev?.direction) return (ev.direction + " " + (ev.confidence != null ? Math.round(ev.confidence * 100) + "%" : "")).trim();
      if (rh === "AVAILABLE") return sec?.latencyMs != null ? `${Math.round(sec.latencyMs)}ms` : "Ready";
      return compactHealthLabel(rh);
    }
    if (stage === "AI_CONSENSUS") {
      if (providers?.operatingMode === "SINGLE_PROVIDER" || providers?.consensusEnabled === false) return "Disabled";
      return st === "not_executed" ? "Bypass" : stageStatusDisplay(st);
    }
    if (stage === "FORECAST_VALIDATION") {
      if (st === "failed") return "Invalid";
      if (ev?.integrityState) return ev.integrityState;
      return stageStatusDisplay(st);
    }
    if (stage === "CALIBRATION") {
      if (ev?.metadata?.calibrated === true) return "Calibrated";
      if (ev?.metadata?.calibrated === false) return "Uncalib.";
      return stageStatusDisplay(st);
    }
    if (stage === "FORECAST_INTEGRITY") return ev?.integrityState || stageStatusDisplay(st);
    if (stage === "QUANT_ANALYSIS") return ev?.expectedValue != null ? (ev.expectedValue >= 0 ? "+" : "") + ev.expectedValue.toFixed(2) + "R" : stageStatusDisplay(st);
    if (stage === "STRATEGY_SELECTION") {
      const statusTxt = ev?.metadata?.selection_status ? String(ev.metadata.selection_status) : null;
      const elig = ev?.metadata?.eligible_count;
      const regN = ev?.metadata?.registered_count;
      if (statusTxt === "SELECTED" && elig != null && regN != null) return `${elig}/${regN} elig.`;
      if (statusTxt === "NO_ELIGIBLE_STRATEGY") return "None";
      if (statusTxt === "NO_COMPETITIVE_EDGE") return "No edge";
      return stageStatusDisplay(st);
    }
    if (stage === "FINAL_DECISION") return ev?.direction ? ev.direction : stageStatusDisplay(st);
    if (stage === "EXECUTION") {
      const ordStatus = ev?.metadata?.order_status || ev?.metadata?.mode;
      return ordStatus ? String(ordStatus).replace(/_/g, " ") : stageStatusDisplay(st);
    }
    if (st === "processing" && liveElapsed) return liveElapsed;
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
  const modeShort = compactModeLabel(providers);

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

  let activeStageInfo: { stage: NeuralCoreStage; index: number; event: NeuralCoreEvent | null } | null = null;
  for (let i = 0; i < NODES.length; i++) {
    if (nodeStatuses[NODES[i].stage] === "processing") {
      activeStageInfo = { stage: NODES[i].stage, index: i, event: getStageEvent(activeSummary, NODES[i].stage) || null };
      break;
    }
  }
  const liveLatestEvent = activeSummary?.events?.[activeSummary.events.length - 1] || mergedSymbolEvents[mergedSymbolEvents.length - 1] || null;
  const eventsPerMin = mergedSymbolEvents.filter((ev) => now - ev.timestamp <= 60000).length;
  const liveProgressPct = activeStageInfo
    ? Math.round(((activeStageInfo.index + 0.5) / NODES.length) * 100)
    : activeSummary
      ? Math.min(
          100,
          Math.round(
            (NODES.filter((n) => {
              const e = getStageEvent(activeSummary, n.stage);
              return e && e.status !== "processing" && e.status !== "waiting" && e.status !== "idle";
            }).length /
              NODES.length) *
              100
          )
        )
      : 0;

  const visibleProviders = useMemo(() => {
    if (!providers?.allProviders?.length) return [];
    return providers.allProviders.filter((p) => {
      if (providers.operatingMode === "SINGLE_PROVIDER" || providers.consensusEnabled === false) {
        return p.consensusParticipation === "primary";
      }
      return (
        p.consensusParticipation === "primary" ||
        p.consensusParticipation === "secondary" ||
        p.configured ||
        p.consensusParticipation === "approved"
      );
    });
  }, [providers]);

  const coreBlocked =
    nodeStatuses.FORECAST_INTEGRITY === "blocked" ||
    nodeStatuses.FORECAST_INTEGRITY === "failed" ||
    nodeStatuses.RISK_AUTHORIZATION === "blocked" ||
    nodeStatuses.FINAL_DECISION === "blocked" ||
    nodeStatuses.FINAL_DECISION === "failed" ||
    nodeStatuses.FINAL_DECISION === "rejected";
  const coreAuthorized = nodeStatuses.FINAL_DECISION === "authorized" || nodeStatuses.FINAL_DECISION === "paper_only";
  const coreColor = anyProcessing
    ? (isLight ? "#0369a1" : isCrimson ? "#67e8f9" : "#38bdf8")
    : coreBlocked
      ? (isLight ? "#c92a2a" : isCrimson ? "#fb7185" : "#f46b65")
      : coreAuthorized
        ? (isLight ? "#087f5b" : isCrimson ? "#2ee0a5" : "#2ee0a5")
        : (isLight ? "#0d7a72" : isCrimson ? "#22d3ee" : "#2dd4bf");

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

  const fetchedExplainIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!expanded || activeTab !== "explain") return;
    if (explainDecisionId == null) {
      fetchedExplainIdRef.current = null;
      setRawDecision(null);
      setRawDecisionErr(null);
      setRawDecisionLoading(false);
      return;
    }
    if (fetchedExplainIdRef.current === explainDecisionId) return;
    fetchedExplainIdRef.current = explainDecisionId;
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
  }, [expanded, activeTab, explainDecisionId]);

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
      if (stageFilter && !stageMatches(ev.stage, stageFilter)) return false;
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
    const cell = (v: unknown) => {
      const s = String(v ?? "");
      const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
      return quote + safe.split(quote).join(quote + quote) + quote;
    };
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
    const safeSym = (activeSym || "all").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32);
    a.download = "neural-audit-" + safeSym + "-" + Date.now() + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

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
        .filter((e) => stageMatches(e.stage, n.stage) && e.durationMs != null && Number.isFinite(e.durationMs) && (e.durationMs as number) >= 0)
        .map((e) => e.durationMs as number);
      const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : null;
      const max = samples.length ? Math.max(...samples) : null;
      return { stage: n.stage, label: n.label, count: samples.length, avg, max };
    });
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
      aria-label="Neural Core"
      data-testid="neural-core-panel"
    >
      {/* Clean 3-Zone Header */}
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
          </span>
          <span className="nc-divider-v" aria-hidden="true" />
          <span className="nc-sym mono">{activeSym ? short(activeSym) : "—"}</span>
          {livePrice != null && <span className="nc-price mono">{px(livePrice)}</span>}
          {pct24 != null && (
            <span className={"nc-pct mono " + (Number(pct24) >= 0 ? "up" : "dn")}>{sg(pct24, 2, "%")}</span>
          )}
        </div>

        <div className="nc-head-mid mono nc-hide-sm">
          {collapsed ? (
            anyProcessing ? (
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
                <span className="nc-sep nc-hide-md" aria-hidden="true">·</span>
                <span className={"nc-hide-md " + (engineStatusLabel === "Active" ? "nc-txt-teal" : "dn")}>{engineStatusLabel}</span>
              </>
            )
          ) : (
            <span className="nc-head-mid-armor nc-hide-md">
              <span className="nc-head-status">
                <span className={engineStatusLabel === "Active" ? "nc-txt-teal" : "dn"}>{engineStatusLabel}</span>
                {modeShort && (
                  <>
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className="muted">{modeShort}</span>
                  </>
                )}
                {selectedDecisionId && activeSummary && (
                  <>
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className="nc-txt-teal">Locked #{activeSummary.decisionId.slice(-6)}</span>
                  </>
                )}
              </span>
            </span>
          )}
        </div>

        <div className="nc-head-right">
          {!collapsed && (
            <div className="nc-ctl-group">
              <button
                type="button"
                className={"nc-btn" + (motionOn ? " is-on" : "")}
                onClick={toggleMotion}
                aria-pressed={motionOn}
                aria-label={motionOn ? "Pause pipeline motion" : "Resume pipeline motion"}
                data-tip={motionOn ? "Pause animations" : "Resume animations"}
              >
                <span className="nc-bars-ic" aria-hidden="true">
                  <i /><i /><i />
                </span>
                <span className="nc-hide-md">Motion</span>
              </button>
              <button
                type="button"
                className="nc-btn nc-btn-accent"
                disabled={!!asking || !activeSym}
                onClick={() => ask(false)}
                data-tip="Run forecast pipeline"
              >
                {askingThis ? <Loader2 size={11} className="spin" aria-hidden="true" /> : <Zap size={11} fill="currentColor" aria-hidden="true" />}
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
              >
                {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                <span className="nc-hide-sm">Details</span>
              </button>
            </div>
          )}
          <button
            type="button"
            className="nc-btn"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand Neural Core" : "Collapse Neural Core"}
          >
            {collapsed ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronUp size={12} aria-hidden="true" />}
            <span>{collapsed ? "Show" : "Hide"}</span>
          </button>
        </div>
      </div>

      {/* Main Command Body */}
      {!collapsed && (
        <>
          <div className="nc-body">
            {/* Left Bay: Grouped 11-Node Pipeline + Unified Telemetry Line */}
            <div className="nc-canvas-bay" role="region" aria-label="Signal processing pipeline">
              <div className="nc-canvas-inner">
                <div className="nc-stage-viewport">
                  <svg
                    className={"nc-svg" + (animEnabled ? " nc-anim" : "")}
                    viewBox={"0 0 " + SVG_W + " " + SVG_H}
                    preserveAspectRatio="xMidYMid meet"
                    role="img"
                    aria-label="Neural pipeline visualization"
                  >
                  <defs>
                    {/* Atmospheric node & neuron radial blooms */}
                    <radialGradient id="nc-core-halo" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor={isLight ? "#0284c7" : "#ecfeff"} stopOpacity={isLight ? "0.42" : "0.85"} />
                      <stop offset="32%" stopColor={isLight ? "#0ea5e9" : "#22d3ee"} stopOpacity={isLight ? "0.24" : "0.48"} />
                      <stop offset="68%" stopColor={isLight ? "#0d9488" : "#0284c7"} stopOpacity="0.14" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-core-flare" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#a5f3fc" stopOpacity="0.75" />
                      <stop offset="55%" stopColor="#22d3ee" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-core-orb" cx="38%" cy="34%" r="68%">
                      <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                      <stop offset="40%" stopColor={isCrimson ? "#67e8f9" : "#5eead4"} stopOpacity="0.78" />
                      <stop offset="100%" stopColor={coreColor} stopOpacity="0.2" />
                    </radialGradient>
                    <radialGradient id="nc-soma-cyan" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.52" />
                      <stop offset="45%" stopColor="#0ea5e9" stopOpacity="0.18" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-soma-amber" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.48" />
                      <stop offset="48%" stopColor="#ea580c" stopOpacity="0.18" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-cal-halo" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#fde68a" stopOpacity="0.5" />
                      <stop offset="48%" stopColor="#f59e0b" stopOpacity="0.18" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-risk-halo" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#fb7185" stopOpacity="0.54" />
                      <stop offset="50%" stopColor="#f43f5e" stopOpacity="0.18" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>

                    {/* 3D isometric machined metallic & holographic glass fills */}
                    <linearGradient id="nc-iso-top" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#2c5864" stopOpacity="0.98" />
                      <stop offset="48%" stopColor="#12313b" stopOpacity="0.97" />
                      <stop offset="100%" stopColor="#071920" stopOpacity="0.98" />
                    </linearGradient>
                    <linearGradient id="nc-iso-left" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#204a56" stopOpacity="0.98" />
                      <stop offset="100%" stopColor="#0b222a" stopOpacity="0.98" />
                    </linearGradient>
                    <linearGradient id="nc-iso-right" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#102b34" stopOpacity="0.98" />
                      <stop offset="100%" stopColor="#041217" stopOpacity="0.98" />
                    </linearGradient>
                    <linearGradient id="nc-glass-cyl" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.28" />
                      <stop offset="28%" stopColor="#0e7490" stopOpacity="0.06" />
                      <stop offset="66%" stopColor="#38bdf8" stopOpacity="0.14" />
                      <stop offset="100%" stopColor="#a5f3fc" stopOpacity="0.32" />
                    </linearGradient>
                    <linearGradient id="nc-art-spark-fill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={isLight ? "#0d9488" : "#2dd4bf"} stopOpacity="0.45" />
                      <stop offset="100%" stopColor={isLight ? "#0d9488" : "#2dd4bf"} stopOpacity="0.04" />
                    </linearGradient>

                    {/* Chromatic bio-neural axon transition gradients */}
                    <linearGradient id="nc-edge-teal-cyan" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                      <stop offset="100%" stopColor={isLight ? "#0284c7" : "#38bdf8"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-cyan-ice" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0284c7" : "#38bdf8"} />
                      <stop offset="100%" stopColor={isLight ? "#0ea5e9" : "#a5f3fc"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-ice-teal" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0ea5e9" : "#a5f3fc"} />
                      <stop offset="100%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-teal-amber" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                      <stop offset="100%" stopColor={isLight ? "#d97706" : "#fbbf24"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-amber-teal" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#d97706" : "#fbbf24"} />
                      <stop offset="100%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-cyan-teal" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0284c7" : "#38bdf8"} />
                      <stop offset="100%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-teal-coral" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#0d7a72" : "#2dd4bf"} />
                      <stop offset="100%" stopColor={isLight ? "#dc2626" : "#f97066"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-coral-amber" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#dc2626" : "#f97066"} />
                      <stop offset="100%" stopColor={isLight ? "#d97706" : "#fb923c"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-amber-slate" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#d97706" : "#fb923c"} />
                      <stop offset="100%" stopColor={isLight ? "#64748b" : "#94a3b8"} />
                    </linearGradient>
                    <linearGradient id="nc-edge-slate-amber" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor={isLight ? "#64748b" : "#94a3b8"} />
                      <stop offset="100%" stopColor={isLight ? "#d97706" : "#f59e0b"} />
                    </linearGradient>

                    {/* Crisp glow & atmospheric blur filters */}
                    <filter id="nc-glow-soft" x="-50%" y="-50%" width="200%" height="200%">
                      <feGaussianBlur stdDeviation="2.1" result="blur" />
                      <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                      </feMerge>
                    </filter>
                    <filter id="nc-blur-md" x="-60%" y="-60%" width="220%" height="220%">
                      <feGaussianBlur stdDeviation="4.2" />
                    </filter>
                    {/* New sculpted visor, crystal, pyramid, gear & gold orb gradients */}
                    <radialGradient id="nc-glow-cyan-soft" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#67e8f9" stopOpacity="0.42" />
                      <stop offset="55%" stopColor="#0891b2" stopOpacity="0.14" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="nc-glow-teal-soft" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.38" />
                      <stop offset="55%" stopColor="#0f766e" stopOpacity="0.12" />
                      <stop offset="100%" stopColor="transparent" stopOpacity="0" />
                    </radialGradient>
                    <linearGradient id="nc-visor-edge" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#9edbe3" stopOpacity="0.88" />
                      <stop offset="50%" stopColor="#4c8c96" stopOpacity="0.46" />
                      <stop offset="100%" stopColor="#9edbe3" stopOpacity="0.84" />
                    </linearGradient>
                    <linearGradient id="nc-crystal-fill" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#e0f7ff" stopOpacity="0.62" />
                      <stop offset="50%" stopColor="#38bdf8" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#0d9488" stopOpacity="0.34" />
                    </linearGradient>
                    <linearGradient id="nc-gear-steel" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#527e8a" stopOpacity="0.96" />
                      <stop offset="50%" stopColor="#254854" stopOpacity="0.96" />
                      <stop offset="100%" stopColor="#10252c" stopOpacity="0.98" />
                    </linearGradient>
                    <linearGradient id="nc-pyr-left" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#bff6ff" stopOpacity="0.56" />
                      <stop offset="100%" stopColor="#0e7490" stopOpacity="0.24" />
                    </linearGradient>
                    <linearGradient id="nc-pyr-right" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#063140" stopOpacity="0.46" />
                    </linearGradient>
                    <radialGradient id="nc-gold-orb" cx="35%" cy="32%" r="70%">
                      <stop offset="0%" stopColor="#fffdf2" />
                      <stop offset="48%" stopColor="#fbbf24" />
                      <stop offset="100%" stopColor="#92400e" />
                    </radialGradient>
                    <linearGradient id="nc-shield-steel" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#e0f2fe" stopOpacity="0.92" />
                      <stop offset="48%" stopColor="#38bdf8" stopOpacity="0.52" />
                      <stop offset="100%" stopColor="#0c4a6e" stopOpacity="0.82" />
                    </linearGradient>
                    <linearGradient id="nc-exec-trail" x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.1" />
                      <stop offset="45%" stopColor="#fde68a" stopOpacity="0.85" />
                      <stop offset="100%" stopColor="#a5f3fc" stopOpacity="0.98" />
                    </linearGradient>
                  </defs>

                  {/* Sweeping Curved Metallic Visor Viewport Bezel */}
                  <CurvedVisorFrame isLight={isLight} isCrimson={isCrimson} coreBlocked={coreBlocked} finalDir={finalDir} />

                  {/* 4 Crisp Phase Bracket Headers */}
                  {PHASE_GROUPS.map((g) => {
                    const labelPad = g.label.length * 3.8 + 11;
                    const leftEnd = Math.max(g.x1, g.cx - labelPad);
                    const rightStart = Math.min(g.x2, g.cx + labelPad);
                    const bracketStroke = isLight ? "rgba(13,84,88,0.28)" : "rgba(148,210,218,0.34)";
                    return (
                      <g key={g.label} aria-hidden="true">
                        {leftEnd > g.x1 + 4 && (
                          <path
                            d={`M ${g.x1} 23 V 16 H ${leftEnd}`}
                            fill="none"
                            stroke={bracketStroke}
                            strokeWidth="0.95"
                          />
                        )}
                        {g.x2 > rightStart + 4 && (
                          <path
                            d={`M ${rightStart} 16 H ${g.x2} V 23`}
                            fill="none"
                            stroke={bracketStroke}
                            strokeWidth="0.95"
                          />
                        )}
                        <text
                          x={g.cx}
                          y={19.5}
                          textAnchor="middle"
                          fill="var(--muted)"
                          opacity="0.92"
                          fontSize="8.8"
                          fontWeight="600"
                          letterSpacing="0.18em"
                          fontFamily="var(--sans)"
                        >
                          {g.label}
                        </text>
                      </g>
                    );
                  })}

                  {/* Multi-Strand Braided Chromatic Bio-Neural Axon Fibers */}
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
                    const gradStroke = blocked
                      ? (isLight ? "#dc2626" : "#fb7185")
                      : inactive
                        ? (isLight ? "rgba(100,116,139,0.4)" : "rgba(148,163,184,0.34)")
                        : edge.grad;
                    const beadColor = blocked
                      ? (isLight ? "#dc2626" : "#fca5a5")
                      : edge.id === "fv-cal" || edge.id === "cal-st"
                        ? (isLight ? "#d97706" : "#fde68a")
                        : edge.id === "int-r" || edge.id === "r-f"
                          ? (isLight ? "#ea580c" : "#fdba74")
                          : state === "pulse" || edge.id === "fe-gem" || edge.id === "gem-fv"
                            ? (isLight ? "#0284c7" : "#ecfeff")
                            : (isLight ? "#0d7a72" : "#99f6e4");
                    const animateFlow = animEnabled && !inactive && !blocked;
                    const showBead = animEnabled && !inactive && !blocked && (state === "pulse" || liveFeed || state === "active");
                    const beadDur = state === "pulse" ? "0.95s" : liveFeed ? "1.6s" : "2.1s";
                    const midX = (edge.x1 + edge.x2) / 2;

                    return (
                      <g key={edge.id}>
                        {/* Clean straight hairline energy conduit */}
                        <path
                          d={edge.d}
                          fill="none"
                          stroke={gradStroke}
                          strokeWidth={state === "pulse" ? 1.9 : state === "active" ? 1.5 : blocked ? 1.55 : 1.2}
                          strokeDasharray={inactive ? "2 3" : animateFlow ? "4 5" : undefined}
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

                        {/* Single centered luminous pinpoint dot */}
                        <circle
                          cx={midX}
                          cy={PIPE_Y}
                          r={blocked || state === "active" || state === "pulse" ? 2.2 : 1.65}
                          fill={beadColor}
                          fillOpacity={inactive ? 0.3 : 0.94}
                          filter={!isLight && !inactive ? "url(#nc-glow-soft)" : undefined}
                        />

                        {showBead && (
                          <circle
                            r={state === "pulse" ? 2.4 : 1.85}
                            fill={beadColor}
                            filter={isLight ? undefined : "url(#nc-glow-soft)"}
                          >
                            <animateMotion dur={beadDur} begin={(idx * 0.18).toFixed(2) + "s"} repeatCount="indefinite" path={edge.d} />
                          </circle>
                        )}
                        {animEnabled && isMarketFeed && tickPulseKey > 0 && (
                          <circle
                            key={"tk-" + tickPulseKey}
                            r="2.6"
                            fill={isLight ? "#0f766e" : "#99f6e4"}
                            filter={isLight ? undefined : "url(#nc-glow-soft)"}
                          >
                            <animateMotion dur="0.55s" fill="freeze" path={edge.d} />
                            <animate attributeName="opacity" from="1" to="0" dur="0.55s" fill="freeze" />
                          </circle>
                        )}
                      </g>
                    );
                  })}

                  {/* 11 Unboxed 3D Isometric Holographic Stage Sculptures */}
                  {NODES.map((n) => {
                    const st = nodeStatuses[n.stage];
                    const tone = statusTone(st);
                    const color = toneHex(tone);
                    const isSel = selectedStage === n.stage;
                    const isUnavailable = st === "unavailable" || st === "not_executed";
                    const isHero = Boolean(n.hero) && !isUnavailable;
                    const isBlocked = st === "blocked" || st === "failed" || st === "rejected";
                    const showPulseRing = animEnabled && st === "processing";
                    const ev = getStageEvent(activeSummary, n.stage);
                    const subTxt = nodeSub(n.stage).slice(0, 14);
                    const stratElig = ev?.metadata?.eligible_count != null ? Number(ev.metadata.eligible_count) : null;
                    const stratTotal = ev?.metadata?.registered_count != null ? Number(ev.metadata.registered_count) : null;

                    let primaryVal = subTxt;
                    if (n.stage === "MARKET_DATA" && livePrice != null) {
                      primaryVal = px(livePrice);
                    } else if (n.stage === "AI_GEMINI" && ev?.direction && ev?.confidence != null) {
                      primaryVal = `${ev.direction} ${Math.round(ev.confidence * 100)}%`;
                    } else if (n.stage === "QUANT_ANALYSIS" && ev?.expectedValue != null) {
                      primaryVal = `${ev.expectedValue >= 0 ? "+" : ""}${fx(ev.expectedValue, 2)}R`;
                    } else if (n.stage === "STRATEGY_SELECTION" && stratTotal != null && stratTotal > 0) {
                      primaryVal = `${stratElig ?? 0}/${stratTotal} elig.`;
                    }

                    const isRiskGate = n.stage === "RISK_AUTHORIZATION";
                    const isCalibration = n.stage === "CALIBRATION";

                    const titleFill = isUnavailable
                      ? "var(--muted)"
                      : isLight
                        ? "#0f2e34"
                        : "#edf8f9";

                    const valueFill = isUnavailable
                      ? "var(--muted)"
                      : isHero
                        ? (isLight ? "#0284c7" : "#67e8f9")
                        : isRiskGate
                          ? (isLight ? "#dc2626" : "#fb7185")
                          : isCalibration
                            ? (isLight ? "#b45309" : "#fbbf24")
                            : n.stage === "QUANT_ANALYSIS" && ev?.expectedValue != null && ev.expectedValue < 0
                              ? (isLight ? "#dc2626" : "#f97066")
                              : n.stage === "MARKET_DATA"
                                ? (isLight ? "#042f2e" : "#cfe9eb")
                                : n.stage === "FEATURE_ENGINE" || n.stage === "EXECUTION"
                                  ? (isLight ? "#475569" : "#9db8bc")
                                  : n.stage === "FINAL_DECISION"
                                    ? (isLight ? "#0f172a" : "#e2f1f2")
                                    : isBlocked
                                      ? "var(--down)"
                                      : tone === "muted"
                                        ? "var(--muted)"
                                        : color;

                    const valFontSize = primaryVal.length > 12 ? "9.2" : primaryVal.length > 9 ? "9.9" : "10.6";

                    return (
                      <g
                        key={n.stage}
                        className="nc-node nc-stage-card"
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
                        {/* Invisible hit target for clean unboxed interaction */}
                        <rect
                          className="nc-node-card-frame"
                          x={n.x}
                          y={n.y}
                          width={n.w}
                          height={n.h}
                          rx={12}
                          fill="transparent"
                          stroke="transparent"
                        />

                        {/* Luminous Selection / Processing Ring */}
                        {(isSel || showPulseRing) && (
                          <ellipse
                            cx={n.cx}
                            cy={PIPE_Y + 2}
                            rx={isHero ? 38 : 32}
                            ry={isHero ? 30 : 24}
                            fill="none"
                            stroke={isSel ? "var(--accent-hi)" : color}
                            strokeWidth="1.5"
                            strokeDasharray={isSel ? "3 3" : undefined}
                            className={showPulseRing ? "nc-node-pulse" : "nc-node-ring-sel"}
                            pointerEvents="none"
                          />
                        )}
                        <ellipse
                          cx={n.cx}
                          cy={PIPE_Y + 2}
                          rx={isHero ? 36 : 31}
                          ry={isHero ? 28 : 23}
                          fill="none"
                          stroke="var(--accent-hi)"
                          strokeWidth="1.05"
                          strokeDasharray="3 3"
                          className="nc-node-hover-ring"
                        />

                        {/* 3D Isometric / Holographic Stage Sculpture */}
                        <g transform={`translate(${n.cx}, ${PIPE_Y})`}>
                          <StageArtwork
                            stage={n.stage}
                            color={color}
                            status={st}
                            coreColor={coreColor}
                            animEnabled={animEnabled}
                            anyProcessing={anyProcessing}
                            isLight={isLight}
                            evVal={ev?.expectedValue}
                            finalDir={finalDir}
                          />
                        </g>

                        {/* Clean Floating Title */}
                        <text
                          x={n.cx}
                          y={128}
                          textAnchor="middle"
                          fill={titleFill}
                          fontSize="10.8"
                          fontWeight="600"
                          letterSpacing="0.01em"
                          fontFamily="var(--sans)"
                        >
                          {getDynamicNodeLabel(n, providers)}
                        </text>

                        {/* Live Value / Status Line */}
                        <text
                          x={n.cx}
                          y={144}
                          textAnchor="middle"
                          fill={valueFill}
                          fontSize={valFontSize}
                          fontWeight="600"
                          fontFamily="var(--mono)"
                        >
                          {primaryVal}
                        </text>
                      </g>
                    );
                  })}
                  </svg>
                </div>

                {/* Mobile Compact Stage Grid */}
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

                {/* Single Unified Telemetry Bar (replaces stacked provider + live strips) */}
                <div className={"nc-status-strip" + (anyProcessing ? " is-active" : "")} aria-live="polite">
                  <div className="nc-status-left">
                    <span className={"nc-live-dot" + (anyProcessing ? " is-hot" : activeSym ? " is-on" : "")} aria-hidden="true" />
                    {activeStageInfo ? (
                      <>
                        <span className="nc-live-stage mono">{formatStageShortLabel(activeStageInfo.stage, providers)}</span>
                        <span className="nc-live-elapsed mono">
                          {activeStageInfo.event ? fmtDurMs(Math.max(0, now - activeStageInfo.event.timestamp)) : "live"}
                        </span>
                        <span className="nc-live-bar" aria-hidden="true">
                          <i style={{ width: liveProgressPct + "%" }} />
                        </span>
                        {liveLatestEvent?.message && (
                          <span className="nc-live-msg" title={liveLatestEvent.message}>
                            {liveLatestEvent.message}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="nc-live-stage mono">
                          {liveLatestEvent
                            ? liveLatestEvent.stage === "FINAL_DECISION"
                              ? "Signal"
                              : formatStageShortLabel(liveLatestEvent.stage, providers)
                            : "Idle"}
                        </span>
                        <span className={"nc-live-msg" + (liveLatestEvent ? "" : " is-empty")} title={liveLatestEvent?.message || ""}>
                          {liveLatestEvent ? liveLatestEvent.message : "Awaiting cycle"}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="nc-status-right mono">
                    {visibleProviders.map((p, idx) => (
                      <span
                        key={p.providerId}
                        className="nc-prov-inline"
                        title={[
                          `${p.providerName} (${p.providerId})`,
                          p.modelId ? `Model: ${p.modelId}` : "",
                          `Health: ${p.runtimeHealth}`,
                          p.latencyMs != null ? `Latency: ${Math.round(p.latencyMs)}ms` : "",
                          p.lastSuccessfulInferenceAt
                            ? `Verified: ${age(Math.max(0, (now - p.lastSuccessfulInferenceAt) / 1000))} ago`
                            : "Unverified",
                          p.lastError ? `Error: ${p.lastError}` : "",
                        ].filter(Boolean).join(" · ")}
                      >
                        {idx > 0 && <span className="nc-sep" aria-hidden="true">·</span>}
                        <span className="nc-prov-name">{compactProviderLabel(p.providerName, p.providerId)}</span>
                        {p.modelId && <span className="muted">{p.modelId}</span>}
                        <span className={healthToneClass(p.runtimeHealth)}>{compactHealthLabel(p.runtimeHealth)}</span>
                        {p.latencyMs != null && <span className="muted">{Math.round(p.latencyMs)}ms</span>}
                        {p.lastError && <span className="dn nc-prov-err">{p.lastError}</span>}
                      </span>
                    ))}
                    <span className="nc-sep" aria-hidden="true">·</span>
                    <span className="muted">{eventsPerMin}/m</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Rail: Structured Signal Verdict */}
            <aside
              className={"nc-verdict-bay " + verdictTone + (isSignalStale ? " nc-stale" : "")}
              data-decision={finalDir}
              data-stale={isSignalStale ? "1" : "0"}
              aria-label="Signal verdict"
            >
              <div className="nc-verdict-hero">
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Action</span>
                  <b className={"nc-verdict-dir mono " + dirClass}>{finalDir}</b>
                </div>
                <div className="nc-kpi nc-kpi-right">
                  <span className="nc-kpi-l">Net EV</span>
                  <b className={"nc-verdict-ev mono " + evClass}>
                    {finalNetEv != null ? (finalNetEv >= 0 ? "+" : "") + fx(finalNetEv, 2) + "R" : "—"}
                  </b>
                </div>
              </div>

              <div className="nc-verdict-metrics">
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Conf</span>
                  <b className="nc-kpi-v mono">{finalConf != null ? Math.round(finalConf * 100) + "%" : "—"}</b>
                </div>
                <div className="nc-kpi">
                  <span className="nc-kpi-l">Integrity</span>
                  <b className={"nc-kpi-v mono " + intClass}>{finalIntegrity || "—"}</b>
                </div>
                <div className="nc-kpi nc-kpi-right">
                  <span className="nc-kpi-l">Cycle</span>
                  <b className="nc-kpi-v mono">{cycleMs != null ? fmtDurMs(cycleMs) : "—"}</b>
                </div>
              </div>

              <div className="nc-verdict-foot">
                <span className="nc-foot-meta mono muted" title={isSignalStale ? "Older than 15m" : undefined}>
                  <span className={engineStatusLabel === "Active" ? "nc-txt-teal" : "dn"}>{engineStatusLabel}</span>
                  {" · "}
                  {signalAgeSec != null
                    ? age(signalAgeSec) + (isSignalStale ? " stale" : " ago")
                    : tickerAge != null
                      ? "feed " + Math.round(tickerAge) + "s"
                      : socketConnected
                        ? "Ready"
                        : "Offline"}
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

          {/* Contextual Stage Inspector (appears on node click) */}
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
                    <span className="mono muted">{fmtDurMs(inspectedEvent.durationMs)}</span>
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
                <button type="button" className="nc-btn nc-sm nc-detail-close" onClick={() => setSelectedStage(null)} aria-label="Close stage details">
                  <X size={11} aria-hidden="true" />
                </button>
              </div>
              {inspectedEvent?.metadata && Object.keys(inspectedEvent.metadata).length > 0 && (
                <div className="nc-detail-meta mono">
                  {Object.entries(inspectedEvent.metadata).slice(0, 10).map(([k, v]) => (
                    <span key={k}>
                      <span className="muted">{k.replace(/_/g, " ")}:</span>{" "}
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

          {/* Expanded Details Drawer */}
          {expanded && (
            <div className="nc-expanded-wrap">
              <div className="nc-tabs-bar" role="tablist" aria-label="Neural Core details">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "live"}
                  className={`nc-tab-btn${activeTab === "live" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("live")}
                >
                  <Activity size={13} aria-hidden="true" />
                  <span>Trace</span>
                  {symbolEvents.length > 0 && <span className="nc-tab-cnt mono">{symbolEvents.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "explain"}
                  className={`nc-tab-btn${activeTab === "explain" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("explain")}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>X-Ray</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "cycles"}
                  className={`nc-tab-btn${activeTab === "cycles" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("cycles")}
                >
                  <Layers size={13} aria-hidden="true" />
                  <span>Cycles</span>
                  {cycles.length > 0 && <span className="nc-tab-cnt mono">{cycles.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "history"}
                  className={`nc-tab-btn${activeTab === "history" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("history")}
                >
                  <History size={13} aria-hidden="true" />
                  <span>History</span>
                  {mergedSymbolEvents.length > 0 && <span className="nc-tab-cnt mono">{mergedSymbolEvents.length}</span>}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "telemetry"}
                  className={`nc-tab-btn${activeTab === "telemetry" ? " is-on" : ""}`}
                  onClick={() => setActiveTab("telemetry")}
                >
                  <Cpu size={13} aria-hidden="true" />
                  <span>Latency</span>
                </button>
                <span className="grow" />
                {selectedDecisionId && (
                  <button type="button" className="nc-btn nc-sm" onClick={() => setSelectedDecisionId(null)}>
                    Clear Lock
                  </button>
                )}
              </div>

              {activeTab === "live" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-pane-h">
                    <b>Stage Breakdown</b>
                    <span className="muted mono">
                      {activeStageInfo
                        ? formatStageShortLabel(activeStageInfo.stage, providers)
                        : activeSummary
                          ? activeSummary.decisionId.slice(-12)
                          : "No active cycle"}
                    </span>
                  </div>
                  <div className="nc-trace-grid">
                    {NODES.map((n, idx) => {
                      const st = nodeStatuses[n.stage];
                      const ev = getStageEvent(activeSummary, n.stage) || null;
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
                            {ev?.provider || ""}
                            {ev?.confidence != null ? ` ${Math.round(ev.confidence * 100)}%` : ""}
                            {ev?.expectedValue != null ? ` ${ev.expectedValue >= 0 ? "+" : ""}${ev.expectedValue.toFixed(2)}R` : ""}
                            {ev?.timestamp ? ` ${hhmmss(ev.timestamp / 1000)}` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="nc-pane-h nc-pane-subhead">
                    <b>Event Log</b>
                    <span className="muted mono">
                      {symbolEvents.length} · {eventsPerMin}/min
                    </span>
                  </div>
                  <div className="nc-timeline scroll">
                    {symbolEvents.length === 0 ? (
                      <div className="nc-empty">No live events yet</div>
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
                        placeholder="Filter events…"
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
                      <button type="button" className="nc-btn nc-btn-accent" onClick={exportEventsCsv}>
                        <Download size={12} aria-hidden="true" />
                        <span>CSV</span>
                      </button>
                    )}
                  </div>
                  <div className="nc-history-meta mono muted">
                    {selectedDecisionId && activeSummary ? `Cycle #${activeSummary.decisionId.slice(-6)} · ` : ""}
                    {filteredHistoryEvents.length} / {historySourceEvents.length} loaded
                    {historyTotal > 0 ? ` · ${historyTotal} stored` : ""}
                    {historyCursor === undefined ? " · syncing…" : ""}
                  </div>
                  <div className="nc-timeline scroll">
                    {historyLoading && mergedSymbolEvents.length === 0 ? (
                      <div className="nc-empty">
                        <Loader2 size={13} className="spin" aria-hidden="true" /> Loading…
                      </div>
                    ) : filteredHistoryEvents.length === 0 ? (
                      <div className="nc-empty">
                        {mergedSymbolEvents.length === 0 ? "No recorded events" : "No matching events"}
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
                            {ev.decisionId.length > 16 ? ev.decisionId.slice(-14) : ev.decisionId}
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
                      {historyHasMore ? "More available" : historyCursor === undefined ? "" : "End of history"}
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
                    <div className="nc-empty">No persisted decision for current cycle</div>
                  ) : rawDecisionLoading && !explanation ? (
                    <div className="nc-empty">
                      <Loader2 size={13} className="spin" aria-hidden="true" /> Loading #{explainDecisionId}…
                    </div>
                  ) : rawDecisionErr ? (
                    <div className="nc-empty">Failed to load #{explainDecisionId}: {rawDecisionErr}</div>
                  ) : !explanation ? (
                    <div className="nc-empty">No explanation stored for #{explainDecisionId}</div>
                  ) : (
                    <>
                      <div className="nc-xray-head">
                        <div className="nc-xray-title">
                          <span className="nc-pane-k mono">#{explanation.decisionId}</span>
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
                            <span>Open Modal</span>
                          </button>
                        </div>
                      </div>

                      {(explanation.signalId ||
                        explanation.probabilityUp != null ||
                        explanation.supportingFeatures.length > 0 ||
                        explanation.opposingFeatures.length > 0 ||
                        explanation.invalidationConditions.length > 0 ||
                        explanation.rejectionReasons.length > 0) && (
                        <div className="nc-exp-card nc-exp-notes">
                          <h4>Signal Contract</h4>
                          <dl className="nc-exp-dl mono">
                            {explanation.signalId && (
                              <div>
                                <dt>Signal ID</dt>
                                <dd>{explanation.signalId}</dd>
                              </div>
                            )}
                            {explanation.signalLifecycle && (
                              <div>
                                <dt>Lifecycle</dt>
                                <dd>{explanation.signalLifecycle}</dd>
                              </div>
                            )}
                            {(explanation.probabilityUp != null ||
                              explanation.probabilityDown != null ||
                              explanation.probabilityNeutral != null) && (
                              <div>
                                <dt>P(UP / DN / NEUT)</dt>
                                <dd>
                                  {explanation.probabilityUp != null ? (explanation.probabilityUp * 100).toFixed(1) + "%" : "—"} /{" "}
                                  {explanation.probabilityDown != null ? (explanation.probabilityDown * 100).toFixed(1) + "%" : "—"} /{" "}
                                  {explanation.probabilityNeutral != null ? (explanation.probabilityNeutral * 100).toFixed(1) + "%" : "—"}
                                </dd>
                              </div>
                            )}
                            {explanation.uncertainty != null && (
                              <div>
                                <dt>Uncertainty</dt>
                                <dd>{(explanation.uncertainty * 100).toFixed(1)}%</dd>
                              </div>
                            )}
                          </dl>
                          {(explanation.supportingFeatures.length > 0 ||
                            explanation.opposingFeatures.length > 0 ||
                            explanation.invalidationConditions.length > 0 ||
                            explanation.rejectionReasons.length > 0) && (
                            <div className="nc-note-list mono">
                              {explanation.supportingFeatures.map((m, i) => (
                                <span key={"sf" + i} className="nc-note nc-txt-teal">+ {m}</span>
                              ))}
                              {explanation.opposingFeatures.map((m, i) => (
                                <span key={"of" + i} className="nc-note nc-txt-warn">- {m}</span>
                              ))}
                              {explanation.invalidationConditions.map((m, i) => (
                                <span key={"ic" + i} className="nc-note muted">inv: {m}</span>
                              ))}
                              {explanation.rejectionReasons.map((m, i) => (
                                <span key={"rr" + i} className="nc-note dn">rej: {m}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="nc-explain-grid">
                        <div className="nc-exp-card">
                          <h4>Decision Gates &amp; Reasoning</h4>
                          {(explanation.reason || liveReason) && (
                            <div className="nc-reason-box mono">
                              {explanation.reason || liveReason}
                            </div>
                          )}
                          {explanation.gateItems.length > 0 && (
                            <div className="nc-gate-list">
                              {explanation.gateItems.map((g, i) => (
                                <div key={i} className={"nc-gate-row " + (g.passed ? "is-pass" : "is-block")}>
                                  {g.passed ? (
                                    <CircleCheck size={13} aria-hidden="true" />
                                  ) : (
                                    <CircleSlash size={13} aria-hidden="true" />
                                  )}
                                  <span className="nc-gate-kind mono">{g.kind}</span>
                                  <span>{g.text}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <dl className="nc-exp-dl mono">
                            <div>
                              <dt>Strategy</dt>
                              <dd>
                                {explanation.strategyName || explanation.strategyId || "—"}
                                {explanation.strategySelectionReason ? " · " + explanation.strategySelectionReason : ""}
                              </dd>
                            </div>
                            <div>
                              <dt>Side / Model</dt>
                              <dd>{explanation.sideSource || "—"} / {explanation.modelSide || "—"}</dd>
                            </div>
                            <div>
                              <dt>Strict action</dt>
                              <dd>{explanation.strictAction || "—"}</dd>
                            </div>
                            {explanation.exploration && (
                              <div>
                                <dt>Exploration</dt>
                                <dd>{explanation.explorationModeClass || "active"}</dd>
                              </div>
                            )}
                            <div>
                              <dt>Provider</dt>
                              <dd>
                                {explanation.provider}
                                {explanation.model ? " / " + explanation.model : ""}
                                {explanation.fallbackOccurred ? " (fallback)" : ""}
                              </dd>
                            </div>
                            {explanation.fallbackReason && (
                              <div>
                                <dt>Fallback</dt>
                                <dd>{explanation.fallbackReason}</dd>
                              </div>
                            )}
                            <div>
                              <dt>Attempts / Latency</dt>
                              <dd>
                                {explanation.attempts ?? "—"} /{" "}
                                {explanation.providerLatencyMs != null ? fmtDurMs(explanation.providerLatencyMs) : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Mode / Mirror</dt>
                              <dd>
                                {explanation.consensusPerformed ? "consensus" : "single"} ·{" "}
                                {explanation.mirrorAgree == null ? "—" : explanation.mirrorAgree ? "mirror agree" : "mirror diverge"}
                              </dd>
                            </div>
                          </dl>
                        </div>

                        <div className="nc-exp-card">
                          <h4>Quant EV &amp; Calibration</h4>
                          <dl className="nc-exp-dl mono">
                            <div>
                              <dt>Calibrated / Raw P(up)</dt>
                              <dd className={explanation.pUp != null && explanation.pUp >= 0.5 ? "up" : ""}>
                                {explanation.pUp != null ? (explanation.pUp * 100).toFixed(1) + "%" : "—"} /{" "}
                                {explanation.pUpRaw != null ? (explanation.pUpRaw * 100).toFixed(1) + "%" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>P(big move) / Base</dt>
                              <dd>
                                {explanation.pBigMove != null ? (explanation.pBigMove * 100).toFixed(1) + "%" : "—"} /{" "}
                                {explanation.pBigMoveBase != null ? (explanation.pBigMoveBase * 100).toFixed(1) + "%" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Expected move</dt>
                              <dd>{explanation.expectedMoveInD != null ? explanation.expectedMoveInD.toFixed(2) + "D" : "—"}</dd>
                            </div>
                            <div>
                              <dt>EV long (net / raw)</dt>
                              <dd className={explanation.evLongR != null ? (explanation.evLongR >= 0 ? "up" : "dn") : ""}>
                                {explanation.evLongR != null ? (explanation.evLongR >= 0 ? "+" : "") + explanation.evLongR.toFixed(2) + "R" : "—"} /{" "}
                                {explanation.evLongRawR != null ? explanation.evLongRawR.toFixed(2) + "R" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>EV short (net / raw)</dt>
                              <dd className={explanation.evShortR != null ? (explanation.evShortR >= 0 ? "up" : "dn") : ""}>
                                {explanation.evShortR != null ? (explanation.evShortR >= 0 ? "+" : "") + explanation.evShortR.toFixed(2) + "R" : "—"} /{" "}
                                {explanation.evShortRawR != null ? explanation.evShortRawR.toFixed(2) + "R" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Best EV / Req edge</dt>
                              <dd>
                                {explanation.bestEvR != null ? (explanation.bestEvR >= 0 ? "+" : "") + explanation.bestEvR.toFixed(2) + "R" : "—"} /{" "}
                                {explanation.requiredEdgeR != null ? explanation.requiredEdgeR.toFixed(2) + "R" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Costs (tgt / stp / tm / spr)</dt>
                              <dd>
                                {explanation.targetCostBp != null ? explanation.targetCostBp.toFixed(1) : "—"} /{" "}
                                {explanation.stopCostBp != null ? explanation.stopCostBp.toFixed(1) : "—"} /{" "}
                                {explanation.timeCostBp != null ? explanation.timeCostBp.toFixed(1) : "—"} /{" "}
                                {explanation.spreadBp != null ? explanation.spreadBp.toFixed(1) : "—"} bp
                              </dd>
                            </div>
                            <div>
                              <dt>SL / TP / Horizon</dt>
                              <dd>
                                {explanation.slBp != null ? explanation.slBp.toFixed(1) + " bp" : "—"} /{" "}
                                {explanation.tpBp != null ? explanation.tpBp.toFixed(1) + " bp" : "—"} /{" "}
                                {explanation.horizonMin != null ? explanation.horizonMin + "m" : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Regime / Flow</dt>
                              <dd>
                                {explanation.regime || "—"}
                                {explanation.regimeDetail ? " · " + explanation.regimeDetail : ""} /{" "}
                                {explanation.flowScore != null ? explanation.flowScore.toFixed(2) : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Setup quality / Coherence</dt>
                              <dd>
                                {explanation.setupQuality != null ? explanation.setupQuality.toFixed(2) : "—"} /{" "}
                                {explanation.coherence != null ? explanation.coherence.toFixed(2) : "—"}
                              </dd>
                            </div>
                            <div>
                              <dt>Price</dt>
                              <dd>{explanation.price != null ? px(explanation.price) : "—"}</dd>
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
                        <div className="nc-exp-card nc-exp-notes">
                          <h4>Data Integrity Notes</h4>
                          <div className="nc-note-list mono">
                            {explanation.missingDimensions.map((m, i) => (
                              <span key={"m" + i} className="nc-note muted">missing: {m}</span>
                            ))}
                            {explanation.integrityReasons.map((m, i) => (
                              <span key={"r" + i} className="nc-note dn">{m}</span>
                            ))}
                            {explanation.integrityWarnings.map((m, i) => (
                              <span key={"w" + i} className="nc-note nc-txt-warn">{m}</span>
                            ))}
                          </div>
                        </div>
                      )}

                      {explanation.weights && Object.keys(explanation.weights).length > 0 && (
                        <>
                          <div className="nc-pane-h nc-pane-subhead">
                            <b>Feature Weights</b>
                            <span className="muted mono">{Object.keys(explanation.weights).length}</span>
                          </div>
                          <div className="nc-feat-list">
                            {(() => {
                              const entries = Object.entries(explanation.weights);
                              const maxAbs = Math.max(
                                0.0001,
                                ...entries.map(([, v]) => Math.abs(Number(v) || 0))
                              );
                              return entries
                                .sort((a, b) => Math.abs(Number(b[1]) || 0) - Math.abs(Number(a[1]) || 0))
                                .slice(0, 14)
                                .map(([k, v]) => {
                                  const n = Number(v);
                                  const ok = Number.isFinite(n);
                                  const pct = ok ? Math.min(100, Math.round((Math.abs(n) / maxAbs) * 100)) : 0;
                                  return (
                                    <div key={k} className="nc-feat-row">
                                      <span>{k.replace(/_/g, " ")}</span>
                                      <div className="nc-feat-bar">
                                        <div
                                          style={{
                                            width: pct + "%",
                                            background: ok && n >= 0 ? "var(--up)" : "var(--down)",
                                          }}
                                        />
                                      </div>
                                      <span className="mono">
                                        {ok ? (n >= 0 ? "+" : "") + (Math.abs(n) < 1 ? n.toFixed(3) : n.toFixed(2)) : String(v ?? "—")}
                                      </span>
                                    </div>
                                  );
                                });
                            })()}
                          </div>
                        </>
                      )}

                      {explanation.events.length > 0 && (
                        <>
                          <div className="nc-pane-h nc-pane-subhead">
                            <b>Reasoning Trace</b>
                            <span className="muted mono">{explanation.events.length}</span>
                          </div>
                          <div className="nc-reason-trace mono">
                            {explanation.events.map((line, i) => (
                              <div key={i} className="nc-trace-line">
                                <span className="muted">{String(i + 1).padStart(2, "0")}</span>
                                <span>{line}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              {activeTab === "telemetry" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-telemetry-grid">
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Events</span>
                      <b className="nc-tel-v mono">{telemetry.totalEvents.toLocaleString()}</b>
                      <span className="nc-tel-sub">
                        {historyTotal > 0 ? `${historyTotal} stored` : "Live buffer"}
                      </span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Rate</span>
                      <b className="nc-tel-v mono">
                        {telemetry.avgRate > 0 ? telemetry.avgRate.toFixed(1) + "/m" : "—"}
                      </b>
                      <span className="nc-tel-sub">{telemetry.lastMinute} in 60s</span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">Avg Cycle</span>
                      <b className="nc-tel-v mono">
                        {telemetry.avgLatency != null ? fmtDurMs(telemetry.avgLatency) : "—"}
                      </b>
                      <span className="nc-tel-sub">{telemetry.latencySamples} cycles</span>
                    </div>
                    <div className="nc-tel-card">
                      <span className="nc-tel-l">P95 Cycle</span>
                      <b className="nc-tel-v mono">
                        {telemetry.p95Latency != null ? fmtDurMs(telemetry.p95Latency) : "—"}
                      </b>
                      <span className="nc-tel-sub">
                        {telemetry.slowest
                          ? `Slowest: ${telemetry.slowest.label} (${fmtDurMs(telemetry.slowest.avg)})`
                          : "No timings"}
                      </span>
                    </div>
                  </div>

                  <div className="nc-pane-h nc-pane-subhead">
                    <b>Stage Latency</b>
                    {Object.keys(telemetry.providerCounts).length > 0 && (
                      <span className="muted mono">
                        {Object.entries(telemetry.providerCounts)
                          .map(([p, c]) => `${p} ${c}`)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                  <div className="nc-waterfall">
                    {(() => {
                      const activeMaxDur = Math.max(
                        1,
                        ...NODES.map((n) => getStageEvent(activeSummary, n.stage)?.durationMs ?? 0)
                      );
                      const statByStage = new Map(telemetry.stageStats.map((s) => [s.stage, s]));
                      return NODES.map((n) => {
                        const ev = getStageEvent(activeSummary, n.stage);
                        const dur = ev?.durationMs ?? null;
                        const stat = statByStage.get(n.stage);
                        const pct = dur != null ? Math.min(100, Math.max(4, (dur / activeMaxDur) * 100)) : 0;
                        const tone = statusTone(nodeStatuses[n.stage]);
                        return (
                          <div key={n.stage} className="nc-wf-row">
                            <span className="nc-wf-label mono">{getDynamicNodeLabel(n, providers)}</span>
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
                            <span className="nc-wf-dur mono">{dur != null ? fmtDurMs(dur) : "—"}</span>
                            <span className="nc-wf-stat mono muted">
                              {stat && stat.count > 0
                                ? `avg ${fmtDurMs(stat.avg)} · max ${fmtDurMs(stat.max)} · n=${stat.count}`
                                : "—"}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              )}

              {activeTab === "cycles" && (
                <div className="nc-pane nc-pane-full">
                  <div className="nc-pane-h">
                    <b>Recent Cycles</b>
                    <span className="muted mono">
                      {cycles.length} total · {recentDecisions.length} live · {historyCycles.length} stored
                    </span>
                  </div>
                  <div className="nc-recent scroll">
                    {cycles.length === 0 ? (
                      <div className="nc-empty">No cycles recorded yet</div>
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
                          <span className="mono muted nc-rec-ts">{hhmmss(d.startedAt / 1000)}</span>
                          <span className={`mono nc-rec-act ${actionToneClass(d.finalAction)}`}>
                            {d.finalAction || "RUN"}
                          </span>
                          <span className={`mono nc-rec-st nc-tone-${statusTone(d.finalStatus)}`}>
                            {stageStatusDisplay(d.finalStatus)}
                          </span>
                          <span className="mono muted nc-rec-ev">
                            {d.netEvR != null ? `${d.netEvR >= 0 ? "+" : ""}${d.netEvR.toFixed(2)}R` : "—"}
                          </span>
                          <span className="mono muted nc-rec-dur">{fmtDurMs(d.durationMs)}</span>
                          {d.persistedDecisionId != null && (
                            <button
                              type="button"
                              className="nc-btn nc-sm nc-ml"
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