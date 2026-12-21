import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export type NativeResult = { ok: boolean; text: string | null; error: string | null };

interface NativeModule {
  isAvailable?: () => boolean;
  unavailableReason?: () => string | null;
  generate?: (prompt: string, timeoutMs?: number) => Promise<NativeResult> | NativeResult;
}

function getRuntimeRequire(): NodeRequire {
  if (typeof require === "function") {
    return require;
  }
  return createRequire(import.meta.url);
}

function moduleBaseDir(): string {
  if (typeof __dirname === "string" && __dirname) {
    return __dirname;
  }
  return path.dirname(fileURLToPath(import.meta.url));
}

let cachedNative: NativeModule | null | undefined;

function loadNative(): NativeModule | null {
  if (cachedNative !== undefined) return cachedNative;
  if (process.platform !== "darwin") {
    cachedNative = null;
    return null;
  }

  const req = getRuntimeRequire();
  const baseDir = moduleBaseDir();
  const resourcesPath = (process as any).resourcesPath as string | undefined;

  const candidates = [
    "apple-intelligence-native",
    path.resolve(baseDir, "..", "native", "apple-intelligence", "js", "index.js"),
    path.resolve(process.cwd(), "native", "apple-intelligence", "js", "index.js"),
    ...(resourcesPath
      ? [
          path.join(resourcesPath, "app.asar.unpacked", "native", "apple-intelligence", "js", "index.js"),
          path.join(resourcesPath, "app.asar.unpacked", "node_modules", "apple-intelligence-native", "js", "index.js"),
        ]
      : []),
  ];

  for (const id of candidates) {
    try {
      if (id.includes(path.sep) && !fs.existsSync(id)) continue;
      const loaded = req(id) as NativeModule | null;
      if (loaded && typeof loaded.isAvailable === "function") {
        cachedNative = loaded;
        return cachedNative;
      }
    } catch {
      // try next candidate
    }
  }

  cachedNative = null;
  return null;
}

export function appleIntelligenceAvailable(): boolean {
  try {
    const mod = loadNative();
    return Boolean(mod && mod.isAvailable && mod.isAvailable());
  } catch {
    return false;
  }
}

export function appleIntelligenceStatus(): { available: boolean; platform: string; reason: string | null } {
  const platform = process.platform;
  if (platform !== "darwin") {
    return { available: false, platform, reason: "Apple Intelligence requires a Mac running macOS 26 or newer" };
  }
  const mod = loadNative();
  if (!mod) {
    return { available: false, platform, reason: "Apple Intelligence native addon is not built for this Mac" };
  }
  const available = appleIntelligenceAvailable();
  if (available) {
    return { available: true, platform, reason: null };
  }
  try {
    const reason = mod.unavailableReason?.() || "Apple Intelligence is not enabled or not supported on this Mac";
    return { available: false, platform, reason };
  } catch {
    return { available: false, platform, reason: "Apple Intelligence is not available on this Mac" };
  }
}

export async function appleIntelligenceGenerate(prompt: string, timeoutMs = 120_000): Promise<NativeResult> {
  if (process.platform !== "darwin") {
    return { ok: false, text: null, error: "Apple Intelligence requires macOS 26 or newer" };
  }
  const mod = loadNative();
  if (!mod || !mod.generate) {
    return { ok: false, text: null, error: "Apple Intelligence addon is not available" };
  }
  try {
    return await Promise.resolve(mod.generate(String(prompt), timeoutMs));
  } catch (err: any) {
    return { ok: false, text: null, error: String(err?.message || err) };
  }
}
