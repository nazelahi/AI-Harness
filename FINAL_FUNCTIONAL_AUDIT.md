# FINAL FUNCTIONAL AUDIT

> **SUPERSEDED HISTORICAL REPORT — not current verification.**
> The 80-test count and Testnet read-only claims in this audit belong to an earlier phase and are not verified by the final repair run. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

Independent re-verification of Phase 4–6 claims against the actual source and
fresh command runs (Phase 7). Nothing below relies on prior reports alone.

## Commands actually run

| Command | Result |
|---|---|
| `npm install` (lockfile generation) | PASS — `package-lock.json` committed (`35e51e4`) |
| `npx tsc --noEmit` (`npm run lint`) | PASS — clean |
| `npm run build` (vite) | PASS — 2254 modules, `dist/` emitted |
| `npm run electron:build-main` | PASS — `dist-electron/main.cjs` 3.4 MB |
| `cd native/apple-intelligence && npm run build:native` | PASS — `apple_intelligence.node` rebuilt via node-gyp |
| `npm run electron:build:mac` | PASS — `release/AI Harness-0.1.0-arm64.dmg` + `.zip`, signed "TradingOverlay Dev"; notarization skipped (no credentials configured) |
| `npx tsx --test tests/*.test.ts` | PASS — **80/80** |
| `npx tsx scripts/testnet-verify.ts` | PASS — **6/6 read-only checks** on Binance Futures testnet |
| `node -e` Apple Intelligence probe | PASS — `isAvailable()=true`, real `generate()` returned `{"ok":true,"text":"OK"}` |

## Verified claims re-checked in source

- **Market data**: `upsertBar` refuses stale/duplicate closed-bar overwrites;
  `labelPendingDecisions` only reads bars closing ≤ horizon end + contiguity
  gate; `manageOpenTrades` blocks price exits when `ticker_age_s > 45`; aggTrade
  deduped by id on WS and REST paths; `managedClose` merges multi-order fills.
  All confirmed present in `server/store.ts`, `server/engine.ts`,
  `server/binancePublic.ts`.
- **Persistence**: `initDb` WAL + `schema_migrations` + `user_version`;
  retention never trims `open|opening|uncertain` trades; `migratePersistedState`
  rejects newer versions; `getDbHealth`/`dbLastError` surface failures;
  `backupDatabase` = `VACUUM INTO` verified standalone.
- **Security**: `?token=` removed from `extractBearer` (verified by new test:
  query→401, header→200); `/api` unknown routes → JSON 404; WS auth only via
  `cbauth.*` subprotocol; Electron renderer sandboxed with navigation/webview/
  permission guards.
- **Frontend**: control→route trace complete (PHASE_6 audit); `modeLabel`
  cannot show LIVE without `trading_enabled && !halted`; chart-tf allowlist
  guard added; all modals are native `<dialog>`.

## Issues found during Phase 7 and their status

| Issue | Status |
|---|---|
| Missing `package-lock.json`; `npm install` failed with peer conflict (vite 8.4.2 wants esbuild ^0.27/^0.28, root pinned ^0.25) | **FIXED_AND_VERIFIED** — esbuild bumped to ^0.28, lockfile committed, `npm ls` clean |
| `usd()`/`sg()` formatting assumptions in new frontend tests | **FIXED_AND_VERIFIED** — test expectations corrected to actual design-system output (U+2212 minus, compact usd) |
| `scripts/testnet-verify.ts` used non-existent client method names | **FIXED_AND_VERIFIED** — aligned to `getWalletBalance`/`getPositions`/`getDualSidePosition`/`getSymbolLeverageBracket`; 6/6 pass |

## Remaining limitations (honest)

- **FIXED_BUT_UNVERIFIED**: interactive Electron GUI behaviour (drag-reorder,
  fullscreen visuals, modal clipping) verified by code inspection and build,
  not by automated UI driving.
- **PARTIALLY_FIXED**: none outstanding from phases 4–6.
- **NOT_FIXED**: per-trade funding attribution (documented Phase 4 limitation);
  `bracketEv` treats "neither" outcome as 0 gross R (conservative, documented);
  12 dev-dependency vulnerabilities (11 moderate, 1 high — dev tooling only,
  0 in production deps).
- **BLOCKED**: live exchange execution (prohibited — no real credentials used);
  Apple Intelligence on non-Apple-Silicon/ineligible Macs (verified only on
  this machine); macOS notarization of the packaged app (no Apple credentials).
