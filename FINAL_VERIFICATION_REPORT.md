# FINAL VERIFICATION REPORT

Phase 7 — complete application regression and production-readiness audit.
Every earlier phase claim was re-verified against the actual source and fresh
command output; nothing was accepted on report alone.

## Issue classification summary

| Issue | Classification |
|---|---|
| Missing lockfile + broken `npm install` (esbuild/vite peer conflict) | FIXED_AND_VERIFIED |
| Token accepted in URL query string | FIXED_AND_VERIFIED |
| `/api` unknown routes returned HTML 200 | FIXED_AND_VERIFIED |
| Electron renderer unsandboxed, no navigation/permission/webview guards | FIXED_AND_VERIFIED |
| Invalid chart tf from env `decision_tf=D/W` | FIXED_AND_VERIFIED |
| `server.ts` missing `closeDb()` on shutdown | FIXED_AND_VERIFIED |
| Look-ahead bias in decision labels | FIXED_AND_VERIFIED |
| Stale ticker could trigger price exits | FIXED_AND_VERIFIED |
| Mutable closed candles / duplicate aggTrade / multi-order exit undercount | FIXED_AND_VERIFIED |
| Silent SQLite failure, missing migrations, unsafe retention, no backup/integrity | FIXED_AND_VERIFIED |
| Interactive Electron GUI runtime (drag/fullscreen/modal visuals) | FIXED_BUT_UNVERIFIED (code+build verified, not UI-driven) |
| Per-trade funding attribution; `bracketEv` "neither"=0 convention | NOT_FIXED (documented, conservative) |
| 12 dev-dependency vulnerabilities | NOT_FIXED (dev-only; 0 prod vulns) |
| Live exchange order execution | BLOCKED (prohibited; never attempted) |
| Apple Intelligence on non-compatible devices | BLOCKED (verified only on this Mac) |
| macOS notarization of packaged app | BLOCKED (no Apple credentials) |

**No critical trading-safety test is unresolved.** All execution paths are
covered by deterministic mocked-exchange tests plus read-only live testnet
connectivity.

## Required status statements

### 1. Build status — PASS

`npm install` (lockfile committed `35e51e4`) · `tsc --noEmit` clean ·
`vite build` OK · `electron:build-main` OK · native bridge node-gyp rebuild OK ·
`electron-builder --mac` produced signed arm64 dmg+zip (notarization skipped,
no credentials). One non-blocking warning: JS chunk >500 kB.

### 2. Automated test status — PASS

`npx tsx --test tests/*.test.ts` → **80/80 pass** (was 63 at Phase 4 start;
+17 across phases). New `frontendLib.test.ts` covers format/store/API-client
logic. No test was skipped, disabled or weakened.

### 3. Trading simulation status — PASS (mocked)

Every Phase-7 §2 item verified by deterministic mocked-exchange tests:
One-Way & Hedge modes, LONG/SHORT, partial & full fills, manual & emergency
closure, SL/TP verify/replace/restore, kill switch, order-timeout recovery,
duplicate-order prevention, restart recovery, daily-loss protection. See
FINAL_TEST_RESULTS.md for the item→test map.

### 4. Binance Testnet status — PASS (read-only)

`scripts/testnet-verify.ts`: 6/6 checks against real
`testnet.binancefuture.com` using the app's own `BinancePrivateClient` and env
credentials — time sync, wallet balance, position risk, open orders, position
mode, leverage bracket. **No orders placed.** Live testnet order execution was
not attempted (would require order-placement authorization beyond read-only
verification).

### 5. Native macOS integration status — PASS (on this device)

`apple-intelligence-native` builds via node-gyp, loads, `isAvailable()=true`,
and a real `generate()` call returned valid output. Electron packaging works
and is code-signed (development identity). GUI runtime not automated.
Unavailable on non-Apple-Silicon/ineligible systems by design, with graceful
fallback to Gemini — verified by `appleModel.test.ts` matrix.

### 6. Live trading readiness — NOT ENABLED / NOT VERIFIED

- Live trading is **off by default** (`CTB_TRADING_ENABLED` unset/false) and can
  only be enabled via `ENABLE LIVE FUTURES` typed confirmation behind all
  runtime gates (fresh data, verified reconciliation, margin/leverage/exposure
  caps, daily-loss/drawdown halts).
- Live exchange execution is **unverified** — prohibited by audit rules and
  never attempted. Mock coverage is extensive but cannot substitute for a
  supervised live/testnet order lifecycle.
- Recommendation before any live use: run a supervised session on
  `binance-testnet` with small size through a full entry→SL/TP→close cycle,
  then enable live deliberately.

## Changed files (cumulative, vs `39cce6f`)

`server/{binancePublic,store,engine,binancePrivate,db,persistence,auth,app}.ts`,
`server.ts`, `electron/main.ts`, `src/lib/data.ts`,
`tests/{marketAndQuant,securityApi}.test.ts` (modified),
`tests/{persistencePhase5,frontendLib}.test.ts` (new),
`scripts/testnet-verify.ts` (new), `package.json`+`package-lock.json`
(committed `35e51e4`), plus PHASE_4/5/6 and FINAL_* reports.

## Remaining limitations

- macOS app is signed but **not notarized** (needs Apple Developer credentials).
- JS bundle exceeds 500 kB chunk warning (cosmetic; code-splitting optional).
- Dev-dependency vulnerabilities remain (not shipped in the app).
- Per-trade funding attribution and "neither"=0 bracket-EV convention are
  documented modelling limitations, not defects.
- Electron GUI behaviour verified statically; recommend a manual smoke pass
  (launch `npm run electron:dev`) for final visual confirmation.
