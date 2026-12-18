# PHASE 6 — TEST RESULTS

> **SUPERSEDED HISTORICAL PHASE REPORT — not current verification.**
> Counts in this report belong to an earlier phase. See [`FINAL_VERIFICATION_REPORT.md`](FINAL_VERIFICATION_REPORT.md) for the authoritative final result: 149 mocked tests passed; no Binance Testnet or live order was executed in the final run.

## Commands

| Suite | Command | Result |
|---|---|---|
| Typecheck | `npx tsc --noEmit` | PASS (clean) |
| Frontend build | `npm run build` (vite) | PASS — `dist/` emitted, 774ms |
| Full regression | `npx tsx --test tests/*.test.ts` | PASS — **73/73** (was 72; +1) |

## New / updated tests

`tests/securityApi.test.ts`:

- **Updated** — WebSocket auth test now uses the `Authorization: Bearer` header
  instead of `?token=` in the URL (matching the removed query-string transport).
- **Added** — `Session tokens are rejected in URL query strings and unknown
  /api routes return JSON 404`:
  - `GET /api/overview?token=<valid>` → **401** (query-string tokens rejected)
  - `GET /api/overview` with `Authorization: Bearer <same>` → **200**
  - `GET /api/does-not-exist` with valid auth → **404** `{error:"unknown API
    route"}` (previously would have returned `index.html` 200 when the frontend
    bundle is mounted)

## Coverage of phase-6 acceptance criteria

| Criterion | Evidence |
|---|---|
| Every visible interactive control has a real function or is labeled unavailable | Full control→route trace in `PHASE_6_FRONTEND_SECURITY_AUDIT.md` §1; only disabled control is the labeled "Alert" button |
| Dashboard never displays a false successful trading state | `modeLabel` requires `trading_enabled && !halted`; HALTED/reconciliation-pending override; three independent connection states (socket.io, Binance feed age, model WS) |
| Auth/session/CSRF/CORS/rate-limit/WS-auth/secret-redaction verified | Existing `securityApi.test.ts` suite (auth lifecycle, CSRF, rate limits, secret masking, live-trade typed confirm, symbol budget, close/kill semantics) + new query-token rejection test — all passing |
| Electron boundary hardened without disabling restrictions | `sandbox:true`, `contextIsolation:true`, `nodeIntegration:false` retained; navigation/webview/permission guards added; no IPC surface exists to bypass |
| Layout/fullscreen/modal integrity | CSS uses `100dvh` + `electron-fullscreen` class sync; native `<dialog>` modals; drag-reorder panels persisted; MonitorView stays mounted-hidden by design |
