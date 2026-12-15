# PHASE 6 — FRONTEND, SECURITY AND ELECTRON AUDIT

Scope: every screen, control, modal, chart and table in `src/`; the data layer
(`src/lib/api.ts`, `data.ts`, `store.ts`, `readings.ts`, `sound.ts`); backend
security (`server/auth.ts`, `server/app.ts`); Electron shell (`electron/main.ts`)
and `server.ts` lifecycle.

## 1. UI functionality audit — control-to-backend trace

| Surface | Control | Backend path | Verdict |
|---|---|---|---|
| Terminal | F1–F6 view keys, `` ` ``/`/` focuses command palette | local state | OK |
| TopBar | Venue / Connection / Account chips | `GET /api/overview`, `/api/account`, `/api/health` | OK |
| TopBar | Mode pill (PAUSED / WATCHING / AUTO-TRADE / HALTED) | `accountState` + `s.halted` + `trading_enabled` | OK — never claims LIVE unless `trading_enabled` and not halted |
| TopBar | Strategy / Settings / Keys / Modals | `GET/POST /api/strategy`, `/api/config`, `/api/keys/*`, `/api/symbols`, `/api/decision-tf` | OK — all applied fields validated server-side; venue change requires `confirm_live` on mainnet |
| TopBar | Auto-trade toggle | `POST /api/trading` — 4s stale check + 20s balance-cache gate + live typed confirm | OK |
| TopBar | Universe modal (SYMS) | `GET /api/universe`, `POST /api/symbols` with `MAX_SYMBOLS` + RPH budget warning | OK |
| TopBar | TF Seg | `POST /api/decision-tf` (validates `tf in TF_PROFILES`) | OK |
| TopBar | Model switch | `POST /api/model` + `/api/ai/reset-session` | OK |
| TopBar | Sound toggle | `localStorage` only — client-side, correctly not a backend setting | OK |
| Monitor | Drag-reorder panels (persisted `calibrain_panel_areas`), in-flight guard, per-tf bars, chart-type switch (candles/line/renko/Heikin-Ashi/Kagi) | `GET /api/market?bars&depth&tf&chart_type`, `GET /api/overview?bars=240`, `POST /api/candles/backfill`, `GET /api/readings` | OK |
| Monitor | Alerts panel (stale feed >45s, reconciliation pending, halt, persistence errors, expiry window) | derived from `ov`, `accountState`, `liveFeedAge` | OK — honest staleness, no fake "connected" |
| Monitor | Blotter → decision drawer | `latestBySym` over `d.decisions` (newest-first `unshift`) | OK |
| Monitor | Expanded panel (Esc/backdrop close) | local state | OK |
| Eval (F2) | Metrics, report export, model cards | `GET /api/eval`, `/api/decisions`, `/api/ai/*`, `/api/model-test` | OK |
| Valid (F3) | Prediction tables, reliability | `GET /api/validity` | OK |
| Trades (F4) | run/symbol/status filters | `GET /api/trades`, `/api/runs` | OK |
| News (F5) | news + market regimes | `GET /api/news`, `/api/overview` | OK |
| Log (F6) | diagnostics, events, persistence health | `GET /api/diagnostics`, `/api/events`, `/api/persistence` | OK |
| Modals | confirm (typed phrase on destructive), prompt, notice | local | OK — `Dialog` uses native `<dialog>` + focus trap + `aria-labelledby` |
| KeysModal | venue credential save/test/remove, PIN change, venue switch lock while trades open | `POST /api/keys/{venue}`, `/api/keys/test`, `/api/keys/{venue}` DELETE, `/api/auth/change` | OK — responses mask secrets; lock enforced on open exposure |
| CaliTerrain | chart type, "Ask now", backfill with error surface, ReadingPanel (bias/confluence/expectancy/regime/liquidity/volume/funding) | `POST /api/model/ask`, `POST /api/candles/backfill`, `GET /api/readings`, `GET /api/funding` | OK |
| AuthGate | claim passphrase → PIN set → confirm; login PIN; lockout messaging | `/api/auth/claim`, `/login`, `/status`, `/logout`, `/change` | OK — client never stores token (`localStorage` scrubbed on load) |

**Dead / placeholder controls found:**

- `ReadingPanel` "Alert" button — `disabled` with tooltip "Alerts on a flip are
  not built yet". **Intentionally unavailable** — clearly labeled, no fake action.
- `TopBar` venue "testnet → mainnet" confirm path, `restarting` wait path in
  `KeysModal.waitForRestart` — retained for compatibility; backend now switches
  hot. Not dead code, just unused branches.

**No broken API connections, no stale-state bugs, no duplicate-request loops
found.** WS client has exponential backoff (500ms→8s), treats 4401 as
auth-required rather than reconnecting, and all REST refetches on WS events are
debounced (60–200ms coalescing).

## 2. Dashboard synchronization

- Positions/PnL/orders come from `EngineState` → `SnapshotState` (single source);
  per-fill updates are written by `binancePrivate.ts` only after exchange
  confirmation. `accountState.positions` is the same array rendered everywhere.
- `open_pnl` / `liquidation_price` are exchange-computed, not estimated.
- Provider info (`model_provider`, `model`, `ws_model`) is server-reported.
- WS status: `socket.connected` (socket.io level) + `d.ws_connected`
  (Binance market feed) + `market_feed.last_event_age_s` — three distinct,
  honestly-labelled states. `liveFeedAge` is seconds-since-last-event.
- Trading status: `modeLabel` requires `trading_enabled && !halted`; HALTED
  wins over everything; reconciliation-pending blocks enabling via API and
  is surfaced as an alert. **The dashboard cannot display a false LIVE state.**

## 3. Layout and fullscreen

- Single-column flex layout; `MonitorView` stays mounted (`hidden` prop) so
  charts/WS state survive view switches — deliberate, not a leak.
- `electron-fullscreen` class synced via `executeJavaScript` on
  `enter/leave-full-screen` — covers native fullscreen, `F11`-style toggles and
  macOS green-button fullscreen. CSS uses `100dvh` fallbacks for notch/Dynamic
  Island insets.
- Panels are draggable with order persisted to `localStorage`
  (`calibrain_panel_areas`); in-flight reorder guard prevents state tearing.
- Modals are native `<dialog>` (`showModal`) — top-layer, no clipping,
  scrollable body, focus trapped, Esc/backdrop close.
- No fixed pixel heights on chart containers; ResizeObserver-free SVG charts
  re-render on state push. Long tables scroll inside their panels.

## 4. Security audit — findings and fixes

| Check | Result |
|---|---|
| Auth (passcode + PIN, scrypt-style hash, per-IP rate limit, 5-fail lockout 15min) | OK |
| Session expiry (12h JWT-like HMAC token, `iat+exp` verified, logout revokes via `prev`/`token_version`) | OK |
| CSRF (`X-Calibrain-Request: 1` required on mutations when not loopback-direct; Sec-Fetch-Site + Origin checks) | OK |
| CORS | No `Access-Control-Allow-*` emitted; cross-origin browser calls blocked by default; proxy path gated on `X-Forwarded-Host` allowlist |
| Rate limiting | auth 12/min, control 40/min, model 20/min per client IP (proxy-aware, XFF ignored unless `TRUST_PROXY`) |
| API authorization | every `/api/*` behind `requireAuth` except `/api/auth/*`, `/api/health`, `/stream`; `isLocalDirectRequest` bypass is loopback+no-XFF+loopback-Host only |
| WebSocket auth | `Sec-WebSocket-Protocol: cbauth.<b64url(token)>` — verified against `auth.verify`; 4401 close on failure; subprotocol echoed back |
| Secret redaction | `Settings.toPublic()` + `summarizeVenueKeys()` mask all key material; `safeHref` allowlists http/https only; no secrets in URLs anywhere |
| Credential encryption | `safeStorage` (Electron Keychain) when available, else AES-256-GCM with machine-derived key; `loadSecrets` never returns plaintext to the wire |
| Sensitive logging | `auditSecurity` records action+IP only; diagnostics record route names, never bodies/tokens; `server.ts` prints no secrets |

**Fixed this phase:**

1. **`?token=` query-string auth removed** (`server/auth.ts`). `extractBearer`
   previously accepted `GET /api/...?token=…`. Tokens in URLs leak into browser
   history, proxy logs and `Referer` headers. The frontend never used it — REST
   uses `Authorization: Bearer`, WS uses the `cbauth.*` subprotocol. Query-string
   tokens are now rejected (new test asserts 401 via query, 200 via header).
2. **Unknown `/api/*` routes returned `index.html` (HTTP 200)** when the
   frontend bundle was mounted — API consumers got HTML instead of a JSON error.
   Added an `/api` 404 handler returning `{error:"unknown API route"}`.
3. **Electron renderer hardening** (`electron/main.ts`):
   - `sandbox: true` added to `webPreferences` (renderer process sandboxed).
   - `will-navigate` handler blocks navigation away from the app origin.
   - `will-attach-webview` prevented.
   - `setPermissionRequestHandler` denies all web permissions (notifications,
     media, geolocation, clipboard) — the app needs none.
4. **Chart tf guard** (`src/lib/data.ts`): initial `tf` is only adopted from
   `decision_tf_minutes` when it is a real chart timeframe (1/5/15/60/240); an
   env-set `CTB_DECISION_TF=D` would previously produce `tf="1440"` and empty
   charts until the user re-selected.
5. **`server.ts` now calls `closeDb()` on SIGINT/SIGTERM** (the Electron path
   already did) so the WAL checkpoint and `flushNow` complete cleanly.

**Verified already-correct (no change needed):** `express.static` serves only
`dist/`; `trust proxy` is opt-in; `isLocalDirectRequest` cannot be spoofed by
XFF; live-trade enable requires typed phrase `ENABLE LIVE FUTURES` +
`confirm_live` and is blocked while `reconciliationPending`/`halted`; kill
switch refuses `killed:true` while exposure remains; secrets are never written
to logs or returned by any route.

## 5. Electron and native integration

- `nodeIntegration:false`, `contextIsolation:true`, `sandbox:true` — renderer
  has no Node access; all backend calls go through `fetch`/`WebSocket` to the
  loopback server.
- Single window, `zoomFactor:0.8`; external links open via `shell.openExternal`
  after scheme allowlist (http/https only) in `setWindowOpenHandler`.
- macOS fullscreen state pushed into the DOM (`electron-fullscreen` class) so
  CSS can reclaim titlebar space.
- Apple Intelligence bridge (`appleIntelligence.ts`) is loaded as a native
  addon with a graceful fallback — `appleIntelligenceStatus()` reports
  availability without throwing; model card in KeysModal reflects real status.
- Lifecycle: `before-quit` → `engine.stop()` + `closeDb()`; `activate` re-creates
  window on macOS dock click; `window-all-closed` quits except on macOS.
- No IPC channels exist (no `ipcMain`/`ipcRenderer` usage) — nothing to validate;
  the boundary is HTTP/WS only, which is already auth-gated.

## 6. Defects fixed

| # | Severity | Defect | Fix |
|---|---|---|---|
| 1 | Medium | Session token accepted in `?token=` URL query (leak vector) | Removed; test asserts rejection |
| 2 | Low | Unknown `/api/*` returned SPA `index.html` 200 | JSON 404 handler added |
| 3 | Medium | Renderer not sandboxed; no navigation/permission/webview guards | `sandbox:true` + three `webContents` guards |
| 4 | Low | Invalid `decision_tf` (env `D`/`W`) produced dead chart tf | Chart-tf allowlist guard |
| 5 | Low | `server.ts` skipped `closeDb()` on shutdown | Added to shutdown path |

No dead buttons requiring removal; the one disabled control (ReadingPanel
"Alert") is intentionally labeled as not-yet-built.
