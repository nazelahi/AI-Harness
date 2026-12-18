# Fullscreen / Expanded Panel Fix Report

## 1. Confirmed Root Causes

1. **CSS Stacking-Context Trap (`.view` vs `.expand-backdrop` vs `.pnl.expanded`)**
   - In `src/globals.css`, `.view` had `position: relative; z-index: 1;`. That established an isolated stacking context for the entire view container.
   - `.expand-backdrop` was rendered as a sibling of `.view` at root level (`src/components/Terminal.tsx`) with `z-index: 998`.
   - Every `.pnl.expanded` (`position: fixed; z-index: 999`) remained trapped inside `.view`'s `z-index: 1` stacking context, so `.expand-backdrop` (`z-index: 998` at root) painted directly on top of expanded panels, obscuring content and blocking pointer interaction.
2. **Popover & Tooltip Layering Below Expanded Panels**
   - `.ind-pop` (`z-index: 70`, rendered via `createPortal` into `document.body`), `.tip` (`z-index: 50`), and `.restarting` (`z-index: 60`) sat below `.expand-backdrop` and `.pnl.expanded`, hiding chart indicator controls and tooltips when a panel was expanded.
3. **Unsafe Direct DOM Removal of React-Managed Popovers**
   - `setExpanded()` in `src/components/ui.tsx` called `document.querySelectorAll(".ind-pop, .rp-menu").forEach((x) => x.remove())`, removing React-owned DOM nodes directly instead of updating component state.
4. **Navigation / Lock Transitions Leaving Stale Backdrop & Scroll Lock**
   - Switching views via keyboard shortcuts (`F1`–`F6`) or locking the session while a panel was expanded unmounted or hid the expanded `.pnl` while leaving `body.has-expanded` (`overflow: hidden`) and `.expand-backdrop` active.
5. **Viewport Sizing, Scroll Regions, Missing Expand Controls, and Chart Resizing**
   - `.pnl.expanded` used `inset: 24px max(16px, 3vw) 44px` without mobile safe-area inset handling, and `.pnl.expanded .pb { overflow: auto }` conflicted with `.chart-wrap` clipping.
   - `Bot trades`, `Structured diagnostics`, `System events`, `Gemini event catalysts`, and `Headlines` panels lacked `<ExpandBtn />`, `Account` empty state omitted `.pb.scroll`, `pre.code` remained capped at `max-height: 520px` when expanded, large evaluation/validation SVGs lacked vertical viewport bounds, and `PerfChart` did not re-fit its time scale on container resize.

---

## 2. Files Modified

- `index.html`
- `src/globals.css`
- `src/components/ui.tsx`
- `src/components/Terminal.tsx`
- `src/components/Charts.tsx`
- `src/components/Monitor.tsx`
- `src/components/Views.tsx`

---

## 3. CSS Changes (`src/globals.css` & `index.html`)

- Added `viewport-fit=cover` in `index.html` to enable `env(safe-area-inset-*)` support on mobile viewports.
- Removed `z-index: 1` from `.view` so `.pnl.expanded` (`position: fixed`) participates directly in the root stacking context above `.expand-backdrop`.
- Adjusted stacking hierarchy cleanly across root overlays:
  - `.expand-backdrop`: `z-index: 990`, `rgba(0, 14, 20, 0.84)`, `backdrop-filter: blur(4px)`.
  - `.pnl.expanded`: `z-index: 1000`, `position: fixed`, symmetric outer margins with safe-area insets (`16px` desktop, `12px` `<= 900px`, `8px` `<= 640px`), `width: auto !important; height: auto !important; max-width: none !important; max-height: none !important; margin: 0 !important;`.
  - `.ind-pop`: `z-index: 1050` (opens cleanly above expanded chart).
  - `.tip`: `z-index: 1100` (tooltips remain visible inside expanded panels).
  - `.restarting`: `z-index: 1200`.
- Enforced 3-region flex structure inside `.pnl.expanded`:
  - Fixed header (`.ph` with clean wrapping and readable `.ph-title` / `.ph-r` on small viewports, plus active border/glow styling on `.pnl.expanded .expand-btn`).
  - Flexible scrollable body (`.pb` with `flex: 1 1 auto; min-height: 0; min-width: 0; overflow: auto; scrollbar-gutter: stable;`), while preserving `overflow: hidden` on `.pb.chart-wrap` and `.pb.map-wrap`.
  - Removed `max-height: 520px` cap inside `.pnl.expanded pre.code` and `.pnl.expanded .code`.
  - Added `max-height: min(68dvh, calc(100% - 28px))` for full-width SVG charts (`Reliability`, `HBars`, `HourBars`) inside `.pnl.expanded .pb`, responsive height on `.pnl.expanded .ladder .depth`, and `flex: none` on `.acct-grid` / `.pos-head`.

---

## 4. React Changes

- **`src/components/ui.tsx`**:
  - Replaced direct `.remove()` of `.ind-pop` / `.rp-menu` with dispatching `"calibrain:close-popovers"`.
  - Synced `aria-expanded` and restore/expand `data-tip` attributes across `.expand-btn` controls.
  - Added a cancelled `requestAnimationFrame` second resize dispatch alongside immediate `resize` event on expand/collapse so chart & layout observers settle cleanly.
- **`src/components/Terminal.tsx`**:
  - Added automatic cleanup (`setExpanded(null)`) when `view` changes, `locked` becomes `true`, or `Terminal` unmounts.
  - Improved `Escape` handling to check `!dialogOpen` and either `body.has-expanded` or `.pnl.expanded` before collapsing.
- **`src/components/Charts.tsx`**:
  - Subscribed `IndicatorsMenu` to `"calibrain:close-popovers"` via React state instead of DOM removal.
  - Added a `ResizeObserver` (with RAF cancellation and disconnect cleanup) in `PerfChart` to invoke `timeScale().fitContent()` whenever the chart container resizes.
- **`src/components/Monitor.tsx`**:
  - Wrapped `Account`'s empty state inside `<div className="pb scroll">` so expanded empty states maintain consistent panel body structure.
- **`src/components/Views.tsx`**:
  - Subscribed `RunPicker` to `"calibrain:close-popovers"` cleanly.
  - Added `<ExpandBtn />` and `.ph-title` / `.ph-r` structure to `Bot trades`, `Structured diagnostics`, `System events`, `Gemini event catalysts`, and `Headlines` panels, and wrapped `Gemini event catalysts` table in `.table-scroll`.

---

## 5. Panels Tested (Playwright Chromium Automated Verification)

Verified **38 expandable panels across all 6 screens** (228 panel expand/collapse cycles total across 6 viewports):

- **Monitor (`F1`)**: Markets (`Watchlist` + `Macro`), Main trading chart (`Candles` & `CaliTerrain` 3D WebGL), Model signal (`KairosPanel`), Account panel, Relative performance (`PerfChart`), Market map (`MarketMap`), Order book (`DepthChart` + ladder), News, Tape (`Liquidations and block prints`), Statistics (`Stats`), Decisions (`Blotter`).
- **Evaluate (`F2`)**: Findings, Calibration long/short, Realised R by predicted EV, Return distribution PIT histogram, Per-question scores vs baselines, Model vs base rates, Consistency probes, Operations, Trading PnL, Execution quality, Raw metrics (`<pre className="code">` JSON).
- **Validation (`F6`)**: Skill against base rates, Model side realised R by hour (UTC), By session, By regime, By market event, Walk-forward, Edge vs execution cost, Drift, Execution quality, Calibration weights in use.
- **Trades (`F3`)**: Bot trades (Trade history).
- **News (`F4`)**: Gemini event catalysts, Headlines.
- **Log (`F5`)**: Structured diagnostics, System events.

---

## 6. Screen Sizes & Interactions Tested

All 38 expandable panels were verified at:
- `1920x1080`
- `1440x900`
- `1366x768`
- `1024x768`
- `768x1024`
- `390x844`

Per-viewport assertions verified:
- `document.elementFromPoint` hit-testing confirms expanded panel content and header are strictly above `.expand-backdrop`, while viewport corners hit `.expand-backdrop`.
- Expanded panel bounds remain inside `[0, vw] x [0, vh]` with zero root horizontal overflow.
- Main chart (`1000x354 -> 1779x944`), Performance chart (`532x284 -> 1785x953`), Market Map SVG (`445x297 -> 1860x981`), and CaliTerrain 3D WebGL canvas resize cleanly without distortion and restore exact pre-expansion dimensions on collapse.
- Collapsing via expand button, backdrop click, and `Escape` restores original layout and `body` scroll lock.
- Opening `Indicators` popover above an expanded chart works and `Escape` closes the popover without collapsing the chart; opening a modal inside an expanded panel and pressing `Escape` closes only the modal; switching views (`F1`–`F6`) clears expansion state with zero stale backdrop; `0` console errors and `0` uncaught page errors.

---

## 7. Remaining Issues

- None observed in fullscreen/expanded panel behavior, stacking contexts, resizing, or cleanup across the tested viewports and panels.
