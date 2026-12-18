# FINAL FEATURE INVENTORY

Complete inventory of AI Harness (calibrain-harness v0.1.0) as verified in Phase 7.

## Architecture

- **Runtime**: Node.js + Express backend (`server.ts`, `server/app.ts`) serving a
  React 19 + Vite + Tailwind v4 frontend (`src/`) and a Socket.IO-style `/ws`
  push channel. Electron 45 shell (`electron/main.ts`) bundles the same server.
- **Persistence**: `server/db.ts` (node:sqlite, WAL, schema_migrations ledger,
  50k terminal-trade retention, never trims non-terminal) + atomic JSON state
  file with `.bak` rotation (`server/persistence.ts`).
- **Market data**: `server/binancePublic.ts` — Binance USDⓈ-M futures public WS
  (klines, aggTrade, depth, markPrice, forceOrder, !markPrice@arr, OI) + REST
  fallback, gap detection/backfill, generation-guarded reconnect.
- **Private execution**: `server/binancePrivate.ts` — HMAC-signed REST + user-data
  WS stream; One-Way & Hedge modes; maker/taker entries; SL/TP via
  `setTradingStop`/`closePositionMarket`; listen-key renewal.
- **Quant**: `server/quant.ts` (indicators, base rates, calibration, EV, sizing),
  `server/contextFeed.ts` (flow/OI/liquidation windows), `server/regime.ts`,
  `server/labeler.ts` (horizon labels, no look-ahead).
- **AI**: `server/modelClient.ts` — Gemini (`@google/genai`) + Apple
  Intelligence (native `apple-intelligence-native` addon) with attribution,
  rate budget, strict response validation, fallback.
- **Security**: `server/auth.ts` — passcode/PIN claim+login, scrypt-style hash,
  12h HMAC session tokens, per-IP rate limits, CSRF pairing header, loopback /
  trusted-proxy IP logic, secret masking, AES-GCM/safeStorage credential vault.
- **Electron**: sandboxed renderer (`nodeIntegration:false`,
  `contextIsolation:true`, `sandbox:true`), origin-locked navigation, no web
  permissions, external links via `shell.openExternal`, fullscreen class sync.

## Feature surface (frontend)

| Area | Features |
|---|---|
| TopBar | venue/connection/account chips, mode pill (PAUSED/WATCHING/AUTO-TRADE/HALTED), strategy+settings+keys modals, universe editor with RPH budget, TF selector, model switch, auto-trade toggle with typed live confirm, sound toggle, alerts (stale feed, reconciliation, halt, persistence), latency/ws status |
| Monitor (F1) | draggable/reorderable panels (candles/line/renko/Heikin-Ashi/Kagi + CaliTerrain/CaliCells/CaliAshi), price chart, book depth, blotter→decision drawer, readings panel, live feed age |
| Eval (F2) | metrics, report export, model provider cards, decision explorer |
| Valid (F3) | prediction/reliability tables |
| Trades (F4) | run/symbol/status filters, PnL detail |
| News (F5) | forecasts + headlines |
| Log (F6) | diagnostics, events, private stream, persistence health |
| AuthGate | claim passphrase→PIN→confirm; PIN login; lockout messaging |

## Backend API surface

Auth (`/api/auth/*`), overview/account/health, trading on/off (live typed
confirm), close, kill, keys CRUD+test, config/strategy draft+apply,
symbols/universe/decision-tf, model switch/test/ask/reset-session,
market/candles/backfill/readings/funding, eval/decisions/validity/trades/runs/
news/diagnostics/events/persistence, Apple Intelligence status endpoints,
SSE `/stream`, WS `/ws` (market push + `watch`/`cbauth` auth).

## Scripts

`dev`, `start`, `build`, `preview`, `lint` (tsc), `electron:build-main`,
`electron:dev`, `electron:build:mac`, `scripts/testnet-verify.ts` (read-only
testnet check).
