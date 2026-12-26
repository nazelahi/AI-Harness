# AI Harness

A real-time forward-testing & execution terminal for trading Binance USDⓈ-M perpetual futures with calibrated classification models. On each closed bar (or event trigger), the harness extracts compact market state, queries Google Gemini (and optionally on-device Apple Intelligence on macOS 26+), calibrates probabilities against empirical base rates, converts them into net-of-cost Expected Value (`EV`) in `R`, enforces Signal Integrity & portfolio risk gates, and scores every forecast against actual market outcomes.

> [!WARNING]
> **Testnet by default. Live trading is at your own risk.**
> The default venue is the Binance Futures **testnet** (`binance-testnet`). Switching to live Binance Futures (`binance`) and enabling live automation both require entering an explicit confirmation phrase (`ENABLE LIVE FUTURES`) in the UI or API. Nothing here is financial advice. This is research software.

---

## Screenshots

### Monitor Terminal — Solarized Dark Theme (`F1`)
> Real-Time 10-stage **Neural Core** pipeline, **Gemini Signal** breakdown, candlestick chart, **Testnet account**, **Markets**, **Relative performance**, **Market map**, **Order book**, and compact **Decisions & Positions** dock.

![AI Harness Monitor — Dark Theme](docs/screenshots/monitor-dark.png)

### Monitor Terminal — Solarized Light Theme (`F1`)
> High-contrast **Solarized Light** sea-glass theme synchronized across charts, SVGs, Neural Core, and panels.

![AI Harness Monitor — Light Theme](docs/screenshots/monitor-light.png)

### News & Gemini Event Catalysts (`F4`)
> Catalyst sentiment & impact distribution bars, organized **Gemini event catalysts** panel with filters, and searchable **Headlines** feed.

![AI Harness News & Event Catalysts](docs/screenshots/news-catalysts.png)

---

## Key Features

- **Real-Time Neural Core**: Interactive 10-stage SVG signal pipeline (`Market Data → Features → Gemini AI / Apple Intel → Consensus → Integrity → Quant EV → Risk Gate → Decision → Execution`), live processing indicators, clickable stage inspector, timeline stream, cycle replay, and single-provider bypass visualization.
- **Six Workspace Views (`F1`–`F6`) & Command Bar (`/`)**:
  - `Monitor (F1)` — Neural Core, candlestick / CaliAshi / CaliCells / 3D **CaliTerrain** price & bracket charts, draggable panel layout, order book, macro/tape feed, and floating Decisions & Positions dock.
  - `Evaluate (F2)` — Calibration curves, reliability diagrams, EV monotonicity, base-rate comparisons, PIT histograms, consistency checks, and Markdown report export.
  - `Validation (F6)` — Walk-forward statistical validation diagnostics and regime performance.
  - `Trades (F3)` — Trade execution ledger, gross vs. net P&L, `R`-multiples, and slippage tracking.
  - `News (F4)` — Automatic Gemini-extracted Event Catalysts with directional/asset filtering alongside searchable Market Headlines.
  - `Log (F5)` — Engine diagnostic and event logs.
- **Dual-Theme Glassmorphic UI**: Toggle seamlessly between **Dark** (frosted teal Solarized Dark) and **Light** (frosted sea-glass Solarized Light) in the header; theme state persists locally and syncs across all charts and SVGs.
- **Dual-Provider AI & Calibration**: Uses `@google/genai` (`gemini-3.5-flash-lite` by default) with strict JSON schema output, mirror/probe symmetry verification, and optional consensus with on-device **Apple Intelligence** (`native/apple-intelligence`) on macOS 26+.
- **Fail-Closed Trading Safety**: Exchange-level protective stops/targets, startup position reconciliation, external manual-position isolation, daily loss limit, leverage/notional caps, spread & depth liquidity gates, and one-click Kill Switch.
- **Encrypted Key Vault & Auth**: AES-256-GCM encrypted API key storage (`secrets.enc.json`), scrypt-hashed operator PIN/passphrase authentication for remote connections, CSRF protection, and secret redaction across logs.

---

## Requirements

- **Node.js `22.6` or later** (Node 24 recommended; required for `node:sqlite` and native TypeScript type-stripping on `npm start`)
- **npm** (or Bun)
- **Gemini API key** (from Google AI Studio) for live model inference
- **Binance Futures API keys** (Testnet keys from `testnet.binancefuture.com` for the default venue)
- *(Optional, desktop)* **macOS 26+** for the Electron desktop build & on-device Apple Intelligence integration

---

## Installation

### 1. Clone the repository & install dependencies

```bash
git clone <your-repo-url>
cd <your-repo-directory>
npm install
```

### 2. Configure environment variables (optional)

You can copy `.env.example` to `.env` before starting, or enter your API keys directly inside the app's **KEYS** modal after launch:

```bash
cp .env.example .env
```

Minimum useful `.env` values for local testnet usage:

```env
PORT=3000
BIND_HOST=127.0.0.1
GEMINI_API_KEY=your_gemini_api_key
BINANCE_TESTNET_API_KEY=your_testnet_api_key
BINANCE_TESTNET_API_SECRET=your_testnet_api_secret
CTB_VENUE=binance-testnet
CTB_TRADING_ENABLED=0
```

> [!TIP]
> You do not need to put secrets in `.env` manually—keys entered in the **KEYS** dialog inside the web UI are validated against the provider/exchange and saved to the local AES-256-GCM encrypted vault automatically.

### 3. Run the application

**Development mode** (Express + WebSocket backend + Vite middleware on a single port):

```bash
npm run dev
```

Open **`http://127.0.0.1:3000`** in your browser. The server serves both the REST API, `/ws` live stream, and React UI from port `3000`.

**Production build & start:**

```bash
npm run build
npm start
```

### 4. Desktop app (Electron, optional)

```bash
# Run in Electron window during development
npm run electron:dev

# Package macOS DMG / zip into release/
npm run electron:build:mac
```

### 5. Verify with typecheck & test suite

```bash
npm run lint
npm test          # runs npx tsx --test tests/*.test.ts (offline test suite)
```

---

## Available Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start dev server (`tsx server.ts` + Vite middleware) at `http://127.0.0.1:3000` |
| `npm run build` | Build production frontend bundle into `dist/` |
| `npm start` | Start production server (`node server.ts`, Node 22.6+) |
| `npm run preview` | Preview built frontend UI via Vite |
| `npm run lint` / `npm run typecheck` | Run TypeScript check (`tsc --noEmit`) |
| `npm test` | Run all unit & integration tests (`tests/*.test.ts`) |
| `npm run electron:dev` | Build Electron main process and launch desktop window |
| `npm run electron:build:mac` | Build UI + Electron main process and package macOS DMG/zip |
| `npm run clean` | Clean build artifacts (`dist`, `dist-electron`, `release`) |

---

## Stack

| Layer | Technology |
|---|---|
| Backend | Node.js + TypeScript, Express 4, `ws` WebSocket, SSE |
| Frontend | React 19, Vite 8, Tailwind CSS v4, `lightweight-charts`, `three`, `lucide-react` |
| Market Data | Binance USDⓈ-M Futures public REST + WebSocket (`server/binancePublic.ts`) |
| Execution | Binance Futures signed REST + private User Data Stream (`server/binancePrivate.ts`) |
| AI Inference | Google Gemini via `@google/genai` (`server/modelClient.ts`), optional Apple Intelligence (`server/appleIntelligence.ts`) |
| Persistence | Node built-in SQLite (`node:sqlite`), atomic JSON snapshots, AES-256-GCM key vault |
| Desktop | Electron (`electron/main.ts`) + `electron-builder` |

---

## How It Works

```text
Binance public data (REST + WS)          News RSS, Fear & Greed, macro
  candles 1m-4h, ticker, funding, OI             |
  liquidations, taker flow, order book           |
        |                                        |
        +---> server/quant.ts: compact state, brackets, base rates, EV, cost model
                         |
                         v
        Gemini (+ optional Apple Intelligence): structured schema questions per closed bar
                         |
                         v
        Strict JSON validation -> calibration: w * model + (1 - w) * base rates
                         |
                         v
        server/signalIntegrity.ts & server/engine.ts: EV gates, risk sizing, portfolio caps
                         |
                         v
        server/binancePrivate.ts: entry -> protective stop/target -> verified exit
                         |
                         v
        SQLite + atomic state -> outcome labels -> EVAL / VALID reports & Neural Core replay
```

### Core Server Modules

| File | Responsibility |
|---|---|
| `server.ts` | Process entry: settings, engine boot, Express app, WebSocket, graceful shutdown |
| `server/app.ts` | HTTP API routes, static UI serving, WebSocket broadcast server |
| `server/engine.ts` | Decision orchestration, order lifecycle, position reconciliation, outcome labeling |
| `server/neuralCore.ts` | Real-time 10-stage pipeline telemetry, event bus, and cycle snapshots |
| `server/consensus.ts` | Dual-provider consensus arbitration (`Gemini` + `Apple Intelligence`) |
| `server/signalIntegrity.ts` | Forecast integrity verification, mirror/probe checks, drift guards |
| `server/modelClient.ts` | Gemini structured output client, retries, rate budget enforcement |
| `server/quant.ts` | Compact market state, question sets (`perp-v2`), base rates, brackets, EV/cost model |
| `server/binancePublic.ts` | Public market data, symbol universe, order book depth, klines |
| `server/binancePrivate.ts` | Signed REST orders, leverage, protective stop/target management, private stream |
| `server/auth.ts` | Local/remote session auth, rate limits, CSRF & origin checks |
| `server/config.ts` | Environment & DB settings registry, editable UI metadata |
| `server/secrets.ts` | AES-256-GCM vault encryption and automatic secret redaction |
| `server/db.ts` | SQLite (`node:sqlite`) schema and persisted history |

---

## Keys & Storage

Open **KEYS** in the top bar (or press `/` and type `KEYS`), or configure `.env`:

- **`GEMINI_API_KEY`**: From Google AI Studio. Default model is `gemini-3.5-flash-lite` (override via `CTB_GEMINI_MODEL`).
- **`BINANCE_TESTNET_API_KEY` / `BINANCE_TESTNET_API_SECRET`**: From `testnet.binancefuture.com`. Enable **Futures** permission only; never enable withdrawals.
- **`BINANCE_API_KEY` / `BINANCE_API_SECRET`**: Live Binance USDⓈ-M Futures keys, only if you intend to trade live.

Runtime state is stored outside source control in `CALIBRAIN_DATA_DIR` (defaults to `.data/`, or Electron `userData` on desktop):

| File | Contents |
|---|---|
| `calibrain.db` | SQLite database: settings, encrypted vault blob, engine snapshot, trades, events |
| `harness-state.json` (+ `.bak`) | Atomic engine state snapshot & backup |
| `secrets.enc.json` | AES-256-GCM encrypted API credentials |
| `.master.key` | Vault key (`0600` permissions) — back this up alongside your data folder |
| `auth.json` | Salted scrypt hash of operator PIN/passphrase |

Saved UI settings are stored in SQLite (`settings_env`) and, when `.env` writes are enabled locally, also written to `.env`. On restart, explicit environment / `.env` values take precedence while SQLite restores any unset keys (and acts as the sole persistence store when `CALIBRAIN_DISABLE_ENV_FILE_WRITE=1` or running on Cloud Run).

---

## Network & Access Control

- Binds to `127.0.0.1` by default (`0.0.0.0` if `BIND_HOST=0.0.0.0` is set).
- Requests from `127.0.0.1` are treated as local operator sessions; remote connections require authentication via an operator PIN/passphrase set on first launch or `CALIBRAIN_ACCESS_TOKEN`.
- Auth, control, and model routes are rate-limited with progressive lockout on repeated failed attempts (12-hour sessions).
- `X-Forwarded-For` is honored **only** when `CALIBRAIN_TRUST_PROXY=1` is explicitly enabled behind a trusted reverse proxy.
- State-changing endpoints enforce the `X-Calibrain-Request` header and reject cross-site origins; WebSocket auth uses the `cbauth.<base64url token>` subprotocol.

---

## Configuration

Every trading and strategy variable below can be edited live inside the app's **CONFIG** or **STRAT** modals (full metadata lives in `server/config.ts`):

| Variable | Default | Meaning |
|---|---|---|
| `CTB_VENUE` | `binance-testnet` | `binance-testnet` or `binance` (live) |
| `CTB_SYMBOLS` | `BTCUSDT, ETHUSDT, HYPEUSDT, XRPUSDT, SOLUSDT, DOGEUSDT, XAUUSDT` | Symbols watched & traded |
| `CTB_DECISION_TF` | `5` | Decision timeframe in minutes (`1`, `5`, `15`, `60`) |
| `CTB_HORIZON_BARS` / `CTB_ATR_TF` | `24` / `15` | Holding horizon in bars & ATR timeframe |
| `CTB_TRADING_ENABLED` | `0` | Automation disabled by default on boot |
| `CTB_ALLOW_SHORT` | `1` | Allow short positions |
| `CTB_EXPLORATION` / `CTB_EXPLORE_RISK_PCT` | `0` / `0.1` | Reduced-risk exploration mode when strict gates block |
| `CTB_BRACKET_MODE` / `CTB_SL_SIGMA` / `CTB_REWARD_RISK` | `vol` / `1.0` / `1.5` | Volatility bracket configuration |
| `CTB_MAX_COST_R` / `CTB_AUTO_HORIZON` | `0.2` / `1` | Cost floor (`R`) & horizon extension |
| `CTB_MIN_EDGE_R` / `CTB_MIN_SETUP_QUALITY` / `CTB_MIN_DIRECTION_MARGIN` | `0.15` / `1.5` / `0.03` | Strict trade entry thresholds |
| `CTB_TAKER_FEE_BP` / `CTB_MAKER_FEE_BP` / `CTB_SLIPPAGE_BP` | `5.5` / `2` / `2` | Fee & slippage cost model |
| `CTB_STOP_SLIP_BP` / `CTB_TIME_EXIT_SLIP_BP` | `5` / `2` | Exit slippage assumptions |
| `CTB_ENTRY_MODE` / `CTB_MAKER_WAIT_S` | `maker` / `20` | Entry order routing & maker timeout |
| `CTB_EXIT_MODE` / `CTB_BACKSTOP_MULT` | `managed` / `2` | Exit management & exchange backstop stop |
| `CTB_TPSL_TRIGGER` | `LastPrice` | `LastPrice` or `MarkPrice` |
| `CTB_SYMMETRIZE` | `1` | Query mirrored market frame and average |
| `CTB_TRADE_TRIGGER` / `CTB_DIRECTION_SOURCE` | `events` / `model` | Signal trigger & side selection |
| `CTB_REQUIRE_BIG_MOVE` / `CTB_REQUIRE_VALIDATED` | `1` / `0` | Volatility move & walk-forward filters |
| `CTB_RISK_PER_TRADE_PCT` | `0.5` | Account equity risked per strict stop |
| `CTB_MAX_POSITIONS` / `CTB_MAX_SAME_SIDE` | `10` / `4` | Portfolio concurrency & directional limits |
| `CTB_MAX_OPEN_RISK_PCT` / `CTB_DAILY_LOSS_LIMIT_PCT` | `2` / `3` | Open stop-risk cap & daily loss halt |
| `CTB_MAX_LEVERAGE` / `CTB_MAX_NOTIONAL_USDT` | `3` / `5000` | Hard per-position leverage & notional caps |
| `CTB_MAX_ENTRY_SLIP_BP` / `CTB_EXIT_CHASE_STEP_BP` | `10` / `10` | Slippage & chase step guardrails |
| `CTB_MAX_SPREAD_BP` / `CTB_MAX_TESTNET_SPREAD_BP` / `CTB_MIN_DEPTH_MULT` | `15` / `25` / `3` | Liquidity & spread gates |
| `CTB_KAIROS_MAX_RPH` / `CTB_KAIROS_CONCURRENCY` | `100` / `2` | Model hourly budget & concurrency |
| `CTB_KAIROS_TIMEOUT_S` | `120` | Per-request timeout (seconds) |
| `GEMINI_API_KEY` / `CTB_GEMINI_MODEL` | `-` / `gemini-3.5-flash-lite` | Gemini credentials & model ID |
| `PORT` / `BIND_HOST` | `3000` / `127.0.0.1` | HTTP/WebSocket listen port & host |
| `CALIBRAIN_DATA_DIR` | `.data` | Persistent data & encrypted vault directory |
| `CALIBRAIN_TRUST_PROXY` | unset | Set `1` only behind a trusted reverse proxy |
| `CALIBRAIN_ACCESS_TOKEN` | unset | Token auth alternative to operator PIN |
| `CALIBRAIN_SESSION_SECRET` / `CALIBRAIN_MASTER_KEY` | unset | Override auto-generated session/vault secrets |

---

## Safety & Limits

- **Testnet isolation**: Orders route strictly to `testnet.binancefuture.com` unless explicitly switched to `fapi.binance.com` with `ENABLE LIVE FUTURES`.
- **Venue switch guard**: Switching venues requires saved credentials for the target venue, zero open harness positions, and resets automation to OFF.
- **Reconciliation & halt rules**: Startup reconciles persisted positions against the exchange; orphaned positions, unverified protective stops, or failed closes halt automation immediately.
- **External position isolation**: Manual positions opened directly on the exchange with their own stop order are tracked as external and untouched by automation (except via the global Kill Switch); unstopped manual positions halt trading.
- **Net-of-cost accounting**: Reported `R`-multiples, EV gates, and drawdowns account for commissions and slippage rather than gross price movement.

---

## License

MIT — see [`LICENSE`](LICENSE). Provided as-is with no warranty.
