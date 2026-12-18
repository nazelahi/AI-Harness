# PHASE 9.2 — POSITION INTEGRATION REPORT

## Summary
Position intelligence module (server/positionIntelligence.ts) exists with full position state machine and intent resolution logic, but is not yet connected to the actual trading engine decision pipeline.

## Implementation Status

| Item | Status |
|------|--------|
| resolvePositionIntent() | **Implemented** (standalone) |
| transitionPositionState() | **Implemented** (standalone) |
| executeSafeReverse() | **Implemented** (standalone) |
| Legacy action → Unified action translation | **Implemented** (standalone) |
| Position state machine transitions | **Implemented** (standalone) |
| Connection to Engine decision pipeline | **NOT INTEGRATED** |
| Exchange position state reconciliation | **NOT INTEGRATED** |
| Persistence of position transitions | **NOT INTEGRATED** |
| Spot SELL short blocking | **Implemented** (logic only) |
| Futures SHORT open/close distinction | **Implemented** (logic only) |
| Duplicate entry blocking | **Implemented** (logic only) |
| HOLD no-entry guarantee | **Implemented** (logic only) |
| FLAT no-accidental-close | **Implemented** (logic only) |
| REDUCE reduce-only behavior | **Implemented** (logic only) |
| EXIT exchange verification | **NOT INTEGRATED** |
| REVERSE 6-step sequence | **Implemented** (standalone) |

## Changes Made
- None yet - position intelligence module requires engine integration

## Integration Required

### 1. Engine `decide()` Function
- After consensus authorization, call `resolvePositionIntent()` with:
  - Unified action (BUY, SELL, HOLD, REDUCE, EXIT, REVERSE, FLAT)
  - Market mode (spot, futures_one_way, futures_hedge)
  - Current position side and quantity
- Use the returned `PositionIntent` to gate order submission

### 2. Position State Machine Connection
- After `executeSafeReverse()` completes, update position lifecycle state via `transitionPositionState()`
- Persist the transition results in the database
- On restart, reload position state from persistence and continue from stored state

### 3. Action-Specific Integration

**BUY**
- Call `resolvePositionIntent({ action: "BUY", marketMode, currentSide, currentQty })`
- Block if already LONG in same direction (already implemented in logic)
- Open new LONG position if flat or suitable conditions met

**SELL**
- Distinguish Spot vs Futures mode:
  - Spot SELL: cannot open short; only close existing LONG
  - Futures SELL: distinguish opening short vs closing long based on currentSide
- Block duplicate entries when already in same position

**HOLD**
- Must not submit another entry order
- Return `positionIntent: MAINTAIN` with `placeOrder: false`
- Preserve existing position protection

**REDUCE**
- Use correct quantity reduction and reduce-only behavior where supported
- Only reduce exposure, never increase
- Support reduce-only on futures venues

**EXIT**
- Verify actual exchange closure before marking position flat
- Reconcile account state after exit
- Only mark position flat after confirmed exchange closure

**REVERSE**
- Use verified multi-step close-and-reopen sequence via `executeSafeReverse()`
- Sequence: verify position → close existing → confirm flat → reconcile → re-evaluate signal → authorize new entry
- Only open new position after all steps complete successfully

### 4. Persistence Integration
- Persist position state transitions after each execution
- On process restart, reload position state from database
- Prevent state loss on restart (related to Rule 8: Never automatically reactivate a suspended strategy)

## Notes
- Position intelligence logic is complete and correct in isolation
- Integration requires connecting to engine's decision pipeline and execution flow
- Must not delete or replace existing Binance Futures execution logic
- Position state must be reconciled with actual exchange state
- REDUCE must use reduce-only behavior where supported (futures)
- EXIT must verify actual exchange closure, not just local state
- REVERSE must use the full 6-step sequence, never a blind opposite order