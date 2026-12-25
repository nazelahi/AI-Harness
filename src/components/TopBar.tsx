"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight, ChartNoAxesCombined, Check, Droplets, Info, KeyRound, LayoutGrid, LogOut, Moon, Newspaper, OctagonX, RotateCcw, ScrollText, Search, ShieldCheck, SlidersHorizontal, Sun, Workflow,
} from "lucide-react";
import { logoutSession, post } from "@/lib/api";
import { loadOverview, selectSymbol, selectTf } from "@/lib/data";
import { getState, openConfirm, openPrompt, setState, showNotice, useStore, venueOf } from "@/lib/store";
import { age, isNum, sg, short, ud } from "@/lib/format";
import { sound } from "@/lib/sound";
import { THEME_OPTIONS, useTheme, type ThemeMode } from "@/lib/theme";
import { SoundControls } from "./MacOSToasts";
import { CoinLogo, ModelLogo, Seg, Switch, VenueLogo } from "./ui";

const CITIES: [string, string][] = [["New York", "America/New_York"], ["London", "Europe/London"], ["Dubai", "Asia/Dubai"], ["Mumbai", "Asia/Kolkata"],
  ["Singapore", "Asia/Singapore"], ["Hong Kong", "Asia/Hong_Kong"], ["Tokyo", "Asia/Tokyo"], ["Sydney", "Australia/Sydney"], ["UTC", "UTC"]];

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** The AI Harness mark: geometric AI monogram with a teal spark node. */
function BrandMark() {
  return (
    <svg className="brand-svg" viewBox="6 9 52 44" width="22" height="19" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M 19.5 13 H 26.5 L 38 51 H 31 L 28.6 42 H 17.4 L 15 51 H 8 Z M 23 21.5 L 19 36 H 27 Z"
        fill="var(--text)"
      />
      <rect x="46.5" y="25" width="7" height="26" rx="1" fill="var(--text)" />
      <path
        d="M 50 11 C 51 14.5 52 15.5 55.5 16.5 C 52 17.5 51 18.5 50 22 C 49 18.5 48 17.5 44.5 16.5 C 48 15.5 49 14.5 50 11 Z"
        fill="var(--accent-hi)"
      />
    </svg>
  );
}

const PLACEHOLDER = "Symbol or command (BTC, ASK, EVAL, HELP)";

const COMMANDS: { cmd: string; desc: string }[] = [
  { cmd: "ASK", desc: "Ask model now" },
  { cmd: "PRB", desc: "Probe model" },
  { cmd: "MON", desc: "Monitor view" },
  { cmd: "EVAL", desc: "Evaluate view" },
  { cmd: "VALID", desc: "Validation view" },
  { cmd: "TRADES", desc: "Trades view" },
  { cmd: "NEWS", desc: "News view" },
  { cmd: "LOG", desc: "Log view" },
  { cmd: "1M", desc: "1m timeframe" },
  { cmd: "5M", desc: "5m timeframe" },
  { cmd: "15M", desc: "15m timeframe" },
  { cmd: "1H", desc: "1h timeframe" },
  { cmd: "4H", desc: "4h timeframe" },
  { cmd: "KEYS", desc: "API keys" },
  { cmd: "STRAT", desc: "Strategy settings" },
  { cmd: "CONFIG", desc: "System config" },
  { cmd: "UNIV", desc: "Universe / symbols" },
  { cmd: "THEME", desc: "Cycle theme (Dark / Light / Deep Cyan)" },
  { cmd: "DARK", desc: "Dark Teal theme" },
  { cmd: "LIGHT", desc: "Frosted Light theme" },
  { cmd: "CYAN", desc: "Deep Cyan theme" },
  { cmd: "INFO", desc: "App guide & how functions work" },
  { cmd: "HELP", desc: "Command help" },
];

const VIEWS = [
  ["mon", "F1", "Monitor", LayoutGrid], ["eval", "F2", "Evaluate", ChartNoAxesCombined], ["valid", "F6", "Validation", ShieldCheck],
  ["trades", "F3", "Trades", ArrowLeftRight], ["news", "F4", "News", Newspaper], ["log", "F5", "Log", ScrollText],
] as const;

function ThemeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === "light") return <Sun size={15} strokeWidth={1.75} aria-hidden="true" />;
  if (mode === "crimson") return <Droplets size={15} strokeWidth={1.75} aria-hidden="true" />;
  return <Moon size={15} strokeWidth={1.75} aria-hidden="true" />;
}

function ThemePicker({ theme, onSelect }: { theme: ThemeMode; onSelect: (mode: ThemeMode) => void }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 52, right: 16 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const activeOpt = THEME_OPTIONS.find((o) => o.id === theme) ?? THEME_OPTIONS[0];

  const syncPos = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      top: Math.round(r.bottom + 8),
      right: Math.max(12, Math.round(window.innerWidth - r.right)),
    });
  };

  useEffect(() => {
    if (!open) return;
    syncPos();
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onViewport = () => syncPos();
    const onClosePopovers = () => setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onViewport);
    window.addEventListener("scroll", onViewport, true);
    window.addEventListener("calibrain:close-popovers", onClosePopovers);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("scroll", onViewport, true);
      window.removeEventListener("calibrain:close-popovers", onClosePopovers);
    };
  }, [open]);

  return (
    <div className="theme-menu">
      <button
        ref={btnRef}
        type="button"
        className={`iconbtn${open ? " on" : ""}`}
        aria-label={`Theme: ${activeOpt.label}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip={`Theme · ${activeOpt.label}`}
        onClick={() => {
          if (!open) syncPos();
          setOpen((v) => !v);
        }}
      >
        <ThemeIcon mode={theme} />
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          ref={popRef}
          className="theme-pop"
          role="menu"
          aria-label="Select color theme"
          style={{ top: `${pos.top}px`, right: `${pos.right}px` }}
        >
          <div className="theme-pop-hdr">Color Theme</div>
          {THEME_OPTIONS.map((opt) => {
            const active = opt.id === theme;
            return (
              <button
                key={opt.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`theme-opt${active ? " on" : ""}`}
                onClick={() => {
                  onSelect(opt.id);
                  setOpen(false);
                }}
              >
                <span
                  className="theme-swatch"
                  style={{ background: opt.bg }}
                  aria-hidden="true"
                >
                  <span className="theme-swatch-dot" style={{ background: opt.accent }} />
                </span>
                <span className="theme-opt-txt">
                  <span className="theme-opt-lbl">{opt.label}</span>
                  <span className="theme-opt-desc">{opt.desc}</span>
                </span>
                {active && <Check size={14} strokeWidth={2.2} className="theme-opt-chk" aria-hidden="true" />}
              </button>
            );
          })}
        </div>,
        document.body
      )}
    </div>
  );
}

/** Header: brand, the symbol / command field, the screens, and the switches that change what the bot does. */
export function AppHeader() {
  const symbol = useStore((s) => s.symbol);
  const ov = useStore((s) => s.ov);
  const view = useStore((s) => s.view);
  const hint = useStore((s) => s.cmdHint);
  const auth = useStore((s) => s.auth);
  const panelCustomized = useStore((s) => s.panelCustomized);
  const [theme, toggleTheme, setTheme] = useTheme();
  const locked = auth.checked && auth.requiresAuth && !auth.authenticated;
  const input = useRef<HTMLInputElement>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState(0);
  const [navigated, setNavigated] = useState(false);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.userAgent.includes("Electron")) {
      const cls = document.documentElement.classList;
      cls.add("electron");
      const plat = (navigator.platform || navigator.userAgent).toUpperCase();
      if (plat.includes("MAC")) cls.add("electron-mac");
      else if (plat.includes("WIN")) cls.add("electron-win");
    }
    return () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
      if (blurTimer.current) clearTimeout(blurTimer.current);
    };
  }, []);

  const flash = (txt: string) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setState({ cmdHint: txt });
    flashTimer.current = setTimeout(() => {
      flashTimer.current = null;
      setState({ cmdHint: null });
    }, 2500);
  };

  const runCommand = async (rawInput: string) => {
    const raw = rawInput.trim().toUpperCase();
    setQuery("");
    setOpen(false);
    if (input.current) input.current.value = "";
    if (!raw) return;
    const syms: string[] = ov?.settings.symbols || [];
    const sym = syms.find((s) => s === raw || s === raw + "USDT")
      ?? syms.find((s) => short(s).startsWith(raw) || s.includes(raw));
    const tfm = ({ "1M": "1", "5M": "5", "15M": "15", "1H": "60", "4H": "240" } as Record<string, string>)[raw];
    const pc = raw.match(/^(?:POS|MAXPOS)\s+(\d+)$/);
    const ttf = raw.match(/^(?:TF|TRADE)\s+(1M|5M|15M|1H)$/);
    const views: Record<string, any> = { MON: "mon", EVAL: "eval", VALID: "valid", VAL: "valid", TRD: "trades", TRADES: "trades", NEWS: "news", N: "news", LOG: "log" };
    if (pc) return setPosCap(Number(pc[1]));
    if (ttf) return setState({ modal: { kind: "tf", data: ({ "1M": "1", "5M": "5", "15M": "15", "1H": "60" } as any)[ttf[1]] } });
    if (tfm) return selectTf(tfm);
    if (views[raw]) return setState({ view: views[raw] });
    if (raw === "ASK" || raw === "PRB") return ask(raw === "PRB");
    if (raw === "KEYS" || raw === "MODEL") return setState({ modal: { kind: "keys" } });
    if (raw === "STRAT" || raw === "STRATEGY") return setState({ modal: { kind: "strategy" } });
    if (["CONFIG", "CFG", "SET", "SETTINGS", "PREFS", "VENUE"].includes(raw)) return setState({ modal: { kind: "config" } });
    if (raw === "UNIV" || raw === "SYMBOLS" || raw === "SYM") return setState({ modal: { kind: "universe" } });
    if (raw === "THEME") return toggleTheme();
    if (raw === "DARK") return setTheme("dark");
    if (raw === "LIGHT") return setTheme("light");
    if (raw === "CYAN" || raw === "RED" || raw === "CRIMSON") return setTheme("crimson");
    if (raw === "INFO" || raw === "GUIDE") return setState({ modal: { kind: "info" } });
    if (raw === "HELP" || raw === "?") return setState({ modal: { kind: "help" } });
    if (sym) return selectSymbol(sym);
    flash(`Unknown command "${raw}". Type HELP for the list.`);
  };

  const q = query.trim().toUpperCase();
  const syms: string[] = ov?.settings.symbols || [];
  const suggestions = q
    ? [
        ...syms
          .filter((s) => short(s).includes(q) || s.includes(q))
          .map((s) => ({ kind: "sym" as const, value: s, label: short(s), desc: s })),
        ...COMMANDS
          .filter((c) => c.cmd.includes(q) || c.desc.toUpperCase().includes(q))
          .map((c) => ({ kind: "cmd" as const, value: c.cmd, label: c.cmd, desc: c.desc })),
      ].slice(0, 8)
    : [];

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (open && suggestions.length > 0 && navigated && suggestions[sel]) {
      return runCommand(suggestions[sel].value);
    }
    return runCommand(query);
  };


  const st = ov?.settings;
  const explore = !!st?.exploration_mode;
  const trading = !!st?.trading_enabled;

  return (
    <header className="app-header">
      <div className="brand" role="img" aria-label="AI Harness" title="AI Harness: forward-testing harness for classification models">
        <BrandMark />
        <span className="brand-name" aria-hidden="true"><i>Harness</i></span>
      </div>
      <form className="cmd" autoComplete="off" onSubmit={onSubmit} role="search">
        <Search className="search-ic" size={15} strokeWidth={1.6} aria-hidden="true" />
        {symbol && <span className="cmd-sec"><CoinLogo symbol={symbol} size={16} />{short(symbol)}</span>}
        <input
          id="cmd"
          ref={input}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setSel(0); setNavigated(false); }}
          onFocus={() => {
            if (blurTimer.current) {
              clearTimeout(blurTimer.current);
              blurTimer.current = null;
            }
            setOpen(true);
          }}
          onBlur={() => {
            if (blurTimer.current) clearTimeout(blurTimer.current);
            blurTimer.current = setTimeout(() => {
              blurTimer.current = null;
              setOpen(false);
            }, 120);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && suggestions.length) {
              e.preventDefault();
              setNavigated(true);
              setSel((i) => (i + 1) % suggestions.length);
            } else if (e.key === "ArrowUp" && suggestions.length) {
              e.preventDefault();
              setNavigated(true);
              setSel((i) => (i - 1 + suggestions.length) % suggestions.length);
            } else if (e.key === "Escape") {
              setOpen(false);
              input.current?.blur();
            }
          }}
          spellCheck={false}
          placeholder={hint ?? PLACEHOLDER}
          aria-label="Symbol or command"
        />
        <span className="kbd" aria-hidden="true">/</span>
        <button className="go" type="submit">Go</button>
        {open && suggestions.length > 0 && (
          <div className="cmd-drop" role="listbox" aria-label="Suggestions">
            {suggestions.map((item, idx) => (
              <button
                key={`${item.kind}-${item.value}`}
                type="button"
                role="option"
                aria-selected={idx === sel}
                className={`cmd-opt${idx === sel ? " on" : ""}`}
                onMouseDown={(e) => { e.preventDefault(); runCommand(item.value); }}
              >
                <span className="cmd-opt-l">{item.label}</span>
                <span className="cmd-opt-d">{item.desc}</span>
              </button>
            ))}
          </div>
        )}
      </form>
      <div className="cmd-right">
        {!locked && (
          <>
            {st && (
              <div className="hdr-toggles" role="group" aria-label="Automation controls">
                <label className={`toggle-field${explore ? " on-accent" : ""}`} data-tip="Exploration: trade the model's preferred side even when strict quality gates block it, at reduced risk. Safety gates still apply.">
                  <span>Explore</span>
                  <Switch checked={explore} onChange={onExplore} label="Explore mode" tone="accent" size="sm" />
                </label>
                <label className={`toggle-field${trading ? " on-ok" : ""}`} data-tip={`Allow the bot to place orders on your ${venueOf(st).label} account`}>
                  <span>Auto-trade</span>
                  <Switch checked={trading} onChange={onTrading} label="Auto-trade" tone="ok" size="sm" />
                </label>
              </div>
            )}
            <div className="hdr-icondock" role="toolbar" aria-label="Configuration tools">
              {panelCustomized && (
                <button
                  className="iconbtn"
                  type="button"
                  onClick={() => {
                    try {
                      localStorage.removeItem("calibrain_panel_areas");
                      setState({ panelCustomized: false });
                      window.dispatchEvent(new Event("calibrain:reset-layout"));
                      showNotice("Layout Reset", "Panels restored to original grid positions.", "ok");
                    } catch {
                      // ignore
                    }
                  }}
                  aria-label="Reset panel layout to default"
                  data-tip="Reset panel layout to default"
                >
                  <RotateCcw size={15} strokeWidth={1.7} />
                </button>
              )}
              <button className="iconbtn" type="button" onClick={() => setState({ modal: { kind: "strategy" } })} aria-label="Strategy" data-tip="Strategy · Brackets, entries, mirror averaging, trade trigger, filters, sizing, drift action">
                <Workflow size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <button className="iconbtn" type="button" onClick={() => setState({ modal: { kind: "config" } })} aria-label="Settings" data-tip="Settings · Venue (demo / testnet), fees and slippage, risk, signal gates, execution, model budget">
                <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <button className="iconbtn" type="button" onClick={() => setState({ modal: { kind: "keys" } })} aria-label="API keys" data-tip="API keys">
                <KeyRound size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <button className="iconbtn" type="button" onClick={() => setState({ modal: { kind: "info" } })} aria-label="App info and guide" data-tip="How this app works & function guide">
                <Info size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <ThemePicker theme={theme} onSelect={setTheme} />
            </div>
            <button className="btn danger hdr-kill" type="button" onClick={onKill} data-tip="Close bot positions, cancel orders, stop trading">
              <OctagonX size={15} strokeWidth={1.8} aria-hidden="true" />Stop all
            </button>
          </>
        )}
        {auth.requiresAuth && auth.authenticated && (
          <button className="iconbtn" type="button" onClick={() => logoutSession()} aria-label="Sign out" data-tip="Lock remote terminal session">
            <LogOut size={16} strokeWidth={1.6} />
          </button>
        )}
      </div>
    </header>
  );
}

async function enableTrading(clearHalt = false) {
  const ov = getState().ov;
  const v = venueOf(ov?.settings);
  try {
    await post("/api/trading", {
      enabled: true,
      ...(clearHalt ? { clear_halt: true } : {}),
      ...(v.isLive ? { confirm_live: true, confirmation_phrase: "ENABLE LIVE FUTURES" } : {}),
    });
    await loadOverview();
  } catch (err: any) {
    const msg = String(err?.message || err);
    if (!clearHalt && /halted/.test(msg)) {
      openConfirm({
        title: "Clear halt and resume auto-trade",
        message: `${msg}\n\nClear the halt and resume auto-trade on ${v.label}?`,
        confirmLabel: "Clear halt and resume",
        danger: v.isLive,
        requirePhrase: v.isLive ? "ENABLE LIVE FUTURES" : undefined,
        onConfirm: () => enableTrading(true),
      });
    } else {
      showNotice("Auto-trade unavailable", msg, "bad");
    }
  }
}

async function onTrading(on: boolean) {
  const ov = getState().ov;
  const v = venueOf(ov?.settings);
  if (!on) {
    try {
      await post("/api/trading", { enabled: false });
      await loadOverview();
    } catch (err: any) {
      showNotice("Auto-trade", String(err?.message || err), "bad");
    }
    return;
  }
  openConfirm({
    title: v.isLive ? "Enable LIVE auto-trade (real funds)" : "Turn on Testnet auto-trade",
    message: v.isLive
      ? `LIVE EXECUTION WARNING: Orders will be placed on ${v.label} using REAL ACCOUNT CAPITAL when ${ov?.kairos?.label || "model"} signals pass all gates.`
      : `The bot will place orders on your ${v.label} account (testnet funds) when ${ov?.kairos?.label || "model"} signals pass all gates.`,
    confirmLabel: v.isLive ? "Enable LIVE auto-trade" : "Turn on auto-trade",
    danger: v.isLive,
    requirePhrase: v.isLive ? "ENABLE LIVE FUTURES" : undefined,
    onConfirm: () => enableTrading(false),
  });
}

async function onExplore(on: boolean) {
  const ov = getState().ov;
  if (!on) {
    try {
      await post("/api/settings", { exploration_mode: false });
      await loadOverview();
    } catch (err: any) {
      showNotice("Explore mode", String(err?.message || err), "bad");
    }
    return;
  }
  openConfirm({
    title: "Enable exploration mode",
    message: `Trade the model's preferred side even when strict quality gates say the edge is unproven.\n\nRisk per exploration trade: ${ov?.settings.explore_risk_pct ?? 0.1}% of equity. Safety gates still apply. Orders are only placed while auto-trade is also on.`,
    confirmLabel: "Enable explore",
    onConfirm: async () => {
      await post("/api/settings", { exploration_mode: true });
      await loadOverview();
    },
  });
}

function onKill() {
  const ov = getState().ov;
  const v = venueOf(ov?.settings);
  openConfirm({
    title: "Stop all trading",
    message: `Close all bot positions on ${v.label}, cancel open orders, and turn auto-trade off?`,
    confirmLabel: "Stop all and close positions",
    danger: true,
    onConfirm: async () => {
      const res = await post("/api/kill", v.isLive ? { confirm_live: true } : {});
      await loadOverview();
      if (!res?.verified_flat) {
        const details = Array.isArray(res?.failures) && res.failures.length
          ? res.failures.join("\n")
          : `${res?.remaining_positions?.length ?? "Unknown"} position(s) may still be open.`;
        throw new Error(`Kill switch did not verify flat:\n${details}`);
      }
    },
  });
}

export async function ask(probe: boolean) {
  const st = getState();
  const sym = st.symbol;
  if (!sym || st.asking) return;
  sound.resume();
  setState({ asking: sym, cmdHint: `Asking the model about ${short(sym)}${probe ? " with probes" : ""}…` });
  try {
    await post("/api/decide", { symbol: sym, probe });
  } catch (e: any) {
    showNotice("Forecast request failed", String(e?.message || e), "bad");
  } finally {
    setState({ asking: null, cmdHint: null });
  }
}

export async function setPosCap(v?: number) {
  const st = getState().ov?.settings;
  if (!st) return;
  if (v != null) {
    try {
      await post("/api/settings", { max_positions: v });
      await loadOverview();
    } catch (e: any) {
      showNotice("Max positions", String(e?.message || e), "bad");
    }
    return;
  }
  openPrompt({
    title: "Max open positions",
    message: `Max open positions (1–50). Now ${st.max_positions}.\nOnly affects new entries; open positions stay as they are.\nOne position per symbol, so with ${st.symbols.length} symbols at most ${st.symbols.length} can be open.`,
    initialValue: String(st.max_positions),
    min: 1,
    max: 50,
    onSubmit: async (raw) => {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error("Enter a valid number between 1 and 50");
      await post("/api/settings", { max_positions: n });
      await loadOverview();
    },
  });
}

/** Second row: navigation dock, trading cadence, model, venue, and alert controls. */
export function ControlBar() {
  const st = useStore((s) => s.ov?.settings);
  const view = useStore((s) => s.view);
  if (!st) return null;
  const v = venueOf(st);
  const hold = st.horizon_minutes >= 60 ? `${st.horizon_minutes / 60}h` : `${st.horizon_minutes}m`;
  return (
    <div className="ctlbar">
      <div className="ctl-zone ctl-zone-nav">
        <nav className="nav-tabs" aria-label="Screens">
          {VIEWS.map(([tabView, k, l, Icon]) => (
            <button
              key={tabView}
              type="button"
              className={`tab${view === tabView ? " on" : ""}`}
              aria-current={view === tabView ? "page" : undefined}
              aria-label={l}
              onClick={() => setState({ view: tabView })}
              data-tip={`${l} (${k})`}
            >
              <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
              <span className="tab-lbl">{l}</span>
            </button>
          ))}
        </nav>
      </div>

      <div className="ctl-zone ctl-zone-mid">
        <div
          className="ctl-capsule"
          data-tip="How often the model is asked and trades are decided. The chart buttons only change the view."
        >
          <span className="ctl-l">Cycle</span>
          <Seg
            label="Trading timeframe"
            value={st.decision_tf as string}
            onChange={(tf) => tf !== st.decision_tf && setState({ modal: { kind: "tf", data: tf } })}
            options={Object.entries<any>(st.tf_profiles).map(([tf, p]) => ({
              v: tf,
              label: p.label.toUpperCase(),
              tip: `${p.label}: decide every ${p.label} close, hold up to ${p.horizon_minutes}m, stop from ${p.atr_tf}m ATR, ~${p.required_rph} model requests/h`,
            }))}
          />
          <span className="ctl-h">≤ {hold} · {st.atr_tf}m ATR</span>
        </div>
      </div>

      <div className="ctl-zone ctl-zone-env">
        <ModelSwitch />
        <button
          type="button"
          className={`ctl-chip venue-chip ${v.isLive ? "live-env" : "test-env"}`}
          onClick={() => setState({ modal: { kind: "config" } })}
          data-tip={`Orders go to ${v.label}. Signals come from Binance Futures market data. Model ${st.model_id}. Click to change the venue.`}
        >
          <VenueLogo size={17} />
          <span className="ctl-chip-txt">{v.isLive ? "Binance · LIVE" : "Binance Testnet"}</span>
          {v.realism && (
            <span className="pill accent" data-tip="Fills and fees are re-booked at Binance orderbook price and fee schedule">
              cost realism
            </span>
          )}
        </button>
        <SoundControls />
      </div>
    </div>
  );
}

/** Active forecasting model indicator; click to configure or switch providers. */
function ModelSwitch() {
  const st = useStore((s) => s.ov?.settings);
  if (!st?.models) return null;
  const m = st.models[st.model_provider] || Object.values<any>(st.models)[0];
  if (!m) return null;
  return (
    <button
      type="button"
      className="ctl-chip model-chip"
      onClick={() => setState({ modal: { kind: "keys" } })}
      data-tip={`${m.label} (${m.model_id}) via ${m.vendor} · Click to configure or switch model`}
    >
      <ModelLogo provider={st.model_provider} size={16} />
      <span className="ctl-chip-txt">{m.label}</span>
      <span className={`dot ${m.configured ? "ok" : "warn"}`} aria-hidden="true" />
    </button>
  );
}

export function Alerts({ onRetry }: { onRetry?: () => void }) {
  const ov = useStore((s) => s.ov);
  const sock = useStore((s) => s.socket.connected);
  const apiError = useStore((s) => s.apiError);
  if (!ov && !apiError) return null;
  const a: React.ReactNode[] = [];
  const keys = (e: React.MouseEvent) => { e.preventDefault(); setState({ modal: { kind: "keys" } }); };
  const logs = (e: React.MouseEvent) => { e.preventDefault(); setState({ view: "log" }); };
  if (apiError) {
    a.push(
      <div key="api" className="alert crit">
        <b>Engine request issue.</b> {apiError}
        {onRetry && <a href="#" onClick={(e) => { e.preventDefault(); onRetry(); }}>Retry</a>}
      </div>
    );
  }
  if (ov) {
    const v = venueOf(ov.settings);
    if (!ov.kairos.configured) {
      a.push(
          <div key="k" className="alert">
            <b>{ov.kairos.label || "AI Provider"} not configured.</b>{" "}
            {ov.settings?.models?.[ov.kairos.provider]?.reason || "Market data is live; configure a verified provider in Keys & Providers to enable forecasts."}
            <a href="#" onClick={keys}>Provider setup</a>
          </div>
      );
    }
    if (ov.kairos.last_error) a.push(<div key="ke" className="alert crit"><b>{ov.kairos.label || "Model"} error.</b> {ov.kairos.last_error}</div>);
    if (ov.account?.reconciliation_pending || ov.reconciliation_pending) {
      a.push(<div key="rec" className="alert crit"><b>Reconciliation pending.</b> Startup position state awaits exchange confirmation; automation stays paused.<a href="#" onClick={logs}>View diagnostics</a></div>);
    }
    const haltedReason = ov.account?.halted_reason || ov.halted_reason;
    if (haltedReason) {
      a.push(<div key="h" className="alert crit"><b>Trading halted.</b> {haltedReason}<a href="#" onClick={logs}>View diagnostics</a></div>);
    }
    if (ov.executor_error) {
      a.push(<div key="x" className="alert crit"><b>{v.label}.</b> {ov.executor_error}<a href="#" onClick={keys}>Open keys</a></div>);
    }
    const acctSync = ov.account?.sync;
    if (acctSync?.accounting_state && acctSync.accounting_state !== "COMPLETE") {
      a.push(
        <div key="acct" className="alert crit">
          <b>Daily accounting {acctSync.accounting_state}.</b>{" "}
          {acctSync.accounting_error || "Exchange income history is not fully synced — automatic entries are blocked until it completes. Existing positions remain protected."}
          <a href="#" onClick={logs}>Diagnostics</a>
        </div>
      );
    }
    if (acctSync?.open_orders?.state && acctSync.open_orders.state !== "COMPLETE") {
      a.push(
        <div key="oo" className="alert crit">
          <b>Open-order sync {acctSync.open_orders.state}.</b>{" "}
          {acctSync.open_orders.error || "Exchange order state is unavailable — this is UNKNOWN, not zero orders. New entries are blocked."}
          <a href="#" onClick={logs}>Diagnostics</a>
        </div>
      );
    }
    const persErr = ov.persistence?.last_save_error || ov.persistence?.last_load_error || ov.persistence?.last_error;
    if (persErr) {
      a.push(<div key="pers" className="alert crit"><b>Persistence error.</b> {persErr}<a href="#" onClick={logs}>Diagnostics</a></div>);
    }
    const staleSyms = Object.entries<any>(ov.data?.freshness || {})
      .filter(([, f]) => f?.ticker_age_s != null && f.ticker_age_s > 45)
      .map(([sym]) => short(sym));
    if (staleSyms.length > 0) {
      a.push(<div key="stale" className="alert"><b>Stale market feed ({staleSyms.join(", ")}).</b> Execution on stale symbols is blocked until fresh ticks arrive.<a href="#" onClick={logs}>Diagnostics</a></div>);
    }
    if (!sock) a.push(<div key="s" className="alert"><b>Live stream reconnecting.</b> Prices and the account update again as soon as the socket is back.</div>);
  }
  return a.length ? <div className="alerts">{a}</div> : null;
}

export function StatusLine() {
  const ov = useStore((s) => s.ov);
  const sock = useStore((s) => s.socket);
  const symbol = useStore((s) => s.symbol);
  const mon = useStore((s) => s.mon);
  const now = useNow();
  const [fmt] = useState(() => Object.fromEntries(CITIES.map(([, tz]) =>
    [tz, new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })])));
  const [local, setLocal] = useState("");
  useEffect(() => setLocal(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  if (!ov) return <footer className="statusline" />;
  const d = ov.data, k = ov.kairos, a = ov.account, st = ov.settings;
  const v = venueOf(st);
  const row = Array.isArray(mon?.rows) ? mon.rows.find((r: any) => r.symbol === symbol) : undefined;
  const fr = isNum(row?.funding) ? Number(row.funding) * 100 : null;
  const fund = row?.next_funding_ms ? Math.max(0, row.next_funding_ms - now) / 1000 : null;
  const two = (n: number) => String(n | 0).padStart(2, "0");
  const fundTxt = fund === null ? "—" : `${two(fund / 3600)}:${two((fund % 3600) / 60)}:${two(fund % 60)}`;
  const Dot = ({ c }: { c: string }) => <span className={`dot ${c}`} />;
  const stale = sock.lastMsg ? (now - sock.lastMsg) / 1000 : null;
  const world = CITIES.map(([c, tz]) => `${c} ${local ? fmt[tz].format(now) : "--:--"}${tz === local ? " (local)" : ""}`).join("\n");
  const privState = ov.executor_error ? "offline" : a?.private_stream ? "streaming" : "polling";
  const privDot = ov.executor_error ? "bad" : a?.private_stream ? "ok" : "warn";
  return (
    <footer className="statusline">
      <button
        type="button"
        className="status-btn"
        onClick={() => setState({ view: "log" })}
        data-tip={`Binance public stream: ${Number(d.ws_messages).toLocaleString()} messages received. Click to open Log.`}
      >
        <Dot c={d.ws_connected ? "ok" : "bad"} />Feed <b>{d.ws_connected ? "live" : "down"}</b>
      </button>
      <button
        type="button"
        className="status-btn"
        onClick={() => setState({ view: "log" })}
        data-tip="Browser ⇄ server live WebSocket. Click to open Log."
      >
        <Dot c={sock.connected && stale !== null && stale < 3 ? "ok" : sock.connected ? "warn" : "bad"} />Stream <b>{sock.connected ? "live" : "down"}</b>
        {sock.latencyMs !== null && <> <b>{sock.latencyMs.toFixed(0)}</b>ms</>}
      </button>
      <button
        type="button"
        className="status-btn"
        onClick={() => setState({ modal: { kind: "keys" } })}
        data-tip="AI model status & hourly request budget. Click to configure Keys or switch model."
      >
        <Dot c={!k.configured ? "warn" : k.last_error ? "bad" : "ok"} />{k.label || "Model"} <b>{k.configured ? (k.last_error ? "error" : "ready") : "unconfigured"}</b> {k.requests_last_hour}/{k.budget_per_hour}/h
      </button>
      <button
        type="button"
        className="status-btn"
        onClick={() => setState({ view: "log" })}
        data-tip={`${v.label} account stream & sync diagnostics. Click to open Log.`}
      >
        <Dot c={privDot} />{v.short} <b>{privState}</b>
        {a?.last_sync ? ` · ${age(now / 1000 - a.last_sync)}` : ""}
        {a?.halted_reason && <b className="dn">· HALTED</b>}
        {a?.sync?.accounting_state && a.sync.accounting_state !== "COMPLETE" && (
          <b className="dn">· acct:{a.sync.accounting_state.toLowerCase()}</b>
        )}
        {a?.sync?.open_orders?.state && a.sync.open_orders.state !== "COMPLETE" && (
          <b className="dn">· orders:{a.sync.open_orders.state.toLowerCase()}</b>
        )}
      </button>
      {ov.run && (
        <button
          type="button"
          className="status-btn"
          onClick={() => setState({ view: "trades" })}
          data-tip={`${ov.run.name} — click to open Trades`}
        >
          Run <b>#{ov.run.id}</b>
        </button>
      )}
      {symbol && (
        <span data-tip={`8h funding rate & countdown for ${symbol}`}>
          {short(symbol)} funding
          {fr !== null && <b className={ud(fr)}>{sg(fr, 3, "%")}</b>}
          <b>{fundTxt}</b>
        </span>
      )}
      <span className="clocks-mini" data-tip={world} suppressHydrationWarning>
        <span>UTC <b>{new Date(now).toISOString().slice(11, 19)}</b></span>
      </span>
    </footer>
  );
}
