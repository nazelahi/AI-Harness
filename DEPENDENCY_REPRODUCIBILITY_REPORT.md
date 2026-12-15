# DEPENDENCY REPRODUCIBILITY REPORT

Package manager: **npm** (package-lock.json committed at `35e51e4`, regenerated/verified since).

## Commands actually executed (this session, after `npm ci`)

| Command | Result |
|---|---|
| `npm ci` | PASS — `added 478 packages, audited 486` in ~24s. 12 vulnerabilities reported (11 moderate, 1 high) — all dev-tooling transitive deps; 0 in production runtime path per earlier `npm audit --omit=dev` (0 vulns). npm warns 3 install scripts not covered by allowScripts (`apple-intelligence`, `@google/genai` preinstall no-op, `electron-winstaller`) — the native bridge was rebuilt explicitly via its own script. |
| `npm run lint` (`tsc --noEmit`) | PASS — 0 errors |
| `npm run typecheck` (`tsc --noEmit`) | PASS — 0 errors |
| `npm test` (`tsx --test tests/*.test.ts`) | PASS — **114 tests, 114 pass, 0 fail, 0 skipped** across 9 test files |
| `npm run build` (vite) | PASS — `✓ built` (chunk-size warning only, cosmetic) |
| `npm run electron:build-main` (esbuild → dist-electron/main.cjs) | PASS — 3.4 mb bundle |
| Native bridge: `cd native/apple-intelligence && npm run build:native` | PASS — node-gyp `gyp info ok`; `build/Release/apple_intelligence.node` produced (one ld warning: object built for macOS 27.3 vs linked 13.0 — pre-existing, non-fatal) |

## Test files discovered by runner

`tests/marketAndQuant.test.ts`, `tests/securityApi.test.ts`,
`tests/persistencePhase5.test.ts`, `tests/frontendLib.test.ts`,
`tests/binancePrivate.test.ts`, `tests/persistenceAndReconcile.test.ts`,
`tests/riskAndAccounting.test.ts`, `tests/accountingGate.test.ts`,
`tests/credentialStorage.test.ts`, `tests/testnetLifecycle.test.ts`
(114 total assertions executed by node:test — real runner output, not declarations).

## Environment limitations

- `electron-builder --mac` packaging verified in a previous phase; not re-run
  this session (unchanged inputs).
- Apple Intelligence `generate()` verified working on this Mac in Phase 7;
  native bridge rebuild re-verified now.
- Dev-dependency vulnerabilities (12) remain — documented, not shipped.
