# Functional Audit

> **SUPERSEDED HISTORICAL AUDIT — not current verification.**
> Findings in this early audit may have been repaired or superseded. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

This audit catalogs confirmed defects, incomplete integrations, placeholders, legacy/dead code, and documentation-vs-code drift found by direct source inspection across `server/*`, `src/*`, `electron/*`, `native/*`, `tests/*`, and repository documentation.

---

## 1. Confirmed Defects & Logic Mismatches

### 1.1 `return_distribution` Calibrated Weight Computed, Ignored in Decisions, and Omitted from Validation Calibration Report
- **Files**: `server/engine.ts:370-371`, `server/engine.ts:1384-1387`, `server/engine.ts:2724-2745`, `server/engine.ts:3923-3948`
- **Root Cause**:
  1. `Engine.fitCalibrator()` computes `calibrator.weights.return_distribution`, yet `decide()` (`lines 1384-1387`) computes `expMoveInD` directly from uncalibrated `usedParsed.return_distribution.probs` instead of blending with `base.return_distribution` using `weights.return_distribution` (unlike `long_bracket`, `short_bracket`, `direction`, and `big_move`).
  2. Constructor / calibrator initialization (`lines 370-371`) pre-populates `weights.long_bracket` and `weights.short_bracket` keys that `fitCalibrator()` sets redundantly (`lines 2738-2739`) even though blending uses `weights.bracket`.
  3. `computeValidation().calibration.report` (`lines 3923-3948`) builds summary rows for `long_bracket`, `short_bracket`, `direction`, `big_move`, and `mean_reversion`, omitting `return_distribution` even though `model_quality.return_distribution` is calculated.

### 1.2 `GET /api/strategy` Returns Empty Choices Stub
- **File**: `server/app.ts:664-676`
- **Root Cause**: `GET /api/strategy` hardcodes `choices: {}` (`line 673`) instead of reading choice arrays from `STRATEGY_FIELDS` / `STRATEGY_CHOICES`. Currently masked in the UI because `StrategyModal.tsx` defines its own static choice lists locally (`CHOICE_LABELS` / radio groups), risking divergence if API consumers rely on `/api/strategy`.

### 1.3 Hedge Mode Multi-Position Tracking Gap in `Engine`
- **Files**: `server/binancePrivate.ts`, `server/engine.ts:762`, `server/engine.ts:2375-2445`
- **Root Cause**: `BinancePrivateClient` explicitly handles Hedge Mode (`dualSidePosition` and `positionSide: "LONG" | "SHORT"`), allowing simultaneous long and short exchange positions on the same symbol. However, `Engine` keys `posBySym` (`reconcileWithExchange`) and `closePosition(symbol)` solely by `symbol`, assuming at most one position per symbol.

### 1.4 Legacy Bybit Stream Payload Parsing in `Engine.onWallet` / `Engine.onExecution`
- **File**: `server/engine.ts:642-700`
- **Root Cause**: `onWallet` reads `acct.coin`, `c.availableToWithdraw`, `acct.totalPerpUPL`, and `usdt.unrealisedPnl` (`lines 645-649`); `onExecution` reads `ex.execFee` and `ex.closedSize` (`lines 662-663, 686`). While `BinancePrivateStream` translates `ACCOUNT_UPDATE` and `ORDER_TRADE_UPDATE` into compatible structures inside `binancePrivate.ts`, leftover Bybit field names (`coin`, `availableToWithdraw`, `totalPerpUPL`, `closedSize`, `execFee`) couple `Engine` to a legacy schema rather than typed Binance private-stream payloads.

### 1.5 Default Model Budget Triggers Free-Tier Overrun Warning Out of the Box
- **Files**: `server/config.ts:69`, `server/config.ts:387`, `server/app.ts:942-955`
- **Root Cause**: `GEMINI_MODELS` assigns `gemini-3.5-flash-lite` (the default model) a conservative `maxRph: 60`, while `Settings` sets `kairos_max_requests_per_hour` default to `100` (`CTB_KAIROS_MAX_RPH` fallback). As a result, a fresh instance with default settings starts above the model's free-tier ceiling, while `POST /api/symbols` uses the model cap formula to constrain symbol changes.

### 1.6 `saveEnv()` Silently Skips Writes When Only Secret Keys Are Updated
- **File**: `server/config.ts:247-268`
- **Root Cause**: `saveEnv()` filters out keys in `SECRET_ENV_KEYS` and returns immediately if `clean` is empty. Callers expecting `saveEnv()` to sync secret changes get a no-op (secrets are persisted exclusively through `defaultVault.setMany()`). Also contradicts `README.md:73-74`, which states keys are written to both the encrypted vault and `.env`.

### 1.7 Apple Intelligence Native Link Invalid Under `npm`
- **Files**: `package.json:52`, `node_modules/apple-intelligence-native`, `bun.lock`
- **Root Cause**: Dependencies appear to have been installed with `bun` (`bun.lock` exists; no `package-lock.json`), copying `native/apple-intelligence` into `node_modules/apple-intelligence-native` as a normal directory instead of a symlink. Running `npm ls --depth=0` reports `ELSPROBLEMS` (`apple-intelligence-native@0.1.0 invalid: "file:native/apple-intelligence"`). Additionally, `native/apple-intelligence/scripts/install.js` has no `node_modules` directory inside `native/apple-intelligence/` (relying on hoisted `node_modules/node-addon-api`).

### 1.8 Blocking Swift Semaphore on Libuv Worker Pool Thread
- **Files**: `native/apple-intelligence/src/addon.m`, `native/apple-intelligence/src/AppleIntelligence.swift`
- **Root Cause**: `addon.m` dispatches native calls via `napi_create_async_work` onto libuv's default worker pool (default 4 threads total in Node), while the Swift bridge blocks that worker thread synchronously with `DispatchSemaphore` for up to `timeoutSeconds` (`5s–300s`). High concurrency (`kairos_concurrency`) or stalled generations on macOS could starve Node's libuv threadpool (affecting DNS/fs operations).

---

## 2. Unfinished Features & Placeholders

### 2.1 Unimplemented Validation Metrics (`impact_proxy_bp` & `markout_bp_after_entry`)
- **Backend**: `server/engine.ts:3906-3907` hardcodes:
  ```ts
  impact_proxy_bp: null,
  markout_bp_after_entry: {},
  ```
- **Frontend**: `src/components/ValidVisuals.tsx:575-635` already implements full SVG rendering for markout horizons (`1m`..`120m`) and conditional rendering of `Impact proxy` in the Execution Quality panel. Because backend outputs never populate these fields, both visualizations remain permanently empty/hidden.

### 2.2 Disabled Flip-Alert Button in 3D Readings Panel
- **File**: `src/components/CaliTerrain.tsx:542`
- **Detail**: `<button className="mini" disabled data-tip="Alerts on a flip are not built yet"><Bell size={12} /> Alert</button>` is visibly rendered in `ReadingPanel` in a permanently disabled placeholder state.

### 2.3 Unused Ensemble Config Option (`ensemble` / `CTB_ENSEMBLE`)
- **Files**: `server/config.ts:351,434,644,670`, `server/app.ts:690`
- **Detail**: Parsed as comma-separated array from `CTB_ENSEMBLE`, included in `Settings.publicView()` and `Settings.strategyView()`, and updatable via `POST /api/strategy`, yet completely ignored by `Engine` and `ModelClient`, and absent from `StrategyModal.tsx`.

### 2.4 Tailwind Vite Plugin Installed Without CSS Utility Import
- **Files**: `package.json:48,73`, `vite.config.ts:11`, `src/globals.css`
- **Detail**: `@tailwindcss/vite` and `tailwindcss` v4 are registered in `vite.config.ts`, but `src/globals.css` contains zero `@import "tailwindcss";` directive and uses 2,603 lines of handwritten CSS classes instead.

### 2.5 Unconsumed SSE Endpoint (`GET /stream`)
- **File**: `server/app.ts:976-990`
- **Detail**: Authenticated Server-Sent Events endpoint maintained in `app.ts` with a 25-second heartbeat (`res.write(...)`), while the frontend relies exclusively on `/ws` WebSockets + REST polling (`src/lib/data.ts`).

### 2.6 Notification Architecture & Label Hardcoding
- **Files**: `src/lib/notifications.ts:169`, `src/components/MacOSToasts.tsx:115`, `electron/main.ts`
- **Detail**:
  1. "macOS Notifications" are purely browser-local floating React toasts + Web Audio API chimes; `electron/main.ts` provides no IPC bridge, preload script, or native `Notification` integration.
  2. `notifications.ts:169` hardcodes `tag: "GEMINI SIGNAL"` even when the `apple` provider produces the signal, and `MacOSToasts.tsx:115` hardcodes `"CALIBRAIN"` instead of the active `"AI Harness"` / configured model provider name.

---

## 3. Legacy Remnants, Dead Code & Framework Artifacts

| Category | Location | Details |
|---|---|---|
| Legacy Bybit References | `public/venue-bybit.svg` | File still present on disk despite `CALIBRAIN_IMPROVEMENT_REPORT.md` stating replacement. |
| Legacy Bybit Route & Fields | `server/app.ts:831-836`, `server/config.ts:518-525,623` | Exposes `bybit`, `bybit_venues`, `/api/keys/bybit`, `bybit_api_key`, `bybit_keys_configured`. |
| Legacy UI Bybit Fallbacks | `src/components/KeysModal.tsx:231,233,692`, `src/components/ConfigModal.tsx:113,293` | Reads `keys?.bybit_venues` / `k?.bybit` fallbacks after Binance fields. |
| Dead Modal Restart Branches | `src/components/KeysModal.tsx:279-283`, `src/components/Modals.tsx:279,283,298-301` | UI handles `if (r?.restarting) waitForRestart(...)`, whereas `POST /api/config` and `POST /api/symbols` (`server/app.ts`) always hot-reload in place (`restarting` is never returned). `UniverseModal` (`Modals.tsx:360`) explicitly acknowledges hot-reloading without restart. |
| Next.js Directives in Vite App | `src/components/*.tsx`, `src/lib/notifications.ts`, `src/components/ui.tsx:83` | Top-of-file `"use client";` directives and `// eslint-disable-next-line @next/next/no-img-element` remain from a Next.js template/migration; Vite ignores them, and there is no ESLint config. |
| Write-Only SQLite `trades` & `events` Mirrors | `server/db.ts:68-140`, `server/persistence.ts` | `syncSnapshotToDb()` upserts and caps 2,000 trades and 5,000 events into normalized SQLite tables on every snapshot save, but zero `SELECT` queries ever read from `trades` or `events`. |

---

## 4. Documentation vs Implementation Drift

1. **`CALIBRAIN_GEMINI_AUTOTRADE_SYNC_REPORT.md` Ghost Contract**:
   - Claims `server/signalContract.ts`, `TradingSignal`, `ExecutionRecord`, `ExecutionState`, and `validateSignalContract` exist (`lines 8-11, 31`). **None of these exist in the repository.**
   - Claims `WORKING_TYPE = MARK_PRICE` (`line 24`). In reality, `CTB_TPSL_TRIGGER` defaults to `"LastPrice"` (`server/config.ts:405`), mapping to `CONTRACT_PRICE` unless changed.
   - Claims dashboard explicitly renders four status machines (`GEMINI SIGNAL`, `AUTO TRADE`, `EXCHANGE`, `POSITION`) (`line 37`). In reality, the UI shows `BotBadge` / `SignalTag` (`TopBar.tsx`), `VenueChip`, `Reconciliation` tag, and `Account` positions panel.
2. **`README.md` Omissions & Stale Claims**:
   - Omits the entire **Apple Intelligence** provider (`apple`, `server/appleIntelligence.ts`, `native/apple-intelligence/`, `/api/apple-intelligence/*`, `/api/keys/apple/test`) from Stack, Server Files, Model Configuration, and Setup sections.
   - States (`line 74`) that API keys are written to `.env` alongside the encrypted vault, whereas `saveEnv()` intentionally skips `SECRET_ENV_KEYS` and `POST /api/keys/*` writes secrets only to `SecretVault`.
   - Lists `npm install` (`line 36`), whereas the repository tracks `bun.lock` with no `package-lock.json`.
   - Cites "Node 24 is what this repo was tested on" (`line 28`) and omits the `npm` `"test"` script (manual `npx tsx --test tests/*.test.ts`).
3. **`CALIBRAIN_IMPROVEMENT_REPORT.md` Stale Claims**:
   - Claims `/venue-bybit.svg` was replaced (`line 55`), but `public/venue-bybit.svg` still exists in `public/`.
   - Reports `16/16` passing tests (`lines 13, 86`), whereas the expanded suite now has `36` tests across 5 files (with `appleModel.test.ts` added later).
4. **`walkthrough.md` Stale Auth Note**:
   - Mentions WebSocket `/ws?token=` auth (`line 14`), whereas both client (`src/lib/data.ts`) and security tests (`tests/securityApi.test.ts:375`) use `Sec-WebSocket-Protocol: cbauth.<base64url>` (`README.md:143`), keeping `?token=` only as a legacy server fallback (`server/auth.ts`).
