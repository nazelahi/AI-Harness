import path from "node:path";
import { createRequire } from "node:module";

let __require: any;
try {
  // eslint-disable-next-line no-eval
  __require = eval("require");
} catch {
  __require = null;
}
const require = typeof __require === "function" ? __require : createRequire(import.meta.url);

type NativeResult = { ok: boolean; text: string | null; error: string | null };

let native: { isAvailable: () => boolean; generate: (prompt: string) => NativeResult } | null = null;
try {
  // Prefer the installed package when present (Electron rebuild handles ABI).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  native = require("apple-intelligence-native");
} catch {
  try {
    // Development fallback when node_modules is not linked.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    native = require(path.join(process.cwd(), "native", "apple-intelligence"));
  } catch {
    native = null;
  }
}

export function appleIntelligenceAvailable(): boolean {
  try {
    return Boolean(native && native.isAvailable && native.isAvailable());
  } catch {
    return false;
  }
}

export async function appleIntelligenceGenerate(prompt: string): Promise<{ ok: boolean; text: string | null; error: string | null }> {
  if (!native || !native.generate) {
    return { ok: false, text: null, error: "Apple Intelligence addon is not available" };
  }
  try {
    return await Promise.resolve(native.generate(String(prompt)));
  } catch (err: any) {
    return { ok: false, text: null, error: String(err?.message || err) };
  }
}
