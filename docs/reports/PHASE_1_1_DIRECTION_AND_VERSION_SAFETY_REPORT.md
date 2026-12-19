# Phase 1.1 — Strategy Direction Consistency & Execution Version Safety Report

## 1. Objective
Repair the remaining Strategy Registry runtime integration safety gaps without rebuilding the Strategy Registry, replacing the Strategy Selector, or starting dual-AI consensus (Phase 2).

All Binance API credentials, trading mode, leverage settings, and live execution permissions were left untouched.

---

## 2. Audit Findings & Bugs Found

1. **Missing strategy-direction compatibility enforcement (`server/strategySelector.ts`, `server/engine.ts`):**
   - `StrategySelectionResult` did not expose `selectedDirectionalPreference`.
   - `Engine.decide()` did not compare the selected strategy's `directionalPreference` against the proposed `candidateSide` (`"long"` | `"short"`). A `LONG` strategy could authorize a `short` entry (and vice versa), and a `NEUTRAL`/`NONE` strategy was not explicitly rejected as non-directional.
2. **Defensive strategy invented directional bias (`server/strategyDefinitions.ts`):**
   - `DEFENSIVE_GUARD_STRATEGY` previously derived `"LONG"` / `"SHORT"` from `orderFlow15m.imbalance` and returned `suitable: true` in `HIGH_VOLATILITY` even when `flowImb` was absent (`"NEUTRAL"`).
3. **Order-flow strategy lacked CVD direction confirmation (`server/strategyDefinitions.ts`):**
   - `ORDER_FLOW_STRATEGY` checked `flowImb` and `obImb` signs without verifying that `cvd_usd` agreed with the same direction.
4. **Incomplete Neural Core `STRATEGY_SELECTION` direction telemetry (`server/engine.ts`):**
   - The `STRATEGY_SELECTION` event reported `modelPreferred` rather than the strategy's actual `directionalPreference`, masking conflicts between the AI proposal and the selected strategy.
5. **Missing execution-time version, config-version, selection-timestamp, and direction revalidation (`server/engine.ts`):**
   - `executeSignal()` checked `strategy_id`, `strategy_selection_status`, and `lifecycle_state`, but did not compare `strategy_version` or `strategy_config_version` against the current registry record, did not reject missing version identity on live venues, did not validate `strategy_selection_ts` freshness, and did not revalidate `strategy_directional_preference` against `dec.action`.
6. **Deletion masking in execution lookup (`server/engine.ts`):**
   - `executeSignal()` called `this.adaptiveStrategy.listStrategies()` (which invokes `ensureDefaultStrategies()`), meaning a deleted seeded strategy record could be silently re-seeded instead of failing closed.

---

## 3. Source Files Changed

- **`server/strategyDefinitions.ts`**
  - Widened `StrategyEvaluationResult["directionalPreference"]` to `"LONG" | "SHORT" | "BOTH" | "NEUTRAL" | "NONE"` (and updated `forecastEvForDirection` / `directionalProbForDirection` to avoid inventing directional EV/probabilities for `BOTH`/`NEUTRAL`/`NONE`).
  - Updated `ORDER_FLOW_STRATEGY` to require CVD sign agreement (`cvd > 0` for `LONG`, `cvd < 0` for `SHORT`).
  - Updated `DEFENSIVE_GUARD_STRATEGY` to return `directionalPreference: "NONE"` and `suitable: false` with an explicit non-directional rejection reason so it never invents a directional entry edge.
- **`server/strategySelector.ts`**
  - Added `selectedDirectionalPreference` to `StrategySelectionResult` (lines `42`, `550`, `578`, `756`, `796`, `825`).
  - Added optional `proposedDirection?: "long" | "short" | null` to `StrategySelectionRequest` and enforced compatibility when provided (line `686`).
  - Exported `checkStrategyDirectionCompatibility()` (line `114`) as the single-source-of-truth direction compatibility contract.
  - Exported `resolveStrategyConfigVersion()` (line `184`) and reused it at selection (line `816`) and execution revalidation.
- **`server/engine.ts`**
  - Imported `checkStrategyDirectionCompatibility` and `resolveStrategyConfigVersion` (lines `91–92`).
  - Decision pipeline (`~3234–3340`): compares `stratSelection.selectedDirectionalPreference` against `candidateSide` alongside existing EV, integrity, and risk checks; rejects mismatches into `safetyReasons` without reversing the AI direction.
  - Neural Core `STRATEGY_SELECTION` event (`~3255–3305`): reports the strategy's real `direction` (`LONG`/`SHORT`/`FLAT`), blocks on mismatch, and records `strategy_directional_preference`, `proposed_direction`, `direction_compatible`, `direction_reason`, `ev_long_r`, `ev_short_r`, `integrity_state`, `selected_config_version`, and `strategy_selection_ts`.
  - Records a `market_data` diagnostic whenever strategy selection rejects due to a stale ticker (`~3244–3249`).
  - Decision persistence & view (`~3505–3515`, `~6414–6424`): persists and exposes `strategy_directional_preference`, `strategy_direction_compatible`, `strategy_direction_reason`, and `strategy_selection_ts`.
  - Execution gate (`~4484–4575`):
    - Requires `strategy_selection_status === "SELECTED"` on live venue (and whenever explicitly present).
    - Requires non-empty `strategy_id`, `strategy_version`, and `strategy_config_version` on live venue.
    - Validates `strategy_selection_ts` / `strategy_evaluated_at` freshness against `signal_max_age_s` (and rejects invalid/future timestamps) without duplicating existing ticker/book/drift checks.
    - Revalidates `checkStrategyDirectionCompatibility(decDirPref, dec.action)` when explicitly present or on live venue.
    - Looks up the authoritative record directly via `this.adaptiveStrategy.registry.get(assignedStrategyId)` (line `4544`) so deleted records fail closed and are never masked by re-seeding.
    - Rejects `SUSPENDED`, `RETIRED`, and non-permitted lifecycle states.
    - Rejects exact `strategy_version` mismatch and exact `strategy_config_version` mismatch (via `resolveStrategyConfigVersion(stratRec)`, line `4567`) — never silently substitutes current version/config.
    - Leaves protective exits (`closePosition`, `killAll`, SL/TP) completely unaffected.
- **`tests/strategyRegistryIntegration.test.ts`**
  - Updated existing live-entry fixture to include `strategy_directional_preference: "LONG"` and `strategy_selection_ts`.
  - Added two comprehensive Phase 1.1 test suites (see Section 6).
- **`tests/persistenceAndReconcile.test.ts`**
  - Updated `mkDec` live-venue fixture (line `681`) to include `strategy_version`, `strategy_config_version`, and `strategy_directional_preference` matching real decisions.
  - Updated synthetic uptrend bars in the stale-ticker test (line `281`) to include realistic non-constant close variation so the fixture does not hit degenerate constant-variance `vol_percentile = 1.0` (`extreme_vol` -> `HIGH_VOLATILITY`), which previously passed only because `defensive-carry-v1` used to emit unsuitable directional entries.

---

## 4. Direction Compatibility Implementation

Contract enforced by `checkStrategyDirectionCompatibility(strategyDirection, proposedDirection)` (`server/strategySelector.ts:114`):

| Strategy `directionalPreference` | Proposed `long` | Proposed `short` | Proposed `flat` / missing |
|---|---|---|---|
| `LONG` | Compatible | **Rejected** | **Rejected** |
| `SHORT` | **Rejected** | Compatible | **Rejected** |
| `BOTH` | Compatible | Compatible | **Rejected** |
| `NEUTRAL` | **Rejected** | **Rejected** | **Rejected** |
| `NONE` | **Rejected** | **Rejected** | **Rejected** |
| `null` / `undefined` / unknown | **Rejected** | **Rejected** | **Rejected** |

Behavior in `Engine.decide()`:
- Evaluates the selected strategy's directional preference against the AI/flow proposed `candidateSide`, alongside `evLong`, `evShort`, `integrity.state`, and existing risk authorization checks.
- On conflict, pushes the exact mismatch reason to `safetyReasons`, keeping `action = "flat"` and `strictAction = "flat"`.
- Never reverses the AI direction or substitutes another direction to satisfy the strategy.
- Existing meanings of BUY/SELL/HOLD/EXIT and protective exits remain unchanged.

---

## 5. Execution Version & Freshness Checks

In `Engine.executeSignal()` (`server/engine.ts:4484–4575`), before order sizing/placement:
1. Non-`SELECTED` `strategy_selection_status` -> rejected (`gate_skip`).
2. Missing `strategy_id` (live venue or explicit strategy fields) -> rejected (`gate_skip`).
3. Missing `strategy_version` or `strategy_config_version` on live venue -> rejected (`gate_skip`).
4. Invalid, future-dated, or expired `strategy_selection_ts` / `strategy_evaluated_at` (`> signal_max_age_s`) -> rejected (`stale_signal`), even if the strategy remains `ACTIVE`.
5. Incompatible or non-directional `strategy_directional_preference` vs `dec.action` -> rejected (`gate_skip`).
6. Deleted/missing registry record (`registry.get()` returns `null`) -> rejected (`gate_skip`).
7. Disallowed lifecycle state (`SUSPENDED`, `RETIRED`, `EXPERIMENTAL`, `PAPER_VALIDATED` on live, etc.) -> rejected (`gate_skip`).
8. Changed `strategy_version` (`decision !== registry.version`) -> rejected (`gate_skip`).
9. Changed `strategy_config_version` (`decision !== resolveStrategyConfigVersion(registry)`) -> rejected (`gate_skip`).

Existing decision expiry (`expires_at`, `signal_max_age_s`), ticker/orderbook freshness, spread, divergence, drift, accounting, open-order, leverage-bracket, and portfolio risk checks all remain active without duplication.

---

## 6. Tests Added

In `tests/strategyRegistryIntegration.test.ts`:
1. **`Phase 1.1 Direction consistency: compatibility matrix, BOTH/NONE/missing, defensive guard, and CVD check`**
   - Verifies `LONG+long`, `LONG+short`, `SHORT+short`, `SHORT+long`, `BOTH+long`, `BOTH+short`, `NONE+long/short`, `NEUTRAL`, `null`, `undefined`, unknown enum, and `flat`.
   - Verifies `DEFENSIVE_GUARD_STRATEGY` returns `NONE` and `suitable: false` even with strong order flow.
   - Verifies `ORDER_FLOW_STRATEGY` rejects contradictory positive imbalance + negative CVD.
   - Verifies `StrategySelector.select()` rejects `proposedDirection` mismatch without reversing direction, accepts match, and supports a custom `BOTH` strategy.
2. **`Phase 1.1 Execution version safety: rejects version/config drift, deleted, retired, expired, missing identity, and direction mismatch`**
   - Verifies exact rejection diagnostics and `placeCalls === 0` for: direction mismatch (`LONG` vs `short`), `NONE` preference, missing `strategy_version`, missing `strategy_config_version`, expired `strategy_selection_ts`, changed `strategy_version`, changed `strategy_config_version`, `RETIRED` lifecycle, and deleted SQLite `strategy_registry` row.
   - Verifies restoring matching `ACTIVE` `v1.0.0` / `cfg 1.0.0` allows entry (`placeCalls === 1`).
   - Verifies existing `max_positions = 1` risk gate still blocks a subsequent entry using tracked mock positions.
   - Existing Phase 1 test continues verifying `SUSPENDED` entry rejection and uninterrupted `killAll` protective exit.

---

## 7. Verification Results (Exact)

- **`npm test`:** `tests 207, pass 207, fail 0, cancelled 0, skipped 0, todo 0` (`duration_ms 14217.77`)
- **`npm run typecheck` (`tsc --noEmit`):** Passed with **0 errors**.
- **`npm run build` (`vite build`):** Succeeded (`2273 modules transformed`, built in `2.42s`).

### Verification Scope
- **Unit-tested:** Verified.
- **Integration-tested (mocked exchange client + real SQLite):** Verified.
- **Replay-tested:** Not run in this phase.
- **Paper-tested:** Not run in this phase.
- **Binance Testnet-verified:** Not run in this phase.
- **Live-execution-verified:** Not run in this phase.

---

## 8. Remaining Limitations
- `order-flow-imbalance-v1` remains `EXPERIMENTAL` and cannot open live entries.
- `classifyStrategyRegime()` conservatively maps `vol_state === "extreme_vol"` to `HIGH_VOLATILITY` even when `trend_state === "trend_up"`, prioritizing capital protection over trend continuation during extreme volatility.
- Dual-AI consensus (Phase 2) has intentionally not been started.
- Historical replay, paper trading, and real Binance Testnet verification remain separate gates before any live-trading evaluation.
