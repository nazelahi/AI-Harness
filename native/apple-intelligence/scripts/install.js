const { execFileSync, spawnSync } = require("node:child_process");

if (process.platform !== "darwin") {
  process.exit(0);
}

// Verify Xcode/Swift supports FoundationModels (macOS 26 SDK+) before running node-gyp.
const swiftCheck = spawnSync("swiftc", ["-version"], { encoding: "utf8" });
if (swiftCheck.status !== 0) {
  console.warn("[apple-intelligence-native] swiftc not found; skipping native build");
  process.exit(0);
}

const sdkCheck = spawnSync(
  "swiftc",
  ["-e", "import FoundationModels", "-typecheck", "-"],
  { encoding: "utf8", input: "import FoundationModels\n" }
);
if (sdkCheck.status !== 0) {
  console.warn("[apple-intelligence-native] FoundationModels SDK not present (requires macOS 26 SDK); skipping native build");
  process.exit(0);
}

try {
  execFileSync(process.platform === "win32" ? "npx.cmd" : "npx", ["node-gyp", "rebuild"], {
    stdio: "inherit",
  });
} catch (err) {
  console.warn("[apple-intelligence-native] native build failed; Apple Intelligence will be unavailable:", err && err.message ? err.message : err);
  process.exit(0);
}
