# Prioritized Repair Plan

Do **not** begin executing these phases until explicitly approved. Each phase preserves existing application functionality, UI architecture, and persisted user data.

---

## Priority P0 — Trading Correctness, Calibration & Data Integrity

### P0.1 Calibrate `return_distribution` at Decision Time & Include in Validation Report
- **Files**: `server/engine.ts` (`fitCalibrator`, `decide`, `computeValidation`)
- **Root Cause**: `weights.return_distribution` is fit in `fitCalibrator()`, yet `decide()` evaluates `expMoveInD` using uncalibrated `usedParsed.return_distribution.probs`, and `computeValidation().calibration.report` omits the `return_distribution` row. Also `calibrator.weights` initializes unused `long_bracket`/`short_bracket` keys.
- **Planned Fix**:
  1. Add a helper (e.g., `blendDistribution(probs, baseProbs, w)`) weighted by `calibrator.weights.return_distribution` and apply it inside `decide()` alongside `blendBracket`/`blendBinary`.
  2. Include `return_distribution` in `computeValidation().calibration.report`.
  3. Clean up redundant `long_bracket`/`short_bracket` weight keys while maintaining backward compatibility when loading older persisted `calibrator` objects.
- **Verification**: Add assertions in `tests/persistenceAndReconcile.test.ts` verifying calibrated blending shifts `expMoveInD` toward climatology when weight < 1 and `validation.calibration.report` includes `return_distribution`.

### P0.2 Support Full Multi-Side Lifecycle for Hedge Mode (`dualSidePosition`)
- **Files**: `server/engine.ts` (`reconcileWithExchange`, `closePosition`, `onPosition`, `onExecution`), `tests/persistenceAndReconcile.test.ts`
- **Root Cause**: `posBySym` and `closePosition(symbol)` assume one position per symbol, conflicting with Hedge Mode (`LONG` + `SHORT` simultaneous positions) supported in `BinancePrivateClient`.
- **Planned Fix**: Key internal exchange position maps by `${symbol}:${positionSide}` (`BOTH`, `LONG`, `SHORT`) with one-way fallback, and accept optional `positionSide` in `closePosition` / `POST /api/close`.
- **Verification**: Add Hedge Mode simultaneous `LONG` + `SHORT` reconciliation and targeted close unit tests.

### P0.3 Align Default Hourly Model Budget with Default Model Free-Tier Cap
- **Files**: `server/config.ts` (`Settings` default `kairos_max_requests_per_hour`)
- **Root Cause**: `gemini-3.5-flash-lite` `maxRph` is `60`, while `CTB_KAIROS_MAX_RPH` defaults to `100`, triggering an immediate startup warning on fresh setups.
- **Planned Fix**: Align default fallback (e.g., `60` when provider is `gemini` free-tier default, or clear non-contradictory paid-tier override handling) without overriding existing user-saved DB values.
- **Verification**: Verify clean default startup diagnostics and `/api/symbols` RPH calculations in `tests/securityApi.test.ts`.

---

## Priority P1 — Contract Fixes, Incomplete Features & Persistence Consistency

### P1.1 Implement Execution Impact Proxy (`impact_proxy_bp`) & Markout Curve (`markout_bp_after_entry`)
- **Files**: `server/engine.ts` (`computeValidation`), `src/components/ValidVisuals.tsx`, `tests/persistenceAndReconcile.test.ts`
- **Root Cause**: `engine.ts:3906-3907` hardcodes `null` / `{}` while `ValidVisuals.tsx` renders full UI charts for both.
- **Planned Fix**: Compute entry fill slippage/impact distribution (`fill_price` vs `decision_price` adjusted for side) and `1m/5m/15m/30m/60m/120m` post-entry markouts from stored trade records + `MarketStore` klines (explicitly returning `null` / empty per horizon when bars are unavailable rather than fabricating zeroes).
- **Verification**: Unit test impact & markout computations against synthetic closed trades and bar series.

### P1.2 Fix `GET /api/strategy` Choice Metadata & Validate `StrategyModal` Sync
- **Files**: `server/app.ts:673`, `server/config.ts`, `tests/securityApi.test.ts`
- **Root Cause**: `GET /api/strategy` returns `choices: {}`.
- **Planned Fix**: Populate `choices` directly from `STRATEGY_FIELDS` metadata in `server/config.ts`, and consume or validate against `STRATEGY_FIELDS` in `StrategyModal.tsx`.

### P1.3 Resolve or Remove Unwired `ensemble` Config (`CTB_ENSEMBLE`) & Unused `/stream` SSE Route
- **Files**: `server/config.ts`, `server/app.ts`
- **Root Cause**: `ensemble` (`CTB_ENSEMBLE`) has no execution/blending implementation anywhere in `ModelClient`/`Engine`; `/stream` SSE has zero consumers.
- **Planned Fix**: Decide with owner whether to implement multi-model ensembling in `ModelClient` or deprecate/remove `ensemble` from `Settings` & `/api/strategy`; verify whether `/stream` SSE should remain for external CLI consumers (and add tests/docs) or be removed.

### P1.4 Audit & Align SQLite Read/Write Role (`trades` / `events`)
- **Files**: `server/db.ts`, `server/persistence.ts`
- **Root Cause**: Normalized `trades` and `events` tables are continuously populated on disk (`syncSnapshotToDb`), yet never queried on startup recovery or analytics pagination.
- **Planned Fix**: Either add indexed SQLite read fallback/query capability for historical trades/events beyond JSON snapshot caps, or document/simplify the mirror to avoid redundant DB write overhead on every state flush.

### P1.5 Address `CaliTerrain` Disabled Flip-Alert Placeholder & Toast Branding
- **Files**: `src/components/CaliTerrain.tsx:542`, `src/lib/notifications.ts:169`, `src/components/MacOSToasts.tsx:115`, `electron/main.ts`
- **Root Cause**: `Alert` button in `ReadingPanel` is permanently disabled (`"Alerts on a flip are not built yet"`); toast labels hardcode `"GEMINI SIGNAL"` and `"CALIBRAIN"` even when `apple` provider or `"AI Harness"` branding is active; Electron lacks real native Notification Center bridge.
- **Planned Fix**:
  1. Either implement client/server flip-alert notifications for `ReadingPanel` or cleanly hide/remove the disabled placeholder button.
  2. Derive notification app title (`AI Harness`) and provider tag (`APPLE SIGNAL` vs `GEMINI SIGNAL`) dynamically from active settings/decision metadata.
  3. Optionally expose an Electron `contextBridge` preload (`notification` / `fullscreen`) so desktop notifications integrate cleanly with macOS Notification Center when running in Electron.

---

## Priority P2 — Legacy Bybit, Next.js & Dead Code Cleanup

### P2.1 Remove Remaining Bybit Legacy Artifacts
- **Files**: `public/venue-bybit.svg`, `server/app.ts` (`/api/keys/bybit`, `bybit`, `bybit_venues`), `server/config.ts` (`bybit_api_key`, `bybit_api_secret`, `bybit_keys_configured`), `server/engine.ts` (`onWallet`/`onExecution` legacy keys), `src/components/KeysModal.tsx`, `src/components/ConfigModal.tsx`, `server/binancePrivate.ts` (verify internal emitted field names match Binance types).
- **Planned Fix**: Standardize private-stream wallet/execution payloads to strict TypeScript interfaces, remove `public/venue-bybit.svg` and UI `bybit` fallbacks, and deprecate `/api/keys/bybit` cleanly after checking test compatibility.

### P2.2 Remove Stale Framework & Restart Polling Artifacts
- **Files**: `src/components/*.tsx`, `src/lib/notifications.ts`, `src/components/ui.tsx:83`, `src/components/KeysModal.tsx:279-283`, `src/components/Modals.tsx:279-301`
- **Planned Fix**:
  1. Remove unused `"use client";` directives and `@next/next/no-img-element` comment (since Vite SPA is used).
  2. Remove dead `if (r?.restarting)` polling code and `restarting` state from `KeysModal` and `UniverseModal` (`POST /api/config` and `POST /api/symbols` always hot-reload in place).

### P2.3 Reconcile Tailwind Configuration vs Custom Stylesheet
- **Files**: `package.json`, `vite.config.ts`, `src/globals.css`
- **Planned Fix**: Either keep 100% pure custom CSS and remove unused `@tailwindcss/vite` / `tailwindcss` / `autoprefixer` dependencies, or add `@import "tailwindcss";` intentionally if utility classes will be used.

---

## Priority P3 — Dependency Health, Native Addon Concurrency, Build & Docs

### P3.1 Fix Package Lockfile & `apple-intelligence-native` Invalid Dependency Link
- **Files**: `package.json`, `package-lock.json` / `bun.lock`, `native/apple-intelligence/`
- **Root Cause**: `npm ls --depth=0` fails (`ELSPROBLEMS`) due to non-symlinked `node_modules/apple-intelligence-native`; `package-lock.json` is absent despite `README.md` specifying `npm install`; `package.json` lacks a `"test"` script.
- **Planned Fix**:
  1. Standardize package manager (generate `package-lock.json` via proper `npm install` symlink or document `bun` explicitly and align README).
  2. Add `"test": "tsx --test tests/*.test.ts"` to `package.json`.
  3. Clean up `native/apple-intelligence` async execution so Swift tasks do not block Node's shared 4-thread libuv pool (e.g., use a dedicated native GCD queue + `napi_threadsafe_function` callback instead of `DispatchSemaphore` inside `napi_create_async_work`).

### P3.2 Vite Bundle Splitting & Electron Main Packaging Verification
- **Files**: `vite.config.ts`, `package.json`
- **Planned Fix**: Add Vite `build.rolldownOptions` / dynamic imports for heavy visualization dependencies (`three`, `lightweight-charts`, `EvalView`/`ValidView`) to address the 1.85 MB single-chunk warning; test `electron:dev` and `electron:build:mac` on target macOS hardware.

### P3.3 Synchronize Documentation with Actual Codebase
- **Files**: `README.md`, `walkthrough.md`, legacy report files (`CALIBRAIN_GEMINI_AUTOTRADE_SYNC_REPORT.md`, `CALIBRAIN_IMPROVEMENT_REPORT.md`)
- **Planned Fix**: Update `README.md` to document Apple Intelligence (`apple` provider, endpoints, requirements), correct secret persistence docs (vault only, not `.env`), align package manager instructions, add `"test"` script, and archive or annotate historical audit reports (`CALIBRAIN_GEMINI_AUTOTRADE_SYNC_REPORT.md`) so the non-existent `server/signalContract.ts` claim does not mislead maintainers.

---

## Phase Gate
Phase 0 discovery and baseline verification are complete. **Awaiting instructions before initiating Phase 1 repairs.**
