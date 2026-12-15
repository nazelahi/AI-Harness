# AI Harness (Calibrain Harness)

A forward-testing harness for trading with a fast classification model. It asks the model a fixed set of
answerable questions on each closed bar of Binance USDⓈ-M perpetual futures, turns the answers into
expected value in code, and trades only what clears the gates. Every answer is scored against what the
market did, traded or not.

> [!WARNING]
> **Testnet by default. Live trading is possible and is your own risk.**
> The default venue is the Binance Futures **testnet**. Switching to live Binance Futures, and enabling
> live automation, both need an explicit confirmation phrase in the UI or the API. Nothing here is
> financial advice. This is research software.

## Stack

| Part | What it uses |
|---|---|
| Server | Node.js + TypeScript, Express 4, `ws` WebSocket, SSE |
| UI | React 19, Vite 8, Tailwind v4, `lightweight-charts`, `three` |
| Market data | Binance USDⓈ-M Futures public REST + WebSocket (`server/binancePublic.ts`) |
| Orders | Binance Futures signed REST + user data stream (`server/binancePrivate.ts`) |
| Model | Google Gemini via `@google/genai`, JSON schema output (`server/modelClient.ts`) |
| Storage | Node built-in SQLite (`node:sqlite`) + a JSON state file + an AES-256-GCM key vault |
| Desktop | Electron shell (`electron/main.ts`), electron-builder |

## Requirements

- Node.js 22.6 or later. Node 24 is what this repo was tested on.
- npm.
- A Gemini API key, if you want live decisions.
- Binance Futures API keys, if you want orders (testnet keys for the default venue).

## Quick start

```bash
npm install
cp .env.example .env      # optional: you can also paste keys in the app
npm run dev               # tsx server.ts, Vite middleware, http://127.0.0.1:3000
```

Open `http://127.0.0.1:3000`. The server serves the API and the UI from one address, and pushes updates
on `/ws`.

Other scripts:

| Command | What it does |
|---|---|
| `npm run dev` | Start with `tsx` and Vite middleware mode (development) |
| `npm start` | Start with plain `node server.ts` (needs Node 22.6+ type stripping) |
| `npm run build` | Build the UI into `dist/` |
| `npm run preview` | Serve the built UI with Vite preview |
| `npm run lint` | `tsc --noEmit` |
| `npm run electron:dev` | Build the Electron main file and open the desktop window |
| `npm run electron:build:mac` | Build UI + Electron main, then a macOS DMG/zip in `release/` |

Run the checks:

```bash
npm run lint
npx tsx --test tests/*.test.ts      # full suite, no network needed
```

## Keys

Open **KEYS** in the app, or set the variables in `.env`:

- `GEMINI_API_KEY` from Google AI Studio. The default model is `gemini-3.5-flash-lite`;
  override it with `CTB_GEMINI_MODEL`.
- `BINANCE_TESTNET_API_KEY` / `BINANCE_TESTNET_API_SECRET` from testnet.binancefuture.com.
  Futures permission only. Do not enable withdrawals.
- `BINANCE_API_KEY` / `BINANCE_API_SECRET` for live keys, only if you intend to use them.

A saved key is tested before it is stored. The app shows only the last four characters. Keys are written
to the encrypted vault and to `.env`, never to the browser and never to the database in clear text. Error
messages pass through `redactSecrets()`.

## How it works

```
Binance public data (REST + WS)         news RSS, Fear & Greed, macro
  candles 1m-4h, ticker, funding, OI            |
  liquidations, taker flow, order book          |
        |                                       |
        +---> server/quant.ts: compact state, brackets, base rates, EV, cost model
                         |
                         v
        Gemini: labellable questions per closed bar (server/quant.ts, perp-v2)
                         |
                         v
        strict JSON parsing, then calibration: w * model + (1 - w) * base rates
                         |
                         v
        server/engine.ts: EV gates, risk sizing, portfolio caps, halt checks
                         |
                         v
        server/binancePrivate.ts: entry -> protective stop/target -> verified exit
                         |
                         v
        SQLite + state file -> labels -> EVAL / VALID views and reports
```

Main server files:

| File | Role |
|---|---|
| `server.ts` | Process entry: settings, engine, Express app, WebSocket, shutdown |
| `server/app.ts` | All HTTP routes, static UI, WebSocket server |
| `server/engine.ts` | Orchestration: decisions, orders, reconciliation, evaluation |
| `server/modelClient.ts` | Gemini client, JSON schema, retries, request budget |
| `server/quant.ts` | State builder, questions, base rates, brackets, EV |
| `server/binancePublic.ts` | Public market data, universe, symbol validation |
| `server/binancePrivate.ts` | Signed requests, order params, private stream |
| `server/auth.ts` | Local/remote auth, sessions, rate limits, CSRF, headers |
| `server/config.ts` | Settings from env, editable field metadata, `.env` writes |
| `server/secrets.ts` | Encrypted vault and secret redaction |
| `server/persistence.ts` | Atomic state file, backup, corruption recovery |
| `server/db.ts` | SQLite schema and snapshot writes |

## Storage

State lives outside the code, in `CALIBRAIN_DATA_DIR` (default `.data/`, or the Electron user data
folder on desktop):

| Path | Content |
|---|---|
| `calibrain.db` | SQLite: settings, vault blob, engine snapshot, trades, events |
| `harness-state.json` (+ `.bak`) | Engine snapshot, written atomically |
| `secrets.enc.json` | AES-256-GCM encrypted API keys |
| `.master.key` | Vault key, mode 0600. Keep it with the data folder |
| `auth.json` | Salted scrypt hash of the operator PIN/passphrase |

Saved settings are replayed from the database on start, so a value changed in the UI wins over `.env`.

## Network and access

- Binds to `127.0.0.1` by default. Set `BIND_HOST=0.0.0.0` to expose it on the network.
- Requests from the local machine are trusted. Remote requests need a session, from a 4-digit PIN or a
  passphrase set on first use, or from `CALIBRAIN_ACCESS_TOKEN`.
- Rate limits apply to auth, control and model routes. Five failed logins lock that address out for a
  growing time. Sessions live 12 hours.
- `X-Forwarded-For` is honoured **only** when `CALIBRAIN_TRUST_PROXY=1` is set for a real reverse proxy.
  Without it, the TCP peer address is used, so a client cannot pick its own rate-limit key.
- WebSocket clients authenticate with the `cbauth.<base64url token>` subprotocol, not a query string.
- State-changing requests need the `X-Calibrain-Request` header, and cross-site origins are rejected.

## Configuration

Every value below has an editable field in **CONFIG** or **STRAT**, except the key and network ones. The
full list is in `server/config.ts` (`EDITABLE_LIST`).

| Variable | Default | Meaning |
|---|---|---|
| `CTB_VENUE` | `binance-testnet` | `binance-testnet` or `binance` (live) |
| `CTB_SYMBOLS` | BTCUSDT, ETHUSDT, HYPEUSDT, XRPUSDT, SOLUSDT, DOGEUSDT, XAUUSDT | Symbols to watch and trade |
| `CTB_DECISION_TF` | `5` | Decision bar in minutes: `1`, `5`, `15`, `60` |
| `CTB_HORIZON_BARS` / `CTB_ATR_TF` | `24` / `15` | Horizon in bars, ATR timeframe |
| `CTB_TRADING_ENABLED` | `0` | Start with automation off |
| `CTB_ALLOW_SHORT` | `1` | Allow short entries |
| `CTB_EXPLORATION` / `CTB_EXPLORE_RISK_PCT` | `0` / `0.1` | Trade the lean at reduced risk when gates block |
| `CTB_BRACKET_MODE` / `CTB_SL_SIGMA` / `CTB_REWARD_RISK` | `vol` / `1.0` / `1.5` | Volatility bracket |
| `CTB_MAX_COST_R` / `CTB_AUTO_HORIZON` | `0.2` / `1` | Cost floor, horizon extension |
| `CTB_MIN_EDGE_R` / `CTB_MIN_SETUP_QUALITY` / `CTB_MIN_DIRECTION_MARGIN` | `0.15` / `1.5` / `0.03` | Strict gates |
| `CTB_TAKER_FEE_BP` / `CTB_MAKER_FEE_BP` / `CTB_SLIPPAGE_BP` | `5.5` / `2` / `2` | Cost model |
| `CTB_STOP_SLIP_BP` / `CTB_TIME_EXIT_SLIP_BP` | `5` / `2` | Exit cost defaults |
| `CTB_ENTRY_MODE` / `CTB_MAKER_WAIT_S` | `maker` / `20` | Entry handling |
| `CTB_EXIT_MODE` / `CTB_BACKSTOP_MULT` | `managed` / `2` | Exit handling and exchange backstop |
| `CTB_TPSL_TRIGGER` | `LastPrice` | `LastPrice` or `MarkPrice` |
| `CTB_SYMMETRIZE` | `1` | Ask the mirrored market too and average |
| `CTB_TRADE_TRIGGER` / `CTB_DIRECTION_SOURCE` | `events` / `model` | When to trade, and which side |
| `CTB_REQUIRE_BIG_MOVE` / `CTB_REQUIRE_VALIDATED` | `1` / `0` | Extra filters |
| `CTB_RISK_PER_TRADE_PCT` | `0.5` | Equity lost if a stop is hit |
| `CTB_MAX_POSITIONS` / `CTB_MAX_SAME_SIDE` | `10` / `4` | Position caps |
| `CTB_MAX_OPEN_RISK_PCT` / `CTB_DAILY_LOSS_LIMIT_PCT` | `2` / `3` | Portfolio risk, daily halt |
| `CTB_MAX_LEVERAGE` / `CTB_MAX_NOTIONAL_USDT` | `3` / `5000` | Hard caps per position |
| `CTB_MAX_ENTRY_SLIP_BP` / `CTB_EXIT_CHASE_STEP_BP` | `10` / `10` | Slippage control |
| `CTB_MAX_SPREAD_BP` / `CTB_MAX_TESTNET_SPREAD_BP` / `CTB_MIN_DEPTH_MULT` | `15` / `25` / `3` | Liquidity gates |
| `CTB_KAIROS_MAX_RPH` / `CTB_KAIROS_CONCURRENCY` | `100` / `2` | Model budget and parallelism |
| `CTB_KAIROS_TIMEOUT_S` | `120` | Per-request timeout |
| Probe rate (UI setting) | `0.05` | Share of decisions that get repeat/mirror probes |
| `GEMINI_API_KEY` / `CTB_GEMINI_MODEL` | - / `gemini-3.5-flash-lite` | Model credentials |
| `PORT` / `BIND_HOST` | `3000` / `127.0.0.1` | Server address |
| `CALIBRAIN_DATA_DIR` | `.data` | State folder |
| `CALIBRAIN_TRUST_PROXY` | unset | Set `1` only behind a trusted reverse proxy |
| `CALIBRAIN_ACCESS_TOKEN` | unset | Use a token instead of a PIN |
| `CALIBRAIN_SESSION_SECRET` / `CALIBRAIN_MASTER_KEY` | unset | Fixed session secret / fixed vault key |

## Model budget

The Gemini free tier allows 15 requests/minute and 1,500/day, about 60 requests/hour around the clock.
The app refuses to raise `CTB_KAIROS_MAX_RPH` past that ceiling when you change timeframe or symbols. To
go faster you need a paid key: raise `CTB_KAIROS_MAX_RPH` yourself, and expect 429 errors if the quota is
not there.

## Safety

- Orders go only to the venue you selected: `testnet.binancefuture.com` or `fapi.binance.com`.
- Live switching and live automation need the confirmation phrase `ENABLE LIVE FUTURES`.
- A venue switch needs that venue's saved keys, no open bot trades, and turns automation off.
- Kill switch: the kill control in the top bar, or `POST /api/kill` with `confirm_live` when on live.
- On start the engine reconciles persisted open trades against the exchange. Until that finishes,
  automation stays off and a halt reason is shown. A position with no local record at startup halts
  trading.
- A position you open by hand while the bot runs, with a stop order of its own, is shown as external.
  The bot does not trade it or manage it, and it does not halt the bot. A position with no stop at all
  does halt trading.
- Unverified protection orders, orphaned positions and failed closes halt trading.
- Daily loss limit, per-trade risk, same-side cap, open-risk cap, leverage and notional caps.

## Status and limits

- The harness trades real exchange rules on testnet by default. Testnet liquidity is thin, so fills
  there say little about live fills.
- P&L is shown gross and net of fees. R and the drawdown use the net figure, so they compare with the
  EV the bot used to enter.
- Positions opened by hand are shown but not managed by the bot, except by the kill switch.
- `CALIBRAIN_IMPROVEMENT_REPORT.md`, `CALIBRAIN_GEMINI_AUTOTRADE_SYNC_REPORT.md`,
  `FULLSCREEN_PANEL_FIX_REPORT.md` and `walkthrough.md` are dated engineering notes, not current specs.
  This README and the code are the source of truth.

## License

MIT. See `LICENSE`. No warranty.
