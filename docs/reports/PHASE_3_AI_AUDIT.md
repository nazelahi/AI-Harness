# PHASE 3 — AI ARCHITECTURE & INTELLIGENCE REPAIR AUDIT

## Overview
This audit document covers the comprehensive inspection, repair, and hardening of the AI decision pipeline in Calibrain Harness (`server/modelClient.ts`, `server/engine.ts`, and associated telemetry/risk modules).

---

## 1. Provider Attribution & Fallback Telemetry
### Problem Statement
Previously, fallback events between Gemini and Apple Intelligence (or simulated fallbacks) obscured actual provider identity, returning generic metadata or incorrect attribution when a primary provider failed or timed out.

### Repairs Implemented
- **Explicit Telemetry Contract (`SystemOneResult`)**: Every AI decision now returns a structured object detailing:
  - `requestedProvider`: (`'gemini'` | `'apple'`)
  - `actualProvider`: (`'gemini'` | `'apple'`)
  - `requestedModel`: String identifier requested.
  - `actualModel`: String identifier actually executed.
  - `fallbackOccurred`: Boolean flag.
  - `fallbackReason`: Description of why fallback triggered (e.g. timeout, quota exhaustion, network error).
  - `attempts`: Integer count of request tries.
  - `latencyMs`: Roundtrip duration in milliseconds.
  - `status`: `'success'` | `'fallback'` | `'failed'`.
  - `usage`: Extracted token counts (`promptTokenCount`, `candidatesTokenCount`, `totalTokenCount`) from `@google/genai` `usageMetadata`.
- **Persistence**: Engine decision persistence stores `model_meta_json` and `usage_json` in SQLite for auditability and quantitative backtesting.

---

## 2. Request Budget & Quota Management
### Problem Statement
Unbounded API retries and lack of rate-limit / quota awareness risked 429 (`RESOURCE_EXHAUSTED`) lockups or cascading failures during high volatility.

### Repairs Implemented
- **Atomic Quota Reservation (`RateBudget`)**: Before dispatching API requests to Gemini or Apple Intelligence, calls must acquire an atomic budget token (`rateBudget.acquireToken(provider)`).
- **Exponential Backoff with Jitter**: Retries on transient errors (HTTP 429, 500, 503, connection timeouts) enforce randomized exponential backoff delays.
- **Quota Exhaustion Handling**: When Gemini returns quota exhaustion (`RESOURCE_EXHAUSTED` or HTTP 429), the client immediately transitions to Apple Intelligence (or fallback) with explicit reason logging, never looping endlessly.

---

## 3. Strict Response Validation
### Problem Statement
LLMs can occasionally return malformed JSON, out-of-range probabilities, non-finite numbers (NaN, Infinity), or missing schema fields, which previously could be ingested as valid trading signals.

### Repairs Implemented
- **Rigorous Parser (`parseSystemOneResponse`)**:
  - Validates all required top-level fields (`direction`, `probabilities`, `scores`, `confidence`, `reasoning`).
  - Enforces probability range `[0.0, 1.0]` for each direction (`long`, `short`, `flat`).
  - Enforces probability sum normalization: sum must equal `1.0 ± 0.01`.
  - Validates score ranges `[0.0, 4.0]` and finite values (`Number.isFinite`).
  - Rejects malformed JSON or invalid schema structures immediately with descriptive error throws rather than silent coercion.

---

## 4. Trading Decision Consistency & Risk Enforcement
### Problem Statement
AI decisions (BUY, SELL, HOLD, EXIT) needed strict safety guarantees to ensure HOLD cannot trigger new entries, EXIT targets valid open positions, and risk rules override unsafe AI outputs.

### Repairs Implemented
- **Direction & Side Enforcement**:
  - HOLD (`flat`) cannot initiate new trading exposure.
  - EXIT signals must reference an active, matching open position in Hedge or One-Way mode.
  - AI confidence scores are treated as probabilistic indicators, never as guaranteed profitability metrics.
- **Risk Override**: Backend risk management checks (daily loss limits, margin checks, leverage ceilings, spread thresholds) run immediately after AI parsing and can veto or override any AI signal.

---

## 5. Market Snapshot Synchronization
- Guaranteed `barTimeMs`, symbol string, timeframe, strategy version, and risk configuration are atomically bound to the decision payload, preventing stale-candle execution or mismatched market contexts.
