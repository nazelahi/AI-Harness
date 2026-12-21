"use client";
import { useMemo, useState } from "react";
import {
  Activity,
  ArrowLeftRight,
  Bell,
  Compass,
  Cpu,
  KeyRound,
  LayoutGrid,
  Newspaper,
  OctagonX,
  ScrollText,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Workflow,
  Zap,
} from "lucide-react";
import { setState, type State } from "@/lib/store";

type TabId = "overview" | "controls" | "guide" | "screens" | "sizing";

const TABS: { id: TabId; label: string }[] = [
  { id: "overview", label: "Visual Flow" },
  { id: "controls", label: "Toolbar" },
  { id: "guide", label: "Strategy & Settings" },
  { id: "screens", label: "Screens" },
  { id: "sizing", label: "Sizing" },
];

type GuideCategory = "strategy" | "venue" | "risk" | "gates" | "execution" | "budget";

type GuideItem = {
  cat: GuideCategory;
  where: "Strategy" | "Settings";
  name: string;
  plain: string;
  example?: string;
};

const GUIDE_CATS: { id: "all" | GuideCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "strategy", label: "Strategy (20)" },
  { id: "risk", label: "Risk Limits" },
  { id: "gates", label: "Signal Gates" },
  { id: "execution", label: "Execution & Brackets" },
  { id: "venue", label: "Venue & Fees" },
  { id: "budget", label: "AI Budget" },
];

const GUIDE_ITEMS: GuideItem[] = [
  // STRATEGY (All 20)
  { cat: "strategy", where: "Strategy", name: "Bracket sizing model (Vol vs ATR)", plain: "Chooses how stop-loss distance is calculated. 'Vol' adapts automatically to live market turbulence; 'ATR' uses a steady 1.5× recent candle range.", example: "Vol = smart dynamic stops" },
  { cat: "strategy", where: "Strategy", name: "Stop distance (σ)", plain: "Sets how wide your stop-loss sits in volatility steps (Vol mode). Higher numbers give trades more breathing room before stopping out.", example: "1.0σ = standard room" },
  { cat: "strategy", where: "Strategy", name: "Reward : risk ratio", plain: "How big your profit target is compared to your stop-loss. 1.5R means you aim to win $1.50 for every $1.00 risked.", example: "1.5R = 1.5× stop distance" },
  { cat: "strategy", where: "Strategy", name: "Max cost share of 1R", plain: "Stops fees and slippage from eating up your trade by automatically widening tiny stops when needed.", example: "0.2R = fees stay ≤ 20% of risk" },
  { cat: "strategy", where: "Strategy", name: "Auto-extend horizon", plain: "Automatically gives trades extra holding time when a wider fee-safe stop is used.", example: "ON = avoids early time-exits" },
  { cat: "strategy", where: "Strategy", name: "Break-even trigger", plain: "Once profit reaches this R multiple, your stop-loss automatically moves to your entry price so the trade can't turn into a loss.", example: "1.0R = protect entry at +1R" },
  { cat: "strategy", where: "Strategy", name: "Trade trigger cadence", plain: "'Events' opens trades only on strong market bursts (breakouts or volume spikes). 'Every bar' lets the bot enter on any candle close.", example: "Events = cleaner, fewer trades" },
  { cat: "strategy", where: "Strategy", name: "Direction authority", plain: "Decides who picks Long vs Short: the AI Model alone, live Order Flow, or requiring Both to agree.", example: "Model = AI decides direction" },
  { cat: "strategy", where: "Strategy", name: "Mirror averaging", plain: "Tests every setup both normally and flipped upside-down to remove bias. Uses 2× AI requests per check.", example: "ON = less directional bias" },
  { cat: "strategy", where: "Strategy", name: "Require above-base move", plain: "Checks that the AI expects a bigger price swing than the market's normal average before risking money.", example: "ON = filters sleepy markets" },
  { cat: "strategy", where: "Strategy", name: "Require validated skill", plain: "Only allows strict trades on coins where the AI has already proven statistically profitable accuracy.", example: "ON = proven coins only" },
  { cat: "strategy", where: "Strategy", name: "Skip quiet bars (save quota)", plain: "Skips calling the AI when spread, regime, or event filters would block trading anyway—saving your hourly API quota.", example: "ON = saves AI calls" },
  { cat: "strategy", where: "Strategy", name: "Order entry style (Maker vs Taker)", plain: "'Maker' places a limit order to pay lower fees and zero entry slippage. 'Taker' enters immediately at market price.", example: "Maker = cheaper fees" },
  { cat: "strategy", where: "Strategy", name: "Maker rest timeout", plain: "How many seconds a Maker limit order waits to fill before cancelling.", example: "20s wait window" },
  { cat: "strategy", where: "Strategy", name: "Maker timeout → IOC", plain: "If a Maker order doesn't fill in time, immediately buy/sell across the spread if the setup is still good.", example: "OFF = skip if missed" },
  { cat: "strategy", where: "Strategy", name: "Max book spread", plain: "Skips entry if the gap between best buy and sell prices is too wide and expensive.", example: "15 bp = 0.15% max gap" },
  { cat: "strategy", where: "Strategy", name: "Min 10bp book depth", plain: "Makes sure the order book has enough liquidity (as a multiple of your trade size) so your order fills cleanly.", example: "3× depth minimum" },
  { cat: "strategy", where: "Strategy", name: "Dynamic position sizing", plain: "Adjusts trade size up slightly on strong signals, shrinks size when opening correlated trades, and halves size during drawdowns.", example: "ON = adaptive sizing" },
  { cat: "strategy", where: "Strategy", name: "On skill drift alert", plain: "What to do if recent AI accuracy drops: 'base' stops trusting the model weight, 'pause' halts strict trades, 'alert' only warns.", example: "base = safe fallback" },
  { cat: "strategy", where: "Strategy", name: "Allowed market regimes", plain: "Limit trading to Uptrends, Downtrends, or Quiet Ranges. Leave all unselected to allow trading in any market condition.", example: "Empty = trade all regimes" },

  // VENUE & FEES
  { cat: "venue", where: "Settings", name: "Order venue", plain: "Pick between Binance Testnet (safe paper-money practice) or Binance Futures (real live funds).", example: "Testnet = paper trading" },
  { cat: "venue", where: "Settings", name: "Cost realism", plain: "Includes realistic slippage estimates alongside exchange fees so profit expectations stay honest.", example: "ON = realistic net math" },
  { cat: "venue", where: "Settings", name: "Maker / Taker fee bp", plain: "Exchange commission rates used in EV calculations (100 bp = 1%, so 2 bp = 0.02%).", example: "2 bp maker · 5.5 bp taker" },
  { cat: "venue", where: "Settings", name: "Entry / Stop / Time-exit slip bp", plain: "Expected extra price slippage on market entries, stop-losses, and timed closes until enough real fills are measured.", example: "5 bp stop slip prior" },

  // RISK LIMITS
  { cat: "risk", where: "Settings", name: "Risk / trade %", plain: "Exact percentage of your total account equity risked on a standard trade if its stop-loss is hit.", example: "0.5% = $50 risk on $10k" },
  { cat: "risk", where: "Settings", name: "Explore risk / trade %", plain: "Smaller equity percentage risked on experimental Explore mode trades.", example: "0.1% = $10 risk on $10k" },
  { cat: "risk", where: "Settings", name: "Max leverage", plain: "Highest leverage multiplier allowed per coin (helps keep margin safe and liquidations far away).", example: "3× conservative cap" },
  { cat: "risk", where: "Settings", name: "Max positions", plain: "Total open trades allowed at the same time across different coins (max 1 per coin).", example: "10 positions max" },
  { cat: "risk", where: "Settings", name: "Max same side", plain: "Caps how many simultaneous Longs or Shorts you can hold at once so one sudden market crash won't hit everything.", example: "4 Longs or 4 Shorts max" },
  { cat: "risk", where: "Settings", name: "Max open risk %", plain: "Total combined stop-loss risk allowed across all currently open positions added together.", example: "2.0% total open risk" },
  { cat: "risk", where: "Settings", name: "Max notional USDT", plain: "Hard dollar size ceiling for any single trade, even if your account or tight stop would allow more.", example: "$5,000 max per trade" },
  { cat: "risk", where: "Settings", name: "Max symbol exposure USDT", plain: "Maximum combined dollar size allowed on a single coin (set 0 to turn off).", example: "$15,000 per coin cap" },
  { cat: "risk", where: "Settings", name: "Daily loss limit %", plain: "Automatically pauses trading for the rest of the UTC day if daily losses hit this percentage.", example: "3.0% daily safety stop" },
  { cat: "risk", where: "Settings", name: "Max drawdown halt %", plain: "Emergency account stop if equity drops this far below its all-time peak (set 0 to disable).", example: "15% peak-to-trough halt" },
  { cat: "risk", where: "Settings", name: "Drawdown throttle %", plain: "Automatically cuts position sizes in half when a run drops by this percentage (requires Dynamic sizing).", example: "5% drop = half size" },
  { cat: "risk", where: "Settings", name: "Max consecutive losses", plain: "Automatically pauses new trades after losing N trades in a row to protect against bad market streaks.", example: "5 losses in a row = pause" },

  // SIGNAL GATES
  { cat: "gates", where: "Settings", name: "Min edge R", plain: "Minimum expected net profit (after fees) the AI must predict before opening a strict trade.", example: "0.15R minimum edge" },
  { cat: "gates", where: "Settings", name: "Min setup quality", plain: "Minimum AI setup rating (from 0 to 4) required before entering.", example: "1.5 / 4 minimum score" },
  { cat: "gates", where: "Settings", name: "Min direction margin", plain: "How confident the AI must be above a 50/50 coin flip (e.g. 0.03 means at least 53% chance).", example: "0.03 = 53%+ confidence" },
  { cat: "gates", where: "Settings", name: "Allow shorts", plain: "Lets the bot profit from falling markets by opening Short positions, not just Longs.", example: "ON = Longs & Shorts" },
  { cat: "gates", where: "Settings", name: "Explore min lean R", plain: "Minimum difference between Long and Short expected profit needed for small Explore trades.", example: "0.05R minimum lean" },
  { cat: "gates", where: "Settings", name: "Max signal age & drift bp", plain: "Throws out stale signals older than N seconds or if price has already moved past the drift limit.", example: "60s max · 50 bp max move" },
  { cat: "gates", where: "Settings", name: "Max venue spread & divergence bp", plain: "Blocks orders if the exchange book spread is too wide or if Testnet prices stray too far from real market prices.", example: "25 bp spread · 150 bp gap" },

  // EXECUTION & BRACKETS
  { cat: "execution", where: "Settings", name: "Exit mode (Managed vs Exchange)", plain: "'Managed' actively watches tighter stops and chases clean exits; 'Exchange' places standard Binance TP/SL orders only.", example: "Managed = smarter exits" },
  { cat: "execution", where: "Settings", name: "Backstop × stop", plain: "Places a wider emergency stop-loss directly on Binance as backup while Managed mode watches your main stop.", example: "2× wider exchange backup" },
  { cat: "execution", where: "Settings", name: "Entry IOC cap & Exit chase bp", plain: "Controls how far Taker entries and Managed exits will step across the orderbook before using a market order.", example: "10 bp steps up to 150 bp" },
  { cat: "execution", where: "Settings", name: "TP/SL trigger (Last vs Mark)", plain: "Chooses whether exchange stop orders trigger on the latest trade price or Binance's manipulation-resistant Mark Price.", example: "LastPrice or MarkPrice" },
  { cat: "execution", where: "Settings", name: "Break-even offset bp", plain: "Locks in a tiny profit cushion (in bp) above your entry price when Break-even moves your stop.", example: "+2 bp covers entry fee" },
  { cat: "execution", where: "Settings", name: "ATR multipliers & Min/Max stop bp", plain: "Sets fixed ATR stop/target sizes (in ATR mode) plus hard minimum and maximum stop widths across both modes.", example: "10–300 bp stop bounds" },
  { cat: "execution", where: "Settings", name: "Max horizon ×", plain: "Limits how long Auto-extend horizon can stretch a trade's max holding window.", example: "Up to 6× normal hold" },

  // MODEL BUDGET
  { cat: "budget", where: "Settings", name: "Model requests / hour", plain: "Hard hourly ceiling on AI API calls to protect free-tier quotas or keep API bills predictable.", example: "100 requests/hour cap" },
  { cat: "budget", where: "Settings", name: "Concurrent requests & Timeout s", plain: "How many coins the AI can analyze in parallel at bar close, and how many seconds to wait before timing out.", example: "2 parallel · 120s timeout" },
];

type ControlKey = "search" | "explore" | "autotrade" | "strategy" | "settings" | "keys" | "stop" | "tabs" | "cycle" | "venue" | "sound";

const CONTROL_DETAILS: Record<ControlKey, { title: string; badge: string; desc: string; tip: string }> = {
  search: {
    title: "Command & Symbol Search",
    badge: "Shortcut: /",
    desc: "Jump directly to any symbol (BTC, ETH, SOL), switch screens (EVAL, LOG), change timeframe (5M, 1H), or type ASK to run an instant AI forecast.",
    tip: "Works from anywhere without touching the mouse.",
  },
  explore: {
    title: "Explore Mode Switch",
    badge: "Small Test Risk (0.1%)",
    desc: "Allows smaller exploratory trades on the AI model's preferred side even when strict quality gates would skip a full trade.",
    tip: "Requires Auto-trade to also be ON before any order is sent.",
  },
  autotrade: {
    title: "Auto-Trade Master Switch",
    badge: "Live Order Execution",
    desc: "Enables automated order placement on your chosen Binance venue whenever a Long or Short signal clears all active safety gates.",
    tip: "When OFF, the AI still watches and scores every bar safely.",
  },
  strategy: {
    title: "Strategy Architecture",
    badge: "Entry & Exit Rules",
    desc: "Controls volatility vs. ATR stop sizing, Reward:Risk target ratio, maker vs. taker order style, break-even stop moves, and allowed market regimes.",
    tip: "Changes apply while flat and start a clean tracking run.",
  },
  settings: {
    title: "Risk & Venue Settings",
    badge: "Account Guardrails",
    desc: "Sets Risk / trade %, Max leverage, Max open positions, Daily loss halt, Max drawdown cap, Binance Testnet vs. Live Futures, and AI request limits.",
    tip: "Applies immediately to new entries and decisions.",
  },
  keys: {
    title: "API Keys & AI Model",
    badge: "Provider Credentials",
    desc: "Connects your AI provider (Gemini, OpenAI-compatible, Apple Bridge, or on-device Apple Intelligence) and your Binance Testnet or Live Futures API keys.",
    tip: "Keys are stored encrypted on the server.",
  },
  stop: {
    title: "Emergency Stop All",
    badge: "Instant Kill Switch",
    desc: "Immediately closes all bot-owned open positions, cancels all open orders, and switches Auto-trade OFF.",
    tip: "Always verifies flat status on the exchange.",
  },
  tabs: {
    title: "Screen Navigation Dock",
    badge: "F1 – F6 Shortcuts",
    desc: "Switches between Monitor (F1), Evaluate (F2), Validation (F6), Trades (F3), News (F4), and Log (F5).",
    tip: "Each screen stays synced to live WebSocket updates.",
  },
  cycle: {
    title: "Trading Cycle & Horizon",
    badge: "1M · 5M · 15M · 1H",
    desc: "Sets how often the AI evaluates the market (bar close) and the maximum holding window before a time-based exit.",
    tip: "Chart timeframe buttons only change your visual chart.",
  },
  venue: {
    title: "Active Model & Venue Chips",
    badge: "Testnet / LIVE",
    desc: "Shows which AI model is forecasting and whether orders execute on Binance Testnet (paper funds) or Binance Futures LIVE.",
    tip: "Click either chip for instant configuration.",
  },
  sound: {
    title: "macOS Alerts & Sound",
    badge: "Long & Short Only",
    desc: "Configures alert chimes, volume slider, and notification filtering—set by default to show only actionable Long & Short signals.",
    tip: "Hover over any popup toast to pause its auto-dismiss timer.",
  },
};

function ArchitectureDiagram() {
  return (
    <div className="strat-vcard" style={{ marginBottom: 12 }}>
      <div className="strat-vh">
        <span>Live Trading Architecture Pipeline</span>
        <span className="muted mono">Market Stream → AI → Gates → Exchange</span>
      </div>
      <svg viewBox="0 0 760 176" width="100%" className="info-svg" role="img" aria-label="End to end trading loop diagram">
        <defs>
          <linearGradient id="gTeal" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--accent-soft)" />
            <stop offset="100%" stopColor="var(--surface-card)" />
          </linearGradient>
          <linearGradient id="gUp" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--up-bg)" />
            <stop offset="100%" stopColor="var(--surface-card)" />
          </linearGradient>
          <linearGradient id="gWarn" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="rgba(217,164,38,0.18)" />
            <stop offset="100%" stopColor="var(--surface-card)" />
          </linearGradient>
          <marker id="arrTeal" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <polygon points="0 0, 7 3.5, 0 7" fill="var(--accent-hi)" />
          </marker>
          <marker id="arrUp" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
            <polygon points="0 0, 7 3.5, 0 7" fill="var(--up)" />
          </marker>
        </defs>

        {/* Stage 1 */}
        <rect x="8" y="22" width="154" height="106" rx="12" fill="url(#gTeal)" stroke="var(--line-hi)" strokeWidth="1.3" />
        <text x="22" y="42" fill="var(--accent-hi)" fontWeight="700" fontSize="10">1 · MARKET STREAM</text>
        <text x="22" y="61" fill="var(--text)" fontWeight="700" fontSize="12.5">Binance Live Feed</text>
        <line x1="30" y1="78" x2="30" y2="110" stroke="var(--up)" strokeWidth="1.4" />
        <rect x="26" y="85" width="8" height="16" rx="2" fill="var(--up)" />
        <line x1="46" y1="74" x2="46" y2="106" stroke="var(--down)" strokeWidth="1.4" />
        <rect x="42" y="80" width="8" height="15" rx="2" fill="var(--down)" />
        <line x1="62" y1="70" x2="62" y2="102" stroke="var(--up)" strokeWidth="1.4" />
        <rect x="58" y="75" width="8" height="18" rx="2" fill="var(--up)" />
        <text x="82" y="88" fill="var(--muted)" fontSize="9.5">Candles</text>
        <text x="82" y="101" fill="var(--muted)" fontSize="9.5">Orderbook</text>
        <text x="82" y="114" fill="var(--muted)" fontSize="9.5">Flow &amp; News</text>

        <line x1="164" y1="75" x2="194" y2="75" stroke="var(--accent-hi)" strokeWidth="2" markerEnd="url(#arrTeal)" />

        {/* Stage 2 */}
        <rect x="198" y="22" width="160" height="106" rx="12" fill="url(#gTeal)" stroke="var(--line-hi)" strokeWidth="1.3" />
        <text x="212" y="42" fill="var(--accent-hi)" fontWeight="700" fontSize="10">2 · AI FORECAST</text>
        <text x="212" y="61" fill="var(--text)" fontWeight="700" fontSize="12.5">Signal Scoring</text>
        <rect x="212" y="74" width="42" height="20" rx="5" fill="var(--up-bg)" stroke="var(--up)" />
        <text x="233" y="87" textAnchor="middle" fill="var(--up-text)" fontWeight="700" fontSize="9.5">LONG</text>
        <rect x="259" y="74" width="44" height="20" rx="5" fill="var(--down-bg)" stroke="var(--down)" />
        <text x="281" y="87" textAnchor="middle" fill="var(--down-text)" fontWeight="700" fontSize="9.5">SHORT</text>
        <rect x="308" y="74" width="38" height="20" rx="5" fill="var(--surface-subtle)" stroke="var(--line)" />
        <text x="327" y="87" textAnchor="middle" fill="var(--muted)" fontWeight="700" fontSize="9.5">FLAT</text>
        <text x="212" y="114" fill="var(--muted)" fontSize="9.5">Calibrated P(up) + Expected EV</text>

        <line x1="360" y1="75" x2="390" y2="75" stroke="var(--accent-hi)" strokeWidth="2" markerEnd="url(#arrTeal)" />

        {/* Stage 3 */}
        <rect x="394" y="22" width="160" height="106" rx="12" fill="url(#gWarn)" stroke="rgba(217,164,38,0.55)" strokeWidth="1.3" />
        <text x="408" y="42" fill="var(--warn)" fontWeight="700" fontSize="10">3 · SAFETY FUNNEL</text>
        <text x="408" y="61" fill="var(--text)" fontWeight="700" fontSize="12.5">Strategy &amp; Risk Gates</text>
        <rect x="408" y="72" width="132" height="12" rx="3" fill="var(--accent-soft)" />
        <text x="414" y="81" fill="var(--text-2)" fontSize="8.8">✓ Min EV &amp; Setup Quality</text>
        <rect x="408" y="88" width="132" height="12" rx="3" fill="var(--accent-soft)" />
        <text x="414" y="97" fill="var(--text-2)" fontSize="8.8">✓ Spread ≤ Cap &amp; Book Depth</text>
        <rect x="408" y="104" width="132" height="12" rx="3" fill="var(--accent-soft)" />
        <text x="414" y="113" fill="var(--text-2)" fontSize="8.8">✓ Max Positions &amp; Loss Limits</text>

        <line x1="556" y1="75" x2="586" y2="75" stroke="var(--up)" strokeWidth="2" markerEnd="url(#arrUp)" />

        {/* Stage 4 */}
        <rect x="590" y="22" width="162" height="106" rx="12" fill="url(#gUp)" stroke="var(--up)" strokeWidth="1.3" />
        <text x="604" y="42" fill="var(--up-text)" fontWeight="700" fontSize="10">4 · AUTO EXECUTION</text>
        <text x="604" y="61" fill="var(--text)" fontWeight="700" fontSize="12.5">Sized Order + TP/SL</text>
        <line x1="606" y1="82" x2="736" y2="82" stroke="var(--line)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="628" cy="82" r="5" fill="var(--down)" />
        <circle cx="668" cy="82" r="5" fill="var(--text)" />
        <circle cx="722" cy="82" r="5" fill="var(--up)" />
        <text x="628" y="99" textAnchor="middle" fill="var(--down-text)" fontSize="8.8">Stop</text>
        <text x="668" y="99" textAnchor="middle" fill="var(--text)" fontSize="8.8">Entry</text>
        <text x="722" y="99" textAnchor="middle" fill="var(--up-text)" fontSize="8.8">Target</text>
        <text x="604" y="116" fill="var(--muted)" fontSize="9.5">Risk % ÷ Stop % = Position $</text>

        <rect x="8" y="142" width="744" height="24" rx="7" fill="var(--bar)" stroke="var(--line)" />
        <circle cx="26" cy="154" r="4" fill="var(--up)" />
        <text x="36" y="158" fill="var(--text-2)" fontSize="10">Auto-trade ON + Gates Pass → Opens Position</text>
        <circle cx="288" cy="154" r="4" fill="var(--info)" />
        <text x="298" y="158" fill="var(--text-2)" fontSize="10">Explore ON → Smaller 0.1% Test Trade</text>
        <circle cx="526" cy="154" r="4" fill="var(--muted)" />
        <text x="536" y="158" fill="var(--text-2)" fontSize="10">Auto-trade OFF → Evaluates &amp; Logs Only</text>
      </svg>
    </div>
  );
}

function InteractiveToolbarMap() {
  const [sel, setSel] = useState<ControlKey>("autotrade");
  const info = CONTROL_DETAILS[sel];

  const Hot = ({
    id,
    label,
    cls = "",
    icon,
  }: {
    id: ControlKey;
    label: string;
    cls?: string;
    icon?: React.ReactNode;
  }) => (
    <button
      type="button"
      className={`imap-btn${sel === id ? " active" : ""}${cls ? ` ${cls}` : ""}`}
      onClick={() => setSel(id)}
    >
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div className="info-pane">
      <div className="strat-vcard" style={{ marginBottom: 12 }}>
        <div className="strat-vh">
          <span>Interactive Header &amp; Control Bar Blueprint</span>
          <span className="muted mono">Click any button below to inspect it</span>
        </div>

        <div className="imap-frame">
          <div className="imap-row">
            <span className="imap-tag">HEADER</span>
            <Hot id="search" label="/ Symbol or Command…" icon={<Search size={12} />} cls="grow" />
            <Hot id="explore" label="Explore" icon={<Compass size={12} />} />
            <Hot id="autotrade" label="Auto-trade" icon={<Zap size={12} />} cls="ok" />
            <div className="imap-dock">
              <Hot id="strategy" label="Strategy" icon={<Workflow size={12} />} />
              <Hot id="settings" label="Settings" icon={<SlidersHorizontal size={12} />} />
              <Hot id="keys" label="Keys" icon={<KeyRound size={12} />} />
            </div>
            <Hot id="stop" label="Stop all" icon={<OctagonX size={12} />} cls="dn" />
          </div>

          <div className="imap-row">
            <span className="imap-tag">BAR</span>
            <Hot id="tabs" label="Monitor · Eval · Valid · Trades · News · Log" icon={<LayoutGrid size={12} />} />
            <Hot id="cycle" label="Cycle 1M–1H" icon={<Activity size={12} />} />
            <Hot id="venue" label="Model & Venue" icon={<Cpu size={12} />} />
            <Hot id="sound" label="Sound & L/S Alerts" icon={<Bell size={12} />} />
          </div>
        </div>

        <div className="imap-callout">
          <div className="imap-ch">
            <b>{info.title}</b>
            <span className="pill accent">{info.badge}</span>
          </div>
          <p>{info.desc}</p>
          <div className="imap-tip">Tip: {info.tip}</div>
        </div>
      </div>

      <div className="info-grid">
        {(Object.keys(CONTROL_DETAILS) as ControlKey[]).map((k) => {
          const item = CONTROL_DETAILS[k];
          return (
            <button
              key={k}
              type="button"
              className={`info-card imap-tile${sel === k ? " on" : ""}`}
              onClick={() => setSel(k)}
            >
              <div className="info-card-h">
                <b>{item.title}</b>
                <span className="muted mono" style={{ marginLeft: "auto", fontSize: 10.5 }}>{item.badge}</span>
              </div>
              <p>{item.desc}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function StrategyAndSettingsGuide() {
  const [cat, setCat] = useState<"all" | GuideCategory>("all");
  const [q, setQ] = useState("");

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return GUIDE_ITEMS.filter((it) => {
      if (cat !== "all" && it.cat !== cat) return false;
      if (!term) return true;
      return `${it.name} ${it.plain} ${it.example || ""} ${it.where}`.toLowerCase().includes(term);
    });
  }, [cat, q]);

  return (
    <div className="info-pane">
      {/* Visual Cheat Sheet */}
      <div className="info-cheat">
        <div className="info-cheat-card">
          <span className="muted">Quick Unit</span>
          <b className="amb">100 bp = 1.00%</b>
          <small>1 bp (basis point) = 0.01%</small>
        </div>
        <div className="info-cheat-card">
          <span className="muted">R-Multiple</span>
          <b className="up">1R = Your Stop Risk</b>
          <small>1.5R target = 1.5× stop size</small>
        </div>
        <div className="info-cheat-card">
          <span className="muted">Maker vs Taker</span>
          <b>Limit vs Market</b>
          <small>Maker = lower fee · Taker = instant</small>
        </div>
        <div className="info-cheat-card">
          <span className="muted">Managed vs Exchange</span>
          <b>Smart vs Basic Exit</b>
          <small>Managed watches stops + chases fills</small>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="strat-tabs" style={{ margin: "12px 0" }}>
        <div className="cfg-search">
          <Search size={13} aria-hidden="true" />
          <input
            type="text"
            placeholder="Search any strategy or setting…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <div className="seg">
          {GUIDE_CATS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={cat === c.id ? "on" : ""}
              onClick={() => setCat(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="empty" style={{ padding: "20px 0" }}>No strategy or setting matches “{q}”.</div>
      ) : (
        <div className="info-grid">
          {shown.map((it) => (
            <div key={it.name} className="info-card">
              <div className="info-card-h">
                <b>{it.name}</b>
                <span className={`pill ${it.where === "Strategy" ? "accent" : ""}`} style={{ marginLeft: "auto", fontSize: 10 }}>
                  {it.where}
                </span>
              </div>
              <p>{it.plain}</p>
              {it.example && <div className="info-ex mono">{it.example}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ScreenThumb({ kind }: { kind: State["view"] }) {
  if (kind === "mon") {
    return (
      <svg viewBox="0 0 180 76" width="100%" className="sthumb">
        <rect x="4" y="4" width="42" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <rect x="52" y="4" width="76" height="44" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <polyline points="58,36 72,28 84,33 98,18 112,24 122,14" fill="none" stroke="var(--up)" strokeWidth="1.8" />
        <rect x="134" y="4" width="42" height="44" rx="4" fill="color-mix(in srgb, var(--up) 14%, transparent)" stroke="color-mix(in srgb, var(--up) 40%, transparent)" />
        <rect x="52" y="52" width="124" height="20" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
      </svg>
    );
  }
  if (kind === "eval") {
    return (
      <svg viewBox="0 0 180 76" width="100%" className="sthumb">
        <rect x="4" y="4" width="84" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <line x1="14" y1="62" x2="78" y2="14" stroke="var(--faint)" strokeDasharray="3 2" />
        <polyline points="14,60 32,48 50,34 66,22 78,15" fill="none" stroke="var(--accent-hi)" strokeWidth="2" />
        <rect x="94" y="4" width="82" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <rect x="106" y="40" width="12" height="22" rx="2" fill="var(--up)" />
        <rect x="124" y="28" width="12" height="34" rx="2" fill="var(--accent-hi)" />
        <rect x="142" y="48" width="12" height="14" rx="2" fill="var(--down)" />
        <rect x="160" y="22" width="12" height="40" rx="2" fill="var(--up)" />
      </svg>
    );
  }
  if (kind === "valid") {
    return (
      <svg viewBox="0 0 180 76" width="100%" className="sthumb">
        <rect x="4" y="4" width="172" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <line x1="90" y1="12" x2="90" y2="64" stroke="var(--faint)" strokeDasharray="3 2" />
        <line x1="96" y1="22" x2="154" y2="22" stroke="var(--up)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="126" cy="22" r="4" fill="var(--svg-cutout)" stroke="var(--up)" strokeWidth="1.6" />
        <line x1="70" y1="38" x2="132" y2="38" stroke="var(--accent-hi)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="104" cy="38" r="4" fill="var(--svg-cutout)" stroke="var(--accent-hi)" strokeWidth="1.6" />
        <line x1="42" y1="54" x2="98" y2="54" stroke="var(--down)" strokeWidth="3" strokeLinecap="round" />
        <circle cx="68" cy="54" r="4" fill="var(--svg-cutout)" stroke="var(--down)" strokeWidth="1.6" />
      </svg>
    );
  }
  if (kind === "trades") {
    return (
      <svg viewBox="0 0 180 76" width="100%" className="sthumb">
        <rect x="4" y="4" width="172" height="20" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <rect x="4" y="28" width="172" height="44" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <polyline points="12,64 38,56 64,58 92,42 122,45 148,34 168,32" fill="none" stroke="var(--up)" strokeWidth="2" />
      </svg>
    );
  }
  if (kind === "news") {
    return (
      <svg viewBox="0 0 180 76" width="100%" className="sthumb">
        <rect x="4" y="4" width="84" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <rect x="12" y="14" width="68" height="8" rx="2" fill="color-mix(in srgb, var(--accent-hi) 45%, transparent)" />
        <rect x="12" y="28" width="54" height="6" rx="2" fill="rgba(148,163,184,0.35)" />
        <rect x="12" y="42" width="66" height="8" rx="2" fill="color-mix(in srgb, var(--up) 40%, transparent)" />
        <rect x="92" y="4" width="84" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
        <rect x="100" y="14" width="66" height="8" rx="2" fill="color-mix(in srgb, var(--warn) 45%, transparent)" />
        <rect x="100" y="28" width="58" height="6" rx="2" fill="rgba(148,163,184,0.35)" />
        <rect x="100" y="42" width="62" height="8" rx="2" fill="color-mix(in srgb, var(--accent-hi) 35%, transparent)" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 180 76" width="100%" className="sthumb">
      <rect x="4" y="4" width="84" height="68" rx="4" fill="var(--accent-soft)" stroke="var(--line)" />
      <rect x="12" y="14" width="22" height="7" rx="2" fill="var(--up)" />
      <rect x="38" y="14" width="42" height="7" rx="2" fill="rgba(148,163,184,0.3)" />
      <rect x="12" y="28" width="22" height="7" rx="2" fill="var(--accent-hi)" />
      <rect x="38" y="28" width="38" height="7" rx="2" fill="rgba(148,163,184,0.3)" />
      <rect x="92" y="4" width="84" height="68" rx="4" fill="color-mix(in srgb, var(--down) 10%, transparent)" stroke="var(--line)" />
      <rect x="100" y="14" width="22" height="7" rx="2" fill="var(--down)" />
      <rect x="126" y="14" width="42" height="7" rx="2" fill="rgba(148,163,184,0.3)" />
      <rect x="100" y="28" width="22" height="7" rx="2" fill="var(--warn)" />
      <rect x="126" y="28" width="38" height="7" rx="2" fill="rgba(148,163,184,0.3)" />
    </svg>
  );
}

function ScreensGallery() {
  const items: { view: State["view"]; key: string; title: string; icon: any; desc: string }[] = [
    { view: "mon", key: "F1", title: "Monitor", icon: LayoutGrid, desc: "Live candlesticks, watchlist, AI signal card, orderbook depth, and decisions dock." },
    { view: "eval", key: "F2", title: "Evaluate", icon: TrendingUp, desc: "Checks whether the AI's predictions match actual price outcomes and calibration." },
    { view: "valid", key: "F6", title: "Validation", icon: ShieldCheck, desc: "Confidence intervals and drift checks per symbol to confirm real edge." },
    { view: "trades", key: "F3", title: "Trades", icon: ArrowLeftRight, desc: "Run performance strip, open positions, realized PnL, fees, and slippage." },
    { view: "news", key: "F4", title: "News", icon: Newspaper, desc: "Side-by-side live macro headlines and AI market impact forecasts." },
    { view: "log", key: "F5", title: "Log", icon: ScrollText, desc: "Side-by-side scrollable trading events journal and system diagnostics." },
  ];

  return (
    <div className="info-pane">
      <div className="info-sgrid">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <button
              key={it.view}
              type="button"
              className="info-scard"
              onClick={() => setState({ view: it.view, modal: null })}
            >
              <div className="info-scard-h">
                <Icon size={14} className="amb" />
                <b>{it.title}</b>
                <span className="kbd">{it.key}</span>
              </div>
              <ScreenThumb kind={it.view} />
              <p>{it.desc}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SizingSimulator() {
  const [equity, setEquity] = useState(10000);
  const [riskPct, setRiskPct] = useState(0.5);
  const [stopPct, setStopPct] = useState(1.0);
  const maxNotional = 5000;
  const maxLeverage = 3;

  const riskUsd = (equity * riskPct) / 100;
  const rawNotional = riskUsd / (stopPct / 100);
  const levCap = equity * maxLeverage;
  const finalNotional = Math.min(rawNotional, maxNotional, levCap);
  const marginUsed = finalNotional / maxLeverage;
  const barPct = Math.min(100, (finalNotional / maxNotional) * 100);

  return (
    <div className="info-pane">
      <div className="strat-vcard" style={{ marginBottom: 12 }}>
        <div className="strat-vh">
          <span>Interactive Position Size Visualizer</span>
          <span className="muted mono">Risk $ ÷ Stop % = Position Size</span>
        </div>

        <div className="sim-controls">
          <label className="sim-ctrl">
            <span>Equity: <b>${equity.toLocaleString()}</b></span>
            <input type="range" min={1000} max={25000} step={1000} value={equity} onChange={(e) => setEquity(Number(e.target.value))} />
          </label>
          <label className="sim-ctrl">
            <span>Risk / Trade: <b>{riskPct.toFixed(2)}%</b> (${riskUsd.toFixed(0)})</span>
            <input type="range" min={0.1} max={2.0} step={0.1} value={riskPct} onChange={(e) => setRiskPct(Number(e.target.value))} />
          </label>
          <label className="sim-ctrl">
            <span>Stop Distance: <b>{stopPct.toFixed(2)}%</b></span>
            <input type="range" min={0.25} max={3.0} step={0.25} value={stopPct} onChange={(e) => setStopPct(Number(e.target.value))} />
          </label>
        </div>

        <svg viewBox="0 0 680 94" width="100%" className="info-svg" role="img" aria-label="Position sizing calculation graphic">
          <rect x="8" y="10" width="150" height="58" rx="10" fill="var(--accent-soft)" stroke="var(--line-hi)" />
          <text x="20" y="29" fill="var(--muted)" fontSize="10">MAX LOSS AT STOP</text>
          <text x="20" y="52" fill="var(--accent-hi)" fontWeight="700" fontSize="18">${riskUsd.toFixed(0)}</text>

          <text x="174" y="45" fill="var(--muted)" fontWeight="700" fontSize="16">÷</text>

          <rect x="194" y="10" width="144" height="58" rx="10" fill="var(--down-bg)" stroke="var(--down)" />
          <text x="206" y="29" fill="var(--muted)" fontSize="10">STOP DISTANCE</text>
          <text x="206" y="52" fill="var(--down-text)" fontWeight="700" fontSize="18">{stopPct.toFixed(2)}%</text>

          <text x="354" y="45" fill="var(--muted)" fontWeight="700" fontSize="16">=</text>

          <rect x="374" y="10" width="298" height="58" rx="10" fill="var(--up-bg)" stroke="var(--up)" />
          <text x="388" y="28" fill="var(--muted)" fontSize="10">
            POSITION SIZE (CAPPED AT ${maxNotional.toLocaleString()})
          </text>
          <text x="388" y="50" fill="var(--up-text)" fontWeight="700" fontSize="18">${Math.round(finalNotional).toLocaleString()} USDT</text>
          <text x="658" y="50" textAnchor="end" fill="var(--text-2)" fontSize="10">Margin: ${Math.round(marginUsed).toLocaleString()}</text>

          <rect x="388" y="56" width="268" height="5" rx="2.5" fill="var(--bar-2)" stroke="var(--line-2)" strokeWidth="0.6" />
          <rect x="388" y="56" width={Math.max(4, (268 * barPct) / 100)} height="5" rx="2.5" fill="var(--up)" />

          <text x="8" y="86" fill="var(--muted)" fontSize="10">
            {rawNotional > maxNotional
              ? `Raw size ($${Math.round(rawNotional).toLocaleString()}) was capped by your $${maxNotional.toLocaleString()} max notional limit.`
              : "Tighter stops automatically allow a larger position while keeping your max dollar risk identical."}
          </text>
        </svg>
      </div>

      <div className="strat-vcard">
        <div className="strat-vh">
          <span>Concurrent Positions &amp; Direction Limits</span>
          <span className="muted mono">Max 10 open · Max 4 same side · 1 per coin</span>
        </div>
        <div className="slots-viz">
          <div className="slots-row">
            <span className="slots-lbl">Open Slots (10 max)</span>
            <div className="slots-boxes">
              {Array.from({ length: 10 }).map((_, i) => (
                <span key={i} className={`slot-box${i < 3 ? " up" : i === 3 ? " dn" : ""}`}>
                  {i === 0 ? "BTC" : i === 1 ? "ETH" : i === 2 ? "SOL" : i === 3 ? "XRP" : i + 1}
                </span>
              ))}
            </div>
          </div>
          <div className="slots-legend">
            <span><i className="dot ok" />Multiple coins can run at once (1 position per symbol)</span>
            <span><i className="dot warn" />Up to 4 positions in the same direction (Long or Short)</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function InfoModal({
  Dialog,
  PhIcon,
}: {
  Dialog: React.ComponentType<{ className?: string; children: React.ReactNode }>;
  PhIcon: React.ComponentType<{ code: string }>;
}) {
  const [tab, setTab] = useState<TabId>("overview");

  return (
    <Dialog className="keys strat-sheet">
      <div className="ph">
        <PhIcon code="INFO" />
        <span className="ph-title">App Visual Guide &amp; All Settings</span>
        <span className="ph-r">Plain-English guide to every feature, strategy &amp; setting</span>
      </div>

      <div className="strat-body">
        <div className="strat-tabs" style={{ marginBottom: 14 }}>
          <div className="seg">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={tab === t.id ? "on" : ""}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn sm ml-auto"
            onClick={() => setState({ modal: { kind: "help" } })}
          >
            Keyboard &amp; Commands
          </button>
        </div>

        {tab === "overview" && (
          <div className="info-pane">
            <ArchitectureDiagram />
            <div className="info-grid">
              <div className="info-card">
                <div className="info-card-h">
                  <Cpu size={15} className="amb" />
                  <b>Watching vs. Auto-trading</b>
                </div>
                <p>
                  When <b>Auto-trade</b> is OFF, the app still forecasts every bar and scores accuracy in Evaluate.
                  Turn it ON only when you want automated exchange orders.
                </p>
              </div>
              <div className="info-card">
                <div className="info-card-h">
                  <ShieldCheck size={15} className="up" />
                  <b>Strict vs. Explore Mode</b>
                </div>
                <p>
                  <b>Strict</b> waits for high-edge setups passing all gates. <b>Explore</b> takes smaller 0.1% probe trades
                  on the model&apos;s preferred side.
                </p>
              </div>
              <div className="info-card">
                <div className="info-card-h">
                  <Activity size={15} className="amb" />
                  <b>Testnet vs. Live Futures</b>
                </div>
                <p>
                  <b>Testnet</b> trades with paper funds safely. Switching to <b>Binance LIVE</b> uses real capital and
                  requires explicit phrase confirmation.
                </p>
              </div>
              <div className="info-card">
                <div className="info-card-h">
                  <Bell size={15} className="up" />
                  <b>Long &amp; Short Only Alerts</b>
                </div>
                <p>
                  Popups and chimes alert you only on actionable <b>LONG</b> or <b>SHORT</b> signals by default.
                  Adjust anytime in the Sound menu.
                </p>
              </div>
            </div>
          </div>
        )}

        {tab === "controls" && <InteractiveToolbarMap />}
        {tab === "guide" && <StrategyAndSettingsGuide />}
        {tab === "screens" && <ScreensGallery />}
        {tab === "sizing" && <SizingSimulator />}

        <div className="strat-actions">
          <button className="btn primary" type="button" onClick={() => setState({ modal: null })}>
            Got it
          </button>
          <button className="btn" type="button" onClick={() => setState({ modal: { kind: "strategy" } })}>
            Open Strategy
          </button>
          <button className="btn" type="button" onClick={() => setState({ modal: { kind: "config" } })}>
            Open Settings
          </button>
        </div>
      </div>
    </Dialog>
  );
}
