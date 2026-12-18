# Application Architecture

## 1. High-Level Overview

AI Harness (package name `calibrain-harness`) is a local-first, full-stack quantitative trading research and forward-testing workstation for Binance USDⓈ-M Perpetual Futures. A single Node.js process (or Electron main process) runs the quantitative data pipeline, AI model orchestrator, Binance REST/WS execution engine, encrypted vault, SQLite + atomic JSON persistence layer, Express HTTP API, and WebSocket push server, serving a React 19 SPA built with Vite.

```
+-----------------------------------------------------------------------------------+
|                               EXTERNAL SERVICES                                   |
|  Binance Public REST+WS        Binance Signed REST+WS     Google Gemini /         |
|  (fstream.binance[future])     (Orders + ListenKey WS)    macOS FoundationModels  |
|  RSS News / Fear&Greed / Macro                            (via @google/genai or   |
+-------------+----------------------------+--------------------+-------------------+
              |                            |                    |
              v                            v                    v
+-----------------------------------------------------------------------------------+
|                              BACKEND (server/)                                    |
|  BinancePublicFeed ---> MarketStore (SymbolState) ---> quant.ts (indicators, EV)  |
|                                                             |                     |
|  ContextFeed (News/Macro) -------------------> ModelClient (Gemini + Apple Intel) |
|                                                             |                     |
|  Engine (server/engine.ts):                                 v                     |
|    Closed-Bar Decisions -> Calibration -> EV/Risk Gates -> BinancePrivateClient   |
|    Startup Reconciliation & UserData Stream Handler -> Labeler & Validation       |
|                                                             |                     |
|  Persistence & Security:                                                          |
|    StatePersistence (.data/harness-state.json + .bak) + SQLite (node:sqlite)      |
|    SecretVault (.data/secrets.enc.json + .master.key) + AuthManager (auth.json)   |
+-----------------------------------------+-----------------------------------------+
                                          |
                     HTTP REST (/api/*) + WebSocket (/ws) + SSE (/stream)
                                          |
                                          v
+-----------------------------------------------------------------------------------+
|                            FRONTEND (src/) / ELECTRON                             |
|  Electron Main (electron/main.ts) hosts server + BrowserWindow (zoom 0.8)         |
|  React 19 SPA: Zustand-like external store (src/lib/store.ts) + WS/REST sync      |
|  Screens: F1 Monitor | F2 Evaluate | F3 Trades | F4 News | F5 Log | F6 Validation |
|  Visuals: Lightweight-Charts | Three.js CaliTerrain | Custom SVGs | Toast Stack   |
+-----------------------------------------------------------------------------------+
```

---

## 2. Repository Structure & Module Inventory

| Path | Role |
|---|---|
| `server.ts` | Standalone Node entrypoint: loads `.env`, initializes `Settings`, starts `Engine`, mounts Express + `/ws` (plus Vite middleware in dev), binds `BIND_HOST:PORT` (default `127.0.0.1:3000`). |
| `electron/main.ts` | Electron desktop wrapper: sets `CALIBRAIN_DATA_DIR` to `app.getPath("userData")`, starts `Engine` and Express/WS on `127.0.0.1:0`, injects `electron-fullscreen` CSS class, handles `before-quit` cleanup. |
| `server/app.ts` | Express router (45 `/api/*` routes), auth/CSRF/rate-limit middleware, `/stream` SSE endpoint, `/ws` WebSocket upgrade/subprotocol auth & push broadcaster, SPA static serving (`dist/`). |
| `server/engine.ts` | Core orchestration (`Engine`): market lifecycle, decision scheduling per closed bar, calibration fitting, EV/liquidity/risk gate evaluation, serialized order entry (`openLocks`), SL/TP protection management, startup/stream reconciliation, kill switch, background bar labeler, metrics/validation/readings/report generators (~4,060 lines). |
| `server/quant.ts` | Quantitative math: Wilder RSI/ATR/ADX, EMA, Bollinger Bands, `buildLiveState` snapshot builder, `perp-v2` prompt formatter, normalized question probabilities, `baseRates` climatology computation, volatility/fixed brackets, `bracketEv`, Brier & RPS scoring. |
| `server/modelClient.ts` | Dual-provider AI client (`gemini` and `apple`): JSON schema definition (`@google/genai`), `ThinkingLevel.LOW` for `gemini-4-*`, sliding-window `RateBudget`, retry + partial-answer merge, fallback from Apple or Gemini 503/429 to `gemini-3.5-flash-lite`, news catalyst scoring. |
| `server/appleIntelligence.ts` | Node wrapper around `apple-intelligence-native`, capability probe caching, prompt invocation, and structured status reporting. |
| `server/binancePublic.ts` | Binance Futures public market data client: `/fapi/v1/exchangeInfo`, klines warmup, OI/taker-ratio/funding/book polling, universe filtering (`PERPETUAL` + `TRADIFI_PERPETUAL`), combined market WS streams. |
| `server/binancePrivate.ts` | Binance Futures signed REST + `BinancePrivateStream`: exchange filters (`LOT_SIZE`, `MARKET_LOT_SIZE`, `PRICE_FILTER`, `MIN_NOTIONAL`), Hedge vs One-Way parameter translation, idempotent `clientOrderId` retry lookup, verified `STOP_MARKET`/`TAKE_PROFIT_MARKET`, `listenKey` lifecycle. |
| `server/store.ts` | In-memory `MarketStore` & `SymbolState`: ordered candle buffers per timeframe, closed-candle immutability, gap counters, 60m rolling taker-flow bucket aggregator (`flowWindow`), order book depth snapshots, ticker freshness timestamps. |
| `server/contextFeed.ts` | Background RSS crypto/macro feed fetcher, Fear & Greed index, cross-asset quote fetcher, deduplication, and AI headline catalyst tagging. |
| `server/config.ts` | `Settings` manager: parses `CTB_*` env defaults, persists editable settings to SQLite `kv_state`, writes non-secret keys to `.env`, loads secrets via `SecretVault`, exposes `EDITABLE_LIST`, `STRATEGY_FIELDS`, `GEMINI_MODELS`, `MODEL_PROVIDERS`. |
| `server/auth.ts` | Loopback & proxy detection (`isLocalDirectRequest`), scrypt operator PIN/passphrase store (`auth.json`), HMAC `cb1.*` 12h session tokens + revocation, `RateLimiter`, CSRF/CORS middleware, security headers, WS subprotocol parser (`cbauth.*`). |
| `server/secrets.ts` | AES-256-GCM `SecretVault` persisted to `.data/secrets.enc.json` (`0600`) and SQLite `secrets_vault`, with `.master.key` (`0600`) management and global `redactSecrets()` scrubber. |
| `server/persistence.ts` | `StatePersistence`: atomic `.tmp` + `fsyncSync` JSON snapshot (`harness-state.json`), `.bak` rotation, schema check, `.corrupt.<ts>` quarantine, and DB fallback. |
| `server/db.ts` | Built-in `node:sqlite` (`DatabaseSync`, WAL mode) schema & helpers: `kv_state`, `trades` (capped 2,000), `events` (capped 5,000). |
| `native/apple-intelligence/` | C++/ObjC++/Swift native N-API addon wrapping macOS 26 `FoundationModels` (`SystemLanguageModel`, `LanguageModelSession`) via `node-addon-api` and `binding.gyp`. |
| `src/lib/*` | Client store (`store.ts`), authenticated HTTP wrapper (`api.ts`), WS + fallback polling manager (`data.ts`), readings fetcher (`readings.ts`), formatters (`format.ts`), coin SVG resolver (`coins.ts`), client chart indicators (`indicators.ts`), toast bus (`notifications.ts`), Web Audio chimes (`sound.ts`). |
| `src/components/*` | `AuthGate`, `Terminal` shell, `TopBar`, `Monitor`, `Charts` (Lightweight-Charts + SVG MarketMap + Depth), `CaliTerrain` (Three.js), `CaliCells`, `Views` (`EvalView`, `TradesView`, `NewsView`, `LogView`), `EvalVisuals`, `Validation`, `ValidVisuals`, `ConfigModal`, `StrategyModal`, `KeysModal`, `Modals`, `MacOSToasts`, `Tip`, `ui`. |
| `tests/*.test.ts` | 5 Node native test runner suites (36 subtests total) run with `npx tsx --test`. |
| `public/` | 817 SVG coin/equity icons (`coin-*.svg`), `icon.svg`, and legacy `venue-bybit.svg`. |

---

## 3. Data & Execution Pipeline

### 3.1 Decision & Order Lifecycle (`Engine`)
1. **Market Ingestion**: `BinancePublicFeed` streams closed/forming klines (`1m`, `5m`, `15m`, `1h`, `4h`), `aggTrade`, `forceOrder`, depth, and `markPrice` into `MarketStore.SymbolState`, supplemented by REST polls for Open Interest and top-trader ratios.
2. **Closed-Bar Trigger**: When the configured `decision_tf_minutes` candle closes (tracked per symbol via `lastDecidedBarT` to prevent duplicate bar triggers), `Engine` invokes `buildLiveState()` to construct the snapshot + empirical `baseRates` + bracket geometry (`sl_bp`, `tp_bp`, `cost_bp`).
3. **Model Query (`ModelClient`)**:
   - Formats `perp-v2` prompt with compact snapshot + optional news catalysts.
   - Respects hourly `RateBudget`; routes to `apple` (if selected and available, with optional Gemini fallback) or `gemini`.
   - Optionally runs repeat or mirrored symmetrization (`CTB_SYMMETRIZE`) / probe calls (`probe_rate`) and averages/compares predictions.
4. **Calibration & Expected Value**:
   - Applies fitted `calibrator.weights` (`w * model + (1 - w) * base_rate`) to `long_bracket`, `short_bracket`, `direction`, and `big_move`. *(Note: `return_distribution` currently skips calibrated blending at decision time.)*
   - Computes fee-and-slippage-adjusted `ev_long_r` and `ev_short_r` via `bracketEv()`.
5. **Pre-Trade Gates**: Checks `trading_enabled`, `reconciliationPending`, `haltReason`, stale ticker (`>45s`), spread/depth liquidity gates, cost-to-TP ceiling, `min_edge_r`, `min_setup_quality`, `min_direction_margin`, `allow_short`, `require_big_move`, `require_validated`, `max_positions`, `max_same_side`, `max_open_risk_pct`, `daily_loss_limit_pct` (or exploration fallback).
6. **Serialized Execution (`BinancePrivateClient`)**:
   - Acquires per-symbol lock (`openLocks`).
   - Sizes position by `risk_per_trade_pct`, clamped by `max_leverage` and `max_notional_usdt` and quantized by exchange filters.
   - Places Maker (`GTX`) or Market entry with unique `clientOrderId`, tracks provisional fill window, places verified `STOP_MARKET` / `TAKE_PROFIT_MARKET` orders (`openOrders` read-back check), or performs emergency market exit + `haltTrading()` if protection fails.
7. **Post-Horizon Labeling**: Background labeler waits `horizon_minutes`, scores every decision (traded or untraded) against realized klines (`target_first` / `stop_first` / `neither`, realized return bin, direction, big move), and triggers `fitCalibrator()`.

---

## 4. Backend HTTP & WebSocket Surface (`server/app.ts`)

| Category | Endpoints |
|---|---|
| Health & Auth | `GET /api/health`, `GET /api/auth/status`, `POST /api/auth/claim`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/change` |
| Apple Intelligence | `GET /api/apple-intelligence/status`, `POST /api/apple-intelligence/generate`, `POST /api/keys/apple/test` |
| Telemetry & Views | `GET /api/diagnostics`, `GET /api/overview`, `GET /api/market/:symbol`, `GET /api/monitor`, `GET /api/perf`, `GET /api/market-map` |
| Decisions, Trades, Runs | `GET /api/decisions`, `GET /api/decision/:id`, `GET /api/trades`, `GET /api/runs`, `POST /api/runs/start`, `GET /api/readings`, `POST /api/readings/backfill` |
| News, Events, Analytics | `GET /api/news`, `POST /api/news/analyze`, `GET /api/events`, `GET /api/metrics`, `GET /api/validation`, `GET /api/report` |
| Trading Controls | `POST /api/trading`, `POST /api/close`, `POST /api/kill`, `POST /api/decide`, `POST /api/decision-tf` |
| Config, Strategy, Keys | `POST /api/settings`, `GET /api/strategy`, `POST /api/strategy`, `GET /api/config`, `POST /api/config`, `GET /api/keys`, `POST /api/keys/binance` (alias `/api/keys/bybit`), `POST /api/keys/gemini`, `POST /api/keys/gemini/test`, `POST /api/model`, `GET /api/universe`, `POST /api/symbols` |
| Real-Time & Static | `WS /ws` (`cbauth.<base64url>` subprotocol or `?token=`), `GET /stream` (SSE, unused), `GET *` (`dist/index.html` in prod / Vite middleware in dev) |

Middleware order:
1. Security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `no-store` on `/api/*` & `/stream`).
2. Origin / `Sec-Fetch-Site` + `X-Calibrain-Request` CSRF check on state-changing requests.
3. Public whitelist (`/api/health`, `/api/auth/status`, `/api/auth/claim`, `/api/auth/login`, `/api/auth/logout`) followed by `requireAuth` on all remaining `/api/*` and `/stream`.
4. Sliding-window route rate limiters (`authLimiter` 12/min, `controlLimiter` 40/min, `modelLimiter` 20/min).

---

## 5. Persistence & State Storage (`CALIBRAIN_DATA_DIR`, default `.data/`)

| Artifact | Purpose | Authority Role |
|---|---|---|
| `harness-state.json` (+ `.bak`) | Atomic JSON snapshot of `decisions`, `trades`, `runs`, `events`, `calibrator`, `news_events`, `counters`, `model_health` | **Primary startup read source** (`StatePersistence.load()`). |
| `calibrain.db` (`node:sqlite`, WAL) | Tables: `kv_state` (`engine_state`, `settings`, `secrets_vault`), `trades` (max 2,000), `events` (max 5,000) | **Primary read source** for `settings`; fallback read for `secrets_vault` & `engine_state`; **write-only** mirror for `trades` & `events`. |
| `secrets.enc.json` + `.master.key` | AES-256-GCM encrypted API secrets (`0600`) | Primary credential vault (`SecretVault`). |
| `auth.json` | Salted `scryptSync` PIN/passphrase hash + session metadata (`0600`) | Remote/proxied operator auth store. |
| `.env` | Optional environment defaults + non-secret config saves | Lowest precedence (`db` settings override `.env`). |

---

## 6. Frontend Architecture (`src/`)

- **State Store (`src/lib/store.ts`)**: External pub/sub store (`useStore(selector)`) holding view (`mon`/`eval`/`trades`/`news`/`log`/`val`), selected `symbol`/`tf`/`chartKind` (`candles`/`terrain`/`cells`/`ashi`), `ov` overview, `mkt` market snapshot, `decisions`, `trades`, `runs`, `metrics`, `validation`, `readings`, `monitorPanels` order (persisted in `localStorage`), `expanded` panel ID, `modal` state, and `auth` status.
- **Realtime Sync (`src/lib/data.ts`)**: Maintains `/ws` WebSocket connection (throttled `ticks`, `book`, `bar`, `decisions`, `trades`, `account`, `telemetry`, `settings`), triggers initial REST hydrate and staggered `60s` analytics refreshes (`metrics`/`validation`/`perf`/`runs`/`readings`).
- **Styling (`src/globals.css`)**: Single 2,603-line custom Solarized Dark + frosted teal glassmorphism stylesheet (plus modal, mobile breakpoint, and expanded panel portal styling). Although `@tailwindcss/vite` and `tailwindcss` are loaded in `vite.config.ts`, `globals.css` does **not** import Tailwind utilities (`@import "tailwindcss";` is absent).
- **Desktop Packaging**: `electron/main.ts` bundles `electron/main.ts` + `server/*` via `esbuild` into `dist-electron/main.cjs`, keeping `electron`, `vite`, and `apple-intelligence-native` external, and `electron-builder` packages `dist/`, `dist-electron/`, and `native/apple-intelligence` binaries for macOS (`dmg`, `zip`).
