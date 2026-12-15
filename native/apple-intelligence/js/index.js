const path = require("node:path");
const fs = require("node:fs");

function tryRequire(candidate) {
  try {
    if (fs.existsSync(candidate)) return require(candidate);
  } catch {
    // ignore
  }
  return null;
}

let native = null;
if (process.platform === "darwin") {
  const roots = [path.join(__dirname, "..")];
  if (process.resourcesPath) {
    roots.push(
      path.join(process.resourcesPath, "app.asar.unpacked", "native", "apple-intelligence"),
      path.join(process.resourcesPath, "app.asar.unpacked", "node_modules", "apple-intelligence-native")
    );
  }

  for (const root of roots) {
    const candidates = [
      path.join(root, "bin", `darwin-${process.arch}-${process.versions.modules}`, "apple-intelligence.node"),
      path.join(root, "build", "Release", "apple_intelligence.node"),
      path.join(root, "build", "Debug", "apple_intelligence.node"),
    ];
    for (const candidate of candidates) {
      native = tryRequire(candidate);
      if (native) break;
    }
    if (native) break;
  }
}

function isAvailable() {
  if (process.platform !== "darwin") return false;
  try {
    return Boolean(native && native.isAvailable && native.isAvailable());
  } catch {
    return false;
  }
}

function unavailableReason() {
  if (process.platform !== "darwin") {
    return "Apple Intelligence requires a Mac running macOS 26 or newer";
  }
  if (!native) {
    return "Apple Intelligence native addon is not built for this Mac";
  }
  try {
    if (native.isAvailable && native.isAvailable()) return null;
    if (native.unavailableReason) {
      return native.unavailableReason() || "Apple Intelligence is not available on this Mac";
    }
  } catch {
    // ignore
  }
  return "Apple Intelligence is not available on this Mac";
}

function generate(prompt, timeoutMs = 120000) {
  if (process.platform !== "darwin") {
    return Promise.resolve({ ok: false, text: null, error: "Apple Intelligence requires macOS 26 or newer" });
  }
  if (!native || !native.generate) {
    return Promise.resolve({ ok: false, text: null, error: "Apple Intelligence addon is not built" });
  }
  try {
    return Promise.resolve(native.generate(String(prompt), Number(timeoutMs) || 120000));
  } catch (err) {
    return Promise.resolve({ ok: false, text: null, error: String(err && err.message ? err.message : err) });
  }
}

module.exports = { isAvailable, unavailableReason, generate, native };
