# CALIBRAIN HARNESS — COMPLETE IMPROVEMENT & AUDIT REPORT

---

## 1. Executive Summary

A full code-level audit, defect remediation, reliability/security hardening, UI/UX polish, and automated test verification were conducted across the **Calibrain Harness** USDⓈ-M Perpetual Futures forward-testing terminal (`server.ts`, `server/*`, `src/*`, `index.html`, `.env.example`, and `tests/*`).  
The existing Express + Vite/React 19 + Lightweight-Charts architecture, dark cyan/teal Solarized glass visual identity, trading strategy logic, quantitative indicators, analytics views, and `F1–F6` workflow were preserved.

**Verification summary on final codebase:**
- **TypeScript check (`npm run lint` / `tsc --noEmit`)**: Passed (0 errors).
- **Production build (`npm run build` / `vite build` + `compile_applet`)**: Passed.
- **Automated unit & integration suite (`npx tsx --test tests/*.test.ts`)**: 16/16 passed (mocked exchange/model transport; zero live trades executed).
- **Dependency audit (`bun audit`)**: Passed (0 vulnerabilities across 272 packages).
- **Runtime API & WebSocket smoke verification (`127.0.0.1:3000`)**: Verified 19 HTTP endpoints (`200 OK`), localhost vs remote-forwarded auth gating (`401`), live Binance Futures candle warmup + `TRADIFI_PERPETUAL` (`XAUUSDT`) support, market freshness telemetry, and `/ws` real-time push frames (`ticks, book, bar, ts`).

---

## 2. Confirmed Bugs & Vulnerabilities Discovered (by Severity)

### CRITICAL
1. **Unverified Protective SL/TP Orders & Silent Order Drop Risk** (`server/binancePrivate.ts`, `server/engine.ts`)
   - **Root Cause:** Placement assumed HTTP `200 OK` meant SL/TP conditional protection existed on Binance without reading back `/fapi/v1/openOrders`; `closePositionMarket` did not inspect remaining position quantity after Market closure; Hedge Mode vs One-Way `reduceOnly` vs `positionSide` parameter differences risked `-1106` / `-4061` order rejections.
   - **Fix:** Added strict filter parsing (`LOT_SIZE`, `MARKET_LOT_SIZE`, `PRICE_FILTER`, `MIN_NOTIONAL`), Hedge vs One-Way detection (`getDualSidePosition`), `buildBinanceOrderParams`, `placeProtectiveOrders()` + `setTradingStop()` post-placement `openOrders` verification, emergency close & `haltTrading()` when SL/TP protection cannot be verified on an exposed position, and partial-close remaining-size checks.
2. **Idempotency Gap / Duplicate Order Risk on Network Timeout & 5xx** (`server/binancePrivate.ts`)
   - **Root Cause:** Transient `-1007` timeouts or 5xx responses during order submission could leave uncertainty over whether Binance accepted the order.
   - **Fix:** Generate unique `clientOrderId` (`newClientOrderId`) per intent and query `GET /fapi/v1/order?origClientOrderId=...` before retrying any retryable (`5xx`/`429`/`-1001`/`-1007`) error, returning the confirmed order instead of submitting a duplicate.
3. **Unsafe Restart Recovery of Open Trades Without Exchange Verification** (`server/engine.ts`, `server/persistence.ts`)
   - **Root Cause:** Restarting while `trades` contained `"open"`/`"opening"` records could assume local records matched Binance and resume automation prematurely.
   - **Fix:** Added `reconciliationPending = true` + automatic trading pause (`trading_enabled = false`) whenever open/opening trades are restored from disk. `reconcileWithExchange()` verifies side, qty (partial fills), entry price, external SL/TP edits, repairs or halts on missing SL/TP, closes missing positions from `userTrades` realized PnL (never reopening), and halts on orphaned exchange positions or side mismatches.
4. **Unauthenticated Control APIs & Plaintext Credentials** (`server.ts`, `server/app.ts`, `server/auth.ts`, `server/secrets.ts`, `server/config.ts`)
   - **Root Cause:** Express bound `0.0.0.0` without authentication, CSRF checks, rate limiting, or encrypted secret storage; private API keys/secrets were persisted in plaintext `.env` and testnet keys fell back to mainnet keys.
   - **Fix:** Default loopback binding (`127.0.0.1:3000`); `isLocalDirectRequest()` rejects forwarded proxy requests even from loopback TCP peer; added `scryptSync` + HMAC `cb1.*` Bearer operator session gate (`AuthGate`, `/api/auth/claim|login|logout`), CSRF origin/`Sec-Fetch-Site` middleware, sliding-window rate limiters, AES-256-GCM `.data/secrets.enc.json` vault (`0600`), strict `redactSecrets()` scrubbing, removal of testnet-to-mainnet key fallback, and typed `"ENABLE LIVE FUTURES"` + `confirm_live` guards for live mainnet actions.

### HIGH
5. **`BinancePrivateStream` Listen-Key & Reconnection Reliability** (`server/binancePrivate.ts`)
   - **Root Cause:** Listen-keys expire after 60m on Binance Futures; missing proactive renewal, `listenKeyExpired` event handling, stale ping/pong watchdog, or connection-generation guards could silently stop private updates or leave duplicate sockets active.
   - **Fix:** Implemented 25m `PUT /fapi/v1/listenKey` renewal, immediate reconnect on `listenKeyExpired` / renewal failure, generation counter + cleanup preventing duplicate sockets, exponential backoff + jitter capped at `30s`, `onOrder`/`onPosition`/`onExecution`/`onWallet` dispatch, and UI-visible `PrivateStreamHealth`.
6. **Public Feed Timestamp, Freshness & `TRADIFI_PERPETUAL` Bugs** (`server/binancePublic.ts`, `server/store.ts`, `server/quant.ts`)
   - **Root Cause:** Found during live verification: `listedPerps()` required `contractType === "PERPETUAL"`, silently excluding Binance `TRADIFI_PERPETUAL` pairs (`XAUUSDT`); `pollUniverse()` populated `lastPrice` without initializing `ticker_ts` (causing `ticker_age_s: null`); `aggTrade` and `kline` updates did not keep `lastPrice`/`ticker_ts` fresh; empty order books risked zero spread assumptions.
   - **Fix:** Updated `listedPerps()` to match `contractType.includes("PERPETUAL")`; updated `pollUniverse()`, `aggTrade`, and `kline` handlers to maintain accurate `ticker_ts`; enforced closed-bar immutability, gap counters (`missing_candle_gaps`), stale-ticker execution gate (`>45s`), and `spread_bp: null` / `available: false` when book is empty.
7. **Persistence Corruption & Partial-Write Vulnerability** (`server/persistence.ts`)
   - **Root Cause:** Non-atomic writes without backup rotation, schema validation, or `fsync` could lose historical state on crash.
   - **Fix:** Added atomic `.tmp` write + `fsyncSync`, `.bak` rotation, `validatePersistedState()` schema verification, forensic `.corrupt.<ts>` preservation + `.bak` automatic restore, and UI-surfaced `PersistenceDiagnostics`.
8. **Duplicate Per-Bar Model Decisions** (`server/engine.ts`)
   - **Root Cause:** WebSocket reconnects or boundary updates could trigger repeat decisions for the same decision candle timestamp.
   - **Fix:** Tracked `lastDecidedBarT` per symbol to suppress duplicate automatic bar-close decisions on the same bar open timestamp.

### MEDIUM
9. **Frontend Timer, WebSocket, and Blob URL Leaks + Silent API Failures** (`src/components/*`, `src/lib/*`)
   - **Root Cause:** Unmounted React components could retain active `setInterval`, `setTimeout`, WebSocket reconnect loops, or `URL.createObjectURL` handles; failed API calls could render blank or misleading loading text; keyboard `F1–F6` shortcuts interfered with open `<dialog>` modals and inputs.
   - **Fix:** Added `cancelled` unmount cleanup in `Terminal.tsx`, socket/debounce/flash timer cleanup in `data.ts`/`readings.ts`/`TopBar.tsx`, `URL.revokeObjectURL` cleanup in `Views.tsx`, global `apiError` banner with retry action, and `<dialog[open]>`/`INPUT`/`TEXTAREA` keyboard guards.
10. **Live vs Testnet Visual Clarity & Typography/Responsive Overflow** (`src/components/TopBar.tsx`, `src/components/Modals.tsx`, `src/components/Charts.tsx`, `src/globals.css`)
    - **Root Cause:** Legacy Bybit/Demo copy appeared across views/modals; dense tables and small screens lacked horizontal scroll wrappers; charts lacked explicit empty/loading overlays; live mainnet actions lacked strong visual separation from testnet.
    - **Fix:** Replaced legacy `/venue-bybit.svg` with inline Binance brand SVG (`ui.tsx`) and cleaned copy across UI; added `.venue-chip.live-env` vs `.test-env`, typed `ENABLE LIVE FUTURES` modal confirmation, `.table-scroll` wrappers, `.chart-empty` overlays, `overflow-x: clip`, and dedicated **Diagnostics & Health** category filters in `LogView` (`F5`).

### LOW
11. **Return Distribution Validation Consistency & Small-Screen Modal Fit** (`server/engine.ts`, `src/globals.css`)
    - Added `return_distribution` Ranked Probability Score (RPS) skill computation inside `computeValidation()` and responsive width/padding constraints on `dialog.dlg` and toolbars for mobile viewports.

---

## 3. Files Created & Modified

- **New Security / Infrastructure / Test / Docs Files:**
  - `server/secrets.ts` — AES-256-GCM credential vault (`SecretVault`) & `redactSecrets()`.
  - `server/auth.ts` — Loopback proxy-aware check, `AuthManager` (`scryptSync` + HMAC `cb1.*` sessions), `RateLimiter`, security headers, CSRF middleware.
  - `server/app.ts` — Modular authenticated Express router + `/stream` + `/ws` attachment + audit diagnostics.
  - `src/components/AuthGate.tsx` — Remote operator passcode claim / sign-in UI.
  - `tests/binancePrivate.test.ts` — Exchange parameter translation, filter precision, idempotency, SL/TP verification, partial close, private WS stream tests.
  - `tests/marketAndQuant.test.ts` — Store ordering, closed-candle immutability, gap detection, non-fabricated book, Wilder RSI/EMA/ATR/`baseRates`/`bracketEv` tests.
  - `tests/persistenceAndReconcile.test.ts` — Atomic backup/corrupt recovery, reconciliation flows, duplicate bar suppression, stale ticker gating, kill halt, validation RPS tests.
  - `tests/securityApi.test.ts` — Local vs proxied auth, WS `4401`, `/claim`/`/login`/`/logout` revocation, CSRF `403`, rate limit `429`, `/api/keys` masking, live typed confirmation tests.
  - `CALIBRAIN_IMPROVEMENT_REPORT.md`, `walkthrough.md`.
- **Modified Backend Files:** `server.ts`, `server/config.ts`, `server/binancePrivate.ts`, `server/binancePublic.ts`, `server/store.ts`, `server/quant.ts`, `server/persistence.ts`, `server/engine.ts`, `.env.example`, `index.html`.
- **Modified Frontend Files:** `src/lib/store.ts`, `src/lib/api.ts`, `src/lib/data.ts`, `src/lib/readings.ts`, `src/components/ui.tsx`, `src/components/Terminal.tsx`, `src/components/TopBar.tsx`, `src/components/Charts.tsx`, `src/components/Monitor.tsx`, `src/components/Modals.tsx`, `src/components/Views.tsx`, `src/components/Validation.tsx`, `src/globals.css`.

---

## 4. Automated Tests Created & Actual Verification Results

| Check | Command | Scope | Result |
|---|---|---|---|
| TypeScript check | `npm run lint` (`tsc --noEmit`) | All server, frontend, and shared TS files | **Passed (0 errors)** |
| Production build | `npm run build` (`vite build`) & `compile_applet` | Full client bundle (`dist/`) | **Passed (built cleanly)** |
| Automated unit/integration tests | `npx tsx --test tests/*.test.ts` | 16 tests across 4 files (mocked exchange & model HTTP/WS) | **Passed (16/16)** |
| Dependency vulnerability scan | `bun audit` | 272 installed packages | **Passed (0 vulnerabilities)** |
| Live API & WS runtime smoke | `127.0.0.1:3000` REST + WS checks | 19 `GET /api/*` routes, remote `401`, no-keys `400`, `/ws` push (`BTCUSDT`, `XAUUSDT` freshness) | **Passed** |

---

## 5. Remaining Limitations & Manual Exchange Verification Checklist

1. **No Headless Chromium in Container:** Headless Playwright/Chromium binaries are not installed in this container (`which chromium` returned empty), so visual layout at `1440×900` / `768×1024` / `390×844` and browser DOM console inspection could not be executed programmatically; responsive CSS (`overflow-x: clip`, `.table-scroll`, dialog sizing) was verified at source level and should be spot-checked in your desktop and mobile browser.
2. **Binance API Key Execution Against Real Testnet / Live Accounts (Requires Your Explicit Keys):** All exchange tests used deterministic mocked HTTP/WebSocket fixtures and did not place live orders. Before enabling live automation on `binance`, manually perform the following on `binance-testnet` first:
   - Save Binance Futures Testnet API key/secret in **KEYS** and verify Private WS reports `connected` + account equity syncs.
   - Verify **Leverage**, **Post-Only Limit**, **Market**, **StopMarket** (`STOP_MARKET`), **TakeProfitMarket** (`TAKE_PROFIT_MARKET`), **Break-Even Stop Modification**, **Manual Close**, and **KILL** switch cleanly reconcile against your Binance Testnet Positions & Open Orders tabs.
   - Simulate a restart with an open Testnet position and confirm `Startup reconciliation pending` pauses automation until verified.
   - Only after Testnet verification succeeds should you switch to `binance`, enter live credentials, and complete the typed `ENABLE LIVE FUTURES` confirmation when intending live execution.
