import { useCallback, useEffect, useState } from "react";

export type ThemeMode = "dark" | "light" | "crimson";

export const THEME_OPTIONS: ReadonlyArray<{
  id: ThemeMode;
  label: string;
  desc: string;
  bg: string;
  accent: string;
}> = [
  { id: "dark", label: "Dark Teal", desc: "Solarized slate & cyan", bg: "#002b36", accent: "#2dd4bf" },
  { id: "light", label: "Frosted Light", desc: "Crisp sea-glass daylight", bg: "#eef4f3", accent: "#0d7a72" },
  { id: "crimson", label: "Deep Cyan", desc: "Rich ocean & electric cyan", bg: "#0e4d5e", accent: "#22d3ee" },
];

export const THEME_STORAGE_KEY = "calibrain_theme";
export const THEME_EVENT = "calibrain:theme";

const THEME_ORDER: ThemeMode[] = ["dark", "light", "crimson"];

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "dark" || value === "light" || value === "crimson";
}

function themeColorMetaFor(mode: ThemeMode): string {
  if (mode === "light") return "#eef4f3";
  if (mode === "crimson") return "#0e4d5e";
  return "#002b36";
}

export function getInitialTheme(): ThemeMode {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemeMode(stored)) return stored;
  } catch {
    // ignore storage failures
  }
  return "dark";
}

export function getActiveTheme(): ThemeMode {
  if (typeof document === "undefined") return "dark";
  const current = document.documentElement.dataset.theme;
  return isThemeMode(current) ? current : "dark";
}

export function applyTheme(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = mode;
  document.documentElement.style.colorScheme = mode === "light" ? "light" : "dark";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", themeColorMetaFor(mode));
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, mode);
  } catch {
    // ignore storage failures
  }
  try {
    window.dispatchEvent(new CustomEvent<ThemeMode>(THEME_EVENT, { detail: mode }));
  } catch {
    // ignore event failures
  }
}

export function useTheme(): [ThemeMode, () => void, (mode: ThemeMode) => void] {
  const [theme, setThemeState] = useState<ThemeMode>(() =>
    typeof document !== "undefined" ? getActiveTheme() : getInitialTheme()
  );

  useEffect(() => {
    const onTheme = (e: Event) => {
      const next = (e as CustomEvent<ThemeMode>).detail;
      if (isThemeMode(next)) setThemeState(next);
    };
    window.addEventListener(THEME_EVENT, onTheme);
    return () => window.removeEventListener(THEME_EVENT, onTheme);
  }, []);

  const setTheme = useCallback((mode: ThemeMode) => {
    applyTheme(mode);
    setThemeState(mode);
  }, []);

  const toggleTheme = useCallback(() => {
    const cur = getActiveTheme();
    const next = THEME_ORDER[(THEME_ORDER.indexOf(cur) + 1) % THEME_ORDER.length];
    applyTheme(next);
    setThemeState(next);
  }, []);

  return [theme, toggleTheme, setTheme];
}
