import fs from "node:fs";
import path from "node:path";
import { appleIntelligenceAvailable, appleIntelligenceStatus } from "./appleIntelligence.ts";
import { readKvFromDb, writeKvToDb } from "./db.ts";
import { defaultVault } from "./secrets.ts";
import {
  validateProviderHttpUrl,
  type SecondaryProviderKind,
  type SecondaryProviderMode,
} from "./secondaryProvider.ts";

export type AIProviderId = "gemini" | "apple" | "openai_compatible" | "apple_bridge";
export const ALL_PROVIDER_IDS: readonly AIProviderId[] = [
  "gemini",
  "apple",
  "openai_compatible",
  "apple_bridge",
];

export type CanonicalOperatingMode =
  | "DUAL_PROVIDER_REQUIRED"
  | "ADAPTIVE_PROVIDER"
  | "SINGLE_PROVIDER";

export type ConsensusModeSetting =
  | CanonicalOperatingMode
  | "SINGLE_PROVIDER_FALLBACK"
  | "CONSENSUS_DISABLED";

export const ACTIVE_PROVIDER_MODE = "SINGLE_PROVIDER" as const;
export const ACTIVE_PRIMARY_PROVIDER = "gemini" as const;
export const REQUIRED_PROVIDER_COUNT = 1 as const;

export function normalizeOperatingMode(raw: string | null | undefined): CanonicalOperatingMode {
  const clean = String(raw || "").trim().toUpperCase();
  if (clean === "ADAPTIVE_PROVIDER" || clean === "SINGLE_PROVIDER_FALLBACK") return "ADAPTIVE_PROVIDER";
  if (clean === "DUAL_PROVIDER_REQUIRED") return "DUAL_PROVIDER_REQUIRED";
  return "SINGLE_PROVIDER";
}

export function normalizeProviderId(raw: string | null | undefined): AIProviderId | null {
  const clean = String(raw || "").trim().toLowerCase();
  return (ALL_PROVIDER_IDS as readonly string[]).includes(clean) ? (clean as AIProviderId) : null;
}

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
  openai_compatible: {
    provider: "openai_compatible",
    label: "OpenAI-Compatible (Ollama / LM Studio / Cloud)",
    vendor: "OpenAI-Compatible",
    keyEnv: "CTB_SECONDARY_AI_API_KEY",
    baseUrlEnv: "CTB_SECONDARY_AI_BASE_URL",
    defaultBaseUrl: "",
    modelEnv: "CTB_SECONDARY_AI_MODEL",
    defaultModel: "",
    maxQuestions: null,
    supportsNewsReturn: false,
    keyUrl: "",
    keyHint: "Configure endpoint URL, model ID, and optional API key for Ollama, LM Studio, or OpenAI-compatible APIs.",
    maxRph: null,
  },
  apple_bridge: {
    provider: "apple_bridge",
    label: "Apple Intelligence Bridge",
    vendor: "Apple Remote",
    keyEnv: "CTB_APPLE_BRIDGE_TOKEN",
    baseUrlEnv: "CTB_APPLE_BRIDGE_URL",
    defaultBaseUrl: "",
    modelEnv: null,
    defaultModel: "apple-bridge",
    maxQuestions: null,
    supportsNewsReturn: false,
    keyUrl: "",
    keyHint: "Remote Apple Intelligence macOS companion bridge URL + bearer token.",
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
  adaptive_strategy_mode: ["auto", "pinned"],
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
  adaptive_strategy_mode: "CTB_ADAPTIVE_STRATEGY_MODE",
  pinned_strategy_id: "CTB_PINNED_STRATEGY_ID",
  strategy_selection_enabled: "CTB_STRATEGY_SELECTION_ENABLED",
  allow_degraded_strategy_entries: "CTB_ALLOW_DEGRADED_STRATEGY_ENTRIES",
  consensus_mode: "CTB_CONSENSUS_MODE",
  primary_provider: "CTB_PRIMARY_PROVIDER",
  approved_providers: "CTB_APPROVED_PROVIDERS",
  min_providers: "CTB_MIN_PROVIDERS",
  consensus_single_provider_fallback_enabled: "CTB_CONSENSUS_SINGLE_PROVIDER_FALLBACK",
  consensus_live_single_confirmed: "CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED",
  consensus_max_prob_disagreement: "CTB_CONSENSUS_MAX_PROB_DISAGREEMENT",
  consensus_max_ev_disagreement_r: "CTB_CONSENSUS_MAX_EV_DISAGREEMENT_R",
  consensus_min_calibration_samples: "CTB_CONSENSUS_MIN_CALIBRATION_SAMPLES",
  consensus_require_calibration_for_live: "CTB_CONSENSUS_REQUIRE_CALIBRATION_FOR_LIVE",
  consensus_secondary_provider: "CTB_CONSENSUS_SECONDARY_PROVIDER",
  secondary_ai_base_url: "CTB_SECONDARY_AI_BASE_URL",
  secondary_ai_model: "CTB_SECONDARY_AI_MODEL",
  secondary_ai_allow_local: "CTB_SECONDARY_AI_ALLOW_LOCAL",
  apple_bridge_url: "CTB_APPLE_BRIDGE_URL",
  apple_bridge_allow_local: "CTB_APPLE_BRIDGE_ALLOW_LOCAL",
  consensus_timeout_s: "CTB_CONSENSUS_TIMEOUT_S",
  health_ttl_s: "CTB_PROVIDER_HEALTH_TTL_S",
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
  { k: "max_portfolio_corr_risk_pct", env: "CTB_MAX_PORTFOLIO_CORR_RISK_PCT", kind: "float", min: 0, max: 25, group: G_RISK, label: "Max corr risk %", help: "Correlation-adjusted portfolio stop-risk cap sqrt(r^T C r) % of equity (0 = disabled)", choices: null, restart: false },
  { k: "max_pairwise_corr", env: "CTB_MAX_PAIRWISE_CORR", kind: "float", min: 0, max: 1, group: G_RISK, label: "Max pairwise corr", help: "Block stacking same-direction positions when empirical correlation exceeds this (1 = off)", choices: null, restart: false },
  { k: "corr_lookback_bars", env: "CTB_CORR_LOOKBACK_BARS", kind: "int", min: 24, max: 500, group: G_RISK, label: "Corr lookback bars", help: "Closed bars used for rolling return correlation matrix & BTC beta", choices: null, restart: false },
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
  { k: "kairos_news_max_per_hour", env: "CTB_KAIROS_NEWS_MAX_RPH", kind: "int", min: 1, max: 500, group: G_MODEL, label: "News analyses / hour", help: "Hard hourly cap on news headline analyses", choices: null, restart: false },
  { k: "kairos_concurrency", env: "CTB_KAIROS_CONCURRENCY", kind: "int", min: 1, max: 32, group: G_MODEL, label: "Concurrent requests", help: "At a bar close", choices: null, restart: false },
  { k: "kairos_timeout_s", env: "CTB_KAIROS_TIMEOUT_S", kind: "float", min: 5, max: 600, group: G_MODEL, label: "Request timeout s", help: "Per-request timeout before retrying or falling back on a model call", choices: null, restart: false },
];

export const EDITABLE_MAP = new Map(EDITABLE_LIST.map((e) => [e.k, e]));

type EnvSrc = Record<string, string | undefined>;

function envNum(name: string, def: number, src: EnvSrc = process.env): number {
  const raw = src[name];
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  return Number.isFinite(n) ? n : def;
}

function envInt(name: string, def: number, src: EnvSrc = process.env): number {
  return Math.trunc(envNum(name, def, src));
}

function envBool(name: string, def: boolean, src: EnvSrc = process.env): boolean {
  const raw = src[name];
  if (raw == null || raw.trim() === "") return def;
  return ["1", "true", "yes", "on"].includes(raw.trim().toLowerCase());
}

function envList(name: string, def: string, src: EnvSrc = process.env): string[] {
  return (src[name] ?? def)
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
  "CTB_SECONDARY_AI_API_KEY",
  "CTB_APPLE_BRIDGE_TOKEN",
]);

export function saveEnv(updates: Record<string, string>): void {
  const secretUpdates: Record<string, string> = {};
  const plainUpdates: Record<string, string> = {};
  for (const [k, v] of Object.entries(updates)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "number" && !Number.isFinite(v)) continue;
    if (v === "NaN" || v === "Infinity" || v === "-Infinity") continue;
    const strVal = String(v);
    if (SECRET_ENV_KEYS.has(k)) {
      secretUpdates[k] = strVal;
    } else {
      plainUpdates[k] = strVal.replace(/[\r\n]+/g, " ");
    }
  }
  let plainDbOk = false;
  let plainFileOk = false;
  let lastErr: unknown = null;
  if (Object.keys(plainUpdates).length) {
    try {
      const existingRaw = readKvFromDb("settings_env");
      const existing = existingRaw ? (JSON.parse(existingRaw) as Record<string, string>) : {};
      writeKvToDb("settings_env", JSON.stringify({ ...existing, ...plainUpdates }));
      plainDbOk = true;
    } catch (err: any) {
      lastErr = err;
      console.warn("settings_env db write failed:", String(err?.message || err));
    }
    const disableEnvFileWrite =
      (process.env.CALIBRAIN_DISABLE_ENV_FILE_WRITE || "").trim() === "1" ||
      Boolean(process.env.K_SERVICE || process.env.K_REVISION || process.env.K_CONFIGURATION);
    if (!(plainDbOk && disableEnvFileWrite)) {
      const envPath = path.resolve(process.cwd(), ".env");
      const tmpPath = `${envPath}.tmp.${process.pid}.${Date.now()}`;
      const formatEnvValue = (val: string): string => {
        if (!/[\s#"']/.test(val) && !val.includes("=")) return val;
        if (!val.includes("'")) return `'${val}'`;
        if (!val.includes('"')) return `"${val}"`;
        if (!val.includes("`")) return `\`${val}\``;
        return val;
      };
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
            return `${m[1]}=${formatEnvValue(plainUpdates[m[1]])}`;
          }
          return line;
        });
        for (const [k, v] of Object.entries(plainUpdates)) {
          if (!seen.has(k)) out.push(`${k}=${formatEnvValue(v)}`);
        }
        const content = out.filter((l, i, arr) => i < arr.length - 1 || l !== "").join("\n") + "\n";
        fs.writeFileSync(tmpPath, content, { mode: 0o600 });
        fs.renameSync(tmpPath, envPath);
        plainFileOk = true;
      } catch (err: any) {
        lastErr = err;
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore cleanup error
        }
        console.warn("env file write failed:", String(err?.message || err));
      }
    }
    if (!plainDbOk && !plainFileOk) {
      throw new Error(`Failed to persist settings: ${String((lastErr as any)?.message || lastErr || "unknown error")}`);
    }
  }
  if (Object.keys(secretUpdates).length) {
    // Persist secrets only after plain settings succeed so a failed write does not leave partial secret state.
    defaultVault.setMany(secretUpdates);
    for (const [k, v] of Object.entries(secretUpdates)) {
      process.env[k] = v;
    }
  }
  for (const [k, v] of Object.entries(plainUpdates)) {
    process.env[k] = v;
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
  adaptive_strategy_mode: "auto" | "pinned";
  pinned_strategy_id: string;
  /** Phase 1 Strategy Registry runtime selector toggle (defaults to true). */
  strategy_selection_enabled: boolean;
  /** Explicit opt-in policy required before DEGRADED strategies may open new positions. */
  allow_degraded_strategy_entries: boolean;
  /** Single-provider Gemini-only lock (disables secondary providers, Apple Intelligence, and dual consensus in active path). */
  gemini_only_mode: boolean;
  /** Phase 3.1 Universal AI provider operating mode (defaults to SINGLE_PROVIDER). */
  consensus_mode: ConsensusModeSetting;
  /** Primary AI provider ID. */
  primary_provider: AIProviderId;
  /** Explicitly approved providers permitted in ADAPTIVE_PROVIDER mode. */
  approved_providers: AIProviderId[];
  /** Minimum healthy providers required (1 in Gemini-only SINGLE_PROVIDER mode). */
  min_providers: number;
  /** Explicit opt-in required to permit single-provider fallback entries. */
  consensus_single_provider_fallback_enabled: boolean;
  /** Explicit operator confirmation required to permit live entries in SINGLE_PROVIDER / downgraded single mode. */
  consensus_live_single_confirmed: boolean;
  consensus_max_prob_disagreement: number;
  consensus_max_ev_disagreement_r: number;
  consensus_min_calibration_samples: number;
  /** Phase 2.1: Block live entries when provider calibration is insufficient (defaults to true). */
  consensus_require_calibration_for_live: boolean;
  /** Inactive extensibility setting for secondary provider ("disabled" in Gemini-only mode). */
  consensus_secondary_provider: SecondaryProviderMode;
  secondary_ai_base_url: string;
  secondary_ai_model: string;
  secondary_ai_allow_local: boolean;
  private _secondary_ai_api_key_init: string;
  private _secondary_ai_api_key_override?: string;
  apple_bridge_url: string;
  apple_bridge_allow_local: boolean;
  private _apple_bridge_token_init: string;
  private _apple_bridge_token_override?: string;
  consensus_timeout_s: number;
  health_ttl_s: number;
  max_portfolio_corr_risk_pct: number;
  max_pairwise_corr: number;
  corr_lookback_bars: number;
  probe_rate: number;
  binance_keys: Record<VenueName, [string, string]>;
  vaultError: string | null = null;
  private envOverlay: Record<string, string | undefined>;

  constructor() {
    const src: Record<string, string | undefined> = { ...process.env };
    try {
      const savedRaw = readKvFromDb("settings_env");
      if (savedRaw) {
        const saved = JSON.parse(savedRaw) as Record<string, string>;
        for (const [k, v] of Object.entries(saved)) {
          if (typeof v === "string" && !(src[k] || "").trim()) src[k] = v;
        }
      }
    } catch {
      // ignore db read errors
    }
    try {
      const stored = defaultVault.getAll();
      for (const [k, v] of Object.entries(stored)) {
        if (v && !(src[k] || "").trim()) src[k] = v;
      }
    } catch (err: any) {
      this.vaultError = String(err?.message || err);
      console.warn("credential vault load failed:", this.vaultError);
    }
    this.envOverlay = src;

    this.symbols = envList("CTB_SYMBOLS", "BTCUSDT,ETHUSDT,HYPEUSDT,XRPUSDT,SOLUSDT,DOGEUSDT,XAUUSDT", src);
    this.decision_tf = src.CTB_DECISION_TF || "5";
    this.horizon_bars = envInt("CTB_HORIZON_BARS", 24, src);
    this.atr_tf = src.CTB_ATR_TF || "15";
    this.gemini_only_mode = true;
    const requestedProvider = (src.CTB_MODEL_PROVIDER || "gemini").trim().toLowerCase();
    this.model_provider = this.gemini_only_mode
      ? ACTIVE_PRIMARY_PROVIDER
      : Object.hasOwn(MODELS, requestedProvider) ? requestedProvider : "gemini";
    const requestedPrimary = this.gemini_only_mode
      ? ACTIVE_PRIMARY_PROVIDER
      : normalizeProviderId(src.CTB_PRIMARY_PROVIDER) ?? normalizeProviderId(this.model_provider) ?? "gemini";
    this.primary_provider = requestedPrimary;
    this.model_provider = requestedPrimary;
    this.kairos_timeout_s = envNum("CTB_KAIROS_TIMEOUT_S", 120, src);
    this.kairos_max_requests_per_hour = envInt("CTB_KAIROS_MAX_RPH", 100, src);
    this.kairos_concurrency = envInt("CTB_KAIROS_CONCURRENCY", 2, src);
    this.kairos_news_max_per_hour = envInt("CTB_KAIROS_NEWS_MAX_RPH", 15, src);
    this.sl_atr = envNum("CTB_SL_ATR", 1.5, src);
    this.tp_atr = envNum("CTB_TP_ATR", 2.5, src);
    this.min_sl_bp = envNum("CTB_MIN_SL_BP", 40, src);
    this.max_sl_bp = envNum("CTB_MAX_SL_BP", 300, src);
    this.min_edge_r = envNum("CTB_MIN_EDGE_R", 0.15, src);
    this.min_setup_quality = envNum("CTB_MIN_SETUP_QUALITY", 1.5, src);
    this.min_direction_margin = envNum("CTB_MIN_DIRECTION_MARGIN", 0.03, src);
    this.taker_fee_bp = envNum("CTB_TAKER_FEE_BP", 5.5, src);
    this.slippage_bp = envNum("CTB_SLIPPAGE_BP", 2.0, src);
    this.allow_short = envBool("CTB_ALLOW_SHORT", true, src);
    this.max_entry_slip_bp = envNum("CTB_MAX_ENTRY_SLIP_BP", 10, src);
    this.exit_mode = src.CTB_EXIT_MODE || "managed";
    this.backstop_mult = envNum("CTB_BACKSTOP_MULT", 2.0, src);
    this.exit_chase_step_bp = envNum("CTB_EXIT_CHASE_STEP_BP", 10, src);
    this.exit_chase_max_bp = envNum("CTB_EXIT_CHASE_MAX_BP", 150, src);
    this.tpsl_trigger = src.CTB_TPSL_TRIGGER === "MarkPrice" ? "MarkPrice" : "LastPrice";
    this.trading_enabled = envBool("CTB_TRADING_ENABLED", false, src);
    this.exploration_mode = envBool("CTB_EXPLORATION", false, src);
    this.probe_rate = Math.max(0, Math.min(0.5, envNum("CTB_PROBE_RATE", 0.05, src)));
    this.explore_min_lean_r = envNum("CTB_EXPLORE_MIN_LEAN_R", 0.05, src);
    this.explore_risk_pct = envNum("CTB_EXPLORE_RISK_PCT", 0.1, src);
    this.bracket_mode = (src.CTB_BRACKET_MODE || "vol").trim().toLowerCase();
    this.sl_sigma = envNum("CTB_SL_SIGMA", 1.0, src);
    this.reward_risk = envNum("CTB_REWARD_RISK", 1.5, src);
    this.max_cost_r = envNum("CTB_MAX_COST_R", 0.2, src);
    this.min_sl_bp_vol = envNum("CTB_MIN_SL_BP_VOL", 10, src);
    this.auto_horizon = envBool("CTB_AUTO_HORIZON", true, src);
    this.max_horizon_mult = envNum("CTB_MAX_HORIZON_MULT", 6, src);
    this.entry_mode = (src.CTB_ENTRY_MODE || "maker").trim().toLowerCase();
    this.maker_wait_s = envNum("CTB_MAKER_WAIT_S", 20, src);
    this.maker_fee_bp = envNum("CTB_MAKER_FEE_BP", 2.0, src);
    this.stop_slip_bp = envNum("CTB_STOP_SLIP_BP", 5.0, src);
    this.time_exit_slip_bp = envNum("CTB_TIME_EXIT_SLIP_BP", 2.0, src);
    this.symmetrize = envBool("CTB_SYMMETRIZE", true, src);
    this.trade_trigger = (src.CTB_TRADE_TRIGGER || "events").trim().toLowerCase();
    this.direction_source = (src.CTB_DIRECTION_SOURCE || "model").trim().toLowerCase();
    this.require_big_move = envBool("CTB_REQUIRE_BIG_MOVE", true, src);
    this.require_validated = envBool("CTB_REQUIRE_VALIDATED", false, src);
    this.drift_action = (src.CTB_DRIFT_ACTION || "base").trim().toLowerCase();
    this.dynamic_sizing = envBool("CTB_DYNAMIC_SIZING", true, src);
    this.be_trigger_r = envNum("CTB_BE_TRIGGER_R", 1.0, src);
    this.be_offset_bp = envNum("CTB_BE_OFFSET_BP", 2.0, src);
    this.dd_throttle_pct = envNum("CTB_DD_THROTTLE_PCT", 5.0, src);
    this.max_spread_bp = envNum("CTB_MAX_SPREAD_BP", 15, src);
    this.min_depth_mult = envNum("CTB_MIN_DEPTH_MULT", 3, src);
    this.ensemble = (src.CTB_ENSEMBLE || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    this.allowed_regimes = (src.CTB_ALLOWED_REGIMES || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    this.prefilter_quiet_bars = envBool("CTB_PREFILTER_QUIET_BARS", true, src);
    this.maker_fallback_taker = envBool("CTB_MAKER_FALLBACK_TAKER", false, src);
    this.maker_allow_market_fallback = envBool("CTB_MAKER_ALLOW_MARKET_FALLBACK", false, src);
    this.maker_max_book_age_s = envNum("CTB_MAKER_MAX_BOOK_AGE_S", 15, src);
    const rawTargetExit = (src.CTB_TARGET_EXIT_MODE || "market").trim().toLowerCase();
    this.target_exit_mode = rawTargetExit === "limit_maker" ? "limit_maker" : "market";
    this.target_slip_bp = envNum("CTB_TARGET_SLIP_BP", this.slippage_bp, src);
    this.spread_crossing_bp = envNum("CTB_SPREAD_CROSSING_BP", 0, src);
    this.futures_funding_rate_bp = envNum("CTB_FUTURES_FUNDING_RATE_BP", 0, src);
    const rawMarketType = (src.CTB_MARKET_TYPE || "futures").trim().toLowerCase();
    this.market_type = rawMarketType === "spot" ? "spot" : "futures";
    this.spot_maker_fee_bp = envNum("CTB_SPOT_MAKER_FEE_BP", 10.0, src);
    this.spot_taker_fee_bp = envNum("CTB_SPOT_TAKER_FEE_BP", 10.0, src);
    this.risk_budget_tolerance_pct = envNum("CTB_RISK_BUDGET_TOLERANCE_PCT", 5.0, src);
    this.exploration_live_authorized = envBool("CTB_EXPLORATION_LIVE_AUTHORIZED", false, src);
    this.require_all_seven_questions = envBool("CTB_REQUIRE_ALL_SEVEN_QUESTIONS", false, src);
    this.integrity_caution_ev_mult = envNum("CTB_INTEGRITY_CAUTION_EV_MULT", 1.25, src);
    this.integrity_caution_threshold = envNum("CTB_INTEGRITY_CAUTION_THRESHOLD", 0.85, src);
    this.integrity_restricted_threshold = envNum("CTB_INTEGRITY_RESTRICTED_THRESHOLD", 0.65, src);
    this.integrity_invalid_threshold = envNum("CTB_INTEGRITY_INVALID_THRESHOLD", 0.45, src);
    this.risk_per_trade_pct = envNum("CTB_RISK_PER_TRADE_PCT", 0.5, src);
    this.max_leverage = envInt("CTB_MAX_LEVERAGE", 3, src);
    this.max_positions = envInt("CTB_MAX_POSITIONS", 10, src);
    this.max_open_risk_pct = envNum("CTB_MAX_OPEN_RISK_PCT", 2.0, src);
    this.max_portfolio_corr_risk_pct = envNum("CTB_MAX_PORTFOLIO_CORR_RISK_PCT", 2.0, src);
    this.max_pairwise_corr = envNum("CTB_MAX_PAIRWISE_CORR", 0.92, src);
    this.corr_lookback_bars = envInt("CTB_CORR_LOOKBACK_BARS", 96, src);
    this.max_same_side = envInt("CTB_MAX_SAME_SIDE", 4, src);
    this.max_notional_usdt = envNum("CTB_MAX_NOTIONAL_USDT", 5000, src);
    this.max_symbol_exposure_usdt = envNum("CTB_MAX_SYMBOL_EXPOSURE_USDT", 15000, src);
    this.daily_loss_limit_pct = envNum("CTB_DAILY_LOSS_LIMIT_PCT", 3.0, src);
    this.max_drawdown_pct = envNum("CTB_MAX_DRAWDOWN_PCT", 15.0, src);
    this.max_consec_losses = envInt("CTB_MAX_CONSEC_LOSSES", 5, src);
    this.signal_max_age_s = envNum("CTB_SIGNAL_MAX_AGE_S", 60, src);
    this.max_signal_drift_bp = envNum("CTB_MAX_SIGNAL_DRIFT_BP", 50, src);
    this.max_testnet_spread_bp = envNum("CTB_MAX_TESTNET_SPREAD_BP", 25, src);
    this.max_venue_divergence_bp = envNum("CTB_MAX_VENUE_DIVERGENCE_BP", 150, src);
    const rawVenue = (src.CTB_VENUE || "binance-testnet").trim().toLowerCase();
    this.venue = rawVenue === "binance" ? "binance" : "binance-testnet";
    this.cost_realism = envBool("CTB_COST_REALISM", true, src);
    const rawAdapt = (src.CTB_ADAPTIVE_STRATEGY_MODE || "auto").trim().toLowerCase();
    this.adaptive_strategy_mode = rawAdapt === "pinned" ? "pinned" : "auto";
    this.pinned_strategy_id = (src.CTB_PINNED_STRATEGY_ID || "").trim();
    this.strategy_selection_enabled = envBool("CTB_STRATEGY_SELECTION_ENABLED", true, src);
    this.allow_degraded_strategy_entries = envBool("CTB_ALLOW_DEGRADED_STRATEGY_ENTRIES", false, src);
    const rawConsensusMode = (src.CTB_CONSENSUS_MODE || ACTIVE_PROVIDER_MODE).trim().toUpperCase();
    this.consensus_mode = this.gemini_only_mode
      ? ACTIVE_PROVIDER_MODE
      : rawConsensusMode === "ADAPTIVE_PROVIDER"
        ? "ADAPTIVE_PROVIDER"
        : rawConsensusMode === "DUAL_PROVIDER_REQUIRED"
          ? "DUAL_PROVIDER_REQUIRED"
          : rawConsensusMode === "SINGLE_PROVIDER_FALLBACK"
            ? "SINGLE_PROVIDER_FALLBACK"
            : rawConsensusMode === "CONSENSUS_DISABLED"
              ? "CONSENSUS_DISABLED"
              : "SINGLE_PROVIDER";
    this.consensus_single_provider_fallback_enabled = false;
    this.consensus_live_single_confirmed = envBool("CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED", true, src);
    this.consensus_max_prob_disagreement = envNum("CTB_CONSENSUS_MAX_PROB_DISAGREEMENT", 0.2, src);
    this.consensus_max_ev_disagreement_r = envNum("CTB_CONSENSUS_MAX_EV_DISAGREEMENT_R", 0.4, src);
    this.consensus_min_calibration_samples = envInt("CTB_CONSENSUS_MIN_CALIBRATION_SAMPLES", 20, src);
    this.consensus_require_calibration_for_live = envBool("CTB_CONSENSUS_REQUIRE_CALIBRATION_FOR_LIVE", true, src);
    const rawSecMode = (src.CTB_CONSENSUS_SECONDARY_PROVIDER || "disabled").trim().toLowerCase();
    this.consensus_secondary_provider = this.gemini_only_mode
      ? "disabled"
      : rawSecMode === "gemini"
        ? "gemini"
        : rawSecMode === "apple"
          ? "apple"
          : rawSecMode === "openai_compatible"
            ? "openai_compatible"
            : rawSecMode === "apple_bridge"
              ? "apple_bridge"
              : rawSecMode === "disabled"
                ? "disabled"
                : "auto";
    this.secondary_ai_base_url = (src.CTB_SECONDARY_AI_BASE_URL || "").trim();
    this.secondary_ai_model = (src.CTB_SECONDARY_AI_MODEL || "").trim();
    this.secondary_ai_allow_local = envBool("CTB_SECONDARY_AI_ALLOW_LOCAL", false, src);
    this._secondary_ai_api_key_init = (process.env.CTB_SECONDARY_AI_API_KEY || src.CTB_SECONDARY_AI_API_KEY || "").trim();
    this.apple_bridge_url = (src.CTB_APPLE_BRIDGE_URL || "").trim();
    this.apple_bridge_allow_local = envBool("CTB_APPLE_BRIDGE_ALLOW_LOCAL", false, src);
    this._apple_bridge_token_init = (process.env.CTB_APPLE_BRIDGE_TOKEN || src.CTB_APPLE_BRIDGE_TOKEN || "").trim();
    this.consensus_timeout_s = envNum("CTB_CONSENSUS_TIMEOUT_S", 20, src);
    this.health_ttl_s = Math.max(5, envInt("CTB_PROVIDER_HEALTH_TTL_S", 300, src));
    this.min_providers = this.gemini_only_mode
      ? REQUIRED_PROVIDER_COUNT
      : Math.max(1, Math.min(4, envInt("CTB_MIN_PROVIDERS", 1, src)));
    if (this.gemini_only_mode) {
      this.approved_providers = [ACTIVE_PRIMARY_PROVIDER];
    } else if (src.CTB_APPROVED_PROVIDERS !== undefined) {
      const parsedApproved = src.CTB_APPROVED_PROVIDERS.split(",")
        .map((p) => normalizeProviderId(p))
        .filter((p): p is AIProviderId => p !== null);
      this.approved_providers = Array.from(new Set(parsedApproved));
    } else {
      const defaults: AIProviderId[] = [this.primary_provider];
      if (this.operating_mode !== "SINGLE_PROVIDER") {
        const sec = this.resolveSecondaryProvider();
        if (!defaults.includes(sec)) defaults.push(sec);
      }
      this.approved_providers = defaults;
    }

    const readKeys = (venue: VenueName): [string, string] => {
      const names = binanceKeyEnvNames(venue);
      const legacy = LEGACY_BINANCE_ENV[venue];
      return [
        (process.env[names.key] || src[names.key] || process.env[legacy.key] || src[legacy.key] || "").trim(),
        (process.env[names.secret] || src[names.secret] || process.env[legacy.secret] || src[legacy.secret] || "").trim(),
      ];
    };
    this.binance_keys = { binance: readKeys("binance"), "binance-testnet": readKeys("binance-testnet") };
  }

  get secondary_ai_api_key(): string {
    return (this._secondary_ai_api_key_override ?? (process.env.CTB_SECONDARY_AI_API_KEY || this._secondary_ai_api_key_init)).trim();
  }

  set secondary_ai_api_key(v: string) {
    this._secondary_ai_api_key_override = String(v ?? "").trim();
  }

  get apple_bridge_token(): string {
    return (this._apple_bridge_token_override ?? (process.env.CTB_APPLE_BRIDGE_TOKEN || this._apple_bridge_token_init)).trim();
  }

  set apple_bridge_token(v: string) {
    this._apple_bridge_token_override = String(v ?? "").trim();
  }

  get venue_spec(): VenueSpec {
    return VENUES[this.venue as VenueName] || VENUES["binance-testnet"];
  }

  get shadow_costs(): boolean {
    return this.cost_realism && this.venue_spec.shadow_costs;
  }

  get operating_mode(): CanonicalOperatingMode {
    return normalizeOperatingMode(this.consensus_mode);
  }

  /**
   * Resolve which secondary provider occupies the second consensus slot.
   * Honors explicit primary/secondary choices without hardcoding Apple or Gemini.
   */
  resolveSecondaryProvider(): SecondaryProviderKind {
    if (this.consensus_secondary_provider === "gemini") return "gemini";
    if (this.consensus_secondary_provider === "apple") return "apple";
    if (this.consensus_secondary_provider === "openai_compatible") return "openai_compatible";
    if (this.consensus_secondary_provider === "apple_bridge") return "apple_bridge";
    const primary = this.primary_provider || (this.model_provider as AIProviderId) || "gemini";
    if (primary !== "apple" && appleIntelligenceAvailable()) return "apple";
    if (primary !== "openai_compatible" && this.secondary_ai_base_url && this.secondary_ai_model) return "openai_compatible";
    if (primary !== "apple_bridge" && this.apple_bridge_url) return "apple_bridge";
    return primary === "apple" ? "openai_compatible" : "apple";
  }

  /**
   * Report secondary provider configuration status.
   * CRITICAL (Phase 3.1): Configuration/macOS/API-key presence NEVER sets `available: true`;
   * availability must be proven by runtime verification via ProviderRegistry.
   */
  secondaryProviderStatus(): {
    provider: SecondaryProviderKind;
    mode: SecondaryProviderMode;
    configured: boolean;
    available: boolean;
    state: "NOT_CONFIGURED" | "CONFIGURED" | "UNAVAILABLE" | "ERROR";
    label: string;
    model: string | null;
    reason: string | null;
  } {
    const provider = this.resolveSecondaryProvider();
    if (this.consensus_secondary_provider === "disabled" || (this.gemini_only_mode && this.operating_mode === "SINGLE_PROVIDER")) {
      return {
        provider,
        mode: "disabled",
        configured: false,
        available: false,
        state: "UNAVAILABLE",
        label: "Disabled (Gemini-only mode)",
        model: null,
        reason: "Secondary provider is disabled in Gemini-only SINGLE_PROVIDER mode",
      };
    }
    if (provider === "gemini") {
      const hasKey = Boolean(this.getModelApiKey("gemini"));
      return {
        provider,
        mode: this.consensus_secondary_provider,
        configured: hasKey,
        available: false,
        state: hasKey ? "CONFIGURED" : "NOT_CONFIGURED",
        label: "Google Gemini",
        model: this.getModelId("gemini"),
        reason: hasKey
          ? "API key configured; runtime test inference required before reporting AVAILABLE"
          : "GEMINI_API_KEY not configured",
      };
    }
    if (provider === "apple") {
      const st = appleIntelligenceStatus();
      return {
        provider,
        mode: this.consensus_secondary_provider,
        configured: st.available,
        available: false,
        state: st.available ? "CONFIGURED" : "UNAVAILABLE",
        label: "Apple Intelligence",
        model: this.getModelId("apple") || "apple-local",
        reason: st.available
          ? "Configured on macOS; runtime test inference required before reporting AVAILABLE"
          : st.reason || "Apple Intelligence unavailable on this platform (set CTB_SECONDARY_AI_BASE_URL + CTB_SECONDARY_AI_MODEL or CTB_APPLE_BRIDGE_URL)",
      };
    }
    if (provider === "openai_compatible") {
      const base = this.secondary_ai_base_url;
      const model = this.secondary_ai_model;
      const lowerBase = base.toLowerCase();
      const friendlyPrefix = lowerBase.includes("11434") || lowerBase.includes("ollama")
        ? "Ollama"
        : lowerBase.includes("1234") || lowerBase.includes("lmstudio")
          ? "LM Studio"
          : "OpenAI-Compatible";
      if (!base) {
        return {
          provider,
          mode: this.consensus_secondary_provider,
          configured: false,
          available: false,
          state: "NOT_CONFIGURED",
          label: `${friendlyPrefix} Secondary`,
          model: model || null,
          reason: "CTB_SECONDARY_AI_BASE_URL not configured",
        };
      }
      const check = validateProviderHttpUrl(base, { allowLocalEndpoint: true });
      if (!check.ok) {
        return {
          provider,
          mode: this.consensus_secondary_provider,
          configured: false,
          available: false,
          state: "ERROR",
          label: `${friendlyPrefix} Secondary`,
          model: model || null,
          reason: check.reason,
        };
      }
      if (!model) {
        return {
          provider,
          mode: this.consensus_secondary_provider,
          configured: false,
          available: false,
          state: "NOT_CONFIGURED",
          label: `${friendlyPrefix} Secondary`,
          model: null,
          reason: "CTB_SECONDARY_AI_MODEL not configured",
        };
      }
      return {
        provider,
        mode: this.consensus_secondary_provider,
        configured: true,
        available: false,
        state: "CONFIGURED",
        label: `${friendlyPrefix} (${model})`,
        model,
        reason: "Endpoint configured; connectivity and test inference not yet verified",
      };
    }
    // apple_bridge
    if (!this.apple_bridge_url) {
      return {
        provider,
        mode: this.consensus_secondary_provider,
        configured: false,
        available: false,
        state: "NOT_CONFIGURED",
        label: "Apple Intelligence Bridge",
        model: "apple-bridge",
        reason: "CTB_APPLE_BRIDGE_URL not configured",
      };
    }
    const check = validateProviderHttpUrl(this.apple_bridge_url, { allowLocalEndpoint: true });
    if (!check.ok) {
      return {
        provider,
        mode: this.consensus_secondary_provider,
        configured: false,
        available: false,
        state: "ERROR",
        label: "Apple Intelligence Bridge",
        model: "apple-bridge",
        reason: check.reason,
      };
    }
    return {
      provider,
      mode: this.consensus_secondary_provider,
      configured: true,
      available: false,
      state: "CONFIGURED",
      label: "Apple Intelligence Bridge",
      model: "apple-bridge",
      reason: "Bridge configured; connectivity and test inference not yet verified",
    };
  }

  get model_spec(): ModelSpec {
    return MODELS[this.model_provider] || MODELS.gemini;
  }

  getModelApiKey(provider: string = this.model_provider): string {
    const spec = MODELS[provider];
    if (!spec) return "";
    if (provider === "apple") return appleIntelligenceAvailable() ? "local" : "";
    if (provider === "openai_compatible") return this.secondary_ai_api_key;
    if (provider === "apple_bridge") return this.apple_bridge_token;
    const val = (process.env[spec.keyEnv] || this.envOverlay[spec.keyEnv] || "").trim();
    if (provider === "gemini" && val === "MY_GEMINI_API_KEY") return "";
    return val;
  }

  getModelBaseUrl(provider: string = this.model_provider): string {
    if (provider === "openai_compatible") return this.secondary_ai_base_url.replace(/\/+$/, "");
    if (provider === "apple_bridge") return this.apple_bridge_url.replace(/\/+$/, "");
    const spec = MODELS[provider];
    if (!spec) return "";
    const raw = spec.baseUrlEnv ? (process.env[spec.baseUrlEnv] || this.envOverlay[spec.baseUrlEnv] || "").trim() : "";
    return (raw || spec.defaultBaseUrl).replace(/\/+$/, "");
  }

  getModelId(provider: string = this.model_provider): string {
    if (provider === "openai_compatible") return this.secondary_ai_model || "";
    if (provider === "apple_bridge") return "apple-bridge";
    const spec = MODELS[provider];
    if (!spec) return "";
    const raw = spec.modelEnv ? (process.env[spec.modelEnv] || this.envOverlay[spec.modelEnv] || "").trim() : "";
    return raw || spec.defaultModel;
  }

  get binance_api_key(): string {
    return this.binance_keys[this.venue]?.[0] || "";
  }

  get binance_api_secret(): string {
    return this.binance_keys[this.venue]?.[1] || "";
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
      const configured =
        p === "openai_compatible"
          ? Boolean(this.secondary_ai_base_url && validateProviderHttpUrl(this.secondary_ai_base_url, { allowLocalEndpoint: true }).ok && this.secondary_ai_model)
          : p === "apple_bridge"
            ? Boolean(this.apple_bridge_url && validateProviderHttpUrl(this.apple_bridge_url, { allowLocalEndpoint: true }).ok)
            : Boolean(this.getModelApiKey(p));
      modelsOut[p] = {
        label: m.label,
        vendor: m.vendor,
        model_id: this.getModelId(p),
        configured,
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
      sl_sigma: this.sl_sigma,
      min_sl_bp_vol: this.min_sl_bp_vol,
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
      max_portfolio_corr_risk_pct: this.max_portfolio_corr_risk_pct,
      max_pairwise_corr: this.max_pairwise_corr,
      corr_lookback_bars: this.corr_lookback_bars,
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
      adaptive_strategy_mode: this.adaptive_strategy_mode,
      pinned_strategy_id: this.pinned_strategy_id,
      strategy_selection_enabled: this.strategy_selection_enabled,
      allow_degraded_strategy_entries: this.allow_degraded_strategy_entries,
      gemini_only_mode: this.gemini_only_mode,
      provider_mode: this.operating_mode,
      active_provider: this.primary_provider,
      required_provider_count: this.operating_mode === "SINGLE_PROVIDER" ? 1 : this.min_providers,
      secondary_provider_enabled: !this.gemini_only_mode && this.operating_mode !== "SINGLE_PROVIDER" && this.consensus_secondary_provider !== "disabled",
      apple_intelligence_enabled: !this.gemini_only_mode && (this.primary_provider === "apple" || this.resolveSecondaryProvider() === "apple"),
      consensus_enabled: !this.gemini_only_mode && this.operating_mode !== "SINGLE_PROVIDER",
      consensus_mode: this.consensus_mode,
      operating_mode: this.operating_mode,
      primary_provider: this.primary_provider,
      approved_providers: this.approved_providers,
      min_providers: this.min_providers,
      consensus_single_provider_fallback_enabled: this.consensus_single_provider_fallback_enabled,
      consensus_live_single_confirmed: this.consensus_live_single_confirmed,
      consensus_max_prob_disagreement: this.consensus_max_prob_disagreement,
      consensus_max_ev_disagreement_r: this.consensus_max_ev_disagreement_r,
      consensus_min_calibration_samples: this.consensus_min_calibration_samples,
      consensus_require_calibration_for_live: this.consensus_require_calibration_for_live,
      consensus_secondary_provider: this.consensus_secondary_provider,
      consensus_secondary_resolved: this.consensus_secondary_provider === "disabled" ? "disabled" : this.resolveSecondaryProvider(),
      secondary_ai_base_url: this.secondary_ai_base_url ? validateProviderHttpUrl(this.secondary_ai_base_url, { allowLocalEndpoint: true }).ok ? this.secondary_ai_base_url : "[invalid_url]" : "",
      secondary_ai_model: this.secondary_ai_model,
      secondary_ai_allow_local: this.secondary_ai_allow_local,
      secondary_ai_key_configured: Boolean(this.secondary_ai_api_key),
      apple_bridge_url: this.apple_bridge_url ? validateProviderHttpUrl(this.apple_bridge_url, { allowLocalEndpoint: true }).ok ? this.apple_bridge_url : "[invalid_url]" : "",
      apple_bridge_allow_local: this.apple_bridge_allow_local,
      apple_bridge_configured: Boolean(this.apple_bridge_url),
      apple_bridge_token_configured: Boolean(this.apple_bridge_token),
      consensus_timeout_s: this.consensus_timeout_s,
      health_ttl_s: this.health_ttl_s,
      vault_error: this.vaultError,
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
      adaptive_strategy_mode: this.adaptive_strategy_mode,
      pinned_strategy_id: this.pinned_strategy_id,
      strategy_selection_enabled: this.strategy_selection_enabled,
      allow_degraded_strategy_entries: this.allow_degraded_strategy_entries,
      gemini_only_mode: this.gemini_only_mode,
      provider_mode: this.operating_mode,
      active_provider: this.primary_provider,
      required_provider_count: this.operating_mode === "SINGLE_PROVIDER" ? 1 : this.min_providers,
      secondary_provider_enabled: !this.gemini_only_mode && this.operating_mode !== "SINGLE_PROVIDER" && this.consensus_secondary_provider !== "disabled",
      apple_intelligence_enabled: !this.gemini_only_mode && (this.primary_provider === "apple" || this.resolveSecondaryProvider() === "apple"),
      consensus_enabled: !this.gemini_only_mode && this.operating_mode !== "SINGLE_PROVIDER",
      consensus_mode: this.consensus_mode,
      operating_mode: this.operating_mode,
      primary_provider: this.primary_provider,
      approved_providers: this.approved_providers,
      min_providers: this.min_providers,
      consensus_single_provider_fallback_enabled: this.consensus_single_provider_fallback_enabled,
      consensus_live_single_confirmed: this.consensus_live_single_confirmed,
      consensus_max_prob_disagreement: this.consensus_max_prob_disagreement,
      consensus_max_ev_disagreement_r: this.consensus_max_ev_disagreement_r,
      consensus_min_calibration_samples: this.consensus_min_calibration_samples,
      consensus_require_calibration_for_live: this.consensus_require_calibration_for_live,
      consensus_secondary_provider: this.consensus_secondary_provider,
      consensus_secondary_resolved: this.consensus_secondary_provider === "disabled" ? "disabled" : this.resolveSecondaryProvider(),
      secondary_ai_model: this.secondary_ai_model,
      consensus_timeout_s: this.consensus_timeout_s,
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
        if (typeof raw === "boolean") {
          v = raw;
        } else if (typeof raw === "number" && (raw === 0 || raw === 1)) {
          v = raw === 1;
        } else if (typeof raw === "string") {
          const low = raw.trim().toLowerCase();
          if (["1", "true", "yes", "on"].includes(low)) v = true;
          else if (["0", "false", "no", "off"].includes(low)) v = false;
          else throw new Error(`${meta.label} must be true/false`);
        } else {
          throw new Error(`${meta.label} must be true/false`);
        }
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
    const nextMinSl = "min_sl_bp" in out ? out.min_sl_bp : this.min_sl_bp;
    const nextMinSlVol = "min_sl_bp_vol" in out ? out.min_sl_bp_vol : this.min_sl_bp_vol;
    const nextMaxSl = "max_sl_bp" in out ? out.max_sl_bp : this.max_sl_bp;
    if (nextMinSl > nextMaxSl) {
      throw new Error(`Min SL (bp) (${nextMinSl}) cannot exceed Max SL (bp) (${nextMaxSl})`);
    }
    if (nextMinSlVol > nextMaxSl) {
      throw new Error(`Min volatility SL (bp) (${nextMinSlVol}) cannot exceed Max SL (bp) (${nextMaxSl})`);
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
