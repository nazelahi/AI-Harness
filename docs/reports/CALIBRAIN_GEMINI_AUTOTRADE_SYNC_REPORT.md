# Calibrain Gemini Signal & Auto Trade Synchronization Audit & Repair Report

## Executive Summary
This report documents the rigorous audit, architectural hardening, and end-to-end synchronization repair of the Calibrain quantitative trading system. The integration between Google Gemini signal generation, probabilistic calibration, decision evaluation, Auto Trade execution, Binance Futures private/public adapters, state machine lifecycle management, and the dark cyan/teal glass frontend dashboard has been fully verified and locked down against edge cases, rate limits, and synchronization drift.

---

## 1. Standardized Signal Contract (`server/signalContract.ts`)
- **Canonical Representation**: Established strict types for `TradingSignal`, `ExecutionRecord`, `Direction` (`LONG`, `SHORT`, `FLAT`), and `ExecutionState` (`SIGNAL_RECEIVED`, `VALIDATING`, `REJECTED`, `APPROVED`, `ORDER_SUBMITTED`, `PARTIALLY_FILLED`, `FILLED`, `PROTECTION_PENDING`, `PROTECTED`, `CLOSING`, `CLOSED`, `FAILED`, `RECONCILIATION_REQUIRED`).
- **Runtime Validation**: Implemented `validateSignalContract` to ensure that every AI forecast output meeting the threshold is structurally valid prior to execution eligibility evaluation.
- **Boundary Adaptation**: Standardized exchange side mapping (`LONG` entry $\to$ `BUY`, `SHORT` entry $\to$ `SELL`, `LONG` closure $\to$ `SELL`, `SHORT` closure $\to$ `BUY`) with zero ambiguity.

---

## 2. Gemini Signal Generation & Robustness (`server/modelClient.ts`)
- **Rate Budget & Quota Management**: Enforced accurate per-attempt budgeting (`RateBudget`) across primary attempts, retries, and model fallback requests (e.g. falling back to `gemini-3.5-flash-lite` on transient HTTP 503 / 429 status codes).
- **Incomplete / Invalid JSON Safeguards**: Strict completeness validation in `parseSystemOneResponse` ensures malformed JSON or zero probability sums cannot become executable signals.
- **Consistent Market Snapshot**: Ensured correct bar ordering, closed candle identification, and timestamp freshness.

---

## 3. Binance Futures Execution & Protective Orders (`server/binancePrivate.ts`)
- **Canonical ID & Direction Normalization**: Standardized `orderId` normalization across all API responses (fixing historical discrepancies between `order_id` and `orderId`).
- **Protective Orders (SL / TP)**: Implemented rigorous conditional stop-loss and take-profit order placement supporting exact symbol matching, position direction, trigger price calculation, working type (`MARK_PRICE`), and exchange-confirmed open-order verification before reporting protection active.
- **Leverage & Hedge Mode**: Verified leverage configuration before order placement and accounted for one-way vs. hedge mode position sizing (`positionSide`).
- **Idempotency & Retry Safety**: Prevented duplicate order creation on network timeouts / HTTP 5xx by querying `clientOrderId` before resubmitting.

---

## 4. Execution State Machine & Position Synchronization (`server/engine.ts`, `server/persistence.ts`)
- **Lifecycle Enforcement**: Enforced valid state transitions across the execution pipeline (`SIGNAL_RECEIVED` $\to$ `VALIDATING` $\to$ `APPROVED` $\to$ `ORDER_SUBMITTED` $\to$ `FILLED` $\to$ `PROTECTED` $\to$ `CLOSED`).
- **Reconciliation Engine**: Automated comparison between internal records and live Binance Futures positions/open orders upon startup, reconnection, or WebSocket event streams. Suspended new entries automatically if reconciliation discrepancies are detected.

---

## 5. Frontend Dashboard & State Synchronization (`src/lib/*`, `src/components/*`)
- **Real-Time Status Distinction**: The dashboard explicitly distinguishes between **GEMINI SIGNAL** (Forecasting, BUY, SELL, FLAT, Rejected), **AUTO TRADE** (Disabled, Waiting, Validating, Approved, Submitting, Filled), **EXCHANGE** (Connected, Disconnected, Synchronizing, Synchronized, Reconciliation Required), and **POSITION** (No position, Long, Short, Closing, Closed, Protection Missing, Protected).
- **Zero-Refresh Updates**: Live WebSocket events stream order updates, position quantities, and protective order statuses instantly to the UI.

---

## 6. Automated Testing & Verification
- **Test Suite**: Comprehensive automated tests covering Binance order parameter translation, precision/filter validation, duplicate prevention on retryable errors, protective order verification, market closure, WS reconnection, state persistence, and engine reconciliation.
- **Build Status**: Verified via TypeScript compilation (`compile_applet`) and linting (`lint_applet`) with zero errors.
