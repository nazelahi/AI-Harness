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

const candidates = [
  path.join(__dirname, "..", "bin", `darwin-${process.arch}-${process.versions.modules}`, "apple-intelligence.node"),
  path.join(__dirname, "..", "build", "Release", "apple_intelligence.node"),
  path.join(__dirname, "..", "build", "Debug", "apple_intelligence.node"),
];

let native = null;
for (const candidate of candidates) {
  native = tryRequire(candidate);
  if (native) break;
}

// Last resort: let Node resolve the package's own native build.
if (!native) {
  try {
    native = require("../build/Release/apple_intelligence.node");
  } catch {
    try {
      native = require("../build/Debug/apple_intelligence.node");
    } catch {
      native = null;
    }
  }
}

function isAvailable() {
  return Boolean(native && native.isAvailable && native.isAvailable());
}

function generate(prompt) {
  if (!native || !native.generate) {
    return Promise.resolve({ ok: false, text: null, error: "Apple Intelligence addon is not built" });
  }
  try {
    return Promise.resolve(native.generate(String(prompt)));
  } catch (err) {
    return Promise.resolve({ ok: false, text: null, error: String(err && err.message ? err.message : err) });
  }
}

module.exports = { isAvailable, generate, native };
