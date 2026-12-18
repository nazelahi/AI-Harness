# FINAL TEST RESULTS

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> This file mixes earlier results (80, 99, and other counts) and earlier claims of real Binance Testnet order execution. Those claims are historical and are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 tests passed, 0 failed; no Binance Testnet or live order was executed in that run.

All commands executed in Phase 7 on the final source tree.

## Commands & results

| # | Command | Purpose | Result |
|---|---|---|---|
| 1 | `npm install` | dependency install + lockfile | PASS — `package-lock.json` generated & committed |
| 2 | `npm ls --depth=0` | dep tree validity | PASS — no invalid/unmet after esbuild bump |
| 3 | `npm run lint` (`tsc --noEmit`) | TypeScript compile | PASS — 0 errors |
| 4 | `npm run build` (`vite build`) | frontend production build | PASS — `dist/` (chunk-size warning only, non-blocking) |
| 5 | `npm run electron:build-main` | Electron main bundle | PASS — `dist-electron/main.cjs` |
| 6 | `npm run build:native` (in `native/apple-intelligence`) | native bridge build | PASS — `apple_intelligence.node` (benign macOS-version ld warning) |
| 7 | `npm run electron:build:mac` | Electron packaging | PASS — `release/*.dmg` + `*.zip` arm64, signed "TradingOverlay Dev"; notarization skipped (no creds) |
| 8 | `npx tsx --test tests/*.test.ts` | full test suite | PASS — **80/80** |
| 9 | `npx tsx scripts/testnet-verify.ts` | live testnet read-only check | PASS — **6/6** |
| 10 | `node -e` Apple Intelligence probe | native availability + real generation | PASS — `isAvailable()=true`, `generate()` → `{"ok":true,"text":"OK"}` |
| 11 | `npm audit --omit=dev` | prod dependency vulns | PASS — 0 vulnerabilities (12 dev-only: 11 moderate, 1 high) |

## Test inventory (80 tests)

| File | Tests | Covers |
|---|---|---|
| `aiHarness.test.ts` | 4 | provider attribution, Apple→Gemini fallback, RateBudget/quota/429, strict response validation |
| `appleModel.test.ts` | 15 | Apple availability/fallback matrix, markdown/prose JSON parse, retry+merge, news analysis, auth on `/api/apple-intelligence` |
| `binancePrivate.test.ts` | 8 | order params (market/limit/postOnly/reduceOnly/hedge), precision/minNotional, duplicate-order clientOrderId + `-2013`/`-4116`, protective-order verify/restore, closePositionMarket partial detection, private stream listen-key/reconnect, hedge-mode scoped close, ORDER_TRADE_UPDATE fields |
| `marketAndQuant.test.ts` | 12 | bar ordering/dup/stale/gap, unclosed-candle exclusion, indicators/EV/base-rates, flowWindow bounds, WS bar-close exactly-once + immutable closed, REST kline closed derivation, aggTrade dedup, WS reconnect subscription restore, freshness, stale-exit guard, label look-ahead, determinism |
| `persistenceAndReconcile.test.ts` | 7 | atomic save/.bak/corrupt recovery, startup reconciliation gating + orphan/missing protection, duplicate-bar/stale-ticker/killAll halt, settings+vault DB restore, concurrent-entry serialization, hedge/one-way L/S + partial + verified close, uncertain-order restart recovery, partial-fill+dup frame, protective-failure emergency close + killAll verification |
| `persistencePhase5.test.ts` | 9 | schema/migrations idempotent, migrate-on-copy preserves data, retention never trims non-terminal, corruption detect+recover, VACUUM INTO backup, state migration v1/normalize/reject-newer, atomic roundtrip+backupCopy, crash→restart reconciliation gate, encrypted creds survive DB migration |
| `riskAndAccounting.test.ts` | 6 | income reconciliation (commissions/funding/manual/dup/missing), daily-loss halt, UTC rollover + restart persistence, leverage/exposure/precision/margin caps, stale/drifted/wide-spread pre-execution rejection, SL/TP reconcile + emergency close, drawdown/consecutive-loss halts |
| `securityApi.test.ts` | 9 | loopback vs proxy IP, XFF trust gating, remote auth lifecycle + secret masking, CSRF/rate-limit/live typed-confirm, PIN claim/login/lockout/change, WS `cbauth` subprotocol, symbol budget + RPH, close/kill semantics, `?token=` rejection + `/api` 404 |
| `frontendLib.test.ts` | 7 | format rules (em-dash never 0/NaN, U+2212, compact usd), venueOf mapping, safeHref allowlist, modal store, API Bearer+CSRF headers, 401 token clearing + auth state, WS subprotocol carries token (never URL) |

## Trading regression coverage map (Phase 7 §2)

| Requirement | Test evidence | Status |
|---|---|---|
| One-Way Mode | `binancePrivate.test.ts` order params; `persistenceAndReconcile` Phase 1 closures | COVERED (mocked) |
| Hedge Mode | `binancePrivate.test.ts` hedge params + scoped close; `persistenceAndReconcile` simultaneous L/S | COVERED (mocked) |
| LONG / SHORT execution | Phase 1 hedge test, executeSignal serialization test | COVERED (mocked) |
| Partial fills | `closePositionMarket` partial detection; Phase 1 partial-fill+dup-frame | COVERED (mocked) |
| Full fills | verified-closure assertions in Phase 1/2 tests | COVERED (mocked) |
| Manual closure | Phase 2 [11] manual-edit reconciliation | COVERED (mocked) |
| Emergency closure | Phase 1 protective-failure + Phase 2 [11] repair-fail paths | COVERED (mocked) |
| Stop-loss / Take-profit | `setTradingStop` verify/replace/restore tests; Phase 2 [11] | COVERED (mocked) |
| Kill switch | `securityApi` kill refuses killed=true on exposure; `persistenceAndReconcile` killAll verify | COVERED |
| Order timeout recovery | `placeOrder` `-2013` lookup-retry + uncertain-submission restart test | COVERED (mocked) |
| Duplicate order prevention | clientOrderId dedup + `-4116` handling; duplicate bar-decision skip | COVERED (mocked) |
| Restart recovery | Phase 5 crash→reconcile gate; Phase 1 uncertain-order recovery | COVERED (mocked) |
| Daily loss protection | Phase 2 [1] halt + [5,7] UTC rollover/restart persistence | COVERED (mocked) |

## AI regression coverage map (Phase 7 §3)

Gemini path (attribution/fallback/budget/validation), Apple Intelligence
(unavailable/fallback/parse/retry/news/authz matrix), provider attribution,
RateBudget quota+429, strict schema validation, BUY/SELL/HOLD/EXIT consistency —
all covered by `aiHarness.test.ts` + `appleModel.test.ts`. Market-snapshot
synchronization covered by `decide()` tests in `persistenceAndReconcile`.

## Testnet validation (Phase 7 §5)

`scripts/testnet-verify.ts` — **real Binance Futures testnet**
(`testnet.binancefuture.com`), app's own `BinancePrivateClient`, env credentials
(`BINANCE_BINANCE_TESTNET_API_KEY/_SECRET`), **read-only signed GETs only**:

```
PASS server_time_sync        PASS wallet_balance_read
PASS position_risk_read      PASS open_orders_read
PASS position_mode_read      PASS leverage_bracket_read
```

Separated from mocks: this is live testnet connectivity/auth/signing evidence,
not order execution. No orders were placed or cancelled.

## Native macOS integration

- `apple-intelligence-native` rebuilt via node-gyp: PASS.
- `isAvailable()` → `true`; real `generate("Reply with exactly: OK")` →
  `{"ok":true,"text":"OK"}` on this machine (macOS 27.3, arm64).
- Electron app packaged, signed (development identity), dmg+zip produced.
  Notarization skipped — no Apple notarization credentials configured.
- Interactive GUI runtime (window, fullscreen, drag panels, modals) not
automated — verified by inspection/build only.

---

## Addendum — Final Critical Repair test run

Command: `npm test` (`tsx --test tests/*.test.ts`)

```
ℹ tests 99
ℹ pass 99
ℹ fail 0
```

Test files (8): `marketAndQuant`, `securityApi`, `persistencePhase5`,
`frontendLib`, `binancePrivate`, `persistenceAndReconcile`, `riskAndAccounting`,
plus NEW `accountingGate` (9 tests) and `credentialStorage` (10 tests).

Also run: `npx tsc --noEmit` → 0 errors; `npm run build` (vite) → OK;
`npm run electron:build-main` → OK; `npm ci` → clean install.

Real testnet (not mocks): `scripts/testnet-verify.ts` 6/6 PASS;
`scripts/testnet-lifecycle.ts` 11/11 PASS including Algo-API SL/TP placement.

## Addendum — Latest audit pass

`npm test` → 99/99 pass; `npm run lint`/`tsc --noEmit` → 0 errors;
`npm run build` + `npm run electron:build-main` → OK;
`npx tsx scripts/testnet-lifecycle.ts` → 11/11 PASS (re-run post-changes).
