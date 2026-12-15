# Baseline Test & Verification Report

> **SUPERSEDED HISTORICAL BASELINE — not current verification.**
> Counts and status in this baseline describe an early phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

Generated during Phase 0 read-only audit without modifying source files, dependencies, or configurations.

---

## 1. Environment & Repository Inventory

| Item | Observed Value |
|---|---|
| Node.js | `v22.24.0` |
| npm | `10.9.9` |
| Package Name / Version | `calibrain-harness@0.1.0` (`package.json`) |
| TypeScript Version | `7.0.2` (declared `^7.0.2`) |
| Lockfiles | `bun.lock` present (`131,133 bytes`); **`package-lock.json` MISSING** |
| Pre-existing Runtime Data | `.data/` contains `auth.json`, `calibrain.db` (+ `-shm`, `-wal`), `harness-state.json`, `harness-state.json.bak` (untouched) |

### `package.json` Scripts Audit
- `dev`: `tsx server.ts`
- `start`: `node server.ts`
- `build`: `vite build`
- `preview`: `vite preview`
- `clean`: `rm -rf dist dist-electron release server.js`
- `lint`: `tsc --noEmit`
- `electron:build-main`: `esbuild electron/main.ts --bundle --platform=node --format=cjs --outfile=dist-electron/main.cjs --external:electron --external:vite --external:apple-intelligence-native`
- `electron:dev`: `npm run electron:build-main && electron .`
- `electron:build:mac`: `npm run build && npm run electron:build-main && electron-builder --mac`
- **Missing**: No `"test"` script defined in `package.json` (only documented manually in `README.md` as `npx tsx --test tests/*.test.ts`).

---

## 2. Dependency Integrity (`npm ls --depth=0`)

- **Command**: `npm ls --depth=0`
- **Exit Code**: **`1` (`npm error code ELSPROBLEMS`)**
- **Root Cause**:
  ```text
  apple-intelligence-native@0.1.0 invalid: "file:native/apple-intelligence" from the root project
  npm error code ELSPROBLEMS
  npm error invalid: apple-intelligence-native@0.1.0 /app/applet/node_modules/apple-intelligence-native
  ```
  `node_modules/apple-intelligence-native` is a copied directory (`drwxr-xr-x`) likely materialized via `bun install` (`bun.lock`), rather than an npm symlink to `native/apple-intelligence`.
- **Additional Dependency Notes**:
  - `native/apple-intelligence` declares `"node-addon-api": "^8.3.0"` in `native/apple-intelligence/package.json` and has no local `native/apple-intelligence/node_modules` directory (resolves via hoisted `/node_modules/node-addon-api`).
  - No ESLint configuration or lint package is installed (`npm run lint` runs `tsc --noEmit` only).
  - Installed versions reflect newer minor/patch bumps vs `package.json` ranges (e.g., `@google/genai` `2.32.0` vs `^2.4.0`, `vite` `8.4.4` vs `^8.3.0`, `react` `19.3.1` vs `^19.0.1`).

---

## 3. Baseline Command Results

### 3.1 TypeScript Compilation (`npm run lint`)
- **Command**: `npm run lint` (`tsc --noEmit`)
- **Exit Code**: **`0`**
- **Result**: Passed with 0 TypeScript errors across `server/`, `src/`, `electron/`, and `tests/`.
- **Scope Caveats**: `tsconfig.json` has `allowJs: true` and `skipLibCheck: true`; excludes `dist`, `dist-electron`, `release`, `build`, `node_modules`. Does not type-check native C++/ObjC++/Swift files in `native/apple-intelligence/src/`.

### 3.2 Automated Test Suite (`npx tsx --test tests/*.test.ts`)
- **Command**: `npx tsx --test tests/*.test.ts`
- **Exit Code**: **`0`**
- **Totals**: **36 tests, 36 passed, 0 failed, 0 skipped** (`duration_ms: 5206.04`)
- **Warnings**: `ExperimentalWarning: SQLite is an experimental feature and might change at any time` emitted on subprocesses loading `node:sqlite`.

#### Per-File Breakdown

| Test File | Tests | Passed | Failed | Scope & Mocking Boundary |
|---|---|---|---|---|
| `tests/appleModel.test.ts` | 12 | 12 | 0 | **Mocked** `appleAvailable` / `appleGenerate` / Gemini key & ephemeral Express server: tests provider fallback, JSON markdown extraction, retry partial merge, news analysis, `/api/apple-intelligence/*` auth & validation. |
| `tests/binancePrivate.test.ts` | 8 | 8 | 0 | **Mocked** `fetchImpl` & `MockWebSocket`: tests order parameter mapping, exchange filter checks, `clientOrderId` retry/lookup idempotency, SL/TP `openOrders` verification, partial close detection, `BinancePrivateStream` listenKey renewal/reconnect. |
| `tests/marketAndQuant.test.ts` | 4 | 4 | 0 | **Pure unit tests**: `SymbolState` ordering/immutability/gaps, `buildLiveState` closed-bar + empty-book null spread, indicator math, `flowWindow(60)` ring-buffer accuracy past 6,000 trades. |
| `tests/persistenceAndReconcile.test.ts` | 5 | 5 | 0 | **Temp dir + Mocked exchange**: `StatePersistence` `.bak` recovery, `Engine` startup reconciliation/halt, duplicate bar suppression, stale ticker block, failed `killAll` halt, `return_distribution` validation RPS, DB settings/vault restore, `executeSignal` lock serialization. |
| `tests/securityApi.test.ts` | 7 | 7 | 0 | **Ephemeral HTTP + WS server**: loopback vs `X-Forwarded-For` trust, `CALIBRAIN_TRUST_PROXY`, PIN/passphrase claim/login/lockout/revocation, CSRF `403`, rate-limit `429`, `/api/keys` masking, live typed confirmation, WS `cbauth` subprotocol, `/api/symbols` cap & RPH budget. |

### 3.3 Production Frontend Build (`npm run build`)
- **Command**: `npm run build` (`vite build`)
- **Exit Code**: **`0`** (`built in 3.91s`, `2267 modules transformed`)
- **Outputs**:
  - `dist/index.html`: `1.48 kB` (gzip `0.64 kB`)
  - `dist/assets/index-DAE0QGsz.css`: `85.83 kB` (gzip `18.05 kB`)
  - `dist/assets/index-BL2hkFN3.js`: `1,853.89 kB` (gzip `458.67 kB`)
- **Warnings**:
  - Vite emits chunk-size warning: `[plugin builtin:vite-reporter] (!) Some chunks are larger than 500 kB after minification` (`index-BL2hkFN3.js` bundles React, Three.js, Lightweight-Charts, Lucide icons, and Motion in one chunk without code splitting).

### 3.4 Electron Main Bundle (`npm run electron:build-main`)
- **Command**: `npm run electron:build-main`
- **Exit Code**: **`0`** (`Done in 681ms`)
- **Output & Warnings**:
  - `dist-electron/main.cjs`: **`3.3mb ⚠️`** (esbuild size warning icon emitted because all of `server/*`, `@google/genai`, `express`, `ws`, and `dotenv` are bundled into `main.cjs`).

---

## 4. Untested / `UNVERIFIED` Runtime Surfaces

Because Phase 0 is strictly read-only and this Linux container has no Binance API keys, no Gemini API key, no macOS 26 / Apple Silicon SDK, and no Electron desktop display/packager run:
1. **Live & Testnet Binance Execution**: Signed HTTP orders, `STOP_MARKET`/`TAKE_PROFIT_MARKET` trigger behavior on live Binance Futures (`LastPrice` vs `MarkPrice`), and live `BinancePrivateStream` are `UNVERIFIED` against the real exchange.
2. **Live Google Gemini API**: Real HTTP calls via `@google/genai` (`gemini-3.5-flash-lite` / `gemini-4-*`), structured schema adherence, thinking config, and quota behavior are `UNVERIFIED`.
3. **Native Apple Intelligence Addon (`native/apple-intelligence`)**: Cannot compile or execute on Linux; native `xcodebuild` / `node-gyp` build, Swift `FoundationModels` behavior, and libuv semaphore concurrency are `UNVERIFIED`.
4. **Electron Desktop Runtime & macOS Installer**: `electron:dev` and `electron:build:mac` (`electron-builder --mac` DMG/zip + `asarUnpack` native addon loading) are `UNVERIFIED`.
5. **Frontend Automated Tests & Runtime UI**: Zero Vitest/React Testing Library/Playwright tests exist inside the repository's `tests/` folder; runtime browser rendering, WebGL (`CaliTerrain`), and WS UI updates were not executed in Phase 0.
6. **Legacy `/stream` SSE & `GET /api/strategy`**: Neither has automated test coverage; `/api/strategy` returns a broken empty `choices: {}`.
