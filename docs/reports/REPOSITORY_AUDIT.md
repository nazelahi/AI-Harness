# Repository Audit — `calibrain-harness`

**Date**: 2026-12-18  
**Baseline Test Run**: `npm test` (`tsx --test tests/*.test.ts`) → **170 / 170 passed**, 0 failed, 0 cancelled, 0 skipped (~10.15s).  
**Environment**: Linux runtime; `BINANCE_API_KEY`, `BINANCE_TESTNET_API_KEY`, and `GEMINI_API_KEY` are **not** present in the process environment. `apple-intelligence-native` is macOS-only (`process.platform !== "darwin"` returns unavailable on Linux).

---

## 1. Actual Architecture

- **Runtime**: Node.js + Express (`server.ts`, `server/app.ts`) serving a React 19 + Vite 8 + TypeScript frontend (`src/`).
- **Persistence**:
  - Primary relational store: Node built-in `node:sqlite` (`DatabaseSync`) in `server/db.ts` (WAL mode, `schema_migrations` table, currently at schema version **1** with `kv_state`, `trades`, and `events`).
  - Atomic JSON snapshot backup: `server/persistence.ts` (`harness-state.json` + `.bak`, `STATE_VERSION = 1`).
  - Encrypted secret vault: `server/secrets.ts` (AES-256-GCM backed by env key / Electron safeStorage / machine-derived fallback; never exposes secrets to frontend/logs).
- **Auth & Security**: `server/auth.ts` enforces local-direct bypass vs Bearer/`X-Calibrain-Token`/WS subprotocol authentication, CSRF origin checks, security headers, rate limiting, and lockout.
- **Market Data**: `server/binancePublic.ts` + `server/store.ts` + `server/contextFeed.ts` (Binance USDⓈ-M Futures public REST/WS, order book, ticker, bars, funding, OI, Fear & Greed, macro tickers, RSS news).
- **Quantitative Engine**: `server/quant.ts` (indicators, market snapshot, `computeCosts`, `computeBracket`, `mirrorState`, regime classification).
- **AI Signal Generation**: `server/modelClient.ts` (Gemini via `@google/genai` and Apple Intelligence via `server/appleIntelligence.ts` + `native/apple-intelligence/`).
- **Execution & Reconciliation**: `server/binancePrivate.ts` (Binance USDⓈ-M Futures private REST/WS, precision/filters, client order IDs, `placeOrder`, `placeProtectiveOrders`, `setTradingStop`, `closePositionMarket`, One-Way & Hedge Mode support). **No Spot execution client currently exists.**
- **Core Orchestrator**: `server/engine.ts` (decision loop, bar labeling, calibration, execution, maker fill watching, private WS handling, startup reconciliation, validation metrics, SSE/WS broadcasts).
- **Frontend**: `src/App.tsx` → `src/components/Terminal.tsx` with `Views.tsx`, `Validation.tsx`, `Monitor.tsx`, `Charts.tsx`, `StrategyModal.tsx`, `ConfigModal.tsx`, `KeysModal.tsx`, `AuthGate.tsx`, and lib helpers in `src/lib/`.

---

## 2. Existing Working Features (Preserve)

- 7-question structured forecast schema (`long_bracket`, `short_bracket`, `return_distribution`, `direction`, `big_move`, `mean_reversion`, `setup_quality`) and strict JSON/range/sum validation (`server/modelClient.ts`).
- `mirrorState` directional symmetry flipping (`server/quant.ts`).
- Rate budget tracking and provider attribution (`server/modelClient.ts`).
- Binance USDⓈ-M Futures signed REST client, precision/filter validation, idempotent `clientOrderId` pre-check on retryable 5xx/timeouts, `-4130` conflict handling with rollback, and Hedge Mode positionSide scoping (`server/binancePrivate.ts`).
- Startup exchange reconciliation, provisional trade tracking, duplicate execution event handling, and `killAll` verification (`server/engine.ts`).
- Encrypted secret vault, auth middleware, CSRF protection, and secret redaction (`server/secrets.ts`, `server/auth.ts`).
- Non-look-ahead `1m` bar labeling (`labelPendingDecisions` in `server/engine.ts`).
- Existing 170 passing automated tests across 14 files in `tests/`.

---

## 3. Verified Defects & Missing Capabilities

### Phase 1 — Critical Execution & Cost Accuracy (CRITICAL)
1. **Take-Profit Fee Mismodeling**:
   - `server/quant.ts:293` (`computeCosts`): hardcodes `targetExit = s.maker_fee_bp` with zero slippage, even though `placeProtectiveOrders` (`server/binancePrivate.ts:1382`) submits `TakeProfitMarket` orders (taker fee + slippage + spread crossing).
   - `server/app.ts:767` (`/api/strategy`) duplicates `entryCost + s.maker_fee_bp` instead of reusing `computeCosts(s)`.
   - Missing spread crossing cost, Spot vs Futures fee differentiation, and Futures funding cost modeling.
2. **Silent Maker-to-Market Fallback**:
   - `server/engine.ts:3626`: `const useMaker = this.s.entry_mode === "maker" && bboEff.bid1 > 0 && bboEff.ask1 > 0;` silently downgrades Maker mode to Market execution when BBO is missing or invalid.
   - `server/engine.ts:3352`: book staleness check skips when `fresh.book_age_s == null`.
   - Trade records store only a single `entry_mode` string instead of separate `requested_execution_mode`, `actual_execution_mode`, `fallback_occurred`, and `fallback_reason`.
3. **Missing Post-Fill Risk Authorization**:
   - `handlePrivateExecution` (`server/engine.ts:930`) and `executeSignalUnlocked` (`server/engine.ts:3889`) recompute `tr.risk_usd` after fills but never compare actual risk/exposure against the authorized risk budget. Worse fills or slippage can silently increase realized risk without halting entries, recording an incident, alerting, or attempting safe risk reduction.
   - Protective order quantity verification should explicitly verify SL/TP presence, side, and coverage quantity (including `closePosition` vs explicit quantity paths).
4. **Idempotency Hardening**:
   - Core `clientOrderId` pre-checks exist, but trade/execution records and restart recovery need verification across duplicate execution events, partial fills, cancel races, and timeouts.

### Phase 2 — Forecast Integrity & Signal Authorization (CRITICAL)
1. **Inverted Decision Pipeline Ordering**:
   - `server/engine.ts:2670-2776`: Direction selection, `action` assignment, and strict/exploration entry authorization happen **before** coherence checks (`mutual_target_first` at line 2754, `dual_positive_raw_ev` at line 2758, `big_move_below_stop_prob`, `direction_bracket_conflict`, `mirror_disagreement`).
   - Coherence flags are display-only and do not gate entries.
2. **Missing Integrity State Machine**:
   - No typed `VALID | CAUTION | RESTRICTED | INVALID` gate controlling live vs paper authorization, EV margin escalation, or warning capture.
3. **Unsafe Exploration Mode**:
   - `server/engine.ts:2743`: `exploration_mode` authorizes live trades whenever `|evLong - evShort| >= explore_min_lean_r` even when **both** `evLong < 0` and `evShort < 0`. No paper-default guard, separate experimental risk budget, or explicit live experimental authorization gate.
4. **Incomplete Required Dimensions**:
   - Decision authorization checks only `long_bracket`, `short_bracket`, and `direction`, ignoring missing `return_distribution`, `big_move`, `mean_reversion`, or `setup_quality` questions.

### Phase 3 — Multi-Provider AI Consensus (HIGH)
- `server/modelClient.ts` supports only single-provider selection (`gemini` or `apple`) with automatic fallback from Apple to Gemini.
- Missing: independent parallel dual-provider forecasting on the same normalized snapshot, consensus engine (direction agreement, probability/EV disagreement, coherence comparison, reliability weighting), persistent per-provider reliability metrics (Brier, calibration error, direction accuracy, LONG/SHORT split, coverage, sample size), and explicit single-provider fallback policy.

### Phase 4 — Statistical Validation & Out-of-Sample Controls (HIGH)
- `fitCalibrator()` (`server/engine.ts:5040`) fits on all labelled independent windows without strict chronological `TRAINING | VALIDATION | UNTOUCHED_OOS` isolation or purge/embargo.
- `computeValidation()` (`server/engine.ts:5867`) has only a minimal expanding bracket-weight check. Missing: dataset SHA-256 hashing/versioning, full policy simulation (fees/spread/slippage/funding/sizing/exits), Sharpe/Sortino/ECE/LogLoss/CIs split by LONG & SHORT, multiple-testing controls, and automatic edge-expiration controller.

### Phase 5 — Unified Position Intelligence (HIGH)
- `DecisionRecord.action` is limited to `"long" | "short" | "flat"`.
- Missing: typed `BUY | SELL | HOLD | REDUCE | EXIT | REVERSE | FLAT` actions with explicit `position_intent` / `execution_intent` semantics for Spot, One-Way Futures, and Hedge-Mode Futures; validated Position State Machine (`FLAT | OPENING | OPEN | PARTIALLY_CLOSED | REDUCING | CLOSING | RECONCILING | ERROR`); safe multi-step `REVERSE` sequence.

### Phase 6 — Strategy Registry & Health Monitoring (HIGH)
- Only flat settings exist (`server/config.ts`). No persisted Strategy Registry with lifecycle (`EXPERIMENTAL | PAPER_VALIDATED | TESTNET_VALIDATED | APPROVED | ACTIVE | DEGRADED | SUSPENDED | RETIRED`), promotion gates, or independent Strategy Health Controller that suspends new entries while preserving protective exits and resists auto-reactivation on restart.

### Phase 7 — Testnet & Failure-Injection Verification (MEDIUM)
- Live Binance Testnet requests cannot execute in this environment without `BINANCE_TESTNET_API_KEY` / `BINANCE_TESTNET_API_SECRET`. Must be reported honestly as `NOT EXECUTED` while delivering a comprehensive failure-injection suite.

### Phase 8 — Frontend Intelligence Views (MEDIUM)
- Existing frontend views (`src/components/Views.tsx`, `src/components/Validation.tsx`, etc.) need minimal additive panels exposing Signal Integrity, Execution Cost/Mode/Risk Incidents, Statistical Validation (OOS/Sharpe/ECE/Edge), Consensus & Reliability, Position State, and Strategy Health — with zero fabricated metrics.

---

## 4. Dependency Relationships

```
server/config.ts
  └─> server/quant.ts (cost model, bracket, snapshot, mirrorState)
        ├─> server/signalIntegrity.ts (Phase 2 — to add)
        ├─> server/modelClient.ts ──> server/appleIntelligence.ts
        │     └─> server/consensus.ts (Phase 3 — to add)
        ├─> server/validation.ts (Phase 4 — to add)
        ├─> server/positionIntelligence.ts (Phase 5 — to add)
        └─> server/strategyRegistry.ts (Phase 6 — to add)
              └─> server/engine.ts
                    ├─> server/binancePublic.ts + server/store.ts + server/contextFeed.ts
                    ├─> server/binancePrivate.ts
                    ├─> server/db.ts + server/persistence.ts + server/secrets.ts
                    └─> server/app.ts (Express API + WS) ──> src/components/*
```

---

## 5. Existing Test Suite Baseline

14 test files in `tests/`:
`accountingGate.test.ts`, `aiHarness.test.ts`, `appleModel.test.ts`, `autoTradeFixes.test.ts`, `binancePrivate.test.ts`, `credentialStorage.test.ts`, `frontendLib.test.ts`, `marketAndQuant.test.ts`, `persistenceAndReconcile.test.ts`, `persistencePhase5.test.ts`, `riskAndAccounting.test.ts`, `securityApi.test.ts`, `testnetLifecycle.test.ts`, `testnetOrchestration.test.ts`.

Baseline result: **170 passed, 0 failed, 0 skipped** (`npm test`, 10.15s).

---

## 6. Regression Risks

- `server/engine.ts` is ~6,381 lines; edits must be strictly surgical and verified against all existing lifecycle/orchestration/reconciliation tests.
- Existing tests assert exact shapes on `computeCosts`, `computeBracket`, `TradeRecord`, `DecisionRecord`, `/api/strategy`, and `ModelClient` fallback behavior — all changes must preserve backward compatibility with existing fields and contracts.
- Database schema migrations must be additive (`CREATE TABLE IF NOT EXISTS` / guarded `ALTER TABLE`) so existing `.data` SQLite DBs upgrade cleanly without losing data.
