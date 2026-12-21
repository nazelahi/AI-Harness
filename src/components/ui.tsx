"use client";
// Shared building blocks for the redesigned terminal: slim icons, coin and venue logos, switches,
// segmented controls and panel headers. Everything else styles through globals.css.
import { useState } from "react";
import { COIN_LOGOS } from "@/lib/coins";
import {
  Activity, Apple, ArrowLeftRight, BarChart3, Bell, Bolt, BookOpen, Brain, CandlestickChart, ChartNoAxesCombined, CircleGauge, Clock,
  Cpu, FileJson, Flame, Gauge, Globe, Grid3x3, Hash, Layers, LayoutGrid, LineChart, ListTree, Lock, Newspaper, Radar, ScrollText,
  Maximize2, Minimize2, ShieldAlert, ShieldCheck, Sigma, SlidersHorizontal, Sparkles, Target, Timer, TrendingUp, Wallet, Waves, Workflow, type LucideIcon,
} from "lucide-react";

const PH_ICONS: Record<string, LucideIcon> = {
  MON: LayoutGrid, WEI: Globe, GP: CandlestickChart, KRS: Brain, COMP: LineChart, IMAP: Grid3x3, TOP: Newspaper, BLTR: ScrollText,
  PRTU: Wallet, PST: Layers, DOM: BookOpen, ALRT: Flame, DES: Waves, EVAL: ChartNoAxesCombined, FIND: Sparkles, CAL: Target,
  EDGE: TrendingUp, PIT: BarChart3, SCOR: Sigma, BASE: CircleGauge, PRB: Radar, OPS: Cpu, PNL: Wallet, EXEC: Timer,
  RAW: FileJson, RUNS: ListTree, TRD: ArrowLeftRight, NRET: Newspaper, LOG: ScrollText, VALID: ShieldCheck, SYM: Hash,
  HOUR: Clock, DEC: Brain, STATE: FileJson, HELP: BookOpen, TF: Timer, KEYS: Bolt, UNIV: LayoutGrid, STRAT: Workflow,
  CONFIG: SlidersHorizontal, ALERT: Bell, GAUGE: Gauge, ACT: Activity, DIAG: ShieldAlert, AUTH: Lock,
};

/** The icon that stands for a panel (replaces the old three-letter terminal codes). */
export function PhIcon({ code, size = 15 }: { code: string; size?: number }) {
  const I = PH_ICONS[code] || Activity;
  return <I className="ph-icon" size={size} strokeWidth={1.6} aria-hidden="true" />;
}

let expandResizeRaf = 0;

/** Open one panel in a large view over the page (Esc, the button again, or a click outside closes it). */
export function setExpanded(el: Element | null) {
  const open = !!el && el.isConnected && !el.classList.contains("expanded");
  document.querySelectorAll(".pnl.expanded").forEach((x) => x.classList.remove("expanded"));
  if (open) el!.classList.add("expanded");
  document.body.classList.toggle("has-expanded", open);
  document.querySelectorAll(".pnl .expand-btn").forEach((btn) => {
    const isExp = !!btn.closest(".pnl.expanded");
    btn.setAttribute("aria-expanded", String(isExp));
    btn.setAttribute("data-tip", isExp ? "Restore panel (Esc)" : "Larger view (Esc closes)");
  });
  window.dispatchEvent(new CustomEvent("calibrain:close-popovers"));
  window.dispatchEvent(new Event("resize"));
  if (expandResizeRaf) cancelAnimationFrame(expandResizeRaf);
  expandResizeRaf = requestAnimationFrame(() => {
    expandResizeRaf = 0;
    window.dispatchEvent(new Event("resize"));
  });
}

export function ExpandBtn() {
  return (
    <button type="button" className="expand-btn" aria-expanded={false} aria-label="Expand or collapse this panel" data-tip="Larger view (Esc closes)"
      onClick={(e) => setExpanded(e.currentTarget.closest(".pnl"))}>
      <Maximize2 className="i-max" size={14} strokeWidth={1.7} aria-hidden="true" />
      <Minimize2 className="i-min" size={14} strokeWidth={1.7} aria-hidden="true" />
    </button>
  );
}

/** Panel header: icon, title, an optional right-hand slot, and the expand button (not on sub-headers). */
export function Ph({ code, children, right, sub }: { code: string; children?: React.ReactNode; right?: React.ReactNode; sub?: boolean }) {
  return (
    <div className={`ph${sub ? " sub" : ""}`}>
      <PhIcon code={code} />
      <span className="ph-title">{children}</span>
      {(right !== undefined || !sub) && <span className="ph-r">{right}{!sub && <ExpandBtn />}</span>}
    </div>
  );
}

const MISSING = new Set<string>(); // coins with no logo file: remembered so they never refetch

/** Base coin of a perp symbol: BTCUSDT -> BTC, 1000PEPEUSDT -> PEPE. */
export const baseOf = (sym: string) => sym.replace(/USDT$|USDC$|PERP$/, "").replace(/^1[0]{3,}/, "");

/** Market logo from public/ (scripts/coin-icons.mjs: coins, company logos, metal / ETF / forex badges); a monogram when there is none. */
export function CoinLogo({ symbol, size = 18 }: { symbol: string; size?: number }) {
  const base = baseOf(symbol);
  const file = COIN_LOGOS[base];
  const [failedBase, setFailedBase] = useState<string | null>(null);
  const failed = !file || MISSING.has(base) || failedBase === base;
  if (failed || !base)
    return <span className="coin coin-mono" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">{base.slice(0, 2) || "?"}</span>;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="coin" src={`/${file}`} width={size} height={size} alt="" aria-hidden="true" loading="lazy"
      onError={() => { MISSING.add(base); setFailedBase(base); }} />
  );
}

/** Symbol with its logo, e.g. in tables and headers. */
export function Sym({ symbol, size = 16, full = false }: { symbol: string; size?: number; full?: boolean }) {
  return <span className="symcell"><CoinLogo symbol={symbol} size={size} /><span>{full ? symbol : symbol.replace(/USDT$/, "")}</span></span>;
}

/** Binance Futures mark; Live Futures vs Testnet are distinguished by label and badge. */
export function VenueLogo({ size = 16 }: { size?: number }) {
  return (
    <svg className="venue-logo" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <rect width="24" height="24" rx="5" fill="var(--bg-2)" />
      <path d="M12 4.5L14.9 7.4L9.7 12.6L6.8 9.7L12 4.5ZM16.4 8.9L19.3 11.8L16.4 14.7L13.5 11.8L16.4 8.9ZM7.6 8.9L10.5 11.8L7.6 14.7L4.7 11.8L7.6 8.9ZM12 13.3L14.9 16.2L12 19.1L9.1 16.2L12 13.3Z" fill="#f0b90b" />
    </svg>
  );
}

/** On/off switch. A real button with role=switch, so it works with the keyboard and screen readers. */
export function Switch({ checked, onChange, label, tone = "ok", disabled, size = "md" }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; tone?: "ok" | "accent" | "neutral"; disabled?: boolean; size?: "sm" | "md";
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className={`switch ${size} tone-${tone}${checked ? " on" : ""}`} onClick={() => onChange(!checked)}>
      <span className="knob" />
    </button>
  );
}

/** Segmented control: one choice out of a few, the active one drawn as an outlined chip. */
export function Seg<T extends string>({ options, value, onChange, label, disabledTip }: {
  options: { v: T; label: React.ReactNode; tip?: string; disabled?: boolean }[]; value: T; onChange: (v: T) => void; label: string; disabledTip?: string;
}) {
  return (
    <span className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.v} type="button" className={o.v === value ? "on" : ""} aria-pressed={o.v === value} disabled={o.disabled}
          data-tip={o.disabled ? disabledTip ?? o.tip : o.tip} onClick={() => onChange(o.v)}>{o.label}</button>
      ))}
    </span>
  );
}

/** Logo of the forecasting model provider (Gemini). */
export function ModelLogo({ provider, size = 16 }: { provider: string; size?: number }) {
  const p = String(provider || "").toLowerCase();
  if (p === "apple" || p === "apple_bridge") {
    return <Apple className="model-logo apple" size={size} strokeWidth={1.7} aria-hidden="true" />;
  }
  if (p === "gemini") {
    return (
      <svg className="model-logo gemini" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 2C12 7.5 16.5 12 22 12C16.5 12 12 16.5 12 22C12 16.5 7.5 12 2 12C7.5 12 12 7.5 12 2Z"
          fill="var(--accent-hi)"
        />
      </svg>
    );
  }
  if (p === "openai_compatible") {
    return (
      <span
        className="coin coin-mono"
        style={{ width: size, height: size, fontSize: Math.max(9, size * 0.42) }}
        aria-hidden="true"
      >
        AI
      </span>
    );
  }
  return <span className="coin coin-mono" style={{ width: size, height: size, fontSize: size * 0.5 }} aria-hidden="true">{p.slice(0, 1).toUpperCase() || "G"}</span>;
}
