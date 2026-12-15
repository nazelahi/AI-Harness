# Complete Feature Inventory

> **SUPERSEDED HISTORICAL INVENTORY — not current verification.**
> Earlier counts and implementation notes are out of date. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

Classification legend (strict):
- `FULLY_IMPLEMENTED`: Complete end-to-end implementation verified in source (UI/API/engine/persistence where applicable), though live external endpoints may still require runtime integration testing.
- `PARTIALLY_IMPLEMENTED`: Core flow exists, but key branches, metrics, UI controls, or persistence links are incomplete or bypassed.
- `UI_ONLY`: Visual/UI rendering exists, but backend computation outputs null/empty or lacks server-side backing.
- `PLACEHOLDER`: Explicit stub, disabled control, or static non-functional element.
- `BROKEN`: Logic or configuration fails contract, causes silent mismatch, or fails validation checks (`npm ls`, route contract, etc.).
- `MISSING`: Documented or expected capability absent from the codebase.
- `UNVERIFIED`: Implementation exists in code, but relies on external runtime hardware/OS/APIs (live exchange, live Gemini, macOS 26 Apple Intelligence, Electron `.dmg` runtime, browser visual layout) that cannot be executed or were mocked in tests.

---

## 1. Market Data & Exchange Integration

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Binance USDⓈ-M Futures Public REST & WS Feed | `FULLY_IMPLEMENTED` | `server/binancePublic.ts`, `server/store.ts` | Restores exchangeInfo (`PERPETUAL` + `TRADIFI_PERPETUAL`), klines (`1m`–`4h`), order book snapshots, OI, funding, aggTrade, forceOrder, depth, markPrice, kline WS streams with gap detection and closed-bar immutability (covered by `tests/marketAndQuant.test.ts`; live Binance network `UNVERIFIED` in offline audit). |
| Symbol Universe & Dynamic Watchlist Hot-Reload | `FULLY_IMPLEMENTED` | `server/binancePublic.ts`, `server/app.ts` (`/api/universe`, `/api/symbols`), `src/components/Modals.tsx` | Searches perpetual contracts, enforces `MAX_SYMBOLS`, blocks removing symbols with open bot trades, computes RPH budget, and hot-reloads feeds without restarting. |
| Binance Futures Signed Execution & Precision Filters | `FULLY_IMPLEMENTED` | `server/binancePrivate.ts`, `tests/binancePrivate.test.ts` | Signs HMAC-SHA256 requests, enforces `LOT_SIZE` / `MARKET_LOT_SIZE` / `PRICE_FILTER` / `MIN_NOTIONAL`, translates Market/Limit/PostOnly/`reduceOnly`/Hedge `positionSide`, prevents duplicate orders via `clientOrderId`. Live exchange fills remain `UNVERIFIED` without keys. |
| Protective Orders (`STOP_MARKET` / `TAKE_PROFIT_MARKET`) & Verification | `FULLY_IMPLEMENTED` | `server/binancePrivate.ts` (`placeProtectiveOrders`, `setTradingStop`), `server/engine.ts` | Queries `/fapi/v1/openOrders` after placement, leaves old SL intact until new stop verifies, triggers emergency close + `haltTrading()` if unprotected. |
| Hedge Mode (`dualSidePosition`) Full Lifecycle Support | `PARTIALLY_IMPLEMENTED` | `server/binancePrivate.ts`, `server/engine.ts` (`closePosition`, `reconcileWithExchange`) | `BinancePrivateClient` supports `positionSide` (`LONG`/`SHORT`) per order, but `Engine` indexes `posBySym` purely by `symbol` (`engine.ts:762, 2375`), assuming at most one active position per symbol. |
| Binance Private User Data Stream (`listenKey`) | `PARTIALLY_IMPLEMENTED` | `server/binancePrivate.ts`, `server/engine.ts:642-702` | `BinancePrivateStream` handles 25m renewal, `listenKeyExpired`, ping/pong watchdog, and backoff; however `Engine.onWallet` (`645-649`) and `onExecution` (`662-686`) still mix legacy Bybit fields (`acct.coin`, `availableToWithdraw`, `totalPerpUPL`, `execFee`, `closedSize`) alongside Binance fields. |
| Startup Exchange Reconciliation & Auto-Pause | `FULLY_IMPLEMENTED` | `server/engine.ts` (`reconcileWithExchange`), `tests/persistenceAndReconcile.test.ts` | Blocks automation (`reconciliationPending`) until local open/opening trades reconcile against Binance positions/orders/userTrades; detects external trades and halts on orphans or mismatches. |
| External (Manual) Exchange Position Tracking | `FULLY_IMPLEMENTED` | `server/engine.ts`, `src/components/Monitor.tsx` | Surfaces manually opened positions as external if they already carry an active stop order; halts trading if an unstopped manual position exists. |
| Live / Testnet Venue Switching & Typed Confirmation | `FULLY_IMPLEMENTED` | `server/app.ts`, `server/config.ts`, `src/components/KeysModal.tsx`, `src/components/ConfigModal.tsx` | Enforces `"ENABLE LIVE FUTURES"` + `confirm_live: true`, no open bot trades, saved target-venue credentials, and disables automation on switch. |
| Legacy Bybit Adapter Removal | `PARTIALLY_IMPLEMENTED` | `server/app.ts:831-836`, `server/config.ts:518-525,623`, `public/venue-bybit.svg`, `src/components/KeysModal.tsx`, `src/components/ConfigModal.tsx` | Core execution migrated to Binance, but `/api/keys/bybit` route alias, `bybit_venues` / `bybit_api_key` getters, `onWallet`/`onExecution` fields, UI fallbacks, and `public/venue-bybit.svg` remain. |

---

## 2. Quantitative Engine, Calibration & Validation

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Multi-Timeframe Technical Indicators (`EMA`, `RSI`, `ATR`, `ADX`, `BB`) | `FULLY_IMPLEMENTED` | `server/quant.ts`, `src/lib/indicators.ts`, `tests/marketAndQuant.test.ts` | Closed-bar indicator calculations shared semantically across server state snapshot and client chart overlays. |
| Order-Flow & Microstructure State Snapshot (`buildLiveState`) | `FULLY_IMPLEMENTED` | `server/quant.ts`, `server/store.ts` | Computes rolling `5m`/`15m`/`60m` taker flow, liquidation totals, `spread_bp` (`null` when book empty), `<=10bp` depth, OI deltas, funding, BTC cross-market context. |
| Volatility / Fixed Brackets & Cost Model | `FULLY_IMPLEMENTED` | `server/quant.ts`, `server/config.ts` | Supports volatility-scaled (`vol`) and fixed brackets, cost floor (`max_cost_to_tp_r`), auto-horizon extension, maker/taker fees, and exit slippage modeling. |
| Expected Value (`EV`) & Execution Gates | `FULLY_IMPLEMENTED` | `server/quant.ts` (`bracketEv`), `server/engine.ts` (`decide`) | Computes fee/slippage-adjusted `ev_long_r` and `ev_short_r`, enforces strict gates (edge, setup quality, margin, liquidity, caps, drift, big move, validation). |
| Probability Calibration Fitting (`bracket`, `direction`, `big_move`) | `FULLY_IMPLEMENTED` | `server/engine.ts` (`fitCalibrator`, `fitWeightFor`, `decide`) | Optimizes model-vs-climatology blend weights on labelled decisions and blends `long_bracket`, `short_bracket`, `direction`, and `big_move`. |
| `return_distribution` Calibration Fitting vs Runtime Blending | `PARTIALLY_IMPLEMENTED` | `server/engine.ts:370-371, 1384-1387, 2683-2745, 3923-3948` | `fitCalibrator()` computes `weights.return_distribution` and stores unused `long_bracket`/`short_bracket` properties, while `decide()` (`1384`) uses raw uncalibrated `usedParsed.return_distribution.probs`, and `validation.calibration.report` (`3923-3948`) omits `return_distribution`. |
| Model Quality, Calibration, Consistency Probes & Drift Evaluation | `FULLY_IMPLEMENTED` | `server/engine.ts` (`computeMetrics`, `computeValidation`), `src/components/Validation.tsx`, `src/components/EvalVisuals.tsx` | Computes Brier/RPS skill scores, reliability curves, PIT quintiles, repeat/mirror probe consistency, temporal drift (`drift_action`), walk-forward stability, and breakdowns by hour/session/regime/event. |
| Realized Execution Impact Proxy (`impact_proxy_bp`) | `UI_ONLY` | `server/engine.ts:3906`, `src/components/ValidVisuals.tsx:634` | UI conditionally renders `Impact proxy`, while backend hardcodes `impact_proxy_bp: null`. |
| Post-Entry Markout Curve (`markout_bp_after_entry`) | `UI_ONLY` | `server/engine.ts:3907`, `src/components/ValidVisuals.tsx:575-620` | `ValidVisuals.tsx` renders an SVG markout horizon plot (`1m..120m`), while backend hardcodes `markout_bp_after_entry: {}`. |
| Canonical Signal Contract (`server/signalContract.ts`) | `MISSING` | `CALIBRAIN_GEMINI_AUTOTRADE_SYNC_REPORT.md:8-11` | Documented as implemented in audit report, but `server/signalContract.ts` and `TradingSignal`/`ExecutionState` types do not exist in the codebase. |

---

## 3. AI Model Integrations (Gemini & Apple Intelligence)

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Google Gemini Structured Classification (`ModelClient`) | `FULLY_IMPLEMENTED` | `server/modelClient.ts` (`callGeminiOnce`, `ask`), `server/quant.ts` | Calls `@google/genai` with JSON schema output, `ThinkingLevel.LOW` for `gemini-4-*`, single-call & `503`/`429` fallback to `gemini-3.5-flash-lite`, retries, hourly rate budget (`RateBudget`), and prompt construction. Live API execution `UNVERIFIED` without key. |
| Gemini News Catalyst Analysis | `FULLY_IMPLEMENTED` | `server/contextFeed.ts`, `server/modelClient.ts` (`analyzeNewsHeadlines`) | Fetches RSS + Fear & Greed + macro/cross-asset feeds and scores catalysts into structured symbols/direction/regime JSON. |
| Multi-Model Ensemble (`ensemble` / `CTB_ENSEMBLE`) | `PLACEHOLDER` | `server/config.ts:351,434,644,670`, `server/app.ts:690` | Parsed from `CTB_ENSEMBLE`, stored on `Settings`, returned by `/api/strategy`, accepted on `POST /api/strategy`, but never invoked in `ModelClient`/`Engine` and omitted from `StrategyModal`. |
| Model Hourly Budget vs Default Gemini Free-Tier Cap | `PARTIALLY_IMPLEMENTED` | `server/config.ts:69,387`, `server/app.ts:942-955` | Default model `gemini-3.5-flash-lite` defines `maxRph: 60`, while `kairos_max_requests_per_hour` defaults to `100`, creating a startup over-budget warning until lowered or paid key declared. |
| Apple Intelligence Backend Orchestration & Fallback | `FULLY_IMPLEMENTED` | `server/appleIntelligence.ts`, `server/modelClient.ts`, `server/app.ts` | Provides `apple` provider option, partial-answer merge across JSON retries, fallback to Gemini when key exists, `/api/apple-intelligence/status|generate`, and `/api/keys/apple/test` (verified via mocked `tests/appleModel.test.ts`). |
| Apple Intelligence Native macOS 26 `FoundationModels` Addon | `UNVERIFIED` | `native/apple-intelligence/*` (`AppleIntelligence.swift`, `AppleIntelligenceBridge.m`, `addon.m`, `binding.gyp`, `scripts/install.js`) | Compiles only on macOS (`darwin`) with Xcode macOS 26 SDK + `FoundationModels` + Apple Silicon; gracefully skipped on Linux container. Note `AppleIntelligence.swift` uses `DispatchSemaphore` on libuv worker thread (`addon.m`). |
| Apple Intelligence Native `npm` Package Link | `BROKEN` | `package.json:52`, `node_modules/apple-intelligence-native` | `npm ls --depth=0` exits with `ELSPROBLEMS` (`apple-intelligence-native@0.1.0 invalid: "file:native/apple-intelligence"`) because `node_modules/apple-intelligence-native` is a copied directory rather than a symlink. |

---

## 4. Persistence, Security & Auth

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Atomic JSON State Persistence (`.tmp` + `.bak` + Recovery) | `FULLY_IMPLEMENTED` | `server/persistence.ts`, `tests/persistenceAndReconcile.test.ts` | Writes `.data/harness-state.json` via `fsyncSync` + `.bak` rotation, validates schema, preserves `.corrupt.<ts>`, and recovers from backup. |
| SQLite Dual-Write & Normalized `trades` / `events` Tables | `PARTIALLY_IMPLEMENTED` | `server/db.ts`, `server/persistence.ts` | `db.ts` initializes `kv_state`, `trades`, `events` via `node:sqlite`; however startup only reads `kv_state` as 3rd fallback after JSON/bak, making normalized `trades` and `events` tables write-only mirrors. |
| AES-256-GCM Secrets Vault & Redaction | `FULLY_IMPLEMENTED` | `server/secrets.ts`, `server/db.ts`, `tests/securityApi.test.ts` | Encrypts API keys in `.data/secrets.enc.json` (`0600`) + SQLite `secrets_vault` with `.master.key` (`0600`) and scrubs secrets via `redactSecrets()`. |
| `.env` Persistence for Non-Secret Settings (`saveEnv`) | `PARTIALLY_IMPLEMENTED` | `server/config.ts:247-268` | Updates `.env` for non-secret fields and DB `kv_state`, but returns early without writing when only `SECRET_ENV_KEYS` are passed (handled separately by vault). |
| Loopback Trust, Proxy Rejection & Operator PIN / Passphrase Auth | `FULLY_IMPLEMENTED` | `server/auth.ts`, `src/components/AuthGate.tsx`, `tests/securityApi.test.ts` | `scryptSync` PIN/passphrase (`4-digit` PIN or passphrase + lockout after 5 failures), HMAC `cb1.*` 12h sessions, `/claim`, `/login`, `/logout`, `/change`, CSRF header/Origin check, sliding rate limits. |

---

## 5. Backend API & Real-Time Transport

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Express REST API (`/api/*`) | `FULLY_IMPLEMENTED` | `server/app.ts` (45 REST endpoints) | Covers health, auth, diagnostics, market/monitor/perf/map, decisions/trades/runs, news, events, metrics/validation/readings/report, trading/close/kill/decide, settings/strategy/config/keys/model/universe/symbols. |
| `GET /api/strategy` Choice Metadata | `BROKEN` | `server/app.ts:673` | Returns `choices: {}` instead of exposing `STRATEGY_CHOICES` (though `StrategyModal.tsx` currently hardcodes its own local options). |
| WebSocket Live Push Hub (`/ws` with `cbauth` subprotocol) | `FULLY_IMPLEMENTED` | `server/app.ts:998-1070`, `src/lib/data.ts`, `tests/securityApi.test.ts` | Broadcasts market ticks, depth books, bars, decisions, fills, account updates, news, events, settings, and throttled `telemetry`. |
| Server-Sent Events Stream (`/stream`) | `PLACEHOLDER` | `server/app.ts:976-990` | Authenticated SSE endpoint emitting `data:` JSON snapshots on 25s heartbeat, with **zero clients/consumers** anywhere in `/src`. |

---

## 6. Frontend Views, Controls & Visualizations

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| `F1` Monitor View (Drag-Drop Panel Layout, Watchlist, Chart, Order Book, Signal, Account, Blotter, Stats) | `FULLY_IMPLEMENTED` | `src/components/Monitor.tsx`, `src/components/Charts.tsx`, `src/lib/store.ts` | Full 10-panel dashboard with drag-and-drop swap persistence in `localStorage`, Lightweight-Charts candlesticks + trade/model markers, indicators menu, depth ladder, market treemap, account + positions, stats, and decision blotter. |
| `CaliTerrain` 3D Model Probability Landscape (`Three.js` WebGL) | `FULLY_IMPLEMENTED` | `src/components/CaliTerrain.tsx` | Custom Three.js terrain, horizon cursor, probability density ridge/grid, interactive hover inspection, zoom/depth controls, and backfill trigger. |
| `CaliCells` & `CaliAshi` Model Reading Views | `FULLY_IMPLEMENTED` | `src/components/CaliCells.ts`, `src/components/CaliTerrain.tsx` | Canvas/SVG probability cell matrix and Heikin-Ashi style model reading strip. |
| `CaliTerrain` Flip Alert Button | `PLACEHOLDER` | `src/components/CaliTerrain.tsx:542` | `<button className="mini" disabled data-tip="Alerts on a flip are not built yet">` explicitly unbuilt. |
| `F2` Evaluate View & Visual Analytics | `FULLY_IMPLEMENTED` | `src/components/Views.tsx` (`EvalView`), `src/components/EvalVisuals.tsx` | Hero KPI cards, calibration reliability plots, EV bin chart, PIT histogram, per-question skill vs climatology/uniform, consistency probes, ops latency/error meters, trading equity curve, raw JSON. |
| `F3` Trades View & Run Picker | `FULLY_IMPLEMENTED` | `src/components/Views.tsx` (`TradesView`, `RunPicker`) | Multi-run selector, aggregate P&L/PF/win-rate stats, closed/open trade journal, CSV/JSON report export, decision inspector link. |
| `F4` News & Macro Catalysts View | `FULLY_IMPLEMENTED` | `src/components/Views.tsx` (`NewsView`) | Displays cross-asset quotes, Fear & Greed, Gemini/Apple-scored catalyst table, RSS headlines, and manual re-score action. |
| `F5` Log & Structured Diagnostics View | `FULLY_IMPLEMENTED` | `src/components/Views.tsx` (`LogView`) | Filterable system events and structured diagnostic categories (`feed`, `ws`, `auth`, `reconcile`, `protection`, `persistence`, `model`). |
| `F6` Validation & Edge Evidence View | `PARTIALLY_IMPLEMENTED` | `src/components/Validation.tsx`, `src/components/ValidVisuals.tsx` | Skill by UTC hour/session/regime/market-event, walk-forward, drift, and calibration weights work; impact proxy and markout curve panels remain blank due to backend `null`/`{}` stubs. |
| Modals (`Config`, `Strategy`, `Keys`, `Universe`, `Model`, `Decision`, `Help`, `Auth`) | `PARTIALLY_IMPLEMENTED` | `src/components/ConfigModal.tsx`, `StrategyModal.tsx`, `KeysModal.tsx`, `Modals.tsx` | Operational CRUD flows work, with minor dead/legacy code: `KeysModal`/`UniverseModal` poll for `r?.restarting` (never returned by hot-reloading routes), and legacy `bybit` fallbacks persist. |
| Fullscreen Panel Expansion & Escape/Popover Layering | `FULLY_IMPLEMENTED` | `src/components/ui.tsx`, `src/components/Terminal.tsx`, `src/globals.css` | 38 expandable panels with custom-event popover dismissal, ResizeObserver refitting, and mobile safe-area sizing. |
| Tailwind CSS Integration | `PLACEHOLDER` | `package.json`, `vite.config.ts:11`, `src/globals.css` | `tailwindcss` & `@tailwindcss/vite` are installed and enabled in Vite, yet `src/globals.css` lacks `@import "tailwindcss";` and styles are 100% custom CSS (2,603 lines). |

---

## 7. Desktop (Electron), Notifications & Developer Tooling

| Feature | Classification | Evidence / Files | Notes |
|---|---|---|---|
| Electron Main Process Shell (`electron/main.ts`) | `UNVERIFIED` | `electron/main.ts`, `package.json:14-44` | Bundles into `dist-electron/main.cjs` via esbuild, launches Express/Vite/WS on `127.0.0.1:0`, sets `CALIBRAIN_DATA_DIR`, manages window chrome and shutdown. Runtime desktop launch & `.dmg`/`.zip` macOS packaging unexecuted in container. |
| Electron Preload / Renderer IPC Bridge | `MISSING` | `electron/main.ts:78-82` | Uses `webContents.executeJavaScript(...)` only for `electron-fullscreen` CSS class; zero preload script or `ipcMain`/`ipcRenderer` handlers exist. |
| Native macOS Notifications | `UI_ONLY` | `src/lib/notifications.ts`, `src/components/MacOSToasts.tsx`, `src/lib/sound.ts` | Styled as macOS notifications with synthesized Web Audio API chimes, but implemented strictly as in-browser React DOM toasts with hardcoded `"CALIBRAIN"` and `"GEMINI SIGNAL"` labels (no native Notification API or Electron IPC). |
| TypeScript & Build Pipeline | `FULLY_IMPLEMENTED` | `package.json`, `tsconfig.json`, `vite.config.ts` | `npm run lint` (`tsc --noEmit`), `npm run build` (`vite build`), and `npm run electron:build-main` all exit `0`. |
| Automated Test Suite (`tests/*.test.ts`) | `PARTIALLY_IMPLEMENTED` | `tests/*.test.ts` (5 files, 36 tests) | 36/36 tests pass under `npx tsx --test tests/*.test.ts`, using local ephemeral servers and mocked Binance/Gemini/Apple adapters. No `"test"` script in `package.json`; no live integration tests or frontend unit/component tests. |
| Dependency Lockfile & Package Health | `BROKEN` | `bun.lock`, `package.json`, `node_modules` | `package-lock.json` missing despite README `npm install` instructions (`bun.lock` used instead); `npm ls --depth=0` fails with `ELSPROBLEMS` (`apple-intelligence-native` invalid link). |
