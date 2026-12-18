import fs from "node:fs";
import path from "node:path";
import { appleIntelligenceAvailable, appleIntelligenceStatus } from "./appleIntelligence.ts";
import { readKvFromDb, writeKvToDb } from "./db.ts";
import { defaultVault } from "./secrets.ts";

export type VenueName = "binance" | "binance-testnet";

export interface VenueSpec {
  name: VenueName;
  label: string;
  private_rest: string;
  public_rest: string;
  private_ws: string;
  public_ws: string;
  keys_url: string;
  shadow_costs: boolean;
}

export const VENUES: Record<VenueName, VenueSpec> = {
  binance: {
    name: "binance",
    label: "BINANCE FUTURES",
    private_rest: "https://fapi.binance.com",
    public_rest: "https://fapi.binance.com",
    private_ws: "wss://fstream.binance.com/ws",
    public_ws: "wss://fstream.binance.com/ws",
    keys_url: "https://www.binance.com/en/my/settings/api-management",
    shadow_costs: false,
  },
  "binance-testnet": {
    name: "binance-testnet",
    label: "BINANCE TESTNET",
    private_rest: "https://testnet.binancefuture.com",
    public_rest: "https://testnet.binancefuture.com",
    private_ws: "wss://stream.binancefuture.com/ws",
    public_ws: "wss://stream.binancefuture.com/ws",
    keys_url: "https://testnet.binancefuture.com",
    shadow_costs: false,
  },
};

export interface ModelSpec {
  provider: string;
  label: string;
  vendor: string;
  keyEnv: string;
  baseUrlEnv: string | null;
  defaultBaseUrl: string;
  modelEnv: string | null;
  defaultModel: string;
  maxQuestions: number | null;
  supportsNewsReturn: boolean;
  keyUrl: string;
  keyHint: string;
  /** Highest request rate the free tier can sustain, per hour. null = no known limit. */
  maxRph: number | null;
}

export const MODELS: Record<string, ModelSpec> = {
  gemini: {
    provider: "gemini",
    label: "Gemini",
    vendor: "Google",
    keyEnv: "GEMINI_API_KEY",
    baseUrlEnv: null,
    defaultBaseUrl: "",
    modelEnv: "CTB_GEMINI_MODEL",
    defaultModel: "gemini-3.5-flash-lite",
    maxQuestions: null,
    supportsNewsReturn: true,
    keyUrl: "",
    keyHint: "Free-tier optimized high-throughput model (15 RPM / 1,500 RPD).",
    // 1,500 requests/day is about 62/hour once the harness runs all day.
    maxRph: 60,
  },
  apple: {
    provider: "apple",
    label: "Apple Intelligence",
    vendor: "Apple",
    keyEnv: "",
    baseUrlEnv: null,
    defaultBaseUrl: "",
    modelEnv: null,
    defaultModel: "apple-intelligence",
    maxQuestions: null,
    supportsNewsReturn: true,
    keyUrl: "",
    keyHint: "On-device model (macOS 26+). No API key required.",
    maxRph: null,
  },
};

export function binanceKeyEnvNames(venue: VenueName): { key: string; secret: string } {
  return venue === "binance"
    ? { key: "BINANCE_API_KEY", secret: "BINANCE_API_SECRET" }
    : { key: "BINANCE_TESTNET_API_KEY", secret: "BINANCE_TESTNET_API_SECRET" };
}

/** Names that older builds wrote by mistake. Read-only fallback so saved keys are not lost. */
const LEGACY_BINANCE_ENV: Record<VenueName, { key: string; secret: string }> = {
  binance: { key: "BINANCE_BINANCE_API_KEY", secret: "BINANCE_BINANCE_API_SECRET" },
  "binance-testnet": { key: "BINANCE_BINANCE_TESTNET_API_KEY", secret: "BINANCE_BINANCE_TESTNET_API_SECRET" },
};

export const TF_PROFILES: Record<string, { label: string; horizon_bars: number; atr_tf: string }> = {
  "1": { label: "1M", horizon_bars: 30, atr_tf: "5" },
  "5": { label: "5M", horizon_bars: 24, atr_tf: "15" },
  "15": { label: "15M", horizon_bars: 16, atr_tf: "60" },
  "60": { label: "1H", horizon_bars: 12, atr_tf: "240" },
};

export const STRATEGY_CHOICES: Record<string, string[]> = {
  bracket_mode: ["vol", "atr"],
  entry_mode: ["maker", "taker"],
  trade_trigger: ["events", "every_bar"],
  direction_source: ["model", "flow", "agree"],
  drift_action: ["base", "pause", "alert"],
};

export const STRATEGY_ENV_MAP: Record<string, string> = {
  bracket_mode: "CTB_BRACKET_MODE",
  sl_sigma: "CTB_SL_SIGMA",
  reward_risk: "CTB_REWARD_RISK",
  max_cost_r: "CTB_MAX_COST_R",
  auto_horizon: "CTB_AUTO_HORIZON",
  entry_mode: "CTB_ENTRY_MODE",
  maker_wait_s: "CTB_MAKER_WAIT_S",
  symmetrize: "CTB_SYMMETRIZE",
  trade_trigger: "CTB_TRADE_TRIGGER",
  direction_source: "CTB_DIRECTION_SOURCE",
  require_big_move: "CTB_REQUIRE_BIG_MOVE",
  require_validated: "CTB_REQUIRE_VALIDATED",
  drift_action: "CTB_DRIFT_ACTION",
  dynamic_sizing: "CTB_DYNAMIC_SIZING",
  be_trigger_r: "CTB_BE_TRIGGER_R",
  max_spread_bp: "CTB_MAX_SPREAD_BP",
  min_depth_mult: "CTB_MIN_DEPTH_MULT",
  allowed_regimes: "CTB_ALLOWED_REGIMES",
  prefilter_quiet_bars: "CTB_PREFILTER_QUIET_BARS",
  maker_fallback_taker: "CTB_MAKER_FALLBACK_TAKER",
};

export interface EditableFieldMeta {
  k: string;
  env: string;
  kind: "float" | "int" | "bool" | "choice";
  min: number | null;
  max: number | null;
  group: string;
  label: string;
  help: string;
  choices: string[] | null;
  restart: boolean;
}

const G_VENUE = "Venue & costs";
const G_RISK = "Risk";
const G_GATES = "Signal gates";
const G_EXEC = "Execution";
const G_BRK = "Brackets";
const G_MODEL = "Model budget";

export const EDITABLE_LIST: EditableFieldMeta[] = [
  { k: "venue", env: "CTB_VENUE", kind: "choice", min: null, max: null, group: G_VENUE, label: "Order venue", help: "binance = Binance USDⓈ-M Futures live market · binance-testnet = Binance Futures testnet.", choices: ["binance", "binance-testnet"], restart: true },
  { k: "cost_realism", env: "CTB_COST_REALISM", kind: "bool", min: null, max: null, group: G_VENUE, label: "Cost realism", help: "Fees are always charged in EV and labels; turn this off to drop only the slippage estimates", choices: null, restart: false },
  { k: "taker_fee_bp", env: "CTB_TAKER_FEE_BP", kind: "float", min: 0, max: 50, group: G_VENUE, label: "Taker fee bp", help: "Fee schedule for taker legs (Binance standard: 5.0)", choices: null, restart: false },
  { k: "maker_fee_bp", env: "CTB_MAKER_FEE_BP", kind: "float", min: -5, max: 50, group: G_VENUE, label: "Maker fee bp", help: "Fee schedule for maker legs (Binance standard: 2.0)", choices: null, restart: false },
  { k: "slippage_bp", env: "CTB_SLIPPAGE_BP", kind: "float", min: 0, max: 100, group: G_VENUE, label: "Taker entry slip bp", help: "Default until enough taker entries are measured", choices: null, restart: false },
  { k: "stop_slip_bp", env: "CTB_STOP_SLIP_BP", kind: "float", min: 0, max: 200, group: G_VENUE, label: "Stop slip bp", help: "Default stop slippage until measured; also the demo floor for exchange-triggered stops", choices: null, restart: false },
  { k: "time_exit_slip_bp", env: "CTB_TIME_EXIT_SLIP_BP", kind: "float", min: 0, max: 100, group: G_VENUE, label: "Time-exit slip bp", help: "Expected slippage of a horizon close", choices: null, restart: false },
  { k: "risk_per_trade_pct", env: "CTB_RISK_PER_TRADE_PCT", kind: "float", min: 0.01, max: 5, group: G_RISK, label: "Risk / trade %", help: "Equity lost if a strict trade's stop is hit", choices: null, restart: false },
  { k: "explore_risk_pct", env: "CTB_EXPLORE_RISK_PCT", kind: "float", min: 0, max: 5, group: G_RISK, label: "Explore risk / trade %", help: "Same for exploration trades", choices: null, restart: false },
  { k: "max_leverage", env: "CTB_MAX_LEVERAGE", kind: "int", min: 1, max: 20, group: G_RISK, label: "Max leverage", help: "Set on each symbol before its next entry", choices: null, restart: false },
  { k: "max_positions", env: "CTB_MAX_POSITIONS", kind: "int", min: 1, max: 50, group: G_RISK, label: "Max positions", help: "Open positions across all symbols", choices: null, restart: false },
  { k: "max_same_side", env: "CTB_MAX_SAME_SIDE", kind: "int", min: 1, max: 50, group: G_RISK, label: "Max same side", help: "Open positions in one direction", choices: null, restart: false },
  { k: "max_open_risk_pct", env: "CTB_MAX_OPEN_RISK_PCT", kind: "float", min: 0.1, max: 20, group: G_RISK, label: "Max open risk %", help: "Sum of open stop-risk, % of equity", choices: null, restart: false },
  { k: "max_notional_usdt", env: "CTB_MAX_NOTIONAL_USDT", kind: "float", min: 10, max: 1_000_000, group: G_RISK, label: "Max notional USDT", help: "Per position", choices: null, restart: false },
  { k: "max_symbol_exposure_usdt", env: "CTB_MAX_SYMBOL_EXPOSURE_USDT", kind: "float", min: 0, max: 5_000_000, group: G_RISK, label: "Max symbol exposure USDT", help: "Gross notional cap per symbol across legs (0 = disabled)", choices: null, restart: false },
  { k: "daily_loss_limit_pct", env: "CTB_DAILY_LOSS_LIMIT_PCT", kind: "float", min: 0.1, max: 50, group: G_RISK, label: "Daily loss limit %", help: "Trading halts for the UTC day", choices: null, restart: false },
  { k: "max_drawdown_pct", env: "CTB_MAX_DRAWDOWN_PCT", kind: "float", min: 0, max: 90, group: G_RISK, label: "Max drawdown halt %", help: "Peak-to-trough equity drawdown halt % (0 = disabled)", choices: null, restart: false },
  { k: "dd_throttle_pct", env: "CTB_DD_THROTTLE_PCT", kind: "float", min: 0, max: 50, group: G_RISK, label: "Drawdown throttle %", help: "Run drawdown that halves risk (dynamic sizing)", choices: null, restart: false },
  { k: "max_consec_losses", env: "CTB_MAX_CONSEC_LOSSES", kind: "int", min: 0, max: 50, group: G_RISK, label: "Max consecutive losses", help: "Halt new entries after N consecutive losing trades (0 = disabled)", choices: null, restart: false },
  { k: "min_edge_r", env: "CTB_MIN_EDGE_R", kind: "float", min: 0, max: 2, group: G_GATES, label: "Min edge R", help: "Required EV after costs, in R", choices: null, restart: false },
  { k: "min_setup_quality", env: "CTB_MIN_SETUP_QUALITY", kind: "float", min: 0, max: 4, group: G_GATES, label: "Min setup quality", help: "Model's setup score, 0–4", choices: null, restart: false },
  { k: "min_direction_margin", env: "CTB_MIN_DIRECTION_MARGIN", kind: "float", min: 0, max: 0.5, group: G_GATES, label: "Min direction margin", help: "Long needs calibrated P(up) >= 0.5 + this", choices: null, restart: false },
  { k: "allow_short", env: "CTB_ALLOW_SHORT", kind: "bool", min: null, max: null, group: G_GATES, label: "Allow shorts", help: "Enable short entries alongside long entries when calibrated EV favors downside", choices: null, restart: false },
  { k: "explore_min_lean_r", env: "CTB_EXPLORE_MIN_LEAN_R", kind: "float", min: 0, max: 1, group: G_GATES, label: "Explore min lean R", help: "|EV long - EV short| an exploration trade needs", choices: null, restart: false },
  { k: "signal_max_age_s", env: "CTB_SIGNAL_MAX_AGE_S", kind: "float", min: 5, max: 3600, group: G_GATES, label: "Max signal age s", help: "Reject queued or delayed entry signals older than this many seconds", choices: null, restart: false },
  { k: "max_signal_drift_bp", env: "CTB_MAX_SIGNAL_DRIFT_BP", kind: "float", min: 1, max: 2000, group: G_GATES, label: "Max signal price drift bp", help: "Reject entry if market price drifted past this bp threshold from signal price", choices: null, restart: false },
  { k: "max_testnet_spread_bp", env: "CTB_MAX_TESTNET_SPREAD_BP", kind: "float", min: 0, max: 500, group: G_GATES, label: "Max venue spread bp", help: "Spread of the book orders go to", choices: null, restart: false },
  { k: "max_venue_divergence_bp", env: "CTB_MAX_VENUE_DIVERGENCE_BP", kind: "float", min: 0, max: 2000, group: G_GATES, label: "Max venue divergence bp", help: "Execution venue price vs mainnet (~0 on live)", choices: null, restart: false },
  { k: "max_entry_slip_bp", env: "CTB_MAX_ENTRY_SLIP_BP", kind: "float", min: 0, max: 200, group: G_EXEC, label: "Entry IOC cap bp", help: "Taker entries take liquidity only this far past the best price", choices: null, restart: false },
  { k: "exit_mode", env: "CTB_EXIT_MODE", kind: "choice", min: null, max: null, group: G_EXEC, label: "Exit mode", help: "managed = resting target + watched stop with capped IOC exits / exchange = plain Binance TP/SL", choices: ["managed", "exchange"], restart: false },
  { k: "backstop_mult", env: "CTB_BACKSTOP_MULT", kind: "float", min: 1, max: 10, group: G_EXEC, label: "Backstop x stop", help: "Exchange stop distance while the managed stop is watched", choices: null, restart: false },
  { k: "exit_chase_step_bp", env: "CTB_EXIT_CHASE_STEP_BP", kind: "float", min: 1, max: 100, group: G_EXEC, label: "Exit chase step bp", help: "IOC exit widens by this per step", choices: null, restart: false },
  { k: "exit_chase_max_bp", env: "CTB_EXIT_CHASE_MAX_BP", kind: "float", min: 10, max: 1000, group: G_EXEC, label: "Exit chase max bp", help: "Then a market order", choices: null, restart: false },
  { k: "tpsl_trigger", env: "CTB_TPSL_TRIGGER", kind: "choice", min: null, max: null, group: G_EXEC, label: "TP/SL trigger", help: "Exchange conditional trigger price (CONTRACT_PRICE / MARK_PRICE)", choices: ["LastPrice", "MarkPrice"], restart: false },
  { k: "be_offset_bp", env: "CTB_BE_OFFSET_BP", kind: "float", min: 0, max: 50, group: G_EXEC, label: "Break-even offset bp", help: "Stop goes this far past entry at break-even", choices: null, restart: false },
  { k: "sl_atr", env: "CTB_SL_ATR", kind: "float", min: 0.1, max: 10, group: G_BRK, label: "Stop x ATR (atr mode)", help: "Stop distance as a multiple of ATR when bracket mode is atr", choices: null, restart: false },
  { k: "tp_atr", env: "CTB_TP_ATR", kind: "float", min: 0.1, max: 20, group: G_BRK, label: "Target x ATR (atr mode)", help: "Target distance as a multiple of ATR when bracket mode is atr", choices: null, restart: false },
  { k: "min_sl_bp", env: "CTB_MIN_SL_BP", kind: "float", min: 1, max: 1000, group: G_BRK, label: "Min stop bp (atr mode)", help: "Hard minimum stop distance in bp when bracket mode is atr", choices: null, restart: false },
  { k: "max_sl_bp", env: "CTB_MAX_SL_BP", kind: "float", min: 1, max: 5000, group: G_BRK, label: "Max stop bp", help: "Upper cap on stop distance in bp across both bracket modes", choices: null, restart: false },
  { k: "min_sl_bp_vol", env: "CTB_MIN_SL_BP_VOL", kind: "float", min: 1, max: 1000, group: G_BRK, label: "Min stop bp (vol mode)", help: "Hard minimum stop distance in bp when bracket mode is vol", choices: null, restart: false },
  { k: "max_horizon_mult", env: "CTB_MAX_HORIZON_MULT", kind: "float", min: 1, max: 20, group: G_BRK, label: "Max horizon x", help: "Longest auto-extended horizon, x the profile horizon", choices: null, restart: false },
  { k: "kairos_max_requests_per_hour", env: "CTB_KAIROS_MAX_RPH", kind: "int", min: 1, max: 10000, group: G_MODEL, label: "Model requests / hour", help: "Hard hourly cap", choices: null, restart: false },
  { k: "kairos_concurrency", env: "CTB_KAIROS_CONCURRENCY", kind: "int", min: 1, max: 32, group: G_MODEL, label: "Concurrent requests", help: "At a bar close", choices: null, restart: false },
  { k: "kairos_timeout_s", env: "CTB_KAIROS_TIMEOUT_S", kind: "float", min: 5, max: 600, group: G_MODEL, label: "Request timeout s", help: "Per-request timeout before retrying or falling back on a model call", choices: null, restart: false },
];

export const EDITABLE_MAP = new Map(EDITABLE_LIST.map((e) => [e.k, e]));

function envNum(name: string, def: number): number {
  const raw = process.env[name];
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

function envInt(name: string, def: number): number {
  return Math.trunc(envNum(name, def));
}

function envBool(name: string, def: boolean): boolean {
  const raw = process.env[name];
  if (raw == null) return def;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function envList(name: string, def: string): string[] {
  return (process.env[name] ?? def)
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

export function keyHint(value: string): { set: boolean; hint: string } {
  const v = value.trim();
  if (!v) return { set: false, hint: "" };
  return { set: true, hint: v.length >= 8 ? `…${v.slice(-4)}` : "set" };
}

const SECRET_ENV_KEYS = new Set([
  "GEMINI_API_KEY",
  "BINANCE_API_KEY",
  "BINANCE_API_SECRET",
  "BINANCE_TESTNET_API_KEY",
  "BINANCE_TESTNET_API_SECRET",
  "CALIBRAIN_ACCESS_TOKEN",
]);

export function saveEnv(updates: Record<string, string>): void {
  const secretUpdates: Record<string, string> = {};
  const plainUpdates: Record<string, string> = {};
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "number" && !Number.isFinite(v)) continue;
    process.env[k] = v;
    if (SECRET_ENV_KEYS.has(k)) {
      secretUpdates[k] = v;
    } else {
      plainUpdates[k] = v;
    }
  }
  if (Object.keys(secretUpdates).length) {
    // Persist secrets before reporting success; failures must surface to callers.
    defaultVault.setMany(secretUpdates);
  }
  if (!Object.keys(plainUpdates).length) return;
  try {
    const existingRaw = readKvFromDb("settings_env");
    const existing = existingRaw ? (JSON.parse(existingRaw) as Record<string, string>) : {};
    writeKvToDb("settings_env", JSON.stringify({ ...existing, ...plainUpdates }));
  } catch (err: any) {
    console.warn("settings_env db write failed:", String(err?.message || err));
  }
  const envPath = path.resolve(process.cwd(), ".env");
  try {
    let lines: string[] = [];
    if (fs.existsSync(envPath)) {
      lines = fs.readFileSync(envPath, "utf-8").split(/\r?\n/);
    }
    const seen = new Set<string>();
    const out = lines.map((line) => {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
      if (m && m[1] in plainUpdates) {
        seen.add(m[1]);
        return `${m[1]}=${plainUpdates[m[1]]}`;
      }
      return line;
    });
    for (const [k, v] of Object.entries(plainUpdates)) {
      if (!seen.has(k)) out.push(`${k}=${v}`);
    }
    fs.writeFileSync(envPath, out.filter((l, i, arr) => i < arr.length - 1 || l !== "").join("\n") + "\n", { mode: 0o600 });
  } catch (err: any) {
    console.warn("env file write failed:", String(err?.message || err));
  }
}

export class Settings {
  symbols: string[];
  decision_tf: string;
  horizon_bars: number;
  atr_tf: string;
  model_provider: string;
  kairos_timeout_s: number;
  kairos_max_requests_per_hour: number;
  kairos_concurrency: number;
  kairos_news_max_per_hour: number;
  sl_atr: number;
  tp_atr: number;
  min_sl_bp: number;
  max_sl_bp: number;
  min_edge_r: number;
  min_setup_quality: number;
  min_direction_margin: number;
  taker_fee_bp: number;
  slippage_bp: number;
  allow_short: boolean;
  max_entry_slip_bp: number;
  exit_mode: string;
  backstop_mult: number;
  exit_chase_step_bp: number;
  exit_chase_max_bp: number;
  tpsl_trigger: string;
  trading_enabled: boolean;
  exploration_mode: boolean;
  explore_min_lean_r: number;
  explore_risk_pct: number;
  bracket_mode: string;
  sl_sigma: number;
  reward_risk: number;
  max_cost_r: number;
  min_sl_bp_vol: number;
  auto_horizon: boolean;
  max_horizon_mult: number;
  entry_mode: string;
  maker_wait_s: number;
  maker_fee_bp: number;
  stop_slip_bp: number;
  time_exit_slip_bp: number;
  symmetrize: boolean;
  trade_trigger: string;
  direction_source: string;
  require_big_move: boolean;
  require_validated: boolean;
  drift_action: string;
  dynamic_sizing: boolean;
  be_trigger_r: number;
  be_offset_bp: number;
  dd_throttle_pct: number;
  max_spread_bp: number;
  min_depth_mult: number;
  ensemble: string[];
  allowed_regimes: string[];
  prefilter_quiet_bars: boolean;
  maker_fallback_taker: boolean;
  /** Phase 1: explicit execution-mode policy for maker BBO failure (never silently fall back). */
  maker_allow_market_fallback: boolean;
  /** Phase 1: maximum orderbook/BBO age (seconds) permitted for strict maker orders. */
  maker_max_book_age_s: number;
  /** Phase 1: actual take-profit exit order mode ("market" matches TakeProfitMarket; "limit_maker" only when limit TP is placed). */
  target_exit_mode: "market" | "limit_maker";
  /** Phase 1: slippage estimate (bp) for TakeProfitMarket exit execution. */
  target_slip_bp: number;
  /** Phase 1: configurable half-spread crossing allowance (bp) when live BBO is not supplied. */
  spread_crossing_bp: number;
  /** Phase 1: expected Futures funding rate (bp per 8h interval). */
  futures_funding_rate_bp: number;
  /** Phase 1: market type for cost modeling ("futures" | "spot"). */
  market_type: "futures" | "spot";
  /** Phase 1: Spot maker fee (bp). */
  spot_maker_fee_bp: number;
  /** Phase 1: Spot taker fee (bp). */
  spot_taker_fee_bp: number;
  /** Phase 1: allowed post-fill risk overshoot (%) above authorized budget before triggering incident/reduction. */
  risk_budget_tolerance_pct: number;
  /** Phase 2: explicit opt-in required before exploration mode can place live orders. Defaults to false (paper only). */
  exploration_live_authorized: boolean;
  /** Phase 2: require all 7 forecast dimensions (else missing optional dims degrade to CAUTION/RESTRICTED). */
  require_all_seven_questions: boolean;
  /** Phase 2: EV margin multiplier applied when integrity state is CAUTION. */
  integrity_caution_ev_mult: number;
  integrity_caution_threshold: number;
  integrity_restricted_threshold: number;
  integrity_invalid_threshold: number;
  risk_per_trade_pct: number;
  max_leverage: number;
  max_positions: number;
  max_open_risk_pct: number;
  max_same_side: number;
  max_notional_usdt: number;
  max_symbol_exposure_usdt: number;
  daily_loss_limit_pct: number;
  max_drawdown_pct: number;
  max_consec_losses: number;
  signal_max_age_s: number;
  max_signal_drift_bp: number;
  max_testnet_spread_bp: number;
  max_venue_divergence_bp: number;
  venue: VenueName;
  cost_realism: boolean;
  binance_keys: Record<VenueName, [string, string]>;

  constructor() {
    try {
      const savedRaw = readKvFromDb("settings_env");
      if (savedRaw) {
        const saved = JSON.parse(savedRaw) as Record<string, string>;
        for (const [k, v] of Object.entries(saved)) {
          if (typeof v === "string") process.env[k] = v;
        }
      }
    } catch {
      // ignore db read errors
    }
    this.symbols = envList("CTB_SYMBOLS", "BTCUSDT,ETHUSDT,HYPEUSDT,XRPUSDT,SOLUSDT,DOGEUSDT,XAUUSDT");
    this.decision_tf = process.env.CTB_DECISION_TF || "5";
    this.horizon_bars = envInt("CTB_HORIZON_BARS", 24);
    this.atr_tf = process.env.CTB_ATR_TF || "15";
    const requestedProvider = (process.env.CTB_MODEL_PROVIDER || "gemini").trim().toLowerCase();
    this.model_provider = Object.hasOwn(MODELS, requestedProvider) ? requestedProvider : "gemini";
    this.kairos_timeout_s = envNum("CTB_KAIROS_TIMEOUT_S", 120);
    this.kairos_max_requests_per_hour = envInt("CTB_KAIROS_MAX_RPH", 100);
    this.kairos_concurrency = envInt("CTB_KAIROS_CONCURRENCY", 2);
    this.kairos_news_max_per_hour = envInt("CTB_KAIROS_NEWS_MAX_RPH", 15);
    this.sl_atr = envNum("CTB_SL_ATR", 1.5);
    this.tp_atr = envNum("CTB_TP_ATR", 2.5);
    this.min_sl_bp = envNum("CTB_MIN_SL_BP", 40);
    this.max_sl_bp = envNum("CTB_MAX_SL_BP", 300);
    this.min_edge_r = envNum("CTB_MIN_EDGE_R", 0.15);
    this.min_setup_quality = envNum("CTB_MIN_SETUP_QUALITY", 1.5);
    this.min_direction_margin = envNum("CTB_MIN_DIRECTION_MARGIN", 0.03);
    this.taker_fee_bp = envNum("CTB_TAKER_FEE_BP", 5.5);
    this.slippage_bp = envNum("CTB_SLIPPAGE_BP", 2.0);
    this.allow_short = envBool("CTB_ALLOW_SHORT", true);
    this.max_entry_slip_bp = envNum("CTB_MAX_ENTRY_SLIP_BP", 10);
    this.exit_mode = process.env.CTB_EXIT_MODE || "managed";
    this.backstop_mult = envNum("CTB_BACKSTOP_MULT", 2.0);
    this.exit_chase_step_bp = envNum("CTB_EXIT_CHASE_STEP_BP", 10);
    this.exit_chase_max_bp = envNum("CTB_EXIT_CHASE_MAX_BP", 150);
    this.tpsl_trigger = process.env.CTB_TPSL_TRIGGER === "MarkPrice" ? "MarkPrice" : "LastPrice";
    this.trading_enabled = envBool("CTB_TRADING_ENABLED", false);
    this.exploration_mode = envBool("CTB_EXPLORATION", false);
    this.explore_min_lean_r = envNum("CTB_EXPLORE_MIN_LEAN_R", 0.05);
    this.explore_risk_pct = envNum("CTB_EXPLORE_RISK_PCT", 0.1);
    this.bracket_mode = (process.env.CTB_BRACKET_MODE || "vol").trim().toLowerCase();
    this.sl_sigma = envNum("CTB_SL_SIGMA", 1.0);
    this.reward_risk = envNum("CTB_REWARD_RISK", 1.5);
    this.max_cost_r = envNum("CTB_MAX_COST_R", 0.2);
    this.min_sl_bp_vol = envNum("CTB_MIN_SL_BP_VOL", 10);
    this.auto_horizon = envBool("CTB_AUTO_HORIZON", true);
    this.max_horizon_mult = envNum("CTB_MAX_HORIZON_MULT", 6);
    this.entry_mode = (process.env.CTB_ENTRY_MODE || "maker").trim().toLowerCase();
    this.maker_wait_s = envNum("CTB_MAKER_WAIT_S", 20);
    this.maker_fee_bp = envNum("CTB_MAKER_FEE_BP", 2.0);
    this.stop_slip_bp = envNum("CTB_STOP_SLIP_BP", 5.0);
    this.time_exit_slip_bp = envNum("CTB_TIME_EXIT_SLIP_BP", 2.0);
    this.symmetrize = envBool("CTB_SYMMETRIZE", true);
    this.trade_trigger = (process.env.CTB_TRADE_TRIGGER || "events").trim().toLowerCase();
    this.direction_source = (process.env.CTB_DIRECTION_SOURCE || "model").trim().toLowerCase();
    this.require_big_move = envBool("CTB_REQUIRE_BIG_MOVE", true);
    this.require_validated = envBool("CTB_REQUIRE_VALIDATED", false);
    this.drift_action = (process.env.CTB_DRIFT_ACTION || "base").trim().toLowerCase();
    this.dynamic_sizing = envBool("CTB_DYNAMIC_SIZING", true);
    this.be_trigger_r = envNum("CTB_BE_TRIGGER_R", 1.0);
    this.be_offset_bp = envNum("CTB_BE_OFFSET_BP", 2.0);
    this.dd_throttle_pct = envNum("CTB_DD_THROTTLE_PCT", 5.0);
    this.max_spread_bp = envNum("CTB_MAX_SPREAD_BP", 15);
    this.min_depth_mult = envNum("CTB_MIN_DEPTH_MULT", 3);
    this.ensemble = (process.env.CTB_ENSEMBLE || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    this.allowed_regimes = (process.env.CTB_ALLOWED_REGIMES || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    this.prefilter_quiet_bars = envBool("CTB_PREFILTER_QUIET_BARS", true);
    this.maker_fallback_taker = envBool("CTB_MAKER_FALLBACK_TAKER", false);
    this.maker_allow_market_fallback = envBool("CTB_MAKER_ALLOW_MARKET_FALLBACK", false);
    this.maker_max_book_age_s = envNum("CTB_MAKER_MAX_BOOK_AGE_S", 15);
    const rawTargetExit = (process.env.CTB_TARGET_EXIT_MODE || "market").trim().toLowerCase();
    this.target_exit_mode = rawTargetExit === "limit_maker" ? "limit_maker" : "market";
    this.target_slip_bp = envNum("CTB_TARGET_SLIP_BP", this.slippage_bp);
    this.spread_crossing_bp = envNum("CTB_SPREAD_CROSSING_BP", 0);
    this.futures_funding_rate_bp = envNum("CTB_FUTURES_FUNDING_RATE_BP", 0);
    const rawMarketType = (process.env.CTB_MARKET_TYPE || "futures").trim().toLowerCase();
    this.market_type = rawMarketType === "spot" ? "spot" : "futures";
    this.spot_maker_fee_bp = envNum("CTB_SPOT_MAKER_FEE_BP", 10.0);
    this.spot_taker_fee_bp = envNum("CTB_SPOT_TAKER_FEE_BP", 10.0);
    this.risk_budget_tolerance_pct = envNum("CTB_RISK_BUDGET_TOLERANCE_PCT", 5.0);
    this.exploration_live_authorized = envBool("CTB_EXPLORATION_LIVE_AUTHORIZED", false);
    this.require_all_seven_questions = envBool("CTB_REQUIRE_ALL_SEVEN_QUESTIONS", false);
    this.integrity_caution_ev_mult = envNum("CTB_INTEGRITY_CAUTION_EV_MULT", 1.25);
    this.integrity_caution_threshold = envNum("CTB_INTEGRITY_CAUTION_THRESHOLD", 0.85);
    this.integrity_restricted_threshold = envNum("CTB_INTEGRITY_RESTRICTED_THRESHOLD", 0.65);
    this.integrity_invalid_threshold = envNum("CTB_INTEGRITY_INVALID_THRESHOLD", 0.45);
    this.risk_per_trade_pct = envNum("CTB_RISK_PER_TRADE_PCT", 0.5);
    this.max_leverage = envInt("CTB_MAX_LEVERAGE", 3);
    this.max_positions = envInt("CTB_MAX_POSITIONS", 10);
    this.max_open_risk_pct = envNum("CTB_MAX_OPEN_RISK_PCT", 2.0);
    this.max_same_side = envInt("CTB_MAX_SAME_SIDE", 4);
    this.max_notional_usdt = envNum("CTB_MAX_NOTIONAL_USDT", 5000);
    this.max_symbol_exposure_usdt = envNum("CTB_MAX_SYMBOL_EXPOSURE_USDT", 15000);
    this.daily_loss_limit_pct = envNum("CTB_DAILY_LOSS_LIMIT_PCT", 3.0);
    this.max_drawdown_pct = envNum("CTB_MAX_DRAWDOWN_PCT", 15.0);
    this.max_consec_losses = envInt("CTB_MAX_CONSEC_LOSSES", 5);
    this.signal_max_age_s = envNum("CTB_SIGNAL_MAX_AGE_S", 60);
    this.max_signal_drift_bp = envNum("CTB_MAX_SIGNAL_DRIFT_BP", 50);
    this.max_testnet_spread_bp = envNum("CTB_MAX_TESTNET_SPREAD_BP", 25);
    this.max_venue_divergence_bp = envNum("CTB_MAX_VENUE_DIVERGENCE_BP", 150);
    const rawVenue = (process.env.CTB_VENUE || "binance-testnet").trim().toLowerCase();
    this.venue = rawVenue === "binance" ? "binance" : "binance-testnet";
    this.cost_realism = envBool("CTB_COST_REALISM", true);
    try {
      const stored = defaultVault.getAll();
      for (const [k, v] of Object.entries(stored)) {
        if (v && !(process.env[k] || "").trim()) process.env[k] = v;
      }
    } catch {
      // ignore vault load errors
    }
    const readKeys = (venue: VenueName): [string, string] => {
      const names = binanceKeyEnvNames(venue);
      const legacy = LEGACY_BINANCE_ENV[venue];
      return [
        (process.env[names.key] || process.env[legacy.key] || "").trim(),
        (process.env[names.secret] || process.env[legacy.secret] || "").trim(),
      ];
    };
    this.binance_keys = { binance: readKeys("binance"), "binance-testnet": readKeys("binance-testnet") };
  }

  get venue_spec(): VenueSpec {
    return VENUES[this.venue];
  }

  get shadow_costs(): boolean {
    return this.cost_realism && this.venue_spec.shadow_costs;
  }

  get model_spec(): ModelSpec {
    return MODELS[this.model_provider] || MODELS.gemini;
  }

  getModelApiKey(provider: string = this.model_provider): string {
    const spec = MODELS[provider];
    if (!spec) return "";
    if (provider === "apple") return appleIntelligenceAvailable() ? "local" : "";
    const val = (process.env[spec.keyEnv] || "").trim();
    if (provider === "gemini" && val === "MY_GEMINI_API_KEY") return "";
    return val;
  }

  getModelBaseUrl(provider: string = this.model_provider): string {
    const spec = MODELS[provider];
    if (!spec) return "";
    const raw = spec.baseUrlEnv ? (process.env[spec.baseUrlEnv] || "").trim() : "";
    return (raw || spec.defaultBaseUrl).replace(/\/+$/, "");
  }

  getModelId(provider: string = this.model_provider): string {
    const spec = MODELS[provider];
    if (!spec) return "";
    const raw = spec.modelEnv ? (process.env[spec.modelEnv] || "").trim() : "";
    return raw || spec.defaultModel;
  }

  get binance_api_key(): string {
    return this.binance_keys[this.venue][0];
  }

  get binance_api_secret(): string {
    return this.binance_keys[this.venue][1];
  }

  get bybit_api_key(): string {
    return this.binance_api_key;
  }

  get bybit_api_secret(): string {
    return this.binance_api_secret;
  }

  get round_trip_cost_bp(): number {
    return 2 * (this.taker_fee_bp + this.slippage_bp);
  }

  get decision_tf_minutes(): number {
    if (this.decision_tf === "D") return 1440;
    if (this.decision_tf === "W") return 10080;
    return Number(this.decision_tf) || 5;
  }

  requiredRph(tf?: string, probeRate = 0.05): number {
    const minutes = Number(tf || this.decision_tf) || 5;
    const perDecision = this.symmetrize ? 2 : 1;
    return Math.round(this.symbols.length * (60 / minutes) * (perDecision + 3 * probeRate));
  }

  applyTfProfile(tf: string): Record<string, string> {
    const p = TF_PROFILES[tf];
    this.decision_tf = tf;
    this.horizon_bars = p.horizon_bars;
    this.atr_tf = p.atr_tf;
    return {
      CTB_DECISION_TF: tf,
      CTB_HORIZON_BARS: String(p.horizon_bars),
      CTB_ATR_TF: p.atr_tf,
    };
  }

  modelNotConfiguredMessage(provider: string = this.model_provider): string {
    if (provider === "apple") {
      return appleIntelligenceStatus().reason || "Apple Intelligence is not available on this Mac";
    }
    const spec = MODELS[provider];
    return spec?.keyEnv ? `${spec.keyEnv} is not set` : "Model is not configured";
  }

  publicView() {
    const tfProfiles: Record<string, any> = {};
    for (const [tf, p] of Object.entries(TF_PROFILES)) {
      tfProfiles[tf] = {
        ...p,
        horizon_minutes: p.horizon_bars * Number(tf),
        required_rph: this.requiredRph(tf),
      };
    }
    const appleSt = appleIntelligenceStatus();
    const modelsOut: Record<string, any> = {};
    for (const [p, m] of Object.entries(MODELS)) {
      modelsOut[p] = {
        label: m.label,
        vendor: m.vendor,
        model_id: this.getModelId(p),
        configured: Boolean(this.getModelApiKey(p)),
        news_return: m.supportsNewsReturn,
        ...(p === "apple" ? { reason: appleSt.reason, platform: appleSt.platform } : {}),
      };
    }
    return {
      symbols: this.symbols,
      decision_tf: this.decision_tf,
      tf_profiles: tfProfiles,
      decision_tf_minutes: this.decision_tf_minutes,
      horizon_bars: this.horizon_bars,
      atr_tf: this.atr_tf,
      horizon_minutes: this.horizon_bars * this.decision_tf_minutes,
      sl_atr: this.sl_atr,
      tp_atr: this.tp_atr,
      min_sl_bp: this.min_sl_bp,
      max_sl_bp: this.max_sl_bp,
      min_edge_r: this.min_edge_r,
      min_setup_quality: this.min_setup_quality,
      round_trip_cost_bp: this.round_trip_cost_bp,
      max_entry_slip_bp: this.max_entry_slip_bp,
      tpsl_trigger: this.tpsl_trigger,
      exit_mode: this.exit_mode,
      backstop_mult: this.backstop_mult,
      exit_chase_step_bp: this.exit_chase_step_bp,
      exit_chase_max_bp: this.exit_chase_max_bp,
      allow_short: this.allow_short,
      trading_enabled: this.trading_enabled,
      exploration_mode: this.exploration_mode,
      explore_min_lean_r: this.explore_min_lean_r,
      explore_risk_pct: this.explore_risk_pct,
      risk_per_trade_pct: this.risk_per_trade_pct,
      max_leverage: this.max_leverage,
      max_positions: this.max_positions,
      max_open_risk_pct: this.max_open_risk_pct,
      max_same_side: this.max_same_side,
      min_direction_margin: this.min_direction_margin,
      max_notional_usdt: this.max_notional_usdt,
      max_symbol_exposure_usdt: this.max_symbol_exposure_usdt,
      daily_loss_limit_pct: this.daily_loss_limit_pct,
      max_drawdown_pct: this.max_drawdown_pct,
      dd_throttle_pct: this.dd_throttle_pct,
      max_consec_losses: this.max_consec_losses,
      signal_max_age_s: this.signal_max_age_s,
      max_signal_drift_bp: this.max_signal_drift_bp,
      model_provider: this.model_provider,
      model_label: this.model_spec.label,
      model_id: this.getModelId(),
      models: modelsOut,
      kairos_max_requests_per_hour: this.kairos_max_requests_per_hour,
      binance_keys_configured: Boolean(this.binance_api_key && this.binance_api_secret),
      bybit_keys_configured: Boolean(this.binance_api_key && this.binance_api_secret),
      venue: this.venue,
      venue_name: this.venue,
      venue_label: this.venue_spec.label,
      venue_keys_url: this.venue_spec.keys_url,
      venue_is_mainnet_book: this.venue_spec.public_rest === "https://fapi.binance.com",
      is_live_venue: this.venue === "binance",
      cost_realism: this.cost_realism,
      shadow_costs: this.shadow_costs,
      bracket_mode: this.bracket_mode,
      entry_mode: this.entry_mode,
      symmetrize: this.symmetrize,
      trade_trigger: this.trade_trigger,
      direction_source: this.direction_source,
      require_big_move: this.require_big_move,
      require_validated: this.require_validated,
      drift_action: this.drift_action,
      dynamic_sizing: this.dynamic_sizing,
      be_trigger_r: this.be_trigger_r,
      max_spread_bp: this.max_spread_bp,
      min_depth_mult: this.min_depth_mult,
      ensemble: this.ensemble,
      allowed_regimes: this.allowed_regimes,
      prefilter_quiet_bars: this.prefilter_quiet_bars,
      maker_fallback_taker: this.maker_fallback_taker,
      maker_allow_market_fallback: this.maker_allow_market_fallback,
      maker_max_book_age_s: this.maker_max_book_age_s,
      target_exit_mode: this.target_exit_mode,
      target_slip_bp: this.target_slip_bp,
      spread_crossing_bp: this.spread_crossing_bp,
      futures_funding_rate_bp: this.futures_funding_rate_bp,
      market_type: this.market_type,
      spot_maker_fee_bp: this.spot_maker_fee_bp,
      spot_taker_fee_bp: this.spot_taker_fee_bp,
      risk_budget_tolerance_pct: this.risk_budget_tolerance_pct,
      exploration_live_authorized: this.exploration_live_authorized,
      require_all_seven_questions: this.require_all_seven_questions,
      integrity_caution_ev_mult: this.integrity_caution_ev_mult,
      integrity_caution_threshold: this.integrity_caution_threshold,
      integrity_restricted_threshold: this.integrity_restricted_threshold,
      integrity_invalid_threshold: this.integrity_invalid_threshold,
    };
  }

  strategyView() {
    return {
      bracket_mode: this.bracket_mode,
      sl_sigma: this.sl_sigma,
      reward_risk: this.reward_risk,
      max_cost_r: this.max_cost_r,
      auto_horizon: this.auto_horizon,
      entry_mode: this.entry_mode,
      maker_wait_s: this.maker_wait_s,
      symmetrize: this.symmetrize,
      trade_trigger: this.trade_trigger,
      direction_source: this.direction_source,
      require_big_move: this.require_big_move,
      require_validated: this.require_validated,
      drift_action: this.drift_action,
      dynamic_sizing: this.dynamic_sizing,
      be_trigger_r: this.be_trigger_r,
      max_spread_bp: this.max_spread_bp,
      min_depth_mult: this.min_depth_mult,
      ensemble: this.ensemble,
      allowed_regimes: this.allowed_regimes,
      prefilter_quiet_bars: this.prefilter_quiet_bars,
      maker_fallback_taker: this.maker_fallback_taker,
    };
  }

  configView() {
    const values: Record<string, any> = {};
    for (const f of EDITABLE_LIST) {
      values[f.k] = (this as any)[f.k];
    }
    return { fields: EDITABLE_LIST, values };
  }

  parseConfig(updates: Record<string, any>): Record<string, any> {
    const out: Record<string, any> = {};
    for (const [k, raw] of Object.entries(updates)) {
      const meta = EDITABLE_MAP.get(k);
      if (!meta) throw new Error(`${k} is not an editable setting`);
      let v: any = raw;
      if (meta.kind === "bool") {
        v = typeof raw === "boolean" ? raw : ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
      } else if (meta.kind === "choice") {
        const hit = meta.choices?.find((c) => c.toLowerCase() === String(raw).trim().toLowerCase());
        if (!hit) throw new Error(`${meta.label} must be one of ${meta.choices?.join(", ")}`);
        v = hit;
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`${meta.label} must be a number`);
        if (meta.kind === "int" && !Number.isInteger(n)) throw new Error(`${meta.label} must be a whole number`);
        if (meta.min != null && meta.max != null && (n < meta.min || n > meta.max)) {
          throw new Error(`${meta.label} must be between ${meta.min} and ${meta.max}`);
        }
        v = n;
      }
      if (v !== (this as any)[k]) out[k] = v;
    }
    return out;
  }

  configEnv(values: Record<string, any>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      const meta = EDITABLE_MAP.get(k);
      if (meta) out[meta.env] = v === true ? "1" : v === false ? "0" : String(v);
    }
    return out;
  }
}
