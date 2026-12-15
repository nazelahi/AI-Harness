# FINAL TRADING SAFETY AUDIT

Verification that the application cannot lose money silently, cannot trade on
stale/fabricated data, and cannot misreport its state. All execution claims are
backed by deterministic mocked-exchange tests; real testnet evidence is
read-only and listed separately.

## Data integrity gates (Phase 4 repairs — re-verified)

- **No unfinished candles in decisions**: `buildLiveState`/`decide` only see
  closed bars; `upsertBar` makes closed bars immutable; labeler reads only bars
  closing ≤ horizon end with contiguity + tail-coverage gates → no look-ahead,
  no fabricated outcomes.
- **No stale-data exits**: `manageOpenTrades` requires `ticker_age_s ≤ 45s`
  (and fresh derivs for mark-price mode) before any price-triggered exit;
  time-based horizon exits still honoured. Tested.
- **No duplicate prints/events**: aggTrade dedup by id (WS+REST); bar-close
  fires exactly once; duplicate decision per bar prevented.
- **Determinism**: identical historical inputs → identical quant outputs
  (tested).

## Execution safety (Phases 1–3, re-verified)

- Provisional trade record written **before** order submission; uncertain
  submissions halt and reconcile on restart rather than silently retrying.
- `placeOrder` dedups via `clientOrderId`, looks up `-2013`/`-4116` before any
  retry — no blind duplicate orders (tested).
- Protective orders verified in `openOrders` after placement; failed/missing
  SL/TP triggers side-targeted emergency close; failed emergency close halts
  and surfaces visibly (tested).
- Partial fills lock filled qty, preserve stops, and reconcile missing/mis-sized
  protection (tested).
- Hedge mode: all closes/cancels scoped by `positionSide`; ambiguous close
  rejected (tested).
- Reconciliation at startup gates `trading_enabled=false` +
  `reconciliationPending` until exchange state verified; local state never
  overrides conflicting exchange state.

## Risk limits (Phase 2, re-verified)

- Daily loss halt + UTC rollover reset + restart persistence (tested).
- Max drawdown & consecutive-loss emergency halts block queued entries (tested).
- Leverage bracket ceiling, per-symbol exposure cap, precision floor, margin
  sufficiency enforced pre-order (tested).
- Pre-execution staleness: rejects expired/drifted/wide-spread signals (tested).
- Kill switch verifies flat before reporting `killed=true` (tested end-to-end
  through `/api/kill`).

## Honesty of displayed state

- Dashboard mode pill requires `trading_enabled && !halted`; HALTED and
  reconciliation-pending always win; three independent connection indicators
  (socket.io, Binance feed age, model WS) — no single "connected" lie.
- Exchange PnL/`open_pnl`/`liquidation_price` are exchange-computed fields, not
  estimates.

## Testnet evidence (real, read-only)

`scripts/testnet-verify.ts` against `testnet.binancefuture.com` with the app's
own signed client: server-time sync, wallet balance, position risk, open
orders, position mode, leverage bracket — **6/6 PASS**. No orders placed,
modified or cancelled. This proves credential validity, HMAC signing and
endpoint compatibility — **not** order execution.

## Explicit non-claims

- Mock tests do **not** verify live exchange execution.
- No live order has ever been submitted by this audit.
- Live trading remains disabled by default and requires the typed
  `ENABLE LIVE FUTURES` confirmation plus passing all runtime gates.
