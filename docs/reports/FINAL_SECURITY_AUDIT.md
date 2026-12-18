# FINAL SECURITY AUDIT

> **SUPERSEDED HISTORICAL REFERENCE — not current verification.**
> This audit predates later credential-migration and Testnet cleanup repairs. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

Independent re-verification of the security posture after Phases 4–6 repairs.

## Authentication & sessions

- Passcode claim → optional 4-digit PIN → login; scrypt-style salted hash;
  5-failure lockout (15 min); per-IP auth rate limit 12/min.
- Session tokens: 12h HMAC-signed (`iat`+`exp` verified), `token_version`
  revocation on password change, logout invalidates.
- Remote (non-loopback) clients require Bearer token on every `/api/*` except
  `/api/auth/*`, `/api/health`, `/stream`; loopback-direct requests bypass only
  when truly direct (no XFF, loopback Host) — cannot be spoofed by headers.
- **FIXED_AND_VERIFIED**: `?token=` query-string auth removed; test proves
  query→401, `Authorization` header→200. Tokens never appear in URLs.

## CSRF / CORS / proxy

- Mutating requests from non-loopback clients require `X-Calibrain-Request: 1`
  pairing header; `Sec-Fetch-Site`/`Origin` checks enforced.
- No `Access-Control-Allow-*` emitted → browsers block cross-origin reads.
- `X-Forwarded-For` honoured only when `CALIBRAIN_TRUST_PROXY=1`; client IP for
  rate limits/auth decisions is proxy-aware but unspoofable otherwise.
- **FIXED_AND_VERIFIED**: unknown `/api/*` → JSON 404 (was SPA 200 fallback).

## Rate limiting

auth 12/min, control 40/min, model 20/min per client IP; `Retry-After` surfaced.
Verified by `securityApi.test.ts`.

## WebSocket security

- `/ws` auth via `Sec-WebSocket-Protocol: cbauth.<base64url(token)>` — token in
  subprotocol, never URL; unauthenticated sockets closed with 4401; protocol
  echoed correctly. Verified by test.
- Market pushes deduplicated server-side; `watch` op validated against
  `engine.s.symbols`/`TIMEFRAMES`.

## Secret handling

- Binance keys + model keys stored via `SecretVault`: Electron `safeStorage`
  (Keychain) when available, else AES-256-GCM with machine-derived key; DB `kv`
  persistence preserves ciphertext through migrations (Phase 5 test).
- `Settings.toPublic()`/`summarizeVenueKeys()` mask all secrets on every route;
  `safeHref` allowlists http/https only; diagnostics/logs record route names and
  IPs, never bodies/tokens/keys.

## Electron / renderer boundary

- `nodeIntegration:false`, `contextIsolation:true`, **`sandbox:true` (added)**.
- `will-navigate` restricted to app origin; `will-attach-webview` denied; all
  web permission requests denied; external links only via
  `setWindowOpenHandler` → `shell.openExternal` after http/https allowlist.
- No `ipcMain`/`ipcRenderer` surface exists — the only bridge is the
  authenticated loopback HTTP/WS server.

## Live-trading guardrails

- `POST /api/trading {enabled:true}` on live venue requires `confirm_live` +
  typed phrase `ENABLE LIVE FUTURES`; blocked while `reconciliationPending` or
  `halted`; 4s staleness + 20s balance-cache gates before enabling.
- Kill switch refuses `killed:true` while exchange exposure remains (verified).
- Phase 2 pre-execution checks: leverage bracket ceiling, per-symbol exposure
  cap, precision floor, margin sufficiency, stale/drifted/wide-spread rejection.

## Findings status

| Finding | Status |
|---|---|
| Token-in-URL acceptance | FIXED_AND_VERIFIED |
| `/api` 404 returning HTML | FIXED_AND_VERIFIED |
| Renderer unsandboxed / no navigation guards | FIXED_AND_VERIFIED (build-verified; runtime GUI not automated) |
| Dev-dependency vulnerabilities (12) | NOT_FIXED — dev tooling only, 0 prod vulns; `npm audit fix` available but not applied to avoid breaking pinned tooling |
| Live trading enabled by default | N/A — `CTB_TRADING_ENABLED` defaults off; enabling requires typed confirm |

---

## Addendum — Final Critical Repair (credential storage)

| Item | Status |
|---|---|
| `.master.key` file next to `secrets.enc.json` (data-dir exfiltration = full compromise) | FIXED_AND_VERIFIED (code + unit tests) |
| Electron `safeStorage` Keychain-backed vault key (`electron/secretsBackend.ts`, registered in `electron/main.ts` before backend start) | FIXED_AND_VERIFIED at code/build level; interactive Keychain prompt not manually exercised |
| Non-Electron fallback | `machine-derived` backend — key recomputed from OS machine identity, never on disk; explicitly NOT claimed as Keychain |
| Plaintext fallback | NONE — missing backend throws; `CALIBRAIN_MASTER_KEY` env remains explicit override |
| Migration `.master.key`+`secrets.enc.json` → new backend | `migrateLegacyVault()` in `server/secrets.ts`: decrypt-all → re-encrypt → verify roundtrip → rename (not delete) old key; failure leaves legacy files intact; status via `getSecretMigrationStatus()` |
| Renderer access to keys | None — backends exist only in main process / Node backend; no IPC exposes raw keys |
| Tests | `tests/credentialStorage.test.ts` — 10 tests incl. invalid ciphertext, missing backend, migration success/failure, Electron-unavailable |
