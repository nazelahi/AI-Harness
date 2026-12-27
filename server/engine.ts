import {
  BinanceError,
  BinancePrivateClient,
  BinancePrivateStream,
  BinanceValidationError,
  formatStep,
  generateClientOrderId,
  parseInstrumentFilters,
  roundStepNum,
  type InstrumentFilters,
  type NormalizedIncomeRow,
  type PrivateStreamHealth,
} from "./binancePrivate.ts";
import { BinancePublicFeed } from "./binancePublic.ts";
import {
  MODELS,
  STRATEGY_CHOICES,
  STRATEGY_ENV_MAP,
  Settings,
  binanceKeyEnvNames,
  normalizeOperatingMode,
  normalizeProviderId,
  saveEnv,
  type AIProviderId,
  type CanonicalOperatingMode,
  type ConsensusModeSetting,
  type VenueName,
} from "./config.ts";
import { appleIntelligenceAvailable, appleIntelligenceStatus } from "./appleIntelligence.ts";
import {
  callAppleBridgeForecast,
  callOpenAiCompatibleForecast,
  validateProviderHttpUrl,
  type SecondaryProviderKind,
  type SecondaryProviderMode,
} from "./secondaryProvider.ts";
import {
  ProviderRegistry,
  type ProviderHealthRecord,
  type TestInferenceResult,
} from "./providerAdapters.ts";
import { detectPlatformCapabilities, validateEndpointSecurity } from "./providerSecurity.ts";
import { ContextFeed } from "./contextFeed.ts";
import {
  checkDatabaseIntegrity,
  getDbHealth,
  readConsensusDb,
  readNeuralCoreHydrationDb,
  readNeuralCoreMaxSeqDb,
  readProviderHealthHistoryDb,
  readProviderHealthLatestDb,
  readSignalByIdDb,
  readSignalOutcomesDb,
  readSignalsDb,
  recordConsensusDb,
  recordExecutionAuditDb,
  recordNeuralCoreEventDb,
  recordProviderHealthDb,
  recordRiskIncidentDb,
  recordSignalDb,
  recordSignalOutcomeDb,
  updateSignalLifecycleDb,
  type ConsensusRecordDbRow,
  type ProviderHealthHistoryRow,
  type RiskIncidentRow,
} from "./db.ts";
import {
  computeMulticlassCalibration,
  computePredictiveEntropy,
  computeProviderConfigHash,
  deriveThreeClassProbabilities,
  evaluateMarketDataIntegrity,
  evaluateSignalQualityGates,
  evaluateSignalQualityMonitoring,
  evaluateThreeClassForecastOutcome,
  extractFeatureEvidence,
  shouldInvalidateSignal,
  validateSignalContract,
  verifyExecutionAuthorization,
  type CalibrationComponentMetadata,
  type MarketDataIntegrityReport,
  type MulticlassCalibrationSample,
  type SignalAuthorizationStatus,
  type SignalContract,
  type SignalDecisionAction,
  type SignalLifecycleState,
} from "./signalContract.ts";
import {
  computeProviderReliability,
  evaluateConsensus,
  makeCalibrationSegmentKey,
  runIndependentConsensusForecast,
  selectAdaptiveProviderCandidates,
  type ConsensusOperatingMode,
  type ConsensusResult,
  type ProviderForecastInput,
  type ProviderOutcomeObservation,
  type ProviderReliabilityStats,
  type ProviderSelectionRecord,
  type SingleProviderFallbackPolicy,
} from "./consensus.ts";
import {
  StatePersistence,
  type PersistedEngineState,
  type PersistedIncomeRecord,
  type PersistedRiskState,
} from "./persistence.ts";
import { redactSecrets } from "./secrets.ts";
import { legacyActionToUnifiedAction, resolvePositionIntent } from "./positionIntelligence.ts";
import {
  NeuralCoreHub,
  type NeuralCoreDynamicProviderInfo,
  type NeuralCoreEvent,
  type NeuralCoreProviderAvailability,
  type NeuralCoreSnapshot,
  type NeuralCoreStage,
} from "./neuralCore.ts";
import {
  authorizeExploration,
  classifyIntegrityState,
  evaluateForecastCoherence,
  validateSevenQuestionForecast,
} from "./signalIntegrity.ts";
import {
  ModelClient,
  RateBudget,
  mirrorState,
  parseSystemOneResponse,
  symmetrizeParsed,
  type ParsedAnswer,
  type SystemOneResult,
} from "./modelClient.ts";
import {
  BRACKET_IDS,
  RETURN_BIN_IDS,
  TF_LABEL,
  baseRates,
  binMidpointsR,
  bracketEv,
  bracketGeometry,
  buildLiveState,
  buildQuestions,
  computeCosts,
  evaluateReturnDistributionRisk,
  normalizeProbs,
  returnBinEdgesPct,
  sessionOf,
  tfBlock,
} from "./quant.ts";
import { MarketStore, type Bar } from "./store.ts";
import {
  attributeFundingFeesToTrades,
  computeAccountingLedger,
  computeTradeFinancials,
  recordPartialClose,
  syncTradeFinancialFields,
  type AccountingLedgerSummary,
  type PartialCloseRecord,
} from "./accounting.ts";
import {
  evaluatePortfolioRisk,
  evaluatePreTradePortfolioRisk,
  type PortfolioRiskSnapshot,
} from "./portfolioRisk.ts";
import { AdaptiveStrategyManager } from "./adaptiveStrategy.ts";
import {
  StrategySelector,
  checkStrategyDirectionCompatibility,
  resolveStrategyConfigVersion,
  type StrategySelectionResult,
} from "./strategySelector.ts";
import { detectMarketRegime, type RegimeDetectionResult } from "./regime.ts";

export interface RunRecord {
  id: number;
  name: string;
  started_ts: number;
  ended_ts: number | null;
  venue: string;
  model_provider: string;
  decision_tf: string;
  notes: string | null;
  strategy_json: Record<string, any>;
  config_json?: Record<string, any>;
}

export interface DecisionRecord {
  id: number;
  run_id: number;
  ts: number;
  symbol: string;
  decision_tf: string;
  model_provider: string;
  action: "long" | "short" | "flat";
  price: number;
  sl_bp: number;
  tp_bp: number;
  horizon_min: number;
  latency_ms: number | null;
  error_kind: string | null;
  error_msg: string | null;
  issues_json: string[];
  parsed_json: Record<string, ParsedAnswer> | null;
  answers_json?: Record<string, ParsedAnswer> | null;
  questions_json?: Record<string, any> | null;
  decision_json: Record<string, any>;
  state_json: Record<string, any> | null;
  label_json: Record<string, any> | null;
  usage_json?: Record<string, any> | null;
  model_meta_json?: Record<string, any> | null;
  request_bytes?: number;
  attempts?: number;
  request_id?: string | null;
  probe: string | null;
  probe_of: number | null;
  qset_version: string;
}

export interface TradeRecord {
  id: number;
  run_id: number;
  decision_id: number | null;
  symbol: string;
  side: "long" | "short";
  mode: "strict" | "exploration";
  status: "opening" | "open" | "closed" | "unfilled" | "error";
  entry_mode: string;
  opened_ts: number;
  closed_ts: number | null;
  ref_price: number;
  decision_price: number;
  entry_price: number | null;
  exit_price: number | null;
  requested_qty: number;
  qty: number;
  notional: number;
  risk_usd: number;
  ev_r: number | null;
  sl_price: number | null;
  tp_price: number | null;
  fees: number;
  /** Fee paid on the entry leg, kept so a later close cannot overwrite it. */
  entry_fee?: number;
  pnl_usdt: number | null;
  realized_pnl: number | null;
  r_multiple: number | null;
  r_mult: number | null;
  close_reason: string | null;
  entry_slip_bp: number | null;
  exit_slip_bp: number | null;
  exit_fills: number | null;
  exit_order_ids?: string[];
  entry_wait_ms: number | null;
  entry_latency_ms: number | null;
  order_id?: string | null;
  client_order_id?: string | null;
  position_side?: "BOTH" | "LONG" | "SHORT";
  order_state?: "submitting" | "new" | "partially_filled" | "filled" | "cancelled" | "rejected" | "expired" | "uncertain";
  entry_exec_keys?: string[];
  ws_entry_fee?: number;
  sl_order_id?: string | null;
  tp_order_id?: string | null;
  sl_spawned_order_id?: string | null;
  tp_spawned_order_id?: string | null;
  be_moved?: boolean;
  horizon_min?: number;
  horizon_ts?: number;
  exchange_sl_price?: number | null;
  reconciled?: boolean;
  protection_verified?: boolean;
  close_error?: string | null;
  emergency_closed?: boolean;
  /** Phase 1: execution mode audit fields (requested vs actual). */
  requested_execution_mode?: "maker" | "taker";
  actual_execution_mode?: "maker" | "taker" | "maker_fallback_taker";
  fallback_occurred?: boolean;
  fallback_reason?: string | null;
  bbo_age_s?: number | null;
  bbo_spread_bp?: number | null;
  /** Phase 1: post-fill risk authorization tracking. */
  authorized_risk_usd?: number;
  authorized_notional?: number;
  risk_breach?: boolean;
  /** Actual accounting & strategy attribution fields */
  initial_risk_usd?: number | null;
  gross_pnl_usdt?: number | null;
  commissions_usdt?: number | null;
  funding_usdt?: number | null;
  net_pnl_usdt?: number | null;
  partial_realized_pnl_usdt?: number | null;
  partial_commissions_usdt?: number | null;
  partial_closes?: PartialCloseRecord[] | null;
  strategy_id?: string | null;
  strategy_version?: string | null;
  strategy_name?: string | null;
  strategy_family?: string | null;
  strategy_config_version?: string | null;
  strategy_regime?: string | null;
  strategy_selection_ts?: number | null;
  strategy_selection_reasons?: string[] | null;
  strategy_risk_scale?: number | null;
  estimated_commission_usdt?: number | null;
  decision_tf?: string | null;
  model_provider?: string | null;
  qset_version?: string | null;
  signal_id?: string | null;
  venue?: string | null;
}

export interface MakerBboValidation {
  ok: boolean;
  reason: "ok" | "missing_bbo" | "invalid_bbo" | "stale_bbo" | "spread_exceeded";
  detail: string;
  bid1: number;
  ask1: number;
  spreadBp: number | null;
  bookAgeS: number | null;
}

/**
 * Pure strict BBO validator for Maker execution mode.
 * Missing, crossed/non-finite, stale, or wide-spread books are always rejected.
 */
export function validateMakerBbo(
  bbo: { bid1: number; ask1: number },
  bookAgeS: number | null | undefined,
  maxBookAgeS: number,
  maxSpreadBp: number
): MakerBboValidation {
  const bid1 = Number(bbo?.bid1);
  const ask1 = Number(bbo?.ask1);
  if (!Number.isFinite(bid1) || !Number.isFinite(ask1) || bid1 <= 0 || ask1 <= 0) {
    return {
      ok: false,
      reason: "missing_bbo",
      detail: `missing bid/ask (bid=${bbo?.bid1}, ask=${bbo?.ask1})`,
      bid1: Number.isFinite(bid1) ? bid1 : 0,
      ask1: Number.isFinite(ask1) ? ask1 : 0,
      spreadBp: null,
      bookAgeS: bookAgeS ?? null,
    };
  }
  if (ask1 < bid1) {
    return {
      ok: false,
      reason: "invalid_bbo",
      detail: `crossed/invalid BBO (bid=${bid1} > ask=${ask1})`,
      bid1,
      ask1,
      spreadBp: null,
      bookAgeS: bookAgeS ?? null,
    };
  }
  const mid = (bid1 + ask1) / 2;
  const spreadBp = mid > 0 ? roundTo(((ask1 - bid1) / mid) * 10000, 3) : null;
  if (bookAgeS == null || !Number.isFinite(bookAgeS) || bookAgeS < 0 || bookAgeS > maxBookAgeS) {
    return {
      ok: false,
      reason: "stale_bbo",
      detail: `stale or missing BBO timestamp (age=${bookAgeS ?? "missing"}s > max ${maxBookAgeS}s)`,
      bid1,
      ask1,
      spreadBp,
      bookAgeS: bookAgeS ?? null,
    };
  }
  if (spreadBp == null || !Number.isFinite(spreadBp) || (maxSpreadBp > 0 && spreadBp > maxSpreadBp)) {
    return {
      ok: false,
      reason: "spread_exceeded",
      detail: `spread ${spreadBp ?? "invalid"}bp > max ${maxSpreadBp}bp`,
      bid1,
      ask1,
      spreadBp,
      bookAgeS,
    };
  }
  return {
    ok: true,
    reason: "ok",
    detail: "valid fresh BBO",
    bid1,
    ask1,
    spreadBp,
    bookAgeS,
  };
}

export interface EmergencyFailureRecord {
  id: number;
  ts: number;
  symbol: string;
  side: "long" | "short" | null;
  position_side: "BOTH" | "LONG" | "SHORT";
  context: "protective_order_failure" | "emergency_close" | "managed_exit" | "kill_switch" | "manual_close";
  remaining_size: number;
  error: string;
  resolved: boolean;
}

export interface KillResult {
  ok: boolean;
  killed: boolean;
  verified_flat: boolean;
  cancelled_orders: number;
  closed_positions: number;
  remaining_positions: Array<{ symbol: string; side: string; positionSide: string; size: number }>;
  failures: string[];
  trading_enabled: boolean;
  halted_reason: string | null;
}

export interface EventRecord {
  id: number;
  ts: number;
  level: "info" | "warn" | "error" | "trade";
  kind: string;
  symbol?: string | null;
  msg: string;
  message: string;
}

export interface DiagnosticRecord {
  id: number;
  ts: number;
  category: "market_data" | "ws" | "exchange" | "order" | "reconciliation" | "persistence" | "model" | "halt" | "security";
  severity: "info" | "warn" | "error" | "critical";
  symbol: string | null;
  message: string;
}

export interface ReadingRecord {
  id: number;
  symbol: string;
  tf: string;
  model: string;
  t: number; // unix ms (bar open time)
  ts: number; // unix sec
  price: number;
  sl_bp: number;
  horizon_min: number;
  activation: number; // [0, 1] calibrated P(up)
  bits: number; // entropy in [0, 1]
  side: "up" | "down";
  nets: Record<string, number>;
  agree: boolean | null;
  surface: [number, number, number][];
  dist: [number, number, number][] | null;
  exp_ret_pct: number | null;
  p_rev: number | null;
  backfill: boolean;
  realized_ret_pct: number | null;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const roundTo = (x: number, dp = 4) => {
  const f = 10 ** dp;
  return Math.round(x * f) / f;
};
const entropyBits = (p: number) => {
  const q = clamp(p, 1e-9, 1 - 1e-9);
  return -(q * Math.log2(q) + (1 - q) * Math.log2(1 - q));
};

function roundStep(val: number, stepStr: string | number | undefined, mode: "floor" | "nearest" = "floor"): number {
  const step = Number(stepStr);
  if (!Number.isFinite(step) || step <= 0) return Number(val.toPrecision(6));
  const decimals = String(stepStr).includes(".") ? String(stepStr).split(".")[1].replace(/0+$/, "").length : 0;
  const n = mode === "floor" ? Math.floor(val / step + 1e-9) : Math.round(val / step);
  return Number((n * step).toFixed(decimals));
}

function spearman(xs: number[], ys: number[]): number | null {
  if (xs.length < 3 || xs.length !== ys.length) return null;
  const rank = (arr: number[]) => {
    const idx = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const out = new Array<number>(arr.length);
    for (let i = 0; i < idx.length; ) {
      let j = i + 1;
      while (j < idx.length && idx[j].v === idx[i].v) j++;
      const r = (i + j - 1) / 2 + 1;
      for (let k = i; k < j; k++) out[idx[k].i] = r;
      i = j;
    }
    return out;
  };
  const rx = rank(xs), ry = rank(ys);
  const mx = rx.reduce((a, b) => a + b, 0) / rx.length;
  const my = ry.reduce((a, b) => a + b, 0) / ry.length;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < rx.length; i++) {
    const dx = rx[i] - mx, dy = ry[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  return denom > 0 ? num / denom : null;
}

function binaryAuc(scores: number[], labels: number[]): number | null {
  const pos = scores.filter((_, i) => labels[i] === 1);
  const neg = scores.filter((_, i) => labels[i] === 0);
  if (!pos.length || !neg.length) return null;
  let wins = 0;
  for (const p of pos) {
    for (const n of neg) {
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return wins / (pos.length * neg.length);
}

function reliabilityBins(preds: number[], actuals: number[], binCount = 5) {
  if (!preds.length) return { bins: [], ece: null };
  const buckets = Array.from({ length: binCount }, (_, idx) => ({ bin: idx, preds: [] as number[], obs: [] as number[] }));
  for (let i = 0; i < preds.length; i++) {
    const p = clamp(preds[i], 0, 0.9999);
    const b = Math.min(binCount - 1, Math.floor(p * binCount));
    buckets[b].preds.push(preds[i]);
    buckets[b].obs.push(actuals[i]);
  }
  const bins = buckets
    .filter((b) => b.preds.length > 0)
    .map((b) => ({
      bin: b.bin,
      n: b.preds.length,
      mean_pred: roundTo(b.preds.reduce((a, c) => a + c, 0) / b.preds.length, 4),
      observed: roundTo(b.obs.reduce((a, c) => a + c, 0) / b.obs.length, 4),
    }));
  const ece = bins.reduce((acc, b) => acc + (b.n / preds.length) * Math.abs(b.mean_pred - b.observed), 0);
  return { bins, ece: roundTo(ece, 4) };
}

function bootstrapSkillCi90(modBriers: number[], baseBriers: number[], samples = 400): [number | null, number | null] {
  const n = modBriers.length;
  if (n < 5) return [null, null];
  const skills: number[] = [];
  let seed = 1337 + n * 17;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let s = 0; s < samples; s++) {
    let bm = 0, bb = 0;
    for (let i = 0; i < n; i++) {
      const idx = Math.floor(rand() * n);
      bm += modBriers[idx];
      bb += baseBriers[idx];
    }
    if (bb > 0) skills.push(1 - bm / bb);
  }
  if (!skills.length) return [null, null];
  skills.sort((a, b) => a - b);
  return [roundTo(skills[Math.floor(skills.length * 0.05)], 4), roundTo(skills[Math.floor(skills.length * 0.95)], 4)];
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function distStats(vals: number[]) {
  if (!vals.length) return null;
  const s = [...vals].sort((a, b) => a - b);
  return {
    n: s.length,
    mean: roundTo(s.reduce((a, b) => a + b, 0) / s.length, 2),
    p50: roundTo(percentile(s, 0.5)!, 2),
    p90: roundTo(percentile(s, 0.9)!, 2),
    max: roundTo(s[s.length - 1], 2),
  };
}

export class Engine {
  s: Settings;
  store: MarketStore;
  feed: BinancePublicFeed;
  context: ContextFeed;
  kairos: ModelClient;
  budget: RateBudget;
  newsBudget: RateBudget;
  privateClient: BinancePrivateClient | null = null;

  started_at = Date.now() / 1000;
  probe_rate = 0.05;
  last_decision_error: string | null = null;
  inflight = new Set<string>();
  latest_state: Record<string, any> = {};
  subscribers = new Set<(payload: string) => void>();
  neuralCore: NeuralCoreHub;
  decisionNeuralIds = new Map<number, string>();

  runs: RunRecord[] = [];
  run!: RunRecord;
  decisions: DecisionRecord[] = [];
  trades: TradeRecord[] = [];
  events: EventRecord[] = [];
  newsForecasts: any[] = [];
  newsStats = { requests: 0, ok: 0, errors: {} as Record<string, number> };
  readingsMap = new Map<string, ReadingRecord[]>(); // key: symbol|tf|model
  backfillState = new Map<string, { running: boolean; done: number; total: number; skipped: number; error: string | null; waiting: boolean }>();

  accountState: {
    wallet: {
      equity: number;
      available: number;
      unrealized_pnl: number;
      initial_margin?: number;
      maint_margin?: number;
    };
    daily_pnl: number;
    daily_pnl_complete?: boolean;
    daily_pnl_breakdown?: {
      day_key: string;
      baseline_equity: number | null;
      realized_pnl: number;
      bot_realized_pnl: number;
      manual_pnl: number;
      unrealized_pnl: number;
      unrealized_delta: number;
      commissions: number;
      funding_fees: number;
      other_adjustments: number;
      transfers: number;
      equity_delta: number | null;
      income_complete: boolean;
      accounting_state?: "SYNCING" | "COMPLETE" | "INCOMPLETE" | "UNAVAILABLE" | "ERROR";
      warning: string | null;
      last_income_sync_ms: number | null;
    };
    risk?: {
      peak_equity: number;
      drawdown_pct: number;
      max_drawdown_pct: number;
      consecutive_losses: number;
      halt_origin: string | null;
    };
    realism_adj_today: number;
    cost_realism: boolean;
    positions: any[];
    external_positions?: any[];
    emergency_failures?: EmergencyFailureRecord[];
    uncertain_orders?: Array<{
      id: number;
      symbol: string;
      side: "long" | "short";
      position_side: string;
      client_order_id: string | null;
      order_id: string | null;
      opened_ts: number;
    }>;
    open_orders: number | null;
    sync?: {
      accounting_state: "SYNCING" | "COMPLETE" | "INCOMPLETE" | "UNAVAILABLE" | "ERROR";
      accounting_error: string | null;
      open_orders: { state: "SYNCING" | "COMPLETE" | "UNKNOWN" | "ERROR"; error: string | null; count: number | null };
      last_account_sync: number | null;
    };
    last_sync: number | null;
    private_stream: boolean;
    trading_enabled: boolean;
    halted_reason: string | null;
    private_stream_health?: PrivateStreamHealth | null;
    reconciliation_pending?: boolean;
  } | null = null;
  syncError: string | null = null;
  haltedReason: string | null = null;
  reconciliationPending = false;
  restoreFailed = false;
  externalPositions: any[] = [];
  emergencyFailures: EmergencyFailureRecord[] = [];
  riskIncidents: RiskIncidentRow[] = [];
  riskState: PersistedRiskState;
  private riskStateByVenue: Partial<Record<string, PersistedRiskState>> = {};
  privateStream: BinancePrivateStream | null = null;
  privateStreamConnected = false;
  privateStreamHealth: PrivateStreamHealth | null = null;
  persistence: StatePersistence;
  adaptiveStrategy!: AdaptiveStrategyManager;
  strategySelector!: StrategySelector;
  lastStrategySelections = new Map<string, StrategySelectionResult>();
  diagnostics: DiagnosticRecord[] = [];

  private nextId = { run: 1, dec: 1, trade: 1, event: 1, reading: 1, diag: 1 };
  private timers: ReturnType<typeof setInterval>[] = [];
  private makerTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private stopped = false;
  private killEpoch = 0;
  private makerReconciling = new Set<number>();
  private managedCloseFailureCounts = new Map<number, number>();
  private protectionInFlight = new Set<number>();
  private submittingTrades = new Set<number>();
  private lastDecidedBarT = new Map<string, number>();
  private backfillAbort = new Set<string>();
  private closingSymbols = new Set<string>();
  private newsQueue: any[] = [];
  private newsFailedCooldown = new Map<string, number>();
  private newsAnalyzing = false;
  private newsFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private execChain: Promise<void> = Promise.resolve();
  private validationEpoch = 1;
  private validationCache = new Map<string, { epoch: number; result: any }>();
  private managingTrades = false;
  private beInFlight = new Set<number>();
  private kairosActive = 0;
  private kairosWaiters: Array<() => void> = [];
  private consensusInFlight = new Map<string, Promise<ProviderForecastInput[]>>();
  private liveMarketSnapshots = new Map<
    string,
    { snapshotId: string; capturedAtMs: number; latestClosedBarTsMs: number; decisionTf: string }
  >();
  private executingSignalIds = new Set<string>();
  private activeExecutionDecisions = new Map<number, DecisionRecord>();
  lastConsensusBySymbol = new Map<string, ConsensusRecordDbRow>();
  providerRegistry!: ProviderRegistry;
  providerHealth: Record<
    string,
    {
      status: "ok" | "degraded" | "unavailable" | "error";
      state?: string;
      lastSuccessAt: number | null;
      lastFailureAt: number | null;
      lastError: string | null;
      lastLatencyMs: number | null;
      consecutiveFailures: number;
      totalRequests: number;
      totalSuccesses: number;
      totalFailures: number;
    }
  > = {
    gemini: {
      status: "unavailable",
      state: "NOT_CONFIGURED",
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: null,
      lastLatencyMs: null,
      consecutiveFailures: 0,
      totalRequests: 0,
      totalSuccesses: 0,
      totalFailures: 0,
    },
    apple: {
      status: "unavailable",
      state: appleIntelligenceAvailable() ? "CONFIGURED" : "UNAVAILABLE",
      lastSuccessAt: null,
      lastFailureAt: null,
      lastError: appleIntelligenceAvailable() ? null : (appleIntelligenceStatus().reason || "Apple Intelligence unavailable"),
      lastLatencyMs: null,
      consecutiveFailures: 0,
      totalRequests: 0,
      totalSuccesses: 0,
      totalFailures: 0,
    },
  };
  /**
   * Optional test-only provider override hooks for deterministic dual-AI orchestration
   * verification on runtimes where Apple Intelligence or live Gemini calls are unavailable.
   * Always undefined in production.
   */
  dualProviderOverrides?: Partial<
    Record<
      "gemini" | SecondaryProviderKind,
      {
        available: boolean;
        model?: string;
        unavailableReason?: string | null;
        forecast: (
          isolatedSnapshot: Record<string, any>,
          questions: Record<string, any>,
          signal: AbortSignal
        ) => Promise<Record<string, any>>;
      }
    >
  >;

  calibrator = {
    weights: {
      bracket: { model: 0.5, base: 0.5 },
      long_bracket: { model: 0.5, base: 0.5 },
      short_bracket: { model: 0.5, base: 0.5 },
      return_distribution: { model: 0.5, base: 0.5 },
      direction: { model: 0.5, base: 0.5 },
      big_move: { model: 0.5, base: 0.5 },
    },
    fitted_at: null as number | null,
    overrides: {} as Record<string, boolean>,
    report: {} as Record<string, any>,
  };

  constructor(settings: Settings, opts: { persistenceDir?: string } = {}) {
    this.s = settings;
    this.probe_rate = settings.probe_rate ?? 0.05;
    this.neuralCore = new NeuralCoreHub({
      persist: (ev) => recordNeuralCoreEventDb(ev),
    });
    this.riskState = this.createEmptyRiskState(Date.now());
    this.persistence = new StatePersistence(opts.persistenceDir);
    this.adaptiveStrategy = new AdaptiveStrategyManager();
    this.strategySelector = new StrategySelector(this.adaptiveStrategy.registry);
    this.store = new MarketStore(settings.symbols);
    this.feed = new BinancePublicFeed(this.store, settings.venue_spec.public_rest, {
      onDiagnostic: (source, msg, level = "error") => {
        const cat = source.includes("ws") ? "ws" : "market_data";
        const sev = level === "error" ? "error" : level === "warn" ? "warn" : "info";
        this.recordDiagnostic(cat, sev, `${source}: ${msg}`);
      },
    });
    this.feed.decisionTf = settings.decision_tf;
    this.context = new ContextFeed(this.store);
    this.kairos = new ModelClient(settings);
    this.providerRegistry = new ProviderRegistry(
      settings,
      { healthTtlMs: Math.max(5_000, (settings.health_ttl_s || 300) * 1000) },
      () => this.kairos
    );
    this.hydrateProviderHealthFromDb();
    this.syncProviderHealthFromRegistry();
    this.budget = new RateBudget(settings.kairos_max_requests_per_hour);
    this.newsBudget = new RateBudget(settings.kairos_news_max_per_hour);

    if (settings.binance_api_key && settings.binance_api_secret) {
      this.privateClient = this.makePrivateClient(settings.binance_api_key, settings.binance_api_secret, settings.venue_spec);
    } else {
      this.syncError = `no Binance ${settings.venue} keys configured`;
    }

    this.persistence.bind(
      () => this.snapshotState(),
      (msg, level) => {
        this.recordDiagnostic("persistence", level === "error" ? "error" : "warn", msg);
        this.recordEvent(level, "persistence", msg);
      }
    );
    const restored = this.restorePersistedState();
    if (!restored && !this.restoreFailed) {
      this.run = this.createRun("Run 1", "Initial session");
      this.recordEvent("info", "startup", `Harness started on ${settings.venue_spec.label} (${settings.model_spec.label}, ${settings.decision_tf}m)`);
    } else {
      this.fitCalibrator();
      if (this.restoreFailed) {
        this.recordDiagnostic("persistence", "error", "Persisted state restore failed; reconciliation pending");
        this.recordEvent("warn", "restore", "Persisted state restore failed; reconciliation pending");
      } else {
        if (this.persistence.diagnostics.recovered_from_backup) {
          this.recordDiagnostic("persistence", "warn", `Recovered state from backup after load error: ${this.persistence.diagnostics.last_load_error}`);
        }
        this.recordEvent(
          "info",
          "restore",
          `Restored ${this.decisions.length} decisions, ${this.trades.length} trades, ${this.runs.length} runs from disk`
        );
      }
    }

    const dbHealth = getDbHealth();
    if (!dbHealth.available) {
      this.recordDiagnostic(
        "persistence",
        "warn",
        `SQLite persistence unavailable (${dbHealth.error || "unknown error"}) — durable state relies on JSON snapshot only`
      );
    } else {
      const integrity = checkDatabaseIntegrity();
      if (integrity !== "ok") {
        this.recordDiagnostic("persistence", "error", `SQLite integrity check failed: ${integrity}`);
      } else {
        const persistedNeural = readNeuralCoreHydrationDb(400);
        if (persistedNeural.length) this.neuralCore.hydrate(persistedNeural, readNeuralCoreMaxSeqDb());
      }
    }

    this.feed.onBarClose.push((sym, tf, bar) => {
      if (tf === this.s.decision_tf) {
        const barTs = Number(bar?.t || Date.now());
        this.recordMarketSnapshot(sym, `snap-${this.run.id}-${sym}-${barTs}`, {
          capturedAtMs: Date.now(),
          latestClosedBarTsMs: barTs,
          decisionTf: tf,
        });
        this.updatePreview(sym);
        if (this.hasReadyAiProvider() && this.budget.canTake()) {
          this.decide(sym, false, { manual: false, barTimeMs: bar?.t }).catch(() => {});
        }
      }
    });

    this.context.onNews.push((item) => {
      this.enqueueNewsForForecast(item);
    });

    this.context.onUpdate = (kind) => {
      this.emit("context", { kind });
    };
  }

  private makePrivateClient(key: string, secret: string, venueSpec: any) {
    return new BinancePrivateClient(key, secret, venueSpec, {
      onDiagnostic: (source, msg, level = "error") => {
        const sev = level === "error" ? "error" : level === "warn" ? "warn" : "info";
        this.recordDiagnostic("exchange", sev, `${source}: ${msg}`);
      },
    });
  }

  recordDiagnostic(
    category: DiagnosticRecord["category"],
    severity: DiagnosticRecord["severity"],
    message: string,
    symbol: string | null = null
  ): DiagnosticRecord {
    const rec: DiagnosticRecord = {
      id: this.nextId.diag++,
      ts: Date.now() / 1000,
      category,
      severity,
      symbol,
      message: redactSecrets(message).slice(0, 400),
    };
    this.diagnostics.unshift(rec);
    if (this.diagnostics.length > 300) this.diagnostics.pop();
    this.emit("diagnostic", rec);
    return rec;
  }

  private createEmptyRiskState(nowMs = Date.now(), venue: string = this.s?.venue || "binance-testnet"): PersistedRiskState {
    const d = new Date(nowMs);
    const dayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return {
      venue,
      halted_reason: null,
      day_key: d.toISOString().slice(0, 10),
      day_start_ts: Math.floor(dayStartMs / 1000),
      day_start_equity: null,
      day_start_unrealized_pnl: 0,
      day_realized_pnl: 0,
      day_bot_realized_pnl: 0,
      day_manual_pnl: 0,
      day_commissions: 0,
      day_funding_fees: 0,
      day_other_adjustments: 0,
      day_transfers: 0,
      income_complete: false,
      income_warning: null,
      accounting_state: "SYNCING",
      accounting_error: null,
      last_income_sync_ms: null,
      seen_income_ids: [],
      income_ledger: [],
      peak_equity: 0,
      max_drawdown_pct: 0,
      consecutive_losses: 0,
      halt_origin: null,
    };
  }

  private normalizeRiskState(raw: any, nowMs = Date.now(), fallbackVenue?: string): PersistedRiskState {
    const venue = typeof raw?.venue === "string" && raw.venue ? raw.venue : fallbackVenue;
    const empty = this.createEmptyRiskState(nowMs, venue);
    if (!raw || typeof raw !== "object") return empty;
    return {
      ...empty,
      venue,
      halted_reason: typeof raw.halted_reason === "string" && raw.halted_reason ? raw.halted_reason : null,
      day_key: typeof raw.day_key === "string" && raw.day_key ? raw.day_key : empty.day_key,
      day_start_ts: typeof raw.day_start_ts === "number" && Number.isFinite(raw.day_start_ts) ? raw.day_start_ts : empty.day_start_ts,
      day_start_equity: typeof raw.day_start_equity === "number" && Number.isFinite(raw.day_start_equity) ? raw.day_start_equity : null,
      day_start_unrealized_pnl: Number(raw.day_start_unrealized_pnl) || 0,
      day_realized_pnl: Number(raw.day_realized_pnl) || 0,
      day_bot_realized_pnl: Number(raw.day_bot_realized_pnl) || 0,
      day_manual_pnl: Number(raw.day_manual_pnl) || 0,
      day_commissions: Number(raw.day_commissions) || 0,
      day_funding_fees: Number(raw.day_funding_fees) || 0,
      day_other_adjustments: Number(raw.day_other_adjustments) || 0,
      day_transfers: Number(raw.day_transfers) || 0,
      income_complete: Boolean(raw.income_complete),
      income_warning: typeof raw.income_warning === "string" ? raw.income_warning : null,
      accounting_state: ["SYNCING", "COMPLETE", "INCOMPLETE", "UNAVAILABLE", "ERROR"].includes(raw.accounting_state)
        ? raw.accounting_state
        : "SYNCING",
      accounting_error: typeof raw.accounting_error === "string" ? raw.accounting_error : null,
      last_income_sync_ms: typeof raw.last_income_sync_ms === "number" && Number.isFinite(raw.last_income_sync_ms) ? raw.last_income_sync_ms : null,
      seen_income_ids: Array.isArray(raw.seen_income_ids) ? raw.seen_income_ids.map(String).slice(-2000) : [],
      income_ledger: Array.isArray(raw.income_ledger) ? raw.income_ledger.slice(-1000) : [],
      peak_equity: Number(raw.peak_equity) || 0,
      max_drawdown_pct: Number(raw.max_drawdown_pct) || 0,
      consecutive_losses: Math.max(0, Math.trunc(Number(raw.consecutive_losses) || 0)),
      halt_origin: raw.halt_origin ?? null,
    };
  }

  switchVenueRiskState(fromVenue: string, toVenue: string): void {
    if (!fromVenue || !toVenue || fromVenue === toVenue) return;
    const nowMs = Date.now();
    const outDayStartMs = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate());
    const trimmed = this.trimIncomeRecordsForStorage(outDayStartMs);
    this.riskStateByVenue[fromVenue] = {
      ...this.riskState,
      venue: fromVenue,
      halted_reason: this.haltedReason,
      seen_income_ids: trimmed.seenIds,
      income_ledger: trimmed.ledger,
    };
    const savedTarget = this.riskStateByVenue[toVenue];
    if (savedTarget) {
      this.riskState = this.normalizeRiskState(savedTarget, nowMs, toVenue);
      this.rolloverRiskUtcDay(null, nowMs);
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      const carryNonDaily =
        this.riskState.halt_origin === "drawdown" ||
        this.riskState.halt_origin === "consec_losses" ||
        this.riskState.halt_origin === "order" ||
        this.riskState.halt_origin === "reconciliation" ||
        (this.riskState.halt_origin === "halt" && !/^Daily loss limit/i.test(String(this.riskState.halted_reason || "")));
      this.haltedReason =
        this.riskState.halted_reason && (this.riskState.day_key === todayKey || carryNonDaily)
          ? this.riskState.halted_reason
          : null;
      if (!this.haltedReason) {
        this.riskState.halted_reason = null;
      }
    } else {
      this.riskState = this.createEmptyRiskState(nowMs, toVenue);
      this.haltedReason = null;
    }
    this.reconciliationPending = false;
    this.accountState = null;
    this.syncError = null;
    this.externalPositions = [];
    this.recordDiagnostic("reconciliation", "info", `Switched risk & income ledger state from ${fromVenue} to ${toVenue}`);
    this.scheduleSave(true);
  }

  haltTrading(
    reason: string,
    category: DiagnosticRecord["category"] = "halt",
    symbol: string | null = null,
    haltOrigin?: PersistedRiskState["halt_origin"]
  ): void {
    const clean = redactSecrets(reason);
    this.haltedReason = clean;
    this.riskState.halt_origin =
      haltOrigin ??
      (category === "reconciliation" || category === "order" ? category : "halt");
    this.s.trading_enabled = false;
    this.recordDiagnostic(category, "critical", `TRADING HALTED: ${clean}`, symbol);
    this.emit("event", this.recordEvent("error", "trading_halt", clean, symbol));
    this.emit("settings", {});
    this.scheduleSave(true);
  }

  private snapshotState(): PersistedEngineState {
    const todayKey = new Date().toISOString().slice(0, 10);
    return {
      version: 1,
      saved_at: Date.now() / 1000,
      day_key: todayKey,
      halted_reason: this.haltedReason,
      next_id: { ...this.nextId },
      current_run_id: this.run?.id ?? null,
      runs: this.runs,
      decisions: this.decisions.slice(0, 2000),
      trades: (() => {
        const isActive = (t: TradeRecord) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain";
        const activeTrades = this.trades.filter(isActive);
        const terminalSlots = Math.max(0, 1000 - activeTrades.length);
        const terminalTrades = this.trades.filter((t) => !isActive(t)).slice(0, terminalSlots);
        return [...activeTrades, ...terminalTrades];
      })(),
      events: this.events.slice(0, 400),
      news_forecasts: this.newsForecasts.slice(0, 150),
      readings: Array.from(this.readingsMap.entries()).map(([k, list]) => [k, list.slice(-1000)]),
      calibrator: this.calibrator,
      emergency_failures: this.emergencyFailures.slice(0, 100),
      diagnostics: this.diagnostics.slice(0, 300),
      risk_state: (() => {
        const dayStartMs = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
        const trimmed = this.trimIncomeRecordsForStorage(dayStartMs);
        return {
          ...this.riskState,
          venue: this.s.venue,
          halted_reason: this.haltedReason,
          seen_income_ids: trimmed.seenIds,
          income_ledger: trimmed.ledger,
        };
      })(),
      risk_state_by_venue: (() => {
        const dayStartMs = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
        const trimmed = this.trimIncomeRecordsForStorage(dayStartMs);
        const byVenue: Record<string, PersistedRiskState> = {};
        for (const [v, st] of Object.entries(this.riskStateByVenue)) {
          if (st) byVenue[v] = { ...st, venue: v };
        }
        byVenue[this.s.venue] = {
          ...this.riskState,
          venue: this.s.venue,
          halted_reason: this.haltedReason,
          seen_income_ids: trimmed.seenIds,
          income_ledger: trimmed.ledger,
        };
        return byVenue;
      })(),
    };
  }

  private trimIncomeRecordsForStorage(dayStartMs: number): {
    seenIds: string[];
    ledger: PersistedIncomeRecord[];
  } {
    const todayLedger = this.riskState.income_ledger.filter((r) => r.time >= dayStartMs);
    const oldLedger = this.riskState.income_ledger.filter((r) => r.time < dayStartMs);
    const keepOldCount = Math.max(0, 1000 - todayLedger.length);
    const ledger = [...(keepOldCount > 0 ? oldLedger.slice(-keepOldCount) : []), ...todayLedger];

    const todayIdSet = new Set(todayLedger.map((r) => r.id));
    const maxSeen = Math.max(2000, todayIdSet.size + 250);
    const oldSeen = this.riskState.seen_income_ids.filter((id) => !todayIdSet.has(id));
    const keepOldSeenCount = Math.max(0, maxSeen - todayIdSet.size);
    const todaySeenOrdered = this.riskState.seen_income_ids.filter((id) => todayIdSet.has(id));
    const seenIds = [...(keepOldSeenCount > 0 ? oldSeen.slice(-keepOldSeenCount) : []), ...todaySeenOrdered];
    return { seenIds, ledger };
  }

  private restorePersistedState(): boolean {
    const snap = this.persistence.load();
    if (!snap) return false;
    try {
      if (!Array.isArray(snap.runs) || !Array.isArray(snap.decisions) || !Array.isArray(snap.trades) || !Array.isArray(snap.events) || !Array.isArray(snap.readings)) {
        throw new Error("invalid persisted state arrays");
      }
      if (snap.next_id) this.nextId = { ...this.nextId, ...snap.next_id };
      if (Array.isArray(snap.runs) && snap.runs.length) this.runs = snap.runs;
      if (Array.isArray(snap.decisions)) this.decisions = snap.decisions;
      if (Array.isArray(snap.trades)) this.trades = snap.trades;
      if (Array.isArray(snap.events)) this.events = snap.events;
      if (Array.isArray(snap.news_forecasts)) this.newsForecasts = snap.news_forecasts;
      if (Array.isArray(snap.readings)) {
        this.readingsMap = new Map(snap.readings);
      }
      if (Array.isArray(snap.emergency_failures)) {
        this.emergencyFailures = snap.emergency_failures;
      }
      if (Array.isArray(snap.diagnostics)) {
        this.diagnostics = snap.diagnostics
          .filter((d: any) => d && typeof d === "object" && typeof d.ts === "number")
          .slice(0, 300);
        const maxDiagId = this.diagnostics.reduce((m: number, d: any) => Math.max(m, Number(d.id) || 0), 0);
        this.nextId.diag = Math.max(this.nextId.diag, maxDiagId + 1);
      }
      if (snap.calibrator?.weights) {
        this.calibrator = {
          ...this.calibrator,
          ...snap.calibrator,
          weights: { ...this.calibrator.weights, ...snap.calibrator.weights },
        };
      }
      const nowMs = Date.now();
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      this.riskStateByVenue = {};
      if (snap.risk_state_by_venue && typeof snap.risk_state_by_venue === "object") {
        for (const [v, st] of Object.entries(snap.risk_state_by_venue)) {
          if (st && typeof st === "object") {
            this.riskStateByVenue[v] = this.normalizeRiskState(st, nowMs, v);
          }
        }
      }
      const snapVenueRisk = this.riskStateByVenue[this.s.venue];
      const topRiskMatchesVenue =
        Boolean(snap.risk_state) &&
        (!snap.risk_state!.venue || snap.risk_state!.venue === this.s.venue);
      if (snap.risk_state?.venue && snap.risk_state.venue !== this.s.venue && !this.riskStateByVenue[snap.risk_state.venue]) {
        this.riskStateByVenue[snap.risk_state.venue] = this.normalizeRiskState(snap.risk_state, nowMs, snap.risk_state.venue);
      }
      let persistedDayKey: string | undefined = snap.day_key;
      if (snapVenueRisk) {
        persistedDayKey = snapVenueRisk.day_key || snap.day_key;
        this.riskState = snapVenueRisk;
        if (this.riskState.day_key !== todayKey) {
          this.rolloverRiskUtcDay(null, nowMs);
        }
      } else if (snap.risk_state && topRiskMatchesVenue) {
        persistedDayKey = snap.risk_state.day_key || snap.day_key;
        this.riskState = this.normalizeRiskState(snap.risk_state, nowMs, this.s.venue);
        if (this.riskState.day_key !== todayKey) {
          this.rolloverRiskUtcDay(null, nowMs);
        }
      } else {
        this.riskState = this.createEmptyRiskState(nowMs, this.s.venue);
      }
      const fundingByTrade = attributeFundingFeesToTrades(this.trades, this.riskState.income_ledger || [], nowMs / 1000);
      for (const t of this.trades) {
        if (t.status === "closed" && t.reconciled === false && t.pnl_usdt == null) {
          if (fundingByTrade.has(t.id)) {
            t.funding_usdt = roundTo(fundingByTrade.get(t.id)!, 4);
          }
          t.r_multiple = null;
          t.r_mult = null;
        } else if (t.status === "closed" || t.status === "open") {
          syncTradeFinancialFields(t, fundingByTrade.has(t.id) ? fundingByTrade.get(t.id)! : null);
        }
      }
      const venueHaltedReason = snapVenueRisk
        ? snapVenueRisk.halted_reason
        : topRiskMatchesVenue
          ? snap.halted_reason
          : null;
      if (venueHaltedReason) {
        const isSameDay = persistedDayKey === todayKey;
        const isLegacyDaily = /^Daily loss limit/i.test(String(venueHaltedReason));
        const carryNonDaily =
          this.riskState.halt_origin === "drawdown" ||
          this.riskState.halt_origin === "consec_losses" ||
          this.riskState.halt_origin === "order" ||
          this.riskState.halt_origin === "reconciliation" ||
          (this.riskState.halt_origin === "halt" && !isLegacyDaily);
        if (isSameDay || carryNonDaily) {
          this.haltedReason = venueHaltedReason;
          if (carryNonDaily) this.s.trading_enabled = false;
        }
      }
      if (!this.runs.length) return false;
      const liveRun = this.runs.find((r) => r.id === snap.current_run_id) || this.runs.find((r) => r.ended_ts == null) || this.runs[this.runs.length - 1];
      this.run = liveRun;
      // Never treat restored open/opening/uncertain trades or unresolved emergency failures as verified until reconciled against exchange
      const pendingOpen = this.trades.filter((t) => t.status === "open" || t.status === "opening");
      const unresolvedEmergencies = this.emergencyFailures.filter((f) => !f.resolved);
      if (pendingOpen.length > 0 || unresolvedEmergencies.length > 0) {
        for (const t of pendingOpen) {
          t.reconciled = false;
        }
        this.reconciliationPending = true;
        this.s.trading_enabled = false;
        if (!this.haltedReason) {
          this.haltedReason =
            unresolvedEmergencies.length > 0
              ? `Unresolved emergency closure failure (${unresolvedEmergencies[0].symbol}): awaiting verification`
              : "Startup reconciliation pending: verifying persisted open positions against Binance";
          this.riskState.halt_origin = unresolvedEmergencies.length > 0 ? "order" : "reconciliation";
        }
        this.recordDiagnostic(
          "reconciliation",
          "warn",
          `Restored ${pendingOpen.length} open/opening trade(s) and ${unresolvedEmergencies.length} unresolved emergency failure(s); awaiting exchange reconciliation`
        );
      }
      // Ensure monotonic IDs
      this.nextId.run = Math.max(this.nextId.run, ...this.runs.map((r) => (r.id || 0) + 1));
      this.nextId.dec = Math.max(this.nextId.dec, ...this.decisions.map((d) => (d.id || 0) + 1));
      this.nextId.trade = Math.max(this.nextId.trade, ...this.trades.map((t) => (t.id || 0) + 1));
      this.nextId.event = Math.max(this.nextId.event, ...this.events.map((e) => (e.id || 0) + 1));
      return true;
    } catch (err: any) {
      this.restoreFailed = true;
      this.recordDiagnostic("persistence", "error", `Failed to restore persisted state: ${String(err?.message || err)}`);
      this.haltTrading("Persisted state restore failed; awaiting exchange reconciliation", "reconciliation", null, "reconciliation");
      this.reconciliationPending = true;
      return false;
    }
  }

  scheduleSave(immediate = false) {
    if (immediate) this.persistence.flushNow();
    else this.persistence.scheduleSave(1500);
  }

  createRun(name: string, notes: string | null): RunRecord {
    const now = Date.now() / 1000;
    for (const r of this.runs) {
      if (r.ended_ts == null) r.ended_ts = now;
    }
    const strat = this.s.strategyView();
    const run: RunRecord = {
      id: this.nextId.run++,
      name,
      started_ts: now,
      ended_ts: null,
      venue: this.s.venue,
      model_provider: this.s.model_provider,
      decision_tf: this.s.decision_tf,
      notes,
      strategy_json: strat,
      config_json: {
        ...strat,
        model_provider: this.s.model_provider,
        exploration_mode: this.s.exploration_mode,
        symbols: [...this.s.symbols],
        qset: "perp-v2",
      },
    };
    this.runs.push(run);
    this.run = run;
    this.scheduleSave();
    return run;
  }

  recordEvent(level: "info" | "warn" | "error" | "trade", kind: string, msg: string, symbol?: string | null): EventRecord {
    const cleanMsg = redactSecrets(msg);
    const ev: EventRecord = {
      id: this.nextId.event++,
      ts: Date.now() / 1000,
      level,
      kind,
      symbol: symbol ?? null,
      msg: cleanMsg,
      message: cleanMsg,
    };
    this.events.unshift(ev);
    if (this.events.length > 400) this.events.pop();
    this.scheduleSave();
    return ev;
  }

  emit(kind: string, data: any): void {
    const payload = JSON.stringify({ kind, data });
    for (const sub of this.subscribers) {
      try {
        sub(payload);
      } catch {
        // ignore
      }
    }
  }

  private hydrateProviderHealthFromDb(): void {
    if (!this.providerRegistry) return;
    try {
      const rows = readProviderHealthLatestDb();
      if (!rows.length) return;
      this.providerRegistry.hydrateAllHealth(
        rows.map((r) => ({
          providerId: r.provider_id as ProviderHealthRecord["providerId"],
          modelId: r.model_id ?? undefined,
          state: r.state as ProviderHealthRecord["state"],
          connectivityOk: r.connectivity_ok,
          modelAvailable: r.model_available,
          lastCheckedAt: r.last_checked_at,
          lastSuccessfulInferenceAt: r.last_successful_inference_at,
          lastFailureAt: r.last_failure_at,
          verifiedAt: r.verified_at,
          expiresAt: r.expires_at,
          latencyMs: r.latency_ms,
          lastError: r.last_error,
          failureReason: r.failure_reason,
          consecutiveFailures: r.consecutive_failures,
          totalRequests: r.total_requests,
          totalSuccesses: r.total_successes,
          totalFailures: r.total_failures,
        }))
      );
    } catch {
      // non-fatal if DB unavailable
    }
  }

  private persistProviderHealth(
    rec: ProviderHealthRecord,
    source: "connectivity_check" | "test_inference" | "consensus_inference" | "config_reset"
  ): void {
    try {
      recordProviderHealthDb({
        provider_id: rec.providerId,
        model_id: rec.modelId,
        source,
        state: rec.state,
        available: rec.available,
        verified: rec.verified,
        connectivity_ok: rec.connectivityOk,
        model_available: rec.modelAvailable,
        last_checked_at: rec.lastCheckedAt,
        last_successful_inference_at: rec.lastSuccessfulInferenceAt,
        last_failure_at: rec.lastFailureAt,
        verified_at: rec.verifiedAt,
        expires_at: rec.expiresAt,
        latency_ms: rec.latencyMs,
        last_error: rec.lastError ? redactSecrets(rec.lastError) : null,
        failure_reason: rec.failureReason ? redactSecrets(rec.failureReason) : null,
        consecutive_failures: rec.consecutiveFailures,
        total_requests: rec.totalRequests,
        total_successes: rec.totalSuccesses,
        total_failures: rec.totalFailures,
      });
    } catch {
      // non-fatal if DB unavailable
    }
  }

  private syncProviderHealthFromRegistry(): void {
    if (!this.providerRegistry) return;
    const all = this.providerRegistry.getAllHealth();
    for (const [id, rec] of Object.entries(all)) {
      const legacyStatus: "ok" | "degraded" | "unavailable" | "error" =
        rec.state === "AVAILABLE"
          ? "ok"
          : rec.state === "DEGRADED"
            ? "degraded"
            : rec.state === "ERROR" || rec.state === "PERMISSION_DENIED"
              ? "error"
              : "unavailable";
      this.providerHealth[id] = {
        status: legacyStatus,
        state: rec.state,
        lastSuccessAt: rec.lastSuccessfulInferenceAt,
        lastFailureAt: rec.lastFailureAt,
        lastError: rec.lastError ? redactSecrets(rec.lastError) : null,
        lastLatencyMs: rec.latencyMs,
        consecutiveFailures: rec.consecutiveFailures,
        totalRequests: rec.totalRequests,
        totalSuccesses: rec.totalSuccesses,
        totalFailures: rec.totalFailures,
      };
    }
  }

  getNeuralCoreProviders(): NeuralCoreProviderAvailability {
    const allHealth = this.providerRegistry
      ? this.providerRegistry.getAllHealth()
      : ({} as Record<AIProviderId, ProviderHealthRecord>);
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const primaryId: AIProviderId = geminiOnly
      ? "gemini"
      : this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
    const operatingMode: CanonicalOperatingMode = geminiOnly ? "SINGLE_PROVIDER" : this.s.operating_mode;
    const consensusMode = geminiOnly ? "SINGLE_PROVIDER" : this.s.consensus_mode;
    const consensusEnabled = !geminiOnly && consensusMode !== "CONSENSUS_DISABLED" && operatingMode !== "SINGLE_PROVIDER";
    const secId: AIProviderId = this.s.resolveSecondaryProvider();
    const requiredProviders = consensusEnabled ? [primaryId, secId] : [primaryId];
    const approvedProviders = geminiOnly
      ? ["gemini"]
      : Array.isArray(this.s.approved_providers) && this.s.approved_providers.length
        ? this.s.approved_providers
        : requiredProviders;

    const allIds: AIProviderId[] = ["gemini", "openai_compatible", "apple_bridge", "apple"];
    const adaptiveSecondaryId: AIProviderId = (() => {
      if (operatingMode !== "ADAPTIVE_PROVIDER" || !consensusEnabled) return secId;
      const cal = this.getProviderReliabilityStats();
      const nonPrimaryApproved = approvedProviders.filter((id) => id !== primaryId);
      if (nonPrimaryApproved.length === 0) return secId;
      const sel = selectAdaptiveProviderCandidates({
        approvedProviders: nonPrimaryApproved,
        preferredSecondary: secId,
        targetCount: 1,
        candidates: allIds.map((id) => {
          const ad = this.providerRegistry?.getAdapter(id);
          const cfg = ad?.getConfigurationStatus();
          const h = allHealth[id];
          const modelId = ad?.getIdentity().modelId || this.s.getModelId(id) || null;
          const calKey = `${id}::${String(modelId || "").trim().toLowerCase()}`;
          const rel = cal[calKey] ?? cal[id];
          return {
            providerId: id,
            modelId,
            configured: Boolean(cfg?.configured),
            healthState: h?.state || (cfg?.configured ? "CONFIGURED" : "NOT_CONFIGURED"),
            latencyMs: h?.latencyMs ?? null,
            calibrated: Boolean(rel && rel.calibrated && rel.status === "sufficient"),
            sampleSize: rel?.sampleSize ?? 0,
            unavailableReason: h?.failureReason || cfg?.reason || null,
          };
        }),
      });
      return (sel.selected[0] as AIProviderId | undefined) || secId;
    })();
    const effectiveSecId: AIProviderId = operatingMode === "ADAPTIVE_PROVIDER" ? adaptiveSecondaryId : secId;

    const toDynamicInfo = (id: AIProviderId): NeuralCoreDynamicProviderInfo => {
      const adapter = this.providerRegistry?.getAdapter(id);
      const identity = adapter?.getIdentity();
      const cfg = adapter?.getConfigurationStatus();
      const h = allHealth[id];
      const disabledBySingleMode = geminiOnly && id !== "gemini";
      const participation: NeuralCoreDynamicProviderInfo["consensusParticipation"] =
        id === primaryId
          ? "primary"
          : disabledBySingleMode
            ? "excluded"
            : consensusEnabled && id === effectiveSecId
              ? "secondary"
              : operatingMode === "ADAPTIVE_PROVIDER" && approvedProviders.includes(id)
                ? "approved"
                : cfg?.configured
                  ? "standby"
                  : "excluded";
      return {
        providerId: id,
        providerName: identity?.providerName || MODELS[id]?.label || id,
        modelId: identity?.modelId || this.s.getModelId(id) || null,
        configurationStatus: disabledBySingleMode
          ? "NOT_CONFIGURED"
          : cfg?.state || (cfg?.configured ? "CONFIGURED" : "NOT_CONFIGURED"),
        runtimeHealth: disabledBySingleMode
          ? "UNAVAILABLE"
          : h?.state || (cfg?.configured ? "CONFIGURED" : "NOT_CONFIGURED"),
        configured: disabledBySingleMode ? false : Boolean(cfg?.configured),
        available: disabledBySingleMode ? false : Boolean(h?.available),
        verified: disabledBySingleMode ? false : Boolean(h?.verified),
        active: disabledBySingleMode
          ? false
          : id === primaryId
            ? Boolean(cfg?.configured)
            : consensusEnabled && (id === effectiveSecId || (operatingMode === "ADAPTIVE_PROVIDER" && approvedProviders.includes(id))) && Boolean(cfg?.configured),
        consensusParticipation: participation,
        operatingMode,
        lastSuccessfulInferenceAt: disabledBySingleMode ? null : h?.lastSuccessfulInferenceAt ?? null,
        latencyMs: disabledBySingleMode ? null : h?.latencyMs ?? null,
        lastError: disabledBySingleMode ? null : h?.lastError ? redactSecrets(h.lastError) : null,
        reason: disabledBySingleMode
          ? "Disabled in Gemini-only SINGLE_PROVIDER mode"
          : h?.failureReason ? redactSecrets(h.failureReason) : cfg?.reason || null,
      };
    };

    const primaryInfo = toDynamicInfo(primaryId);
    const secondaryInfo = consensusEnabled ? toDynamicInfo(effectiveSecId) : null;
    const allProviders = allIds
      .map(toDynamicInfo)
      .filter((p) => {
        if (operatingMode === "SINGLE_PROVIDER") return p.providerId === primaryId;
        return (
          p.providerId === primaryId ||
          (consensusEnabled && p.providerId === effectiveSecId) ||
          (operatingMode === "ADAPTIVE_PROVIDER" && approvedProviders.includes(p.providerId as AIProviderId)) ||
          p.configured ||
          p.providerId === "gemini"
        );
      });

    const gemInfo = toDynamicInfo("gemini");
    const appInfo = toDynamicInfo("apple");
    const pairLabel = secondaryInfo ? `${primaryInfo.providerName} + ${secondaryInfo.providerName}` : primaryInfo.providerName;
    const consensusNote =
      operatingMode === "DUAL_PROVIDER_REQUIRED"
        ? `DUAL_PROVIDER_REQUIRED (${pairLabel} must independently verify and agree on identical snapshot).`
        : operatingMode === "ADAPTIVE_PROVIDER"
          ? `ADAPTIVE_PROVIDER (approved: ${approvedProviders.join(", ")}, min ${this.s.min_providers}; health/calibration-ranked with standby fallback; single-provider never labeled consensus).`
          : `SINGLE_PROVIDER (${primaryInfo.providerName} only; secondary providers and dual consensus disabled).`;

    const secStatus = this.s.secondaryProviderStatus();
    const secHealth = allHealth[effectiveSecId];
    return {
      gemini: {
        configured: gemInfo.configured,
        available: gemInfo.available,
        active: gemInfo.active,
        label: gemInfo.providerName,
        reason: gemInfo.reason,
        runtimeHealth: gemInfo.runtimeHealth,
        modelId: gemInfo.modelId,
        latencyMs: gemInfo.latencyMs,
        lastSuccessfulInferenceAt: gemInfo.lastSuccessfulInferenceAt,
        lastError: gemInfo.lastError,
      },
      apple: {
        configured: geminiOnly ? false : appInfo.configured,
        available: geminiOnly ? false : appInfo.available,
        active: geminiOnly ? false : appInfo.active,
        label: appInfo.providerName,
        reason: geminiOnly ? "Disabled in Gemini-only SINGLE_PROVIDER mode" : appInfo.reason,
        runtimeHealth: geminiOnly ? "UNAVAILABLE" : appInfo.runtimeHealth,
        modelId: geminiOnly ? null : appInfo.modelId,
        latencyMs: geminiOnly ? null : appInfo.latencyMs,
        lastSuccessfulInferenceAt: geminiOnly ? null : appInfo.lastSuccessfulInferenceAt,
        lastError: geminiOnly ? null : appInfo.lastError,
      },
      primary: primaryInfo,
      secondary: {
        provider: geminiOnly ? "disabled" : (effectiveSecId as SecondaryProviderKind),
        mode: geminiOnly ? "disabled" : secStatus.mode,
        configured: geminiOnly ? false : effectiveSecId === secId ? secStatus.configured : Boolean(secondaryInfo?.configured),
        available: geminiOnly ? false : Boolean(secHealth?.available),
        active: !geminiOnly && consensusEnabled && Boolean(effectiveSecId === secId ? secStatus.configured : secondaryInfo?.configured),
        label: geminiOnly ? "Disabled" : secondaryInfo?.providerName || secStatus.label,
        model: geminiOnly ? null : effectiveSecId === secId ? secStatus.model : secondaryInfo?.modelId ?? null,
        reason: geminiOnly
          ? "Disabled in Gemini-only SINGLE_PROVIDER mode"
          : secHealth?.failureReason || (effectiveSecId === secId ? secStatus.reason : secondaryInfo?.reason ?? null),
        configurationStatus: geminiOnly ? "NOT_CONFIGURED" : secondaryInfo?.configurationStatus || secStatus.state,
        runtimeHealth: geminiOnly ? "UNAVAILABLE" : secHealth?.state || (effectiveSecId === secId ? secStatus.state : secondaryInfo?.runtimeHealth ?? "NOT_CONFIGURED"),
        latencyMs: geminiOnly ? null : secHealth?.latencyMs ?? null,
        lastSuccessfulInferenceAt: geminiOnly ? null : secHealth?.lastSuccessfulInferenceAt ?? null,
        lastError: geminiOnly ? null : secHealth?.lastError ? redactSecrets(secHealth.lastError) : null,
        consensusParticipation: geminiOnly ? "excluded" : secondaryInfo?.consensusParticipation || "secondary",
        operatingMode,
      },
      allProviders,
      requiredProviders,
      approvedProviders,
      minProviders: geminiOnly ? 1 : this.s.min_providers,
      consensusEnabled,
      operatingMode,
      consensusMode,
      singleProviderFallbackEnabled: geminiOnly ? false : this.s.consensus_single_provider_fallback_enabled,
      consensusNote,
    };
  }

  private updateProviderHealth(result: ProviderForecastInput): void {
    const adapter = this.providerRegistry?.getAdapter(result.provider);
    if (adapter) {
      const outcomeStatus: "ok" | "error" | "timeout" | "unavailable" | "invalid" =
        result.status === "ok"
          ? "ok"
          : result.status === "unavailable"
            ? "unavailable"
            : result.status === "timeout"
              ? "timeout"
              : result.status === "invalid"
                ? "invalid"
                : "error";
      const rec = adapter.recordOutcome({
        status: outcomeStatus,
        latencyMs: result.latencyMs,
        error: result.error ? redactSecrets(result.error) : null,
      });
      this.syncProviderHealthFromRegistry();
      this.persistProviderHealth(rec, "consensus_inference");
      return;
    }
    const cur =
      this.providerHealth[result.provider] ||
      (this.providerHealth[result.provider] = {
        status: "unavailable",
        state: "NOT_VERIFIED",
        lastSuccessAt: null,
        lastFailureAt: null,
        lastError: null,
        lastLatencyMs: null,
        consecutiveFailures: 0,
        totalRequests: 0,
        totalSuccesses: 0,
        totalFailures: 0,
      });
    cur.totalRequests += 1;
    cur.lastLatencyMs = result.latencyMs;
    if (result.status === "ok") {
      cur.totalSuccesses += 1;
      cur.consecutiveFailures = 0;
      cur.lastSuccessAt = Date.now();
      cur.lastError = null;
      cur.status = "ok";
      cur.state = "AVAILABLE";
    } else if (result.status === "unavailable") {
      cur.lastFailureAt = Date.now();
      cur.lastError = redactSecrets(result.error || `${result.provider} unavailable`);
      cur.status = "unavailable";
      cur.state = "UNAVAILABLE";
    } else {
      cur.totalFailures += 1;
      cur.consecutiveFailures += 1;
      cur.lastFailureAt = Date.now();
      cur.lastError = redactSecrets(result.error || `provider ${result.status}`);
      cur.status = cur.consecutiveFailures >= 3 ? "error" : "degraded";
      cur.state = cur.consecutiveFailures >= 3 ? "ERROR" : "DEGRADED";
    }
  }

  /**
   * Compute out-of-sample per-(providerId, modelId) empirical reliability from chronologically
   * ordered historical labelled decisions (never uses future outcomes or combines models/providers).
   */
  getProviderReliabilityStats(cutoffTs?: number): Record<string, ProviderReliabilityStats> {
    const observations: ProviderOutcomeObservation[] = [];
    const chronological = [...this.decisions].reverse();
    const normalizeTsMs = (t: number) => (t > 1e12 ? t : t * 1000);
    const cutoffMs = cutoffTs != null && Number.isFinite(cutoffTs) ? normalizeTsMs(cutoffTs) : null;
    for (const d of chronological) {
      if (d.probe) continue;
      if (cutoffMs != null && normalizeTsMs(d.ts) > cutoffMs) continue;
      const lbl = d.label_json;
      if (!lbl) continue;
      const actualUpRaw =
        typeof lbl.direction_up === "boolean"
          ? lbl.direction_up
            ? 1
            : 0
          : lbl.direction_up === 1 || lbl.direction_up === 0
            ? lbl.direction_up
            : typeof lbl.direction === "boolean"
              ? lbl.direction
                ? 1
                : 0
              : lbl.long_bracket === "target_first"
                ? 1
                : lbl.long_bracket === "stop_first"
                  ? 0
                  : null;
      if (actualUpRaw == null) continue;
      const dj = d.decision_json || {};
      const regime = dj.strategy_regime || dj.regime || null;
      const pfList = Array.isArray(dj.provider_forecasts) ? dj.provider_forecasts : null;
      if (pfList && pfList.length > 0) {
        for (const pf of pfList) {
          const prov = String(pf?.provider || "").trim();
          if (!prov) continue;
          const modelId = typeof pf?.model === "string" && pf.model.trim() ? pf.model.trim() : null;
          const responded = pf.status === "ok" && typeof pf.p_up === "number" && Number.isFinite(pf.p_up);
          const dir = String(pf.direction || "").toLowerCase();
          const predictedSide: "long" | "short" | "flat" =
            dir === "long" ? "long" : dir === "short" ? "short" : "flat";
          const sideWon: 0 | 1 | undefined =
            predictedSide === "long" && lbl.long_bracket
              ? lbl.long_bracket === "target_first"
                ? 1
                : lbl.long_bracket === "stop_first"
                  ? 0
                  : undefined
              : predictedSide === "short" && lbl.short_bracket
                ? lbl.short_bracket === "target_first"
                  ? 1
                  : lbl.short_bracket === "stop_first"
                    ? 0
                    : undefined
                : undefined;
          const sigC = dj.signal_contract as SignalContract | undefined;
          observations.push({
            provider: prov,
            modelId,
            predictedPUp: responded ? pf.p_up : NaN,
            actualUp: actualUpRaw as 0 | 1,
            predictedSide,
            sideWon,
            responded,
            ts: d.ts,
            marketRegime: regime,
            horizonMin: d.horizon_min ?? null,
            symbol: d.symbol,
            marketType: sigC?.marketType || this.s.market_type || "futures",
            strategyId: sigC?.strategyId || dj.strategy_id || null,
          });
        }
      } else if (d.model_provider && typeof dj.p_up_raw === "number" && Number.isFinite(dj.p_up_raw)) {
        const predictedSide: "long" | "short" | "flat" =
          d.action === "long" || d.action === "short" ? d.action : "flat";
        const modelId =
          typeof (d.model_meta_json as any)?.actual_model === "string" && (d.model_meta_json as any).actual_model.trim()
            ? String((d.model_meta_json as any).actual_model).trim()
            : null;
        const sigC = dj.signal_contract as SignalContract | undefined;
        observations.push({
          provider: d.model_provider,
          modelId,
          predictedPUp: dj.p_up_raw,
          actualUp: actualUpRaw as 0 | 1,
          predictedSide,
          responded: true,
          ts: d.ts,
          marketRegime: regime,
          horizonMin: d.horizon_min ?? null,
          symbol: d.symbol,
          marketType: sigC?.marketType || this.s.market_type || "futures",
          strategyId: sigC?.strategyId || dj.strategy_id || null,
        });
      }
    }
    return computeProviderReliability(observations, this.s.consensus_min_calibration_samples, cutoffTs);
  }

  getProviderCapabilities() {
    const plat = detectPlatformCapabilities();
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    return {
      ...plat,
      geminiOnlyMode: geminiOnly,
      providerIds: (geminiOnly ? ["gemini"] : ["gemini", "openai_compatible", "apple_bridge", "apple"]) as AIProviderId[],
      inactiveProviderIds: geminiOnly ? (["openai_compatible", "apple_bridge", "apple"] as AIProviderId[]) : ([] as AIProviderId[]),
      operatingModes: (geminiOnly
        ? ["SINGLE_PROVIDER"]
        : ["DUAL_PROVIDER_REQUIRED", "ADAPTIVE_PROVIDER", "SINGLE_PROVIDER"]) as CanonicalOperatingMode[],
      securityPolicy: {
        httpsRequiredForRemote: true,
        localOptInRequiredForLoopbackOrPrivate: true,
        cloudMetadataBlocked: true,
        dnsRebindingProtected: true,
        redirectsBlocked: true,
      },
    };
  }

  getProvidersSnapshot() {
    this.syncProviderHealthFromRegistry();
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const calibration = this.getProviderReliabilityStats();
    const primaryId = geminiOnly ? "gemini" : this.s.primary_provider || "gemini";
    const secondaryId = this.s.resolveSecondaryProvider();
    const operatingMode = geminiOnly ? "SINGLE_PROVIDER" : this.s.operating_mode;
    const allAdapters = this.providerRegistry.listAdapters();
    const geminiAdapter = this.providerRegistry.getAdapter("gemini");
    const geminiIdentity = geminiAdapter?.getIdentity();
    const geminiHealth = geminiAdapter?.getHealth() ?? null;
    const geminiModelId = geminiIdentity?.modelId || this.s.getModelId("gemini");
    const geminiCalKey = `gemini::${String(geminiModelId || "").trim().toLowerCase()}`;
    const geminiCal = calibration[geminiCalKey] ?? null;
    const minCalSamples = this.s.consensus_min_calibration_samples;
    const calibrationStatus = {
      providerId: "gemini",
      modelId: geminiModelId,
      calibrationKey: geminiCalKey,
      status: geminiCal?.status || "insufficient_evidence",
      calibrated: Boolean(geminiCal?.calibrated),
      sufficient: Boolean(geminiCal?.calibrated && geminiCal.status === "sufficient"),
      sampleSize: geminiCal?.sampleSize ?? 0,
      minRequired: minCalSamples,
      requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
      message:
        geminiCal?.calibrated && geminiCal.status === "sufficient"
          ? `Gemini (${geminiModelId}) calibrated (${geminiCal.sampleSize} samples)`
          : `Insufficient Gemini calibration data (${geminiCal?.sampleSize ?? 0}/${minCalSamples} samples) — raw probabilities are uncalibrated; safe-entry policy active`,
    };
    const providers = allAdapters
      .filter((ad) => !geminiOnly || ad.getIdentity().providerId === "gemini")
      .map((ad) => {
        const identity = ad.getIdentity();
        const configuration = ad.getConfigurationStatus();
        const health = ad.getHealth();
        const calKey = `${identity.providerId}::${String(identity.modelId || "").trim().toLowerCase()}`;
        const cal = calibration[calKey] ?? calibration[identity.providerId] ?? null;
        return {
          identity,
          configuration,
          health,
          role:
            identity.providerId === primaryId
              ? "primary"
              : operatingMode !== "SINGLE_PROVIDER" && identity.providerId === secondaryId
                ? "secondary"
                : this.s.approved_providers.includes(identity.providerId)
                  ? "approved"
                  : "standby",
          approved: geminiOnly ? identity.providerId === "gemini" : this.s.approved_providers.includes(identity.providerId),
          calibration: cal,
          endpointUrl:
            identity.providerId === "openai_compatible"
              ? this.s.secondary_ai_base_url && validateProviderHttpUrl(this.s.secondary_ai_base_url, { allowLocalEndpoint: true }).ok
                ? this.s.secondary_ai_base_url
                : ""
              : identity.providerId === "apple_bridge"
                ? this.s.apple_bridge_url && validateProviderHttpUrl(this.s.apple_bridge_url, { allowLocalEndpoint: true }).ok
                  ? this.s.apple_bridge_url
                  : ""
                : "",
          hasCredential: Boolean(this.s.getModelApiKey(identity.providerId)),
        };
      });
    return {
      geminiOnlyMode: geminiOnly,
      providerMode: operatingMode,
      operatingMode,
      consensusMode: geminiOnly ? "SINGLE_PROVIDER" : this.s.consensus_mode,
      activeProvider: primaryId,
      primaryProvider: primaryId,
      requiredProviderCount: geminiOnly ? 1 : this.s.min_providers,
      secondaryProviderEnabled: !geminiOnly && operatingMode !== "SINGLE_PROVIDER" && this.s.consensus_secondary_provider !== "disabled",
      appleIntelligenceEnabled: !geminiOnly && (primaryId === "apple" || secondaryId === "apple"),
      consensusEnabled: !geminiOnly && operatingMode !== "SINGLE_PROVIDER",
      secondaryProvider: geminiOnly ? "disabled" : secondaryId,
      secondaryMode: geminiOnly ? "disabled" : this.s.consensus_secondary_provider,
      approvedProviders: geminiOnly ? ["gemini"] : this.s.approved_providers,
      minProviders: geminiOnly ? 1 : this.s.min_providers,
      modelIdentity: geminiModelId,
      providerHealth: geminiHealth,
      lastSuccessfulInferenceAt: geminiHealth?.lastSuccessfulInferenceAt ?? null,
      lastInferenceFailureAt: geminiHealth?.lastFailureAt ?? null,
      lastInferenceError: geminiHealth?.lastError ? redactSecrets(geminiHealth.lastError) : null,
      calibrationStatus,
      allowSingleProviderLive: this.s.consensus_live_single_confirmed,
      requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
      minCalibrationSamples: minCalSamples,
      healthTtlS: this.s.health_ttl_s,
      timeoutS: this.s.consensus_timeout_s,
      isLiveVenue: this.s.venue === "binance",
      capabilities: this.getProviderCapabilities(),
      providers,
    };
  }

  getProviderHealthHistory(opts?: { providerId?: string | null; limit?: number }): ProviderHealthHistoryRow[] {
    return readProviderHealthHistoryDb(opts);
  }

  // ---- Phase 4 Signal Contract, Calibration, Attribution & Quality Monitoring APIs ----

  getSignals(opts?: { symbol?: string; lifecycleState?: string; strategyId?: string; limit?: number }) {
    return readSignalsDb(opts);
  }

  getSignalById(signalId: string) {
    const row = readSignalByIdDb(signalId);
    if (!row) return null;
    const outcomes = readSignalOutcomesDb({ signalId, limit: 10 });
    return { ...row, outcomes };
  }

  getSignalRejectionsReport(limit = 100) {
    const rows = readSignalsDb({ limit: Math.max(1, Math.min(500, limit * 2)) });
    const rejected = rows.filter(
      (r) =>
        r.lifecycle_state === "REJECTED" ||
        r.lifecycle_state === "INVALIDATED" ||
        r.lifecycle_state === "EXPIRED" ||
        r.authorization_status === "REJECTED"
    );
    const counts = new Map<string, number>();
    for (const r of rejected) {
      const reasons: string[] = Array.isArray(r.payload?.rejectionReasons) ? r.payload.rejectionReasons : [];
      for (const msg of reasons) {
        const key = String(msg).slice(0, 140);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return {
      total: rejected.length,
      topReasons: Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([reason, count]) => ({ reason, count })),
      rejections: rejected.slice(0, Math.max(1, Math.min(500, limit))),
    };
  }

  getSignalAttributionReport(limit = 100) {
    const outcomes = readSignalOutcomesDb({ limit });
    const byStrategy = new Map<string, { trades: number; netPnl: number; wins: number; correctForecasts: number; forecastChecked: number }>();
    for (const o of outcomes) {
      const key = o.strategy_id || "unassigned";
      const cur = byStrategy.get(key) ?? { trades: 0, netPnl: 0, wins: 0, correctForecasts: 0, forecastChecked: 0 };
      cur.trades++;
      cur.netPnl += Number(o.realized_net_pnl_usdt ?? 0);
      if (o.trade_profitable) cur.wins++;
      if (o.forecast_correct != null) {
        cur.forecastChecked++;
        if (o.forecast_correct) cur.correctForecasts++;
      }
      byStrategy.set(key, cur);
    }
    return {
      totalOutcomes: outcomes.length,
      outcomes,
      byStrategy: Array.from(byStrategy.entries()).map(([strategyId, v]) => ({
        strategyId,
        trades: v.trades,
        netPnlUsdt: roundTo(v.netPnl, 4),
        winRate: v.trades > 0 ? roundTo(v.wins / v.trades, 4) : null,
        forecastAccuracy: v.forecastChecked > 0 ? roundTo(v.correctForecasts / v.forecastChecked, 4) : null,
      })),
    };
  }

  getSignalCalibrationReport() {
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const samples: MulticlassCalibrationSample[] = [];
    const bySymbol = new Map<string, MulticlassCalibrationSample[]>();
    const byMarketType = new Map<string, MulticlassCalibrationSample[]>();
    const byHorizon = new Map<string, MulticlassCalibrationSample[]>();
    const byRegime = new Map<string, MulticlassCalibrationSample[]>();
    const byStrategy = new Map<string, MulticlassCalibrationSample[]>();
    const byModel = new Map<string, MulticlassCalibrationSample[]>();
    const bySegment = new Map<string, MulticlassCalibrationSample[]>();

    for (const d of this.decisions) {
      if (d.probe || !d.label_json || !d.decision_json) continue;
      const sampleProvider = String(d.model_meta_json?.actual_provider || d.model_provider || "unknown").trim().toLowerCase();
      // Never reuse Apple Intelligence or other non-Gemini calibration data in Gemini-only mode
      if (geminiOnly && sampleProvider !== "gemini") continue;
      const lbl = d.label_json;
      const dj = d.decision_json;
      const sig = dj.signal_contract as SignalContract | undefined;
      let actualClass: "UP" | "DOWN" | "NEUTRAL" | null = null;
      const neutralRetBandPct = Math.max(0.05, ((d.sl_bp || 20) / 100) * 0.25);
      if (
        typeof lbl.return_pct === "number" &&
        Math.abs(lbl.return_pct) <= neutralRetBandPct &&
        lbl.long_bracket === "neither" &&
        lbl.short_bracket === "neither"
      ) {
        actualClass = "NEUTRAL";
      } else if (lbl.direction_up === 1 || lbl.direction_up === true || lbl.direction === true) {
        actualClass = "UP";
      } else if (lbl.direction_up === 0 || lbl.direction_up === false || lbl.direction === false) {
        actualClass = "DOWN";
      } else if (lbl.long_bracket === "target_first") {
        actualClass = "UP";
      } else if (lbl.long_bracket === "stop_first") {
        actualClass = "DOWN";
      }
      if (!actualClass) continue;
      const pUp = sig?.probabilityUp ?? (typeof dj.p_up === "number" ? dj.p_up : null);
      if (pUp == null || !Number.isFinite(pUp)) continue;
      const pDown = sig?.probabilityDown ?? Math.max(0, 1 - pUp);
      const pNeutral = sig?.probabilityNeutral ?? 0;
      const horizonMin = sig?.forecastHorizon ?? d.horizon_min ?? 0;
      const marketRegime = String(sig?.marketRegime ?? dj.strategy_regime ?? dj.regime ?? "UNKNOWN");
      const strategyId = String(sig?.strategyId ?? dj.strategy_id ?? "unassigned");
      const marketType = String(sig?.marketType ?? this.s.market_type ?? "futures").toLowerCase();
      const sym = String(sig?.symbol ?? d.symbol ?? "UNKNOWN").toUpperCase();
      const modelId = String(d.model_meta_json?.actual_model || "unknown");
      const endTs = (lbl.resolved_ts ?? d.ts + horizonMin * 60) * 1000;
      const sample: MulticlassCalibrationSample = {
        ts: d.ts * 1000,
        endTs,
        probabilityUp: pUp,
        probabilityDown: pDown,
        probabilityNeutral: pNeutral,
        actualClass,
        provider: sampleProvider,
        model: modelId,
        symbol: sym,
        marketType,
        strategyId,
        marketRegime,
        horizonMin,
      };
      samples.push(sample);
      const hKey = `${horizonMin}m`;
      bySymbol.set(sym, [...(bySymbol.get(sym) ?? []), sample]);
      byMarketType.set(marketType, [...(byMarketType.get(marketType) ?? []), sample]);
      byHorizon.set(hKey, [...(byHorizon.get(hKey) ?? []), sample]);
      byRegime.set(marketRegime, [...(byRegime.get(marketRegime) ?? []), sample]);
      byStrategy.set(strategyId, [...(byStrategy.get(strategyId) ?? []), sample]);
      const mKey = `${sample.provider || "unknown"}::${sample.model || "unknown"}`;
      byModel.set(mKey, [...(byModel.get(mKey) ?? []), sample]);
      const segKey = makeCalibrationSegmentKey({
        provider: sample.provider || sampleProvider,
        modelId: sample.model,
        symbol: sym,
        marketType,
        horizonMin,
        marketRegime,
        strategyId,
      });
      bySegment.set(segKey, [...(bySegment.get(segKey) ?? []), sample]);
    }

    const minN = Math.max(5, this.s.consensus_min_calibration_samples || 20);
    const cutoffTs = Date.now();
    const overall = computeMulticlassCalibration(samples, { minSampleSize: minN, cutoffTs });
    const mapToReport = (m: Map<string, MulticlassCalibrationSample[]>) =>
      Object.fromEntries(
        Array.from(m.entries()).map(([k, rows]) => [k, computeMulticlassCalibration(rows, { minSampleSize: Math.min(10, minN), cutoffTs })])
      );
    const rawByProvider = this.getProviderReliabilityStats(cutoffTs);
    const byProvider = geminiOnly
      ? Object.fromEntries(Object.entries(rawByProvider).filter(([, st]) => st.providerId === "gemini"))
      : rawByProvider;
    const ready = overall.status === "SUFFICIENT";

    return {
      activeProvider: geminiOnly ? "gemini" : this.s.primary_provider,
      providerMode: geminiOnly ? "SINGLE_PROVIDER" : this.s.operating_mode,
      excludesOtherProviders: geminiOnly,
      progress: {
        collectedSamples: overall.sampleSize,
        requiredSamples: minN,
        ready,
        status: overall.status,
        safeEntryPolicyApplied: !ready,
        message: ready
          ? `Calibration ready (${overall.sampleSize}/${minN} Gemini samples)`
          : `Insufficient Gemini calibration data (${overall.sampleSize}/${minN} samples) — raw probabilities are uncalibrated; safe-entry policy active`,
      },
      overall,
      bySymbol: mapToReport(bySymbol),
      byMarketType: mapToReport(byMarketType),
      byHorizon: mapToReport(byHorizon),
      byRegime: mapToReport(byRegime),
      byStrategy: mapToReport(byStrategy),
      byModel: mapToReport(byModel),
      bySegment: mapToReport(bySegment),
      byProvider,
    };
  }

  getSignalPerformanceReport() {
    const outcomes = readSignalOutcomesDb({ limit: 500 });
    const summarize = (rows: typeof outcomes) => {
      const rs = rows.map((r) => r.realized_r).filter((v): v is number => v != null && Number.isFinite(v));
      const wins = rs.filter((r) => r > 0);
      const losses = rs.filter((r) => r < 0);
      const sumW = wins.reduce((a, b) => a + b, 0);
      const sumL = Math.abs(losses.reduce((a, b) => a + b, 0));
      const mean = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null;
      const variance = rs.length > 1 && mean != null ? rs.reduce((a, r) => a + (r - mean) ** 2, 0) / (rs.length - 1) : 0;
      const std = Math.sqrt(variance);
      const downVar = rs.length ? rs.reduce((a, r) => a + Math.min(0, r) ** 2, 0) / rs.length : 0;
      const downStd = Math.sqrt(downVar);
      let eq = 0, peak = 0, maxDd = 0;
      for (const r of rs) {
        eq += r;
        if (eq > peak) peak = eq;
        maxDd = Math.max(maxDd, peak - eq);
      }
      const totalFees = rows.reduce((a, r) => a + Number(r.fees_usdt ?? 0), 0);
      const totalFunding = rows.reduce((a, r) => a + Number(r.funding_usdt ?? 0), 0);
      const totalNetPnl = rows.reduce((a, r) => a + Number(r.realized_net_pnl_usdt ?? 0), 0);
      const fcChecked = rows.filter((r) => r.forecast_correct != null);
      return {
        trades: rows.length,
        status: rs.length >= 20 ? "SUFFICIENT" : "INSUFFICIENT_EVIDENCE",
        netExpectancyR: mean != null ? roundTo(mean, 4) : null,
        profitFactor: sumL > 0 ? roundTo(sumW / sumL, 4) : null,
        winRate: rs.length ? roundTo(wins.length / rs.length, 4) : null,
        avgWinR: wins.length ? roundTo(sumW / wins.length, 4) : null,
        avgLossR: losses.length ? roundTo(-sumL / losses.length, 4) : null,
        maxDrawdownR: rs.length ? roundTo(maxDd, 4) : null,
        sharpeApprox: mean != null && std > 0 ? roundTo((mean / std) * Math.sqrt(252), 4) : null,
        sortinoApprox: mean != null && downStd > 0 ? roundTo((mean / downStd) * Math.sqrt(252), 4) : null,
        forecastAccuracy: fcChecked.length
          ? roundTo(fcChecked.filter((r) => r.forecast_correct).length / fcChecked.length, 4)
          : null,
        netPnlUsdt: roundTo(totalNetPnl, 4),
        feesUsdt: roundTo(totalFees, 4),
        fundingUsdt: roundTo(totalFunding, 4),
      };
    };

    const byHorizon: Record<string, ReturnType<typeof summarize>> = {};
    for (const o of outcomes) {
      const hk = o.horizon_min != null ? `${o.horizon_min}m` : "unknown";
      byHorizon[hk] = summarize(outcomes.filter((x) => (x.horizon_min != null ? `${x.horizon_min}m` : "unknown") === hk));
    }

    return {
      portfolio: summarize(outcomes),
      long: summarize(outcomes.filter((r) => r.side === "long")),
      short: summarize(outcomes.filter((r) => r.side === "short")),
      byHorizon,
    };
  }

  getSignalQualityReport() {
    const rows = readSignalsDb({ limit: 200 });
    const cal = this.getSignalCalibrationReport();
    const outcomes = readSignalOutcomesDb({ limit: 100 });
    const slips = outcomes.map((o) => o.slippage_bp).filter((v): v is number => v != null && Number.isFinite(v));
    const avgSlippageBp = slips.length ? slips.reduce((a, b) => a + b, 0) / slips.length : null;
    return evaluateSignalQualityMonitoring({
      signals: rows.map((r) => ({
        direction: r.direction as SignalDecisionAction,
        proposedSide: (r.proposed_side === "long" || r.proposed_side === "short" ? r.proposed_side : "flat") as "long" | "short" | "flat",
        lifecycleState: r.lifecycle_state as SignalLifecycleState,
        rejectionReasons: Array.isArray(r.payload?.rejectionReasons) ? r.payload.rejectionReasons : [],
        forecastValidationStatus: r.validation_status as any,
      })),
      brierScore: cal.overall.brierScore,
      ece: cal.overall.ece,
      avgSlippageBp,
    });
  }

  getStrategiesPerformanceReport() {
    return {
      snapshots: this.getStrategyPerformanceSnapshots(),
      attribution: this.getSignalAttributionReport(200).byStrategy,
    };
  }

  getProvidersHealthSnapshot() {
    this.syncProviderHealthFromRegistry();
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const allHealth = this.providerRegistry.getAllHealth();
    const health = geminiOnly ? ({ gemini: allHealth.gemini } as typeof allHealth) : allHealth;
    const gemHealth = allHealth.gemini;
    return {
      geminiOnlyMode: geminiOnly,
      providerMode: geminiOnly ? "SINGLE_PROVIDER" : this.s.operating_mode,
      operatingMode: geminiOnly ? "SINGLE_PROVIDER" : this.s.operating_mode,
      consensusMode: geminiOnly ? "SINGLE_PROVIDER" : this.s.consensus_mode,
      activeProvider: geminiOnly ? "gemini" : this.s.primary_provider,
      primaryProvider: geminiOnly ? "gemini" : this.s.primary_provider,
      secondaryProvider: geminiOnly ? "disabled" : this.s.resolveSecondaryProvider(),
      secondaryProviderEnabled: !geminiOnly && this.s.operating_mode !== "SINGLE_PROVIDER",
      appleIntelligenceEnabled: !geminiOnly,
      modelIdentity: this.s.getModelId("gemini"),
      lastSuccessfulInferenceAt: gemHealth?.lastSuccessfulInferenceAt ?? null,
      lastInferenceFailureAt: gemHealth?.lastFailureAt ?? null,
      lastInferenceError: gemHealth?.lastError ? redactSecrets(gemHealth.lastError) : null,
      healthTtlS: this.s.health_ttl_s,
      capabilities: this.getProviderCapabilities(),
      health,
      history: readProviderHealthHistoryDb({
        providerId: geminiOnly ? "gemini" : undefined,
        limit: 50,
      }),
    };
  }

  async testProviderConnection(providerId: string): Promise<{ ok: boolean; providerId: AIProviderId; identity: any; configuration: any; health: ProviderHealthRecord }> {
    const clean = normalizeProviderId(providerId);
    if (!clean) throw new Error(`Unknown provider: ${providerId}`);
    if (this.s.gemini_only_mode && clean !== "gemini") {
      throw new Error(`Provider "${clean}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
    }
    const adapter = this.providerRegistry.getAdapter(clean)!;
    const health = await adapter.healthCheck({ refresh: true, timeoutMs: 8_000 });
    this.persistProviderHealth(health, "connectivity_check");
    this.syncProviderHealthFromRegistry();
    this.emit("settings", {});
    return {
      ok: Boolean(health.connectivityOk && health.modelAvailable !== false && health.state !== "ERROR" && health.state !== "PERMISSION_DENIED" && health.state !== "UNAVAILABLE"),
      providerId: clean,
      identity: adapter.getIdentity(),
      configuration: adapter.getConfigurationStatus(),
      health,
    };
  }

  async testProviderInference(providerId: string): Promise<TestInferenceResult> {
    const clean = normalizeProviderId(providerId);
    if (!clean) throw new Error(`Unknown provider: ${providerId}`);
    if (this.s.gemini_only_mode && clean !== "gemini") {
      throw new Error(`Provider "${clean}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
    }
    const adapter = this.providerRegistry.getAdapter(clean)!;
    const res = await adapter.testInference({
      timeoutMs: Math.max(5_000, Math.round((this.s.consensus_timeout_s || 20) * 1000)),
    });
    this.persistProviderHealth(res.health, "test_inference");
    this.syncProviderHealthFromRegistry();
    this.emit("event", this.recordEvent(
      res.ok ? "info" : "warn",
      "providers",
      res.ok
        ? `Provider ${res.providerName} (${res.modelId}) test inference passed in ${res.latencyMs}ms (isolated, no orders)`
        : `Provider ${res.providerName} (${res.modelId}) test inference failed: ${redactSecrets(res.error || "unknown error")}`
    ));
    this.emit("settings", {});
    return res;
  }

  getProviderCalibrationSummary(cutoffTs?: number) {
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const byKey = this.getProviderReliabilityStats(cutoffTs);
    const adapters = this.providerRegistry
      .listAdapters()
      .filter((ad) => !geminiOnly || ad.getIdentity().providerId === "gemini");
    const activeModels = adapters.map((ad) => {
      const id = ad.getIdentity();
      const k = `${id.providerId}::${String(id.modelId || "").trim().toLowerCase()}`;
      const st = byKey[k] ?? null;
      return {
        providerId: id.providerId,
        providerName: id.providerName,
        modelId: id.modelId,
        calibrationKey: k,
        calibrated: Boolean(st?.calibrated),
        status: st?.status || "insufficient_evidence",
        sampleSize: st?.sampleSize ?? 0,
        minRequired: this.s.consensus_min_calibration_samples,
        message: st?.calibrated
          ? `Calibrated (${st.sampleSize} samples)`
          : `Insufficient calibration data (${st?.sampleSize ?? 0}/${this.s.consensus_min_calibration_samples}) — raw probabilities uncalibrated; safe-entry policy active`,
        stats: st,
      };
    });
    const records = Object.values(byKey).filter((r) => !geminiOnly || r.providerId === "gemini");
    return {
      geminiOnlyMode: geminiOnly,
      activeProvider: geminiOnly ? "gemini" : this.s.primary_provider,
      minCalibrationSamples: this.s.consensus_min_calibration_samples,
      requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
      activeModels,
      records,
    };
  }

  getCurrentProviderConfigHash(): string {
    if (this.s.gemini_only_mode) {
      const geminiModel = this.dualProviderOverrides?.gemini?.model || this.s.getModelId("gemini");
      return computeProviderConfigHash({
        consensusMode: "SINGLE_PROVIDER",
        primaryProvider: "gemini",
        primaryModel: geminiModel,
        secondaryProvider: "disabled",
        secondaryModel: "",
        approvedProviders: ["gemini"],
        minProviders: 1,
        requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
      });
    }
    const prim = this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
    const sec = this.s.resolveSecondaryProvider();
    const primModel = this.dualProviderOverrides?.[prim]?.model || this.s.getModelId(prim);
    const secModel = this.dualProviderOverrides?.[sec]?.model || this.s.getModelId(sec);
    return computeProviderConfigHash({
      consensusMode: this.s.consensus_mode,
      primaryProvider: prim,
      primaryModel: primModel,
      secondaryProvider: sec,
      secondaryModel: secModel,
      approvedProviders: this.s.approved_providers,
      minProviders: this.s.min_providers,
      requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
    });
  }

  recordMarketSnapshot(
    symbol: string,
    snapshotId: string,
    opts?: { capturedAtMs?: number; latestClosedBarTsMs?: number; decisionTf?: string; skipRevalidation?: boolean }
  ): void {
    const tf = opts?.decisionTf || this.s.decision_tf;
    const st = this.store.state[symbol];
    const bars = st?.closedBars(tf) || [];
    const barTs = opts?.latestClosedBarTsMs ?? (bars.length ? Number(bars[bars.length - 1].t || 0) : 0);
    this.liveMarketSnapshots.set(symbol, {
      snapshotId,
      capturedAtMs: opts?.capturedAtMs ?? Date.now(),
      latestClosedBarTsMs: barTs,
      decisionTf: tf,
    });
    if (!opts?.skipRevalidation) {
      this.revalidateActiveSignals(`market snapshot updated (${snapshotId})`, symbol);
    }
  }

  getCurrentMarketSnapshotMeta(symbol: string): {
    snapshotId: string | null;
    capturedAtMs: number | null;
    latestClosedBarTsMs: number;
  } {
    const tracked = this.liveMarketSnapshots.get(symbol);
    const st = this.store.state[symbol];
    const tf = tracked?.decisionTf || this.s.decision_tf;
    const bars = st?.closedBars(tf) || [];
    const latestClosedBarTsMs = bars.length ? Number(bars[bars.length - 1].t || 0) : 0;
    if (tracked) {
      if (tracked.latestClosedBarTsMs > 0 && latestClosedBarTsMs > tracked.latestClosedBarTsMs) {
        return {
          snapshotId: `snap-${this.run.id}-${symbol}-${latestClosedBarTsMs}`,
          capturedAtMs: tracked.capturedAtMs,
          latestClosedBarTsMs,
        };
      }
      return {
        snapshotId: tracked.snapshotId,
        capturedAtMs: tracked.capturedAtMs,
        latestClosedBarTsMs,
      };
    }
    return {
      snapshotId: null,
      capturedAtMs: null,
      latestClosedBarTsMs,
    };
  }

  revalidateActiveSignals(
    reasonContext = "context_change",
    onlySymbol?: string
  ): { invalidatedIds: string[]; expiredIds: string[] } {
    const invalidatedIds: string[] = [];
    const expiredIds: string[] = [];
    try {
      const activeRows = readSignalsDb({
        ...(onlySymbol ? { symbol: onlySymbol } : {}),
        lifecycleState: "APPROVED",
        limit: 100,
      });
      const nowMs = Date.now();
      const curCfgHash = this.getCurrentProviderConfigHash();
      const maxSnapshotAgeMs = Math.max(1000, (this.s.signal_max_age_s || 60) * 1000);
      for (const row of activeRows) {
        const sc = row.payload as Partial<SignalContract> | undefined;
        if (!sc || !sc.signalId) continue;
        const liveStrat = sc.strategyId ? this.adaptiveStrategy.registry.get(sc.strategyId) : null;
        const curStratId = liveStrat ? liveStrat.strategy_id : (sc.strategyId ?? null);
        const curStratVer = liveStrat ? liveStrat.version : (sc.strategyVersion ?? null);
        const snapMeta = this.getCurrentMarketSnapshotMeta(row.symbol);
        const snapOriginMs =
          sc.snapshotTimestamp != null && Number.isFinite(sc.snapshotTimestamp)
            ? sc.snapshotTimestamp
            : (sc.forecastTimestamp ?? row.forecast_ts);
        const snapshotAgeMs = snapOriginMs > 0 ? Math.max(0, nowMs - snapOriginMs) : null;
        const inv = shouldInvalidateSignal({
          signal: {
            snapshotId: sc.snapshotId || row.snapshot_id,
            expiresAt: sc.expiresAt ?? row.expires_at ?? 0,
            strategyId: sc.strategyId ?? row.strategy_id ?? null,
            strategyVersion: sc.strategyVersion ?? row.strategy_version ?? null,
            marketRegime: sc.marketRegime ?? row.market_regime ?? "UNKNOWN",
            proposedSide: (sc.proposedSide ?? row.proposed_side ?? "flat") as "long" | "short" | "flat",
            expectedValue: sc.expectedValue ?? row.expected_value ?? null,
            riskMetadata: sc.riskMetadata ?? {
              slBp: 40, tpBp: 80, rewardRiskRatio: 2, requiredEdgeR: 0,
              rawEvLongR: null, rawEvShortR: null, adjEvLongR: null, adjEvShortR: null,
              costEntryBp: null, costTargetBp: null, costStopBp: null, costTimeBp: null,
              fundingCostBp: null, spreadBp: null, depth10Usd: null, tailSkewPenaltyR: null,
              riskScale: null, costUncertaintyBp: null,
            },
            providerConfigHash: sc.providerConfigHash ?? null,
            lifecycleState: row.lifecycle_state as SignalLifecycleState,
          },
          currentSnapshotId: snapMeta.snapshotId ?? undefined,
          snapshotAgeMs,
          maxSnapshotAgeMs,
          currentStrategyId: curStratId,
          currentStrategyVersion: curStratVer,
          currentProviderConfigHash: curCfgHash,
          riskConditionChanged: Boolean(this.haltedReason || this.reconciliationPending),
          nowMs,
        });
        if (inv.invalid) {
          const target = inv.targetState ?? "INVALIDATED";
          const allReasons = [`${reasonContext}: ${inv.reasons[0] || "invalidated"}`, ...inv.reasons];
          updateSignalLifecycleDb(row.signal_id, target, allReasons[0], {
            authorizationStatus: "REJECTED",
            reasons: inv.reasons,
          });
          const matchDec = this.decisions.find((d) => d.decision_json?.signal_id === row.signal_id);
          if (matchDec?.decision_json) {
            matchDec.decision_json.signal_lifecycle = target;
            if (matchDec.decision_json.signal_contract) {
              matchDec.decision_json.signal_contract.lifecycleState = target;
              matchDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
              matchDec.decision_json.signal_contract.rejectionReasons = Array.from(
                new Set([...(matchDec.decision_json.signal_contract.rejectionReasons || []), ...inv.reasons])
              );
            }
          }
          if (target === "EXPIRED") expiredIds.push(row.signal_id);
          else invalidatedIds.push(row.signal_id);
        }
      }
    } catch {
      // non-fatal background signal revalidation
    }
    return { invalidatedIds, expiredIds };
  }

  invalidateConsensusCaches(reason: string): void {
    this.lastConsensusBySymbol.clear();
    this.consensusInFlight.clear();
    this.validationEpoch += 1;
    this.validationCache.clear();
    this.revalidateActiveSignals(reason);
    this.emit("event", this.recordEvent("warn", "providers", `Invalidated cached consensus/forecasts: ${reason}`));
  }

  async updateProviderConfiguration(updates: Record<string, any>) {
    const openTrades = this.trades.some((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain");
    const unresolvedEmergencies = this.emergencyFailures.some((f) => !f.resolved);
    if (openTrades || unresolvedEmergencies) {
      throw new Error("Close open bot trades and resolve emergency failures before modifying provider configuration");
    }

    const prevModeCanonical = this.s.operating_mode;
    const prevPrimary = this.s.primary_provider;
    const prevSecondary = this.s.resolveSecondaryProvider();
    const prevModelId = this.s.getModelId(prevPrimary);
    const prevSecModel = this.s.secondary_ai_model;
    const prevSecUrl = this.s.secondary_ai_base_url;
    const prevBridgeUrl = this.s.apple_bridge_url;

    const nextModeRaw =
      updates.operating_mode !== undefined
        ? String(updates.operating_mode)
        : updates.consensus_mode !== undefined
          ? String(updates.consensus_mode)
          : this.s.consensus_mode;
    if (this.s.gemini_only_mode) {
      if (updates.operating_mode !== undefined || updates.consensus_mode !== undefined) {
        const reqMode = String(updates.operating_mode ?? updates.consensus_mode ?? "").trim().toUpperCase();
        if (reqMode && reqMode !== "SINGLE_PROVIDER" && reqMode !== "CONSENSUS_DISABLED") {
          throw new Error(`Operating mode "${reqMode}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
        }
      }
      if (updates.primary_provider !== undefined) {
        const reqPrim = normalizeProviderId(String(updates.primary_provider));
        if (reqPrim !== "gemini") {
          throw new Error(`Primary provider "${String(updates.primary_provider)}" is disabled in Gemini-only SINGLE_PROVIDER mode`);
        }
      }
      if (updates.secondary_mode !== undefined || updates.consensus_secondary_provider !== undefined) {
        const reqSec = String(updates.secondary_mode ?? updates.consensus_secondary_provider ?? "").trim().toLowerCase();
        if (reqSec && reqSec !== "disabled" && reqSec !== "none") {
          throw new Error(`Secondary provider "${reqSec}" cannot be activated in Gemini-only SINGLE_PROVIDER mode`);
        }
      }
      if (updates.min_providers !== undefined && Number(updates.min_providers) !== 1) {
        throw new Error("Required provider count is locked to 1 in Gemini-only SINGLE_PROVIDER mode");
      }
      if (Array.isArray(updates.approved_providers)) {
        const nonGemini = updates.approved_providers.filter((p: any) => normalizeProviderId(String(p)) !== "gemini");
        if (nonGemini.length > 0) {
          throw new Error(`Non-Gemini providers (${nonGemini.join(", ")}) cannot be approved in Gemini-only SINGLE_PROVIDER mode`);
        }
      }
    }

    const nextModeCanonical = this.s.gemini_only_mode ? "SINGLE_PROVIDER" : normalizeOperatingMode(nextModeRaw);
    const nextConsensusSetting = this.s.gemini_only_mode
      ? "SINGLE_PROVIDER"
      : nextModeRaw.trim().toUpperCase() === "SINGLE_PROVIDER_FALLBACK" || nextModeRaw.trim().toUpperCase() === "CONSENSUS_DISABLED"
        ? (nextModeRaw.trim().toUpperCase() as ConsensusModeSetting)
        : nextModeCanonical;

    const nextAllowSingleLive =
      updates.allow_single_provider_live !== undefined
        ? Boolean(updates.allow_single_provider_live)
        : updates.consensus_live_single_confirmed !== undefined
          ? Boolean(updates.consensus_live_single_confirmed)
          : this.s.consensus_live_single_confirmed;

    const isWeakeningMode =
      (prevModeCanonical === "DUAL_PROVIDER_REQUIRED" && nextModeCanonical !== "DUAL_PROVIDER_REQUIRED") ||
      (prevModeCanonical === "ADAPTIVE_PROVIDER" && nextModeCanonical === "SINGLE_PROVIDER") ||
      (!this.s.consensus_live_single_confirmed && nextAllowSingleLive);
    if (isWeakeningMode && updates.confirm_weaken_authorization !== true) {
      throw new Error(
        "Explicit confirmation (confirm_weaken_authorization=true) is required before weakening authorization or enabling single-provider live trading"
      );
    }

    const nextPrimary: AIProviderId = this.s.gemini_only_mode
      ? "gemini"
      : updates.primary_provider !== undefined
        ? normalizeProviderId(String(updates.primary_provider)) || (() => { throw new Error("Invalid primary_provider"); })()
        : this.s.primary_provider;

    const nextSecModeRaw = this.s.gemini_only_mode
      ? "disabled"
      : updates.secondary_mode !== undefined
        ? String(updates.secondary_mode).trim().toLowerCase()
        : updates.consensus_secondary_provider !== undefined
          ? String(updates.consensus_secondary_provider).trim().toLowerCase()
          : this.s.consensus_secondary_provider;
    if (!["disabled", "auto", "gemini", "apple", "openai_compatible", "apple_bridge"].includes(nextSecModeRaw)) {
      throw new Error(`Invalid secondary provider mode: ${nextSecModeRaw}`);
    }
    const nextSecMode = nextSecModeRaw as SecondaryProviderMode;

    if (nextModeCanonical === "DUAL_PROVIDER_REQUIRED" && nextSecMode !== "auto" && nextSecMode !== "disabled" && nextSecMode === nextPrimary) {
      throw new Error(`Primary provider (${nextPrimary}) and secondary provider (${nextSecMode}) must be distinct`);
    }

    const nextSecAllowLocal =
      updates.secondary_ai_allow_local !== undefined
        ? Boolean(updates.secondary_ai_allow_local)
        : this.s.secondary_ai_allow_local;
    const nextBridgeAllowLocal =
      updates.apple_bridge_allow_local !== undefined
        ? Boolean(updates.apple_bridge_allow_local)
        : this.s.apple_bridge_allow_local;

    const nextSecUrl =
      updates.secondary_ai_base_url !== undefined
        ? String(updates.secondary_ai_base_url || "").trim().replace(/\/+$/, "")
        : this.s.secondary_ai_base_url;
    if (nextSecUrl) {
      const check = await validateEndpointSecurity(nextSecUrl, { allowLocalEndpoint: nextSecAllowLocal });
      if (!check.ok) {
        throw new Error(`Invalid OpenAI-compatible URL: ${check.error}`);
      }
    }

    const nextBridgeUrl =
      updates.apple_bridge_url !== undefined
        ? String(updates.apple_bridge_url || "").trim().replace(/\/+$/, "")
        : this.s.apple_bridge_url;
    if (nextBridgeUrl) {
      const check = await validateEndpointSecurity(nextBridgeUrl, { allowLocalEndpoint: nextBridgeAllowLocal });
      if (!check.ok) {
        throw new Error(`Invalid Apple Bridge URL: ${check.error}`);
      }
    }

    const nextSecModel =
      updates.secondary_ai_model !== undefined
        ? String(updates.secondary_ai_model || "").trim()
        : this.s.secondary_ai_model;
    const nextGeminiModel =
      updates.gemini_model !== undefined
        ? String(updates.gemini_model || "").trim()
        : this.s.getModelId("gemini");

    const nextApproved: AIProviderId[] = Array.isArray(updates.approved_providers)
      ? Array.from(
          new Set(
            updates.approved_providers
              .map((p: any) => normalizeProviderId(String(p)))
              .filter((p: AIProviderId | null): p is AIProviderId => p !== null)
          )
        )
      : this.s.approved_providers;
    if (nextModeCanonical === "ADAPTIVE_PROVIDER" && nextApproved.length === 0) {
      throw new Error("ADAPTIVE_PROVIDER mode requires at least one explicitly approved provider");
    }

    const nextMinProviders = (() => {
      if (updates.min_providers === undefined) {
        return nextModeCanonical === "ADAPTIVE_PROVIDER"
          ? Math.max(1, Math.min(nextApproved.length || 1, this.s.min_providers))
          : this.s.min_providers;
      }
      const n = Number(updates.min_providers);
      if (!Number.isFinite(n)) {
        throw new Error("min_providers must be a finite number (1..4)");
      }
      const clamped = Math.max(1, Math.min(4, Math.trunc(n)));
      if (nextModeCanonical === "ADAPTIVE_PROVIDER" && clamped > nextApproved.length) {
        throw new Error(`min_providers (${clamped}) cannot exceed approved_providers (${nextApproved.length})`);
      }
      return clamped;
    })();

    const envUpdates: Record<string, string> = {
      CTB_CONSENSUS_MODE: nextConsensusSetting,
      CTB_PRIMARY_PROVIDER: nextPrimary,
      CTB_MODEL_PROVIDER: nextPrimary,
      CTB_CONSENSUS_SECONDARY_PROVIDER: nextSecMode,
      CTB_APPROVED_PROVIDERS: nextApproved.join(","),
      CTB_MIN_PROVIDERS: String(nextMinProviders),
      CTB_SECONDARY_AI_BASE_URL: nextSecUrl,
      CTB_SECONDARY_AI_MODEL: nextSecModel,
      CTB_SECONDARY_AI_ALLOW_LOCAL: nextSecAllowLocal ? "1" : "0",
      CTB_APPLE_BRIDGE_URL: nextBridgeUrl,
      CTB_APPLE_BRIDGE_ALLOW_LOCAL: nextBridgeAllowLocal ? "1" : "0",
      CTB_CONSENSUS_SINGLE_LIVE_CONFIRMED: nextAllowSingleLive ? "1" : "0",
    };
    if (nextGeminiModel) envUpdates.CTB_GEMINI_MODEL = nextGeminiModel;
    if (typeof updates.secondary_ai_api_key === "string" && updates.secondary_ai_api_key.trim()) {
      const k = updates.secondary_ai_api_key.trim();
      this.s.secondary_ai_api_key = k;
      envUpdates.CTB_SECONDARY_AI_API_KEY = k;
    }
    if (typeof updates.apple_bridge_token === "string" && updates.apple_bridge_token.trim()) {
      const tok = updates.apple_bridge_token.trim();
      this.s.apple_bridge_token = tok;
      envUpdates.CTB_APPLE_BRIDGE_TOKEN = tok;
    }
    if (updates.consensus_require_calibration_for_live !== undefined) {
      this.s.consensus_require_calibration_for_live = Boolean(updates.consensus_require_calibration_for_live);
      envUpdates.CTB_CONSENSUS_REQUIRE_CALIBRATION_FOR_LIVE = this.s.consensus_require_calibration_for_live ? "1" : "0";
    }
    if (updates.consensus_single_provider_fallback_enabled !== undefined) {
      this.s.consensus_single_provider_fallback_enabled = Boolean(updates.consensus_single_provider_fallback_enabled);
      envUpdates.CTB_CONSENSUS_SINGLE_PROVIDER_FALLBACK = this.s.consensus_single_provider_fallback_enabled ? "1" : "0";
    }

    this.s.consensus_mode = nextConsensusSetting;
    this.s.primary_provider = nextPrimary;
    this.s.model_provider = nextPrimary;
    this.s.consensus_secondary_provider = nextSecMode;
    this.s.approved_providers = nextApproved;
    this.s.min_providers = nextMinProviders;
    this.s.secondary_ai_base_url = nextSecUrl;
    this.s.secondary_ai_model = nextSecModel;
    this.s.secondary_ai_allow_local = nextSecAllowLocal;
    this.s.apple_bridge_url = nextBridgeUrl;
    this.s.apple_bridge_allow_local = nextBridgeAllowLocal;
    this.s.consensus_live_single_confirmed = nextAllowSingleLive;

    saveEnv(envUpdates);
    this.providerRegistry.dispose();
    this.providerRegistry = new ProviderRegistry(
      this.s,
      { healthTtlMs: Math.max(5_000, (this.s.health_ttl_s || 300) * 1000) },
      () => this.kairos
    );
    this.kairos = new ModelClient(this.s);
    this.hydrateProviderHealthFromDb();
    this.syncProviderHealthFromRegistry();

    const changedProviderOrModel =
      prevPrimary !== nextPrimary ||
      prevSecondary !== this.s.resolveSecondaryProvider() ||
      prevModelId !== this.s.getModelId(nextPrimary) ||
      prevSecModel !== nextSecModel ||
      prevSecUrl !== nextSecUrl ||
      prevBridgeUrl !== nextBridgeUrl ||
      prevModeCanonical !== nextModeCanonical;
    if (changedProviderOrModel) {
      this.invalidateConsensusCaches(`provider/mode switched (${prevModeCanonical} -> ${nextModeCanonical}, primary=${nextPrimary})`);
    }
    this.emit("settings", {});
    return { ok: true, ...this.getProvidersSnapshot() };
  }

  getConsensusSummary(symbol?: string, limit = 50) {
    const dbRows = readConsensusDb({ symbol, limit });
    const latestBySymbol: Record<string, ConsensusRecordDbRow> = {};
    for (const [sym, row] of this.lastConsensusBySymbol.entries()) {
      latestBySymbol[sym] = row;
    }
    for (const row of dbRows) {
      if (!latestBySymbol[row.symbol]) latestBySymbol[row.symbol] = row;
    }
    return {
      operatingMode: this.s.consensus_mode,
      canonicalMode: this.s.operating_mode,
      singleProviderFallbackEnabled: this.s.consensus_single_provider_fallback_enabled,
      maxProbDisagreement: this.s.consensus_max_prob_disagreement,
      maxEvDisagreementR: this.s.consensus_max_ev_disagreement_r,
      minCalibrationSamples: this.s.consensus_min_calibration_samples,
      requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
      secondaryProviderMode: this.s.consensus_secondary_provider,
      secondaryProvider: this.s.secondaryProviderStatus(),
      requiredProviders: this.s.operating_mode === "SINGLE_PROVIDER" ? [this.s.primary_provider] : [this.s.primary_provider, this.s.resolveSecondaryProvider()],
      timeoutS: this.s.consensus_timeout_s,
      providers: this.getNeuralCoreProviders(),
      health: this.providerHealth,
      reliability: this.getProviderReliabilityStats(),
      latestBySymbol,
      recentRecords: dbRows,
    };
  }

  getNeuralCoreSnapshot(symbol?: string | null): NeuralCoreSnapshot {
    return this.neuralCore.getSnapshot({
      symbol,
      engineActive: !this.haltedReason && !this.reconciliationPending,
      inflightSymbols: Array.from(this.inflight).sort(),
      providers: this.getNeuralCoreProviders(),
    });
  }

  emitNeural(input: Omit<NeuralCoreEvent, "eventId" | "seq"> & { eventId?: string }): NeuralCoreEvent | null {
    const ev = this.neuralCore.record(input);
    if (ev) this.emit("neural_core", ev);
    return ev;
  }

  startPrivateStream(): void {
    this.stopPrivateStream();
    const key = this.s.binance_api_key;
    const sec = this.s.binance_api_secret;
    if (!key || !sec) return;
    const stream = new BinancePrivateStream(key, sec, this.s.venue_spec, {
      onStatus: (connected: boolean, err?: string, health?: PrivateStreamHealth) => {
        this.privateStreamConnected = connected;
        this.privateStreamHealth = health || null;
        if (this.accountState) {
          this.accountState.private_stream = connected;
          this.accountState.private_stream_health = this.privateStreamHealth;
          this.emit("account", this.accountState);
        }
        if (err) {
          this.store.recordError("binance_private_ws", err);
          this.recordDiagnostic("ws", "warn", `Private stream: ${err}`);
        } else if (connected) {
          this.recordDiagnostic("ws", "info", `Binance ${this.s.venue} private stream connected`);
          this.emit("event", this.recordEvent("info", "private_ws", `Binance ${this.s.venue} private stream connected`));
          // Immediately re-seed positions/balances after connect or reconnect so partial ACCOUNT_UPDATEs cannot undercount uPnL.
          void this.syncAccount().catch((syncErr: any) => {
            this.recordDiagnostic("ws", "warn", `Private stream post-connect sync failed: ${String(syncErr?.message || syncErr)}`);
          });
        }
      },
      onDiagnostic: (source, msg, level = "warn") => {
        this.recordDiagnostic("ws", level === "error" ? "error" : level === "warn" ? "warn" : "info", `${source}: ${msg}`);
      },
      onWallet: (rows) => {
        const acct = rows[0];
        if (!acct || !this.accountState) return;
        const usdt = (acct.coin || []).find((c: any) => String(c.coin || "").toUpperCase() === "USDT");
        const pickFinite = (...vals: any[]): number | null => {
          for (const v of vals) {
            if (v === undefined || v === null || v === "") continue;
            const n = Number(v);
            if (Number.isFinite(n)) return n;
          }
          return null;
        };
        const equity = pickFinite(acct.totalEquity, usdt?.equity);
        const available = pickFinite(acct.totalAvailableBalance, usdt?.availableToWithdraw);
        const unrealized = pickFinite(acct.totalPerpUPL, usdt?.unrealisedPnl);
        this.accountState.wallet = {
          ...this.accountState.wallet,
          equity: equity ?? this.accountState.wallet.equity,
          available: available ?? this.accountState.wallet.available,
          unrealized_pnl: unrealized ?? this.accountState.wallet.unrealized_pnl,
        };
        this.accountState.last_sync = Date.now() / 1000;
        this.emit("account", this.accountState);
      },
      onExecution: (rows) => {
        this.handlePrivateExecution(rows);
      },
      onOrder: (rows) => {
        this.handlePrivateOrder(rows);
      },
      onPosition: (rows) => {
        if (!this.accountState) return;
        let syncNeeded = false;
        for (const p of rows) {
          const sym = String(p.symbol || "").toUpperCase();
          const size = Number(p.size || 0);
          if (size <= 0) {
            const pSide = p.positionSide === "LONG" ? "long" : p.positionSide === "SHORT" ? "short" : null;
            const hasLocal = this.trades.some(
              (t) => t.symbol === sym && t.status === "open" && (!pSide || t.side === pSide)
            );
            if (hasLocal) syncNeeded = true;
          } else if (size > 0) {
            const hasTracked = this.trades.some(
              (t) =>
                (t.status === "open" || t.status === "opening") &&
                this.matchesTradePosition(t, { symbol: sym, side: p.side, positionSide: p.positionSide })
            );
            if (!hasTracked) syncNeeded = true;
          }
        }
        if (syncNeeded) this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
      },
    });
    this.privateStream = stream;
    void stream.start();
  }

  handlePrivateExecution(rows: any[]): void {
    let shouldSync = false;
    const needProtection: TradeRecord[] = [];
    for (const ex of rows) {
      const sym = String(ex.symbol || "").toUpperCase();
      const oid = String(ex.orderId || "");
      const cid = String(ex.clientOrderId || "");
      const tid = String(ex.tradeId || "");
      const cumQty = Number(ex.execQty || 0);
      const lastQty = Number(ex.lastQty || 0);
      const lastPx = Number(ex.lastPrice || 0);
      const avgPx = Number(ex.execPrice || 0);
      const fee = Math.abs(Number(ex.execFee || 0));
      const feeAsset = String(ex.feeAsset || "USDT").toUpperCase();
      const isUsdFee = !feeAsset || ["USDT", "USDC", "BUSD", "FDUSD", "USD"].includes(feeAsset);
      const closedSize = Number(ex.closedSize || 0);
      const isClosingExec = Boolean(ex.reduceOnly) || closedSize > 0;
      const inferredEntrySide: "long" | "short" =
        ex.positionSide === "LONG"
          ? "long"
          : ex.positionSide === "SHORT"
            ? "short"
            : ex.side === "Buy"
              ? "long"
              : "short";

      const isEntryEligible = (t: TradeRecord) =>
        t.symbol === sym &&
        (t.status === "opening" ||
          (t.status === "open" &&
            (t.order_state === "partially_filled" || t.order_state === "new" || t.order_state === "submitting" || t.order_state === "uncertain")));

      let tr: TradeRecord | undefined;
      if (!isClosingExec) {
        tr = this.trades.find(
          (t) =>
            isEntryEligible(t) &&
            t.sl_order_id !== oid &&
            t.tp_order_id !== oid &&
            ((oid && t.order_id === oid) || (cid && t.client_order_id === cid))
        );
        if (!tr && !oid && !cid) {
          tr = this.trades.find((t) => t.status === "opening" && t.symbol === sym && t.side === inferredEntrySide && !t.order_id);
        }
      }

      if (tr && (cumQty > 0 || lastQty > 0)) {
        if (oid && !tr.order_id) tr.order_id = oid;
        if (!tr.entry_exec_keys) tr.entry_exec_keys = [];
        const execKey = tid ? `tid:${tid}` : `ex:${oid}:${ex.execType || ""}:${lastQty}:${cumQty}:${fee}`;
        const isDup = tr.entry_exec_keys.includes(execKey);

        if (!isDup) {
          tr.entry_exec_keys.push(execKey);
          const prevQty = tr.qty || 0;
          const nextQty = Math.max(prevQty, cumQty > 0 ? cumQty : prevQty + lastQty);
          if (avgPx > 0) {
            tr.entry_price = avgPx;
          } else if (lastPx > 0 && lastQty > 0 && nextQty > 0) {
            const prevCost = (tr.entry_price || lastPx) * prevQty;
            tr.entry_price = (prevCost + lastPx * lastQty) / nextQty;
          }
          tr.qty = nextQty;
          tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
          tr.risk_usd = tr.sl_price && tr.entry_price ? roundTo(tr.qty * Math.abs(tr.entry_price - tr.sl_price), 4) : tr.risk_usd;
          if (!tr.partial_closes?.length && !tr.partial_realized_pnl_usdt) tr.initial_risk_usd = tr.risk_usd;
          if (isUsdFee) {
            tr.ws_entry_fee = roundTo((tr.ws_entry_fee ?? 0) + fee, 6);
            tr.fees = roundTo(tr.ws_entry_fee, 4);
            tr.entry_fee = tr.fees;
          } else if (fee > 0) {
            this.recordDiagnostic(
              "order",
              "warn",
              `Non-USD entry fee ${fee} ${feeAsset} for ${sym} (${oid || cid}) not added to USDT fees`,
              sym
            );
          }
          tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
          if (tr.entry_price && tr.decision_price) {
            tr.entry_slip_bp = roundTo(
              ((tr.side === "long" ? tr.entry_price - tr.decision_price : tr.decision_price - tr.entry_price) / tr.decision_price) * 10000,
              2
            );
          }
          tr.status = "open";
          tr.order_state =
            ex.status === "Filled" || (tr.requested_qty > 0 && nextQty >= tr.requested_qty - 1e-9)
              ? "filled"
              : "partially_filled";
          tr.reconciled = true;
          const execDec = tr.decision_id != null ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
          const execSigId = String(tr.signal_id || execDec?.decision_json?.signal_id || execDec?.decision_json?.signal_contract?.signalId || "");
          if (execSigId && execDec?.decision_json?.signal_lifecycle !== "EXECUTED") {
            updateSignalLifecycleDb(execSigId, "EXECUTED", `ws ${ex.status} qty=${tr.qty} @ ${tr.entry_price}`);
            if (execDec?.decision_json) {
              execDec.decision_json.signal_lifecycle = "EXECUTED";
              if (execDec.decision_json.signal_contract) execDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
            }
          }
          this.recordDiagnostic("order", "info", `Order ${oid || cid} ${ex.status}: filled ${tr.qty} ${sym} @ ${tr.entry_price}`, sym);
          this.emit("trade", tr);
          this.scheduleSave();
          shouldSync = true;
          if (
            !tr.protection_verified &&
            !tr.sl_order_id &&
            this.privateClient &&
            !this.submittingTrades.has(tr.id) &&
            !this.protectionInFlight.has(tr.id) &&
            (tr.order_state === "filled" || tr.order_state === "partially_filled")
          ) {
            needProtection.push(tr);
          } else if (
            tr.protection_verified &&
            !tr.risk_breach &&
            !this.submittingTrades.has(tr.id) &&
            this.privateClient
          ) {
            void this.authorizePostFillRisk(tr, this.getInstrumentFilters(tr.symbol)).catch(() => {});
          }
        }
      } else if (closedSize > 0) {
        shouldSync = true;
      }
    }
    if (needProtection.length) {
      void Promise.allSettled(
        needProtection.map(async (pTr) => {
          await this.ensureTradeProtection(pTr);
          if (pTr.status === "open" && pTr.protection_verified && !pTr.risk_breach) {
            await this.authorizePostFillRisk(pTr, this.getInstrumentFilters(pTr.symbol)).catch(() => {});
          }
        })
      ).then(() => {
        if (shouldSync) {
          return this.syncAccount().catch((err: any) => {
            this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`);
          });
        }
      });
    } else if (shouldSync) {
      this.syncAccount().catch((err: any) => {
        this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`);
      });
    }
  }

  handlePrivateOrder(rows: any[]): void {
    let shouldSync = false;
    for (const o of rows) {
      const st = String(o.orderStatus || "");
      const oid = String(o.orderId || "");
      const spawnedOid = o.spawnedOrderId ? String(o.spawnedOrderId) : "";
      const cid = String(o.clientOrderId || "");
      const sym = String(o.symbol || "").toUpperCase();

      // Track child orderId spawned when an Algo SL/TP triggers so closed-trade reconciliation matches exact IDs
      if (o.isAlgo && spawnedOid && (st === "Triggered" || st === "Filled" || st === "New")) {
        const algoTr = this.trades.find(
          (t) =>
            t.symbol === sym &&
            (t.status === "open" || t.status === "closed") &&
            (this.orderIdMatches(oid, t.sl_order_id) || this.orderIdMatches(oid, t.tp_order_id))
        );
        if (algoTr) {
          if (this.orderIdMatches(oid, algoTr.sl_order_id)) {
            algoTr.sl_spawned_order_id = spawnedOid;
          } else if (this.orderIdMatches(oid, algoTr.tp_order_id)) {
            algoTr.tp_spawned_order_id = spawnedOid;
          }
          if (!algoTr.exit_order_ids) algoTr.exit_order_ids = [];
          if (!algoTr.exit_order_ids.includes(spawnedOid)) {
            algoTr.exit_order_ids.push(spawnedOid);
          }
          this.scheduleSave();
          if (st === "Triggered" || st === "Filled") shouldSync = true;
        }
      }

      // If a protective SL/TP order was cancelled or expired while its trade is open, sync/repair immediately
      if (st === "Cancelled" || st === "Rejected" || st === "Expired") {
        const protTr = this.trades.find(
          (t) =>
            t.symbol === sym &&
            t.status === "open" &&
            (this.orderIdMatches(oid, t.sl_order_id, t.sl_spawned_order_id) ||
              this.orderIdMatches(oid, t.tp_order_id, t.tp_spawned_order_id))
        );
        if (protTr) {
          if (this.orderIdMatches(oid, protTr.sl_order_id, protTr.sl_spawned_order_id)) protTr.sl_order_id = null;
          if (this.orderIdMatches(oid, protTr.tp_order_id, protTr.tp_spawned_order_id)) protTr.tp_order_id = null;
          protTr.protection_verified = false;
          this.recordDiagnostic("order", "warn", `Protective order ${oid} (${sym}) ${st}; verifying position protection`, sym);
          shouldSync = true;
          continue;
        }
      }

      if (st === "Filled" || st === "PartiallyFilled" || st === "Cancelled" || st === "Rejected" || st === "Expired") {
        const tr = this.trades.find(
          (t) =>
            t.symbol === sym &&
            t.sl_order_id !== oid &&
            t.tp_order_id !== oid &&
            ((oid && t.order_id === oid) || (cid && t.client_order_id === cid)) &&
            (t.status === "opening" ||
              (t.status === "open" &&
                (t.order_state === "partially_filled" || t.order_state === "new" || t.order_state === "submitting" || t.order_state === "uncertain")))
        );
        if (!tr) continue;
        if (oid && !tr.order_id) tr.order_id = oid;
        const cumQty = Math.max(Number(o.cumExecQty || 0), tr.qty || 0);
        if ((st === "Cancelled" || st === "Rejected" || st === "Expired") && cumQty === 0) {
          const tmr = this.makerTimers.get(tr.id);
          if (tmr) {
            clearTimeout(tmr);
            this.makerTimers.delete(tr.id);
          }
          if (
            tr.entry_mode === "maker" &&
            this.s.maker_fallback_taker &&
            tr.ev_r != null &&
            tr.ev_r >= this.s.min_edge_r &&
            !this.makerReconciling.has(tr.id) &&
            !this.stopped
          ) {
            void this.reconcileMakerEntry(tr).catch((err) => {
              this.recordDiagnostic("order", "error", `Maker WS fallback reconciliation failed for ${tr.symbol}: ${String(err?.message || err)}`, tr.symbol);
            });
            continue;
          }
          tr.status = "unfilled";
          tr.order_state = st.toLowerCase() as any;
          tr.closed_ts = Date.now() / 1000;
          tr.close_reason = st.toLowerCase();
          tr.qty = 0;
          tr.fees = 0;
          tr.reconciled = true;
          const wsDec = tr.decision_id ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
          const wsSigId = String(tr.signal_id || wsDec?.decision_json?.signal_id || wsDec?.decision_json?.signal_contract?.signalId || "");
          if (wsSigId) {
            const targetState: SignalLifecycleState =
              st === "Expired" ? "EXPIRED" : st === "Cancelled" ? "CANCELLED" : "REJECTED";
            updateSignalLifecycleDb(wsSigId, targetState, `ws order ${st}: ${o.rejectReason || tr.symbol}`, {
              authorizationStatus: "REJECTED",
            });
            if (wsDec?.decision_json) {
              wsDec.decision_json.signal_lifecycle = targetState;
              if (wsDec.decision_json.signal_contract) {
                wsDec.decision_json.signal_contract.lifecycleState = targetState;
                wsDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
              }
            }
          }
          this.recordDiagnostic("order", st === "Rejected" ? "error" : "warn", `Order ${oid} ${st}: ${o.rejectReason || tr.symbol}`, tr.symbol);
          this.emit("trade", tr);
          this.scheduleSave(true);
        } else if (cumQty > 0 && (st === "Cancelled" || st === "Expired")) {
          // Partially filled before cancel/expiry -> lock filled quantity and ensure/verify protective orders
          tr.status = "open";
          tr.order_state = st.toLowerCase() as any;
          tr.qty = cumQty;
          if (Number(o.avgPrice) > 0) tr.entry_price = Number(o.avgPrice);
          tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
          tr.risk_usd = tr.sl_price && tr.entry_price ? roundTo(tr.qty * Math.abs(tr.entry_price - tr.sl_price), 4) : tr.risk_usd;
          if (!tr.partial_closes?.length && !tr.partial_realized_pnl_usdt) tr.initial_risk_usd = tr.risk_usd;
          tr.reconciled = true;
          const wsPartDec = tr.decision_id != null ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
          const wsPartSigId = String(tr.signal_id || wsPartDec?.decision_json?.signal_id || wsPartDec?.decision_json?.signal_contract?.signalId || "");
          if (wsPartSigId && wsPartDec?.decision_json?.signal_lifecycle !== "EXECUTED") {
            updateSignalLifecycleDb(wsPartSigId, "EXECUTED", `ws ${st} partial fill qty=${cumQty} @ ${tr.entry_price}`);
            if (wsPartDec?.decision_json) {
              wsPartDec.decision_json.signal_lifecycle = "EXECUTED";
              if (wsPartDec.decision_json.signal_contract) wsPartDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
            }
          }
          const tmr = this.makerTimers.get(tr.id);
          if (tmr) {
            clearTimeout(tmr);
            this.makerTimers.delete(tr.id);
          }
          this.recordDiagnostic("order", "warn", `Order ${oid} ${st} with partial fill ${cumQty}; verifying SL/TP protection`, tr.symbol);
          this.emit("trade", tr);
          this.scheduleSave(true);
          if (this.privateClient && !tr.protection_verified) {
            void this.ensureTradeProtection(tr)
              .then(() => {
                if (tr.status === "open" && tr.protection_verified && !tr.risk_breach) {
                  return this.authorizePostFillRisk(tr, this.getInstrumentFilters(tr.symbol));
                }
              })
              .catch(() => {});
          } else if (this.privateClient && tr.protection_verified && !tr.risk_breach) {
            void this.authorizePostFillRisk(tr, this.getInstrumentFilters(tr.symbol)).catch(() => {});
          }
          shouldSync = true;
        }
      }
    }
    if (shouldSync) this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
  }

  stopPrivateStream(): void {
    this.privateStreamConnected = false;
    this.privateStreamHealth = null;
    if (this.privateStream) {
      this.privateStream.stop();
      this.privateStream = null;
    }
  }

  async start(): Promise<void> {
    this.stopped = false;
    const rateCeiling = this.s.model_spec.maxRph;
    if (rateCeiling != null && this.s.kairos_max_requests_per_hour > rateCeiling) {
      this.recordDiagnostic(
        "model",
        "warn",
        `Model budget ${this.s.kairos_max_requests_per_hour}/h is above the ~${rateCeiling}/h that the ${this.s.model_spec.label} free tier can sustain; expect 429 errors unless the key is paid.`
      );
    }

    this.feed.warmup().then(() => {
      for (const sym of this.s.symbols) this.updatePreview(sym);
      this.recordEvent("info", "warmup", `Warmed up historical bars for ${this.s.symbols.length} symbols`);
    }).catch((err) => {
      this.recordDiagnostic("market_data", "error", `Warmup error: ${String(err?.message || err)}`);
      this.recordEvent("error", "warmup", String(err?.message || err));
    });

    this.feed.start();
    this.context.start().then(() => {
      if (this.hasReadyAiProvider() && this.store.context.news.length) {
        this.analyzeLatestNews(5).catch(() => {});
      }
    }).catch(() => {});

    if (this.privateClient) {
      await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
      if (this.stopped) return;
      this.startPrivateStream();
    }
    if (this.stopped) return;

    this.timers.push(
      setInterval(() => {
        for (const sym of this.s.symbols) this.updatePreview(sym);
      }, 15_000)
    );

    this.timers.push(
      setInterval(() => {
        this.labelPendingDecisions();
        if (this.privateClient) this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
      }, 15_000)
    );

    this.timers.push(
      setInterval(() => {
        this.manageOpenTrades().catch(() => {});
      }, 2_000)
    );
  }

  stop(): void {
    this.stopped = true;
    this.feed.stop();
    this.context.stop();
    this.stopPrivateStream();
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const t of this.makerTimers.values()) clearTimeout(t);
    this.makerTimers.clear();
    if (this.newsFlushTimer) {
      clearTimeout(this.newsFlushTimer);
      this.newsFlushTimer = null;
    }
    this.persistence.flushNow();
  }

  private recentNewsForSymbol(symbol: string) {
    const cutoff = Date.now() / 1000 - 4 * 3600;
    const base = symbol.replace(/USDT$/i, "").toLowerCase();
    return this.newsForecasts.filter((nf) => {
      const ts = nf.published_ts || nf.analyzed_ts || 0;
      if (ts < cutoff) return false;
      if (nf.impact === "low") return false;
      const hits = (nf.affected_symbols || []).some((a: any) => a.symbol === symbol);
      const titleHit = String(nf.title || "").toLowerCase().includes(base);
      return hits || titleHit || (nf.affected_symbols || []).some((a: any) => a.symbol === "BTCUSDT" && nf.impact === "high");
    });
  }

  updatePreview(symbol: string): void {
    const st = this.store.state[symbol];
    if (!st) return;
    if (!st.closedBars(this.s.decision_tf).length) return;
    this.latest_state[symbol] = buildLiveState(st, this.store, this.s, this.recentNewsForSymbol(symbol));
  }

  private getInstrumentFilters(symbol: string): InstrumentFilters {
    return parseInstrumentFilters(this.store.state[symbol]?.instrument || {});
  }

  private async resolveLiveFilters(symbol: string): Promise<InstrumentFilters> {
    const existing = this.store.state[symbol]?.instrument;
    if (!existing?.filters?.length && this.privateClient && typeof (this.privateClient as any).resolveInstrumentFilters === "function") {
      try {
        const resolved = await (this.privateClient as any).resolveInstrumentFilters(symbol);
        if (resolved) return resolved;
      } catch {
        // fall through to store filters
      }
    }
    return this.getInstrumentFilters(symbol);
  }

  private orderIdMatches(candidateId: string | null | undefined, recordedId: string | null | undefined, spawnedId?: string | null): boolean {
    if (!candidateId) return false;
    const cand = String(candidateId);
    if (spawnedId && cand === String(spawnedId)) return true;
    if (!recordedId) return false;
    const rec = String(recordedId);
    if (cand === rec) return true;
    if (rec.startsWith("algo:") && cand === rec.slice(5)) return true;
    if (cand.startsWith("algo:") && cand.slice(5) === rec) return true;
    return false;
  }

  private sideToPositionSide(side: "long" | "short", dualSide = false): "BOTH" | "LONG" | "SHORT" {
    return dualSide ? (side === "long" ? "LONG" : "SHORT") : "BOTH";
  }

  private closingKey(symbol: string, side?: "long" | "short" | null): string {
    return `${symbol.toUpperCase()}:${side || "*"}`;
  }

  private isClosingSide(symbol: string, side?: "long" | "short" | null): boolean {
    const u = symbol.toUpperCase();
    if (this.closingSymbols.has(`${u}:*`) || this.closingSymbols.has(u)) return true;
    if (side) return this.closingSymbols.has(`${u}:${side}`);
    return this.closingSymbols.has(`${u}:long`) || this.closingSymbols.has(`${u}:short`);
  }

  private matchesTradePosition(
    t: Pick<TradeRecord, "symbol" | "side" | "position_side">,
    pos: { symbol?: string; side?: string; positionSide?: string }
  ): boolean {
    if (!pos || String(pos.symbol || "").toUpperCase() !== t.symbol) return false;
    const pSide = pos.side === "long" || pos.side === "short" ? pos.side : pos.positionSide === "LONG" ? "long" : pos.positionSide === "SHORT" ? "short" : null;
    if (pSide && t.side !== pSide) return false;
    if (pos.positionSide && pos.positionSide !== "BOTH" && t.position_side && t.position_side !== "BOTH") {
      return pos.positionSide === t.position_side;
    }
    return true;
  }

  private positionSideCompatible(t: Pick<TradeRecord, "side" | "position_side">, row: any): boolean {
    if (!row) return true;
    const rPs = String(row.positionSide || "").toUpperCase();
    if (rPs === "LONG" || rPs === "SHORT") {
      return (t.side === "long" && rPs === "LONG") || (t.side === "short" && rPs === "SHORT");
    }
    const rSide = String(row.side || "");
    if (rSide === "Buy" || rSide === "Sell") {
      // Closing side is opposite of position side
      return (t.side === "long" && rSide === "Sell") || (t.side === "short" && rSide === "Buy");
    }
    return true;
  }

  private recordEmergencyFailure(
    entry: Omit<EmergencyFailureRecord, "id" | "ts" | "resolved">
  ): EmergencyFailureRecord {
    const rec: EmergencyFailureRecord = {
      id: this.nextId.diag++,
      ts: Date.now() / 1000,
      ...entry,
      error: redactSecrets(entry.error).slice(0, 400),
      resolved: false,
    };
    this.emergencyFailures.unshift(rec);
    if (this.emergencyFailures.length > 100) this.emergencyFailures.pop();
    if (this.accountState) {
      this.accountState.emergency_failures = this.emergencyFailures.filter((f) => !f.resolved);
      this.emit("account", this.accountState);
    }
    return rec;
  }

  private resolveEmergencyFailuresForSide(symbol: string, side?: "long" | "short" | null) {
    const u = symbol.toUpperCase();
    let changed = false;
    for (const f of this.emergencyFailures) {
      if (!f.resolved && f.symbol === u && (!side || !f.side || f.side === side)) {
        f.resolved = true;
        changed = true;
      }
    }
    if (changed && this.accountState) {
      this.accountState.emergency_failures = this.emergencyFailures.filter((f) => !f.resolved);
    }
  }

  /** Merge several per-order closed-PnL rows (multi-order exits) into one synthetic row. */
  private mergeClosedRows(rows: any[]): any | null {
    const list = (rows || []).filter((r) => r && Number(r.exec_qty) > 0);
    if (!list.length) return rows?.length ? rows[0] : null;
    const orderIds = Array.from(new Set(list.map((r) => r.order_id).filter(Boolean).map(String)));
    if (list.length === 1) return { ...list[0], order_ids: orderIds };
    let qty = 0;
    let quote = 0;
    let pnl = 0;
    let fee = 0;
    let fills = 0;
    let updated = 0;
    for (const r of list) {
      const q = Number(r.exec_qty || 0);
      qty += q;
      quote += q * Number(r.exit_price || 0);
      pnl += Number(r.closed_pnl || 0);
      fee += Number(r.close_fee || 0);
      fills += Number(r.fill_count || 0);
      updated = Math.max(updated, Number(r.updated_ms || 0));
    }
    return {
      ...list[0],
      order_ids: orderIds,
      closed_pnl: pnl,
      close_fee: fee,
      exec_qty: qty,
      exit_price: qty > 0 ? quote / qty : list[0].exit_price,
      fill_count: fills || list[0].fill_count,
      updated_ms: updated,
    };
  }

  private recordClosedTradeSignalOutcome(t: TradeRecord, nowSec = Date.now() / 1000): void {
    // Link realized CLOSED trade outcome back to originating SignalContract cleanly,
    // separating 3-class forecast correctness from net realized trade profitability.
    try {
      const originDec = t.decision_id != null ? this.decisions.find((d) => d.id === t.decision_id) : undefined;
      const signalId = String(
        t.signal_id ||
          originDec?.decision_json?.signal_id ||
          originDec?.decision_json?.signal_contract?.signalId ||
          ""
      );
      if (signalId && t.status === "closed" && t.exit_price != null && Number.isFinite(t.exit_price)) {
        const sc = originDec?.decision_json?.signal_contract as SignalContract | undefined;
        const dbSig = sc ? null : readSignalByIdDb(signalId);
        const entryPx = Number(t.entry_price || t.decision_price || 0);
        const exitPx = Number(t.exit_price);
        const threeEval = evaluateThreeClassForecastOutcome({
          entryPrice: entryPx,
          exitPrice: exitPx,
          slBp: sc?.riskMetadata?.slBp ?? originDec?.sl_bp ?? 40,
          probabilityUp: sc?.probabilityUp ?? dbSig?.probability_up ?? originDec?.decision_json?.p_up ?? null,
          probabilityDown: sc?.probabilityDown ?? dbSig?.probability_down ?? null,
          probabilityNeutral: sc?.probabilityNeutral ?? dbSig?.probability_neutral ?? null,
          proposedSide: sc?.proposedSide ?? (dbSig?.proposed_side as "long" | "short" | "flat" | undefined) ?? t.side,
          horizonLabelReturnPct:
            typeof originDec?.label_json?.return_pct === "number" ? originDec.label_json.return_pct : null,
          horizonLabelDirectionUp:
            originDec?.label_json?.direction_up ?? originDec?.label_json?.direction ?? null,
        });
        const priceMovedUp = entryPx > 0 ? exitPx > entryPx : null;
        const dirCorrect =
          threeEval.directionalCorrect ??
          (priceMovedUp == null ? null : t.side === "long" ? priceMovedUp : !priceMovedUp);
        const forecastCorrect = threeEval.forecastCorrect ?? dirCorrect;
        const netPnl =
          t.pnl_usdt != null
            ? roundTo(Number(t.pnl_usdt) - Number(t.fees || 0) + Number(t.funding_usdt || 0), 4)
            : null;
        const tradeProfitable = netPnl != null ? netPnl > 0 : null;
        const slipBp =
          t.decision_price > 0 && entryPx > 0
            ? roundTo(((t.side === "long" ? entryPx - t.decision_price : t.decision_price - entryPx) / t.decision_price) * 10000, 2)
            : null;
        recordSignalOutcomeDb({
          signal_id: signalId,
          trade_id: t.id,
          symbol: t.symbol,
          strategy_id: t.strategy_id ?? originDec?.decision_json?.strategy_id ?? dbSig?.strategy_id ?? null,
          strategy_version: t.strategy_version ?? originDec?.decision_json?.strategy_version ?? dbSig?.strategy_version ?? null,
          side: t.side,
          horizon_min: t.horizon_min ?? originDec?.horizon_min ?? null,
          entry_price: entryPx || null,
          exit_price: exitPx,
          fees_usdt: t.fees != null ? roundTo(Number(t.fees), 4) : null,
          slippage_bp: slipBp,
          funding_usdt: t.funding_usdt != null ? roundTo(Number(t.funding_usdt), 4) : null,
          realized_net_pnl_usdt: netPnl,
          realized_r: t.r_multiple ?? null,
          outcome_label: t.close_reason || (tradeProfitable ? "win" : "loss"),
          forecast_correct: forecastCorrect,
          trade_profitable: tradeProfitable,
          eval_ts: Math.round((t.closed_ts || nowSec) * 1000),
          payload: {
            reconciled: t.reconciled,
            decision_id: t.decision_id,
            close_reason: t.close_reason,
            predicted_class: threeEval.predictedClass,
            actual_class: threeEval.actualClass,
            directional_correct: dirCorrect,
            brier_error: threeEval.brierError,
            log_loss: threeEval.logLoss,
            realized_return_pct: threeEval.realizedReturnPct,
          },
        });
        updateSignalLifecycleDb(signalId, "EXECUTED", `trade #${t.id} closed (${t.close_reason || "closed"})`);
        if (originDec?.decision_json) {
          originDec.decision_json.signal_lifecycle = "EXECUTED";
          if (originDec.decision_json.signal_contract) {
            originDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
          }
        }
      }
    } catch {
      // non-fatal outcome attribution
    }
  }

  private applyClosedTradeRow(
    t: TradeRecord,
    row: any,
    reasonFallback: string,
    nowSec: number,
    preserveCloseReason?: string | null
  ) {
    const lastPx = Number(this.store.state[t.symbol]?.ticker?.lastPrice || t.entry_price || t.decision_price);
    t.status = "closed";
    t.closed_ts = row?.updated_ms ? row.updated_ms / 1000 : (t.closed_ts || nowSec);
    if (preserveCloseReason && t.exit_price != null && Number.isFinite(t.exit_price) && t.exit_price > 0) {
      if (row?.exit_price && t.close_reason === "exchange_closed_unverified") {
        t.exit_price = row.exit_price;
      }
    } else {
      t.exit_price = row?.exit_price || lastPx;
    }
    const partialGross = Number(t.partial_realized_pnl_usdt ?? 0) || 0;
    const partialComm = Number(t.partial_commissions_usdt ?? 0) || 0;
    if (row) {
      const totalFees = roundTo((t.entry_fee ?? t.fees ?? 0) + partialComm + (row.close_fee || 0), 4);
      t.fees = totalFees;
      t.commissions_usdt = totalFees;
      t.gross_pnl_usdt = roundTo(Number(row.closed_pnl || 0) + partialGross, 4);
      t.pnl_usdt = t.gross_pnl_usdt;
      t.close_error = null;
      const mergedOrderIds = Array.from(
        new Set(
          [
            ...(Array.isArray(row.order_ids) ? row.order_ids : []),
            ...(row.order_id ? [row.order_id] : []),
          ]
            .filter(Boolean)
            .map(String)
        )
      );
      if (mergedOrderIds.length) {
        if (!t.exit_order_ids) t.exit_order_ids = [];
        for (const oid of mergedOrderIds) {
          if (!t.exit_order_ids.includes(oid)) t.exit_order_ids.push(oid);
        }
      }
    } else {
      t.gross_pnl_usdt = null;
      t.net_pnl_usdt = null;
      t.pnl_usdt = null;
      t.close_error = t.close_error || "No closed PnL row; accounting incomplete";
    }
    t.exit_fills = row?.fill_count || t.exit_fills || 1;
    t.realized_pnl = t.pnl_usdt;
    const fundingMap = attributeFundingFeesToTrades([t], this.riskState?.income_ledger || [], t.closed_ts || nowSec);
    if (row) {
      syncTradeFinancialFields(t, fundingMap.has(t.id) ? fundingMap.get(t.id)! : null);
    } else {
      if (fundingMap.has(t.id)) {
        t.funding_usdt = roundTo(fundingMap.get(t.id)!, 4);
      }
      t.r_multiple = null;
      t.r_mult = null;
    }
    t.reconciled = Boolean(row);
    if (preserveCloseReason) {
      t.close_reason = preserveCloseReason;
    } else if (row && row.order_id && this.orderIdMatches(row.order_id, t.tp_order_id, t.tp_spawned_order_id)) {
      t.close_reason = "target";
    } else if (row && row.order_id && this.orderIdMatches(row.order_id, t.sl_order_id, t.sl_spawned_order_id)) {
      t.close_reason = "stop";
    } else if (t.tp_price && t.exit_price && Math.abs(t.exit_price - t.tp_price) / t.tp_price < 0.002) {
      t.close_reason = "target";
    } else if (t.sl_price && t.exit_price && Math.abs(t.exit_price - t.sl_price) / t.sl_price < 0.002) {
      t.close_reason = "stop";
    } else {
      t.close_reason = reasonFallback;
    }
    this.recordClosedTradeSignalOutcome(t, nowSec);
    this.refreshStrategyEvaluations(true);
  }

  async reconcileWithExchange(
    wallet: { total: number; available: number; equity: number; unrealized_pnl: number; currency?: string },
    positions: any[],
    openOrders: any[],
    closedRows: any[],
    opts?: { exchangeSnapshotComplete?: boolean }
  ): Promise<{ reconciledAny: boolean; discrepancies: string[] }> {
    const snapshotComplete = opts?.exchangeSnapshotComplete !== false;
    const posByKey = new Map<string, any>();
    const posBySymList = new Map<string, any[]>();
    for (const p of positions) {
      const sym = String(p.symbol || "").toUpperCase();
      const side = p.side === "long" || p.side === "short" ? p.side : p.positionSide === "LONG" ? "long" : "short";
      posByKey.set(`${sym}:${side}`, p);
      const list = posBySymList.get(sym) || [];
      list.push(p);
      posBySymList.set(sym, list);
    }
    const openOrdersById = new Map<string, any>(openOrders.map((o: any) => [String(o.order_id || o.orderId || ""), o]));
    const now = Date.now() / 1000;
    const discrepancies: string[] = [];
    let reconciledAny = false;

    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const claimedExitOrderIds = new Set<string>();
    for (const ct of this.trades) {
      if (!this.isTradeOnVenue(ct, this.s.venue, runById)) continue;
      if (ct.status === "closed" && ct.reconciled) {
        for (const oid of [ct.sl_order_id, ct.sl_spawned_order_id, ct.tp_order_id, ct.tp_spawned_order_id, ...(ct.exit_order_ids || [])]) {
          if (oid) claimedExitOrderIds.add(String(oid));
        }
      }
    }

    const findMatchingClosedRow = (t: TradeRecord) => {
      const recordedPartialIds = new Set(
        (t.partial_closes || []).map((p) => String(p?.order_id || "")).filter(Boolean)
      );
      const exact = closedRows.filter(
        (r: any) =>
          Boolean(r.order_id) &&
          !recordedPartialIds.has(String(r.order_id)) &&
          (this.orderIdMatches(r.order_id, t.sl_order_id, t.sl_spawned_order_id) ||
            this.orderIdMatches(r.order_id, t.tp_order_id, t.tp_spawned_order_id) ||
            (Array.isArray(t.exit_order_ids) && t.exit_order_ids.includes(String(r.order_id))))
      );
      if (exact.length) return this.mergeClosedRows(exact);
      const minUpdatedMs =
        t.status === "closed" && t.closed_ts != null
          ? Math.max(t.opened_ts * 1000 - 15_000, t.closed_ts * 1000 - 120_000)
          : t.opened_ts * 1000 - 15_000;
      const fallbackRows = closedRows.filter(
        (r: any) =>
          String(r.symbol || "").toUpperCase() === t.symbol &&
          this.positionSideCompatible(t, r) &&
          Number(r.updated_ms || 0) >= minUpdatedMs &&
          Number(r.updated_ms || 0) <= now * 1000 + 15_000 &&
          (!r.order_id || (!recordedPartialIds.has(String(r.order_id)) && !claimedExitOrderIds.has(String(r.order_id))))
      );
      return fallbackRows.length ? this.mergeClosedRows(fallbackRows) : null;
    };

    for (const t of this.trades) {
      if (!this.isTradeOnVenue(t, this.s.venue, runById)) continue;
      if (t.status === "closed" && !t.reconciled) {
        if (t.closed_ts != null && now - t.closed_ts > 7 * 86400) continue;
        const backfillRow = findMatchingClosedRow(t);
        if (backfillRow) {
          const preservedReason =
            t.close_reason && t.close_reason !== "exchange_closed_unverified" ? t.close_reason : null;
          this.applyClosedTradeRow(t, backfillRow, preservedReason || "exchange", now, preservedReason);
          for (const oid of [
            ...(Array.isArray(backfillRow.order_ids) ? backfillRow.order_ids : []),
            ...(backfillRow.order_id ? [backfillRow.order_id] : []),
          ]) {
            if (oid) claimedExitOrderIds.add(String(oid));
          }
          reconciledAny = true;
          this.recordDiagnostic(
            "reconciliation",
            "info",
            `Backfilled delayed closed PnL row for ${t.symbol} #${t.id} (${t.pnl_usdt} USDT)`,
            t.symbol
          );
        }
        continue;
      }
      if (t.status !== "open" && t.status !== "opening") continue;
      const livePos = posByKey.get(`${t.symbol}:${t.side}`) || null;

      if (t.status === "opening") {
        if (livePos && livePos.size > 0) {
          // Do not absorb a pre-existing/manual position unless this trade's own
          // order shows a fill. t.qty carries fills already observed in-process.
          let confirmedFill = Number(t.qty || 0) > 0 || t.order_state === "partially_filled" || t.order_state === "filled";
          if (!confirmedFill && (t.order_id || t.client_order_id) && this.privateClient && typeof this.privateClient.getOrder === "function") {
            try {
              const ord = await this.privateClient.getOrder(t.symbol, {
                orderId: t.order_id || undefined,
                clientOrderId: t.client_order_id || undefined,
              });
              if (ord && (Number(ord.executed_qty || 0) > 0 || ord.status === "Filled" || ord.status === "PartiallyFilled")) {
                confirmedFill = true;
              }
            } catch {
              // Lookup failed: do not treat the position as this trade's fill
            }
          }
          const matchingOrdForFill =
            (t.order_id && openOrdersById.get(String(t.order_id))) ||
            openOrders.find(
              (o: any) => o.symbol === t.symbol && t.client_order_id && o.client_order_id === t.client_order_id
            );
          if (!confirmedFill && matchingOrdForFill && Number(matchingOrdForFill.executed_qty || 0) > 0) {
            confirmedFill = true;
          }
          if (!confirmedFill) {
            this.recordDiagnostic(
              "reconciliation",
              "warn",
              `Opening trade #${t.id} ${t.symbol} (${t.side}) not adopted: live position is not confirmed as this trade's fill`,
              t.symbol
            );
            continue;
          }
          if (!t.order_id && t.client_order_id && this.privateClient && typeof this.privateClient.getOrder === "function") {
            try {
              const ord = await this.privateClient.getOrder(t.symbol, { clientOrderId: t.client_order_id });
              if (ord?.order_id) t.order_id = ord.order_id;
            } catch {
              // Position exposure is already confirmed live; continue protecting it
            }
          }
          t.status = "open";
          if (!t.order_state || t.order_state === "submitting" || t.order_state === "uncertain" || t.order_state === "new") {
            t.order_state = t.requested_qty > 0 && livePos.size < t.requested_qty - 1e-9 ? "partially_filled" : "filled";
          }
          t.qty = livePos.size;
          if (livePos.entry_price > 0) t.entry_price = livePos.entry_price;
          t.notional = t.qty * (t.entry_price || t.decision_price);
          t.risk_usd = t.sl_price && t.entry_price ? roundTo(t.qty * Math.abs(t.entry_price - t.sl_price), 4) : t.risk_usd;
          if (!t.partial_closes?.length && !t.partial_realized_pnl_usdt) t.initial_risk_usd = t.risk_usd;
          t.close_error = null;
          t.reconciled = true;
          reconciledAny = true;
          this.recordDiagnostic("reconciliation", "info", `Opening trade #${t.id} ${t.symbol} (${t.side}) confirmed open (${t.qty} @ ${t.entry_price})`, t.symbol);
          // Fall through to protection verification / repair below!
        } else {
          // Check openOrders specifically matching order_id or client_order_id (and compatible side)
          const matchingOrd =
            (t.order_id && openOrdersById.get(String(t.order_id))) ||
            openOrders.find(
              (o: any) =>
                o.symbol === t.symbol &&
                t.client_order_id &&
                o.client_order_id === t.client_order_id
            );
          if (matchingOrd) {
            if (t.order_state === "uncertain" || t.order_state === "submitting") {
              t.order_id = matchingOrd.order_id || t.order_id;
              t.order_state = matchingOrd.executed_qty > 0 ? "partially_filled" : "new";
              reconciledAny = true;
            }
            // Restored trades have no in-process maker timer; time out stale resting
            // orders here so they cannot fill later without protection.
            if (now - t.opened_ts > Math.max(8, this.s.maker_wait_s + 5)) {
              await this.reconcileMakerEntry(t).catch((err) => {
                this.recordDiagnostic("order", "error", `Restored maker reconciliation failed for ${t.symbol}: ${String(err?.message || err)}`, t.symbol);
              });
              reconciledAny = true;
              continue;
            }
            continue; // Still resting on exchange
          }

          // Uncertain or stale opening trade: check authoritative exchange order state if privateClient supports getOrder
          const shouldLookupOrder =
            t.order_state === "uncertain" ||
            t.order_state === "submitting" ||
            this.reconciliationPending ||
            now - t.opened_ts > Math.max(8, this.s.maker_wait_s + 5);

          if (shouldLookupOrder && this.privateClient && typeof this.privateClient.getOrder === "function" && (t.client_order_id || t.order_id)) {
            try {
              const ord = await this.privateClient.getOrder(t.symbol, {
                orderId: t.order_id || undefined,
                clientOrderId: t.client_order_id || undefined,
              });
              if (ord) {
                t.order_id = ord.order_id || t.order_id;
                if (ord.status === "New" || ord.status === "PartiallyFilled") {
                  t.order_state = ord.status === "PartiallyFilled" ? "partially_filled" : "new";
                  if (ord.executed_qty > 0) t.qty = Math.max(t.qty || 0, ord.executed_qty);
                  reconciledAny = true;
                  continue;
                }
                if (ord.executed_qty > 0) {
                  // Order filled/partially filled and subsequently closed before reconciliation ran
                  const closedMatch = findMatchingClosedRow(t);
                  if (!closedMatch) {
                    t.status = "closed";
                    t.closed_ts = now;
                    t.close_reason = "exchange_closed_unverified";
                    t.close_error = "No closed PnL row found for recovered opening trade; accounting incomplete";
                    t.pnl_usdt = null;
                    t.realized_pnl = null;
                    t.gross_pnl_usdt = null;
                    t.net_pnl_usdt = null;
                    t.reconciled = false;
                    t.order_state = ord.status.toLowerCase() as any;
                    this.riskState.accounting_state = "INCOMPLETE";
                    this.riskState.accounting_error = `No closed PnL row for ${t.symbol} (${t.side})`;
                    reconciledAny = true;
                    this.recordDiagnostic("reconciliation", "warn", `Recovered opening trade #${t.id} ${t.symbol} closed on exchange but no closed PnL row; accounting incomplete`, t.symbol);
                    continue;
                  }
                  this.applyClosedTradeRow(t, closedMatch, "exchange", now);
                  t.order_state = ord.status.toLowerCase() as any;
                  reconciledAny = true;
                  this.recordDiagnostic("reconciliation", "warn", `Recovered opening trade #${t.id} ${t.symbol} as closed (qty=${ord.executed_qty})`, t.symbol);
                  continue;
                }
                // Terminal order with 0 executed qty
                t.status = "unfilled";
                t.order_state = ord.status.toLowerCase() as any;
                t.closed_ts = now;
                t.close_reason = ord.status.toLowerCase();
                t.qty = 0;
                t.fees = 0;
                t.reconciled = true;
                const termDec = t.decision_id ? this.decisions.find((d) => d.id === t.decision_id) : undefined;
                const termSigId = String(t.signal_id || termDec?.decision_json?.signal_id || termDec?.decision_json?.signal_contract?.signalId || "");
                if (termSigId) {
                  const targetState: SignalLifecycleState =
                    ord.status === "Expired" ? "EXPIRED" : ord.status === "Cancelled" ? "CANCELLED" : "REJECTED";
                  updateSignalLifecycleDb(termSigId, targetState, `reconcile order ${ord.status} (0 fill)`, {
                    authorizationStatus: "REJECTED",
                  });
                  if (termDec?.decision_json) {
                    termDec.decision_json.signal_lifecycle = targetState;
                    if (termDec.decision_json.signal_contract) {
                      termDec.decision_json.signal_contract.lifecycleState = targetState;
                      termDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
                    }
                  }
                }
                reconciledAny = true;
                this.recordDiagnostic("reconciliation", "warn", `Opening trade #${t.id} ${t.symbol} resolved as unfilled (${t.close_reason})`, t.symbol);
                continue;
              }
              // ord === null (-2013 Order does not exist)
            } catch (lookupErr: any) {
              // Lookup itself failed -> NEVER treat unavailable lookup as proof order does not exist
              const msg = `Uncertain order lookup failed for ${t.symbol} (${t.client_order_id || t.order_id}): ${redactSecrets(String(lookupErr?.message || lookupErr))}`;
              t.order_state = "uncertain";
              t.reconciled = false;
              discrepancies.push(msg);
              this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
              continue;
            }
          }

          if (t.order_state === "uncertain") {
            const msg = `Uncertain order #${t.id} ${t.symbol} (${t.client_order_id || "no-cid"}) could not be verified`;
            discrepancies.push(msg);
            this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
            continue;
          }

          // Also check if another side position exists on same symbol in One-Way mode without matching side
          const sameSymOther = posBySymList.get(t.symbol)?.[0];
          if (sameSymOther && sameSymOther.side !== t.side && sameSymOther.positionSide === "BOTH") {
            const msg = `${t.symbol} side mismatch: local=${t.side}, exchange=${sameSymOther.side}`;
            discrepancies.push(msg);
            this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
            continue;
          }

          if (now - t.opened_ts > Math.max(8, this.s.maker_wait_s + 5)) {
            const closedMatch = findMatchingClosedRow(t);
            if (closedMatch) {
              this.applyClosedTradeRow(t, closedMatch, "exchange", now);
            } else {
              t.status = "unfilled";
              t.order_state = "cancelled";
              t.closed_ts = now;
              t.close_reason = "exchange_not_found";
              t.qty = 0;
              t.fees = 0;
              const staleDec = t.decision_id ? this.decisions.find((d) => d.id === t.decision_id) : undefined;
              const staleSigId = String(t.signal_id || staleDec?.decision_json?.signal_id || staleDec?.decision_json?.signal_contract?.signalId || "");
              if (staleSigId) {
                updateSignalLifecycleDb(staleSigId, "EXPIRED", "opening trade not found on exchange", {
                  authorizationStatus: "REJECTED",
                });
                if (staleDec?.decision_json) {
                  staleDec.decision_json.signal_lifecycle = "EXPIRED";
                  if (staleDec.decision_json.signal_contract) {
                    staleDec.decision_json.signal_contract.lifecycleState = "EXPIRED";
                    staleDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
                  }
                }
              }
            }
            t.reconciled = true;
            reconciledAny = true;
            this.recordDiagnostic("reconciliation", "warn", `Stale opening trade #${t.id} ${t.symbol} resolved as ${t.status} (${t.close_reason})`, t.symbol);
          }
          continue;
        }
      }

      if (!livePos || livePos.size <= 0) {
        // Check if One-Way mode has an opposite-side position for this symbol (side mismatch rather than clean close)
        const symPositions = posBySymList.get(t.symbol) || [];
        const oneWayMismatch = symPositions.find((p) => p.positionSide === "BOTH" && p.side !== t.side);
        if (oneWayMismatch) {
          const msg = `${t.symbol} side mismatch: local=${t.side}, exchange=${oneWayMismatch.side}`;
          discrepancies.push(msg);
          this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
          continue;
        }

        // Position for (t.symbol, t.side) is no longer open on Binance: reconcile as closed — NEVER close opposite side
        const row = findMatchingClosedRow(t);
        if (!row) {
          t.status = "closed";
          t.closed_ts = now;
          t.close_reason = "exchange_closed_unverified";
          t.close_error = "No closed PnL row found for vanished position; accounting incomplete";
          t.pnl_usdt = null;
          t.realized_pnl = null;
          t.gross_pnl_usdt = null;
          t.net_pnl_usdt = null;
          t.reconciled = false;
          this.riskState.accounting_state = "INCOMPLETE";
          this.riskState.accounting_error = `No closed PnL row for ${t.symbol} (${t.side})`;
          this.recordDiagnostic("reconciliation", "warn", `Position ${t.symbol} (${t.side}) closed on exchange but no closed PnL row was found; accounting incomplete`, t.symbol);
          reconciledAny = true;
          continue;
        }
        this.applyClosedTradeRow(t, row, "exchange", now);
        this.resolveEmergencyFailuresForSide(t.symbol, t.side);
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `Position ${t.symbol} (${t.side}) closed on exchange (${t.close_reason}, PnL ${t.pnl_usdt} USDT)`, t.symbol);
        this.emit("event", this.recordEvent("trade", "trade_close", `Position closed (${t.close_reason}) PnL ${t.pnl_usdt} USDT`, t.symbol));
        continue;
      }

      // Reconcile any earlier synthetic partial closes once matching exchange rows arrive
      const syntheticPartials = (t.partial_closes || []).filter((p) => p.source === "reconcile" && !p.order_id);
      if (syntheticPartials.length > 0 && closedRows.length > 0) {
        const recordedIds = new Set((t.partial_closes || []).map((p) => p.order_id).filter(Boolean));
        const lateRows = closedRows
          .filter(
            (r: any) =>
              String(r.symbol || "").toUpperCase() === t.symbol &&
              this.positionSideCompatible(t, r) &&
              Number(r.updated_ms || 0) >= t.opened_ts * 1000 &&
              (!r.order_id || !recordedIds.has(String(r.order_id)))
          )
          .sort((a: any, b: any) => Number(a.updated_ms || 0) - Number(b.updated_ms || 0));
        if (lateRows.length > 0) {
          const synthQty = syntheticPartials.reduce((acc, p) => acc + Math.max(0, Number(p.qty || 0)), 0);
          const totalRowQty = lateRows.reduce((acc: number, r: any) => acc + Math.max(0, Number(r.exec_qty ?? r.qty ?? 0)), 0);
          const matchScale = totalRowQty > 0 && synthQty > 0 ? Math.abs(totalRowQty - synthQty) / Math.max(synthQty, totalRowQty) : 1;
          if (matchScale <= 0.05) {
            t.partial_closes = (t.partial_closes || []).filter((p) => !(p.source === "reconcile" && !p.order_id));
            for (const r of lateRows) {
              t.partial_closes.push({
                ts: r.updated_ms ? Number(r.updated_ms) / 1000 : now,
                qty: roundTo(Math.max(0, Number(r.exec_qty ?? r.qty ?? 0)), 6),
                exit_price: Number(r.exit_price || 0) > 0 ? Number(r.exit_price) : null,
                gross_pnl_usdt: roundTo(Number(r.closed_pnl || 0), 4),
                commission_usdt: roundTo(Math.max(0, Number(r.close_fee || 0)), 4),
                source: "exchange",
                order_id: r.order_id ? String(r.order_id) : null,
              });
            }
            t.partial_realized_pnl_usdt = roundTo(t.partial_closes.reduce((a, p) => a + (Number(p.gross_pnl_usdt) || 0), 0), 4);
            t.partial_commissions_usdt = roundTo(t.partial_closes.reduce((a, p) => a + Math.max(0, Number(p.commission_usdt) || 0), 0), 4);
            t.gross_pnl_usdt = t.partial_realized_pnl_usdt;
            const entryFee = Number(t.entry_fee ?? t.fees ?? 0) || 0;
            t.commissions_usdt = roundTo(Math.max(0, entryFee) + t.partial_commissions_usdt, 4);
            t.net_pnl_usdt = roundTo(t.gross_pnl_usdt - t.commissions_usdt + (Number(t.funding_usdt ?? 0) || 0), 4);
            t.pnl_usdt = t.gross_pnl_usdt;
            t.realized_pnl = t.gross_pnl_usdt;
            reconciledAny = true;
            this.recordDiagnostic("reconciliation", "info", `${t.symbol} (${t.side}) reconciled ${lateRows.length} delayed exchange partial-close row(s)`, t.symbol);
          }
        }
      }

      // Live position exists matching (t.symbol, t.side): sync partial fill / partial close qty, entry price, and protective orders
      if (t.qty <= 0 || Math.abs(livePos.size - t.qty) / Math.max(1e-9, t.qty) > 0.001) {
        const prevQty = t.qty;
        if (prevQty > 0 && livePos.size < prevQty) {
          const closedQty = prevQty - livePos.size;
          const recordedIds = new Set((t.partial_closes || []).map((p) => p.order_id).filter(Boolean));
          const matchedRows = closedRows
            .filter(
              (r: any) =>
                String(r.symbol || "").toUpperCase() === t.symbol &&
                this.positionSideCompatible(t, r) &&
                Number(r.updated_ms || 0) >= t.opened_ts * 1000 &&
                (!r.order_id || !recordedIds.has(String(r.order_id)))
            )
            .sort((a: any, b: any) => Number(a.updated_ms || 0) - Number(b.updated_ms || 0));
          const entryPx = Number(t.entry_price || livePos.entry_price || livePos.mark_price || t.decision_price || 0);
          const sideSign = t.side === "long" ? 1 : -1;
          let totalEstGross = 0;
          let totalEstComm = 0;
          if (matchedRows.length > 0) {
            const totalRowQty = matchedRows.reduce((acc: number, r: any) => acc + Math.max(0, Number(r.exec_qty ?? r.qty ?? 0)), 0);
            let remainingClosed = closedQty;
            let runningRem = prevQty;
            for (let idx = 0; idx < matchedRows.length; idx++) {
              const r = matchedRows[idx];
              const isLast = idx === matchedRows.length - 1;
              const rowQty = Number(r.exec_qty ?? r.qty ?? 0);
              const sliceQty = isLast
                ? remainingClosed
                : totalRowQty > 0 && rowQty > 0
                  ? Math.min(remainingClosed, closedQty * (rowQty / totalRowQty))
                  : remainingClosed / (matchedRows.length - idx);
              remainingClosed = Math.max(0, remainingClosed - sliceQty);
              runningRem = isLast ? livePos.size : Math.max(livePos.size, runningRem - sliceQty);
              const refPx = Number(r.exit_price || livePos.mark_price || entryPx);
              const gross = Number(r.closed_pnl || 0);
              const comm = Number(r.close_fee || 0);
              totalEstGross += gross;
              totalEstComm += comm;
              recordPartialClose(t, {
                closedQty: sliceQty,
                remainingQty: runningRem,
                exitPrice: refPx > 0 ? refPx : null,
                grossPnlUsdt: gross,
                commissionUsdt: comm,
                ts: r.updated_ms ? Number(r.updated_ms) / 1000 : now,
                source: "exchange",
                orderId: r.order_id ? String(r.order_id) : null,
              });
            }
          } else {
            const refPx = Number(livePos.mark_price || t.entry_price || t.decision_price || 0);
            totalEstGross = closedQty * (refPx - entryPx) * sideSign;
            totalEstComm = closedQty * refPx * (this.s.taker_fee_bp / 10000);
            recordPartialClose(t, {
              closedQty,
              remainingQty: livePos.size,
              exitPrice: refPx > 0 ? refPx : null,
              grossPnlUsdt: totalEstGross,
              commissionUsdt: totalEstComm,
              ts: now,
              source: "reconcile",
              orderId: null,
            });
          }
          t.entry_price = livePos.entry_price || t.entry_price;
          this.recordDiagnostic(
            "reconciliation",
            "info",
            `${t.symbol} (${t.side}) partial close booked (${prevQty} -> ${livePos.size}, ${matchedRows.length || 1} fill(s), net partial ${roundTo(totalEstGross - totalEstComm, 2)} USDT)`,
            t.symbol
          );
        } else {
          this.recordDiagnostic(
            "reconciliation",
            "warn",
            `${t.symbol} (${t.side}) size adjusted from ${t.qty} to live exchange qty ${livePos.size}`,
            t.symbol
          );
          t.qty = livePos.size;
          t.entry_price = livePos.entry_price || t.entry_price;
          t.notional = t.qty * (t.entry_price || t.decision_price);
          t.risk_usd = t.sl_price && t.entry_price ? roundTo(t.qty * Math.abs(t.entry_price - t.sl_price), 4) : t.risk_usd;
          if (t.initial_risk_usd == null || livePos.size > prevQty) {
            t.initial_risk_usd = t.risk_usd;
          }
        }
        reconciledAny = true;
      }

      // Sync external SL/TP edits
      if (livePos.stop_loss != null && t.exchange_sl_price != null && Math.abs(livePos.stop_loss - t.exchange_sl_price) / Math.max(1e-9, t.exchange_sl_price) > 0.0005) {
        t.exchange_sl_price = livePos.stop_loss;
        if (this.s.exit_mode !== "managed") t.sl_price = livePos.stop_loss;
        t.sl_order_id = livePos.sl_order_id || t.sl_order_id;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `${t.symbol} (${t.side}) external SL update synced @ ${livePos.stop_loss}`, t.symbol);
      }
      if (livePos.take_profit != null && (t.tp_price == null || Math.abs(livePos.take_profit - t.tp_price) / Math.max(1e-9, t.tp_price) > 0.0005)) {
        t.tp_price = livePos.take_profit;
        t.tp_order_id = livePos.tp_order_id || t.tp_order_id;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `${t.symbol} (${t.side}) external TP update synced @ ${livePos.take_profit}`, t.symbol);
      }

      // Verify or repair missing or mis-sized protective SL/TP orders on exchange (scoped to THIS side!)
      // Only check/repair missing orders when openOrders hydration succeeded; if openOrders fetch failed,
      // livePos.stop_loss/take_profit are null from skipped order lookup and MUST NOT trigger repair/liquidation.
      const needSlOrder = Boolean(t.exchange_sl_price || t.sl_price);
      const needTpOrder = Boolean(t.tp_price);
      const filters = this.getInstrumentFilters(t.symbol);
      const qtyTol = Math.max(Number(filters.qtyStep || 0), livePos.size * 0.005);
      const missingSl = snapshotComplete && needSlOrder && !livePos.stop_loss;
      const missingTp = snapshotComplete && needTpOrder && !livePos.take_profit;
      const badSizedSl =
        snapshotComplete &&
        needSlOrder &&
        Boolean(livePos.stop_loss) &&
        livePos.sl_close_position === false &&
        livePos.sl_qty != null &&
        Math.abs(livePos.sl_qty - livePos.size) > qtyTol;
      const badSizedTp =
        snapshotComplete &&
        needTpOrder &&
        Boolean(livePos.take_profit) &&
        livePos.tp_close_position === false &&
        livePos.tp_qty != null &&
        Math.abs(livePos.tp_qty - livePos.size) > qtyTol;

      const repairSl = missingSl || badSizedSl;
      const repairTp = missingTp || badSizedTp;
      if ((repairSl || repairTp) && this.privateClient && !this.isClosingSide(t.symbol, t.side) && !this.protectionInFlight.has(t.id)) {
        this.protectionInFlight.add(t.id);
        try {
          const slTarget = repairSl ? (livePos.stop_loss || t.exchange_sl_price || t.sl_price) : null;
          const tpTarget = repairTp ? (livePos.take_profit || t.tp_price) : null;
          let repaired: { slOrder: any; tpOrder: any; verified: boolean };
          if ((badSizedSl || badSizedTp) && typeof this.privateClient.setTradingStop === "function") {
            repaired = await this.privateClient.setTradingStop({
              symbol: t.symbol,
              positionSide: t.side,
              ...(slTarget ? { stopLoss: slTarget } : {}),
              ...(tpTarget ? { takeProfit: tpTarget } : {}),
              slTriggerBy: this.s.tpsl_trigger,
              tpTriggerBy: this.s.tpsl_trigger,
              filters,
            });
          } else {
            repaired = await this.privateClient.placeProtectiveOrders({
              symbol: t.symbol,
              positionSide: t.side,
              stopLoss: slTarget,
              takeProfit: tpTarget,
              workingType: this.s.tpsl_trigger,
              filters,
              clientPrefix: `cb_rep${t.id}`,
            });
          }
          if (!repaired.verified) {
            const msg = `${t.symbol} (${t.side}) protective ${repairSl ? "SL" : "TP"} repair verification failed`;
            t.protection_verified = false;
            discrepancies.push(msg);
            this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
          } else {
            if (repaired.slOrder?.order_id) t.sl_order_id = repaired.slOrder.order_id;
            if (repaired.tpOrder?.order_id) t.tp_order_id = repaired.tpOrder.order_id;
            t.protection_verified = true;
            reconciledAny = true;
            this.recordDiagnostic(
              "reconciliation",
              "warn",
              `Repaired ${badSizedSl || badSizedTp ? "mis-sized" : "missing"} protective order(s) on ${t.symbol} (${t.side})`,
              t.symbol
            );
          }
        } catch (err: any) {
          const msg = `${t.symbol} (${t.side}) protection repair failed: ${String(err?.message || err)}`;
          t.protection_verified = false;
          discrepancies.push(msg);
          this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
          const hasExistingUnresolved = this.emergencyFailures.some(
            (f) => !f.resolved && f.symbol === t.symbol && (!f.side || f.side === t.side)
          );
          if ((missingSl || badSizedSl) && !hasExistingUnresolved && typeof this.privateClient.closePositionMarket === "function") {
            this.protectionInFlight.delete(t.id);
            await this.emergencyCloseExposedPosition(t, "protective_order_failure", filters);
            reconciledAny = true;
            continue;
          }
        } finally {
          this.protectionInFlight.delete(t.id);
        }
      } else if (!this.protectionInFlight.has(t.id)) {
        if (!snapshotComplete) {
          if (!t.protection_verified) t.protection_verified = false;
        } else {
          t.protection_verified = Boolean((livePos.stop_loss && !badSizedSl) || (!needSlOrder && this.s.exit_mode === "managed"));
        }
      }

      t.reconciled = true;

      // Manage break-even stop via unified helper (guarded against concurrent duplicate REST calls)
      const beRefPx =
        Number(livePos.mark_price || 0) ||
        Number(this.store.state[t.symbol]?.ticker?.markPrice || this.store.state[t.symbol]?.ticker?.lastPrice || 0);
      if (beRefPx > 0 && (await this.maybeMoveBreakEven(t, beRefPx))) {
        reconciledAny = true;
      }
    }

    // Detect orphaned exchange positions not tracked by any open/opening local trade (side-aware for Hedge Mode!)
    this.externalPositions = [];
    for (const pos of positions) {
      const tracked = this.trades.some(
        (t) => (t.status === "open" || t.status === "opening") && this.matchesTradePosition(t, pos)
      );
      if (tracked) continue;
      const msg = `Exchange position on ${pos.symbol} (${pos.side} ${pos.size} @ ${pos.entry_price}) is not managed by the bot`;
      this.externalPositions.push({
        symbol: pos.symbol,
        side: pos.side,
        positionSide: pos.positionSide || (pos.side === "long" ? "LONG" : "SHORT"),
        size: pos.size,
        entry: pos.entry_price,
        mark: pos.mark_price,
        upnl: pos.unrealised_pnl,
      });
      if (!snapshotComplete) {
        if (this.reconciliationPending) {
          const critical = `Orphaned exchange position on ${pos.symbol} (${pos.side} ${pos.size} @ ${pos.entry_price})`;
          discrepancies.push(critical);
          this.recordDiagnostic("reconciliation", "critical", msg, pos.symbol);
        } else {
          this.recordDiagnostic("reconciliation", "warn", `${msg}; protective stop status unavailable (open-order sync incomplete)`, pos.symbol);
        }
      } else {
        const hasStop = Boolean(pos.stop_loss);
        if (!hasStop || this.reconciliationPending) {
          const critical = `Orphaned exchange position on ${pos.symbol} (${pos.side} ${pos.size} @ ${pos.entry_price})`;
          discrepancies.push(critical);
          this.recordDiagnostic("reconciliation", "critical", msg, pos.symbol);
        } else {
          this.recordDiagnostic("reconciliation", "warn", `${msg}; it has its own stop and will not be traded or managed`, pos.symbol);
        }
      }
    }

    // Never allow trading to auto-resume while emergency failures or uncertain orders remain unresolved
    for (const f of this.emergencyFailures) {
      if (!f.resolved) {
        const stillLive = posByKey.has(`${f.symbol}:${f.side}`);
        if (!stillLive && f.side) {
          f.resolved = true;
          reconciledAny = true;
        } else {
          discrepancies.push(`Unresolved emergency closure failure on ${f.symbol} (${f.side || f.position_side}): ${f.error}`);
        }
      }
    }

    if (discrepancies.length > 0) {
      this.haltTrading(`Reconciliation mismatch: ${discrepancies[0]}`, "reconciliation");
    } else {
      if (this.reconciliationPending) {
        this.reconciliationPending = false;
        if (this.haltedReason?.startsWith("Startup reconciliation pending") || this.haltedReason?.startsWith("Unresolved emergency closure failure")) {
          this.haltedReason = null;
          this.riskState.halt_origin = null;
        }
        this.recordDiagnostic("reconciliation", "info", "Startup position reconciliation completed cleanly");
        this.emit("settings", {});
      }
      // A complete exchange snapshot with zero discrepancies proves the condition
      // that caused an old reconciliation mismatch halt no longer exists. Clear
      // only reconciliation-origin halt text; keep automation paused so the
      // operator explicitly re-enables trading.
      if (
        opts?.exchangeSnapshotComplete === true &&
        this.haltedReason &&
        /^(Reconciliation mismatch:|Startup reconciliation pending)/i.test(this.haltedReason)
      ) {
        const old = this.haltedReason;
        this.haltedReason = null;
        this.riskState.halt_origin = null;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `Cleared stale reconciliation halt after clean exchange reconciliation: ${old}`);
        this.scheduleSave();
        this.emit("settings", {});
      }
    }

    return { reconciledAny, discrepancies };
  }

  private rolloverRiskUtcDay(wallet: { equity: number; unrealized_pnl?: number } | null, nowMs = Date.now()): boolean {
    const d = new Date(nowMs);
    const nextKey = d.toISOString().slice(0, 10);
    if (this.riskState.day_key === nextKey) return false;
    const prevKey = this.riskState.day_key;
    const dayStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    this.riskState.day_key = nextKey;
    this.riskState.day_start_ts = Math.floor(dayStartMs / 1000);
    this.riskState.day_start_equity = wallet && wallet.equity > 0 ? roundTo(wallet.equity, 4) : null;
    this.riskState.day_start_unrealized_pnl = wallet ? roundTo(Number(wallet.unrealized_pnl || 0), 4) : 0;
    this.riskState.day_realized_pnl = 0;
    this.riskState.day_bot_realized_pnl = 0;
    this.riskState.day_manual_pnl = 0;
    this.riskState.day_commissions = 0;
    this.riskState.day_funding_fees = 0;
    this.riskState.day_other_adjustments = 0;
    this.riskState.day_transfers = 0;
    this.riskState.last_income_sync_ms = null;
    this.riskState.income_complete = false;
    this.riskState.income_warning = null;

    // Prune older ledger entries (>48h) while retaining recent dedup keys
    const keepSinceMs = dayStartMs - 86400_000;
    this.riskState.income_ledger = this.riskState.income_ledger.filter((r) => r.time >= keepSinceMs);
    const keepIds = new Set(this.riskState.income_ledger.map((r) => r.id));
    this.riskState.seen_income_ids = this.riskState.seen_income_ids.filter((id) => keepIds.has(id)).slice(-2000);

    if (this.riskState.halt_origin === "daily_loss") {
      this.haltedReason = null;
      this.riskState.halt_origin = null;
    }
    this.recordDiagnostic("reconciliation", "info", `UTC day rollover ${prevKey} -> ${nextKey}: reset daily PnL baseline`);
    this.scheduleSave();
    return true;
  }

  private isTradeOnVenue(t: TradeRecord, venue = this.s.venue, runById?: Map<number, RunRecord>): boolean {
    const tv = t.venue || (runById ? runById.get(t.run_id)?.venue : this.runs.find((r) => r.id === t.run_id)?.venue);
    return !tv || tv === venue;
  }

  private computeConsecutiveLosses(): number {
    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const closedBot = this.trades
      .filter((t) => this.isTradeOnVenue(t, this.s.venue, runById) && t.status === "closed" && t.closed_ts != null && t.pnl_usdt != null)
      .map((t) => ({
        tsMs: (t.closed_ts || 0) * 1000,
        net: (t.pnl_usdt || 0) - (t.fees || 0) + (t.funding_usdt || 0),
      }));

    // Include manual external REALIZED_PNL close groups after/outside bot closes (grouped per symbol + 2s bucket)
    const manualCloses: Array<{ tsMs: number; symbol: string; net: number }> = [];
    const sortedManual = this.riskState.income_ledger
      .filter((r) => r.manual && r.income_type === "REALIZED_PNL" && Math.abs(r.income) > 1e-8)
      .sort((a, b) => a.time - b.time);
    for (const m of sortedManual) {
      const prev = manualCloses[manualCloses.length - 1];
      if (prev && prev.symbol === m.symbol && Math.abs(m.time - prev.tsMs) <= 2000) {
        prev.net += m.income;
      } else {
        manualCloses.push({ tsMs: m.time, symbol: m.symbol, net: m.income });
      }
    }

    const timeline = [...closedBot, ...manualCloses].sort((a, b) => a.tsMs - b.tsMs);
    let streak = 0;
    for (let i = timeline.length - 1; i >= 0; i--) {
      if (timeline[i].net < 0) streak++;
      else if (timeline[i].net > 0) break;
    }
    return streak;
  }

  async reconcileDailyAccounting(
    wallet: { total: number; available: number; equity: number; unrealized_pnl?: number },
    nowMs = Date.now()
  ): Promise<{
    dailyPnl: number;
    drawdownPct: number;
    consecutiveLosses: number;
    incomeComplete: boolean;
    accountingState: "SYNCING" | "COMPLETE" | "INCOMPLETE" | "UNAVAILABLE" | "ERROR";
    warning: string | null;
    equityDelta: number | null;
  }> {
    this.rolloverRiskUtcDay(wallet, nowMs);
    this.riskState.accounting_state = "SYNCING";
    const dayStartMs = this.riskState.day_start_ts * 1000;
    const dayStartSec = this.riskState.day_start_ts;
    const hasIncomeApi = Boolean(this.privateClient && typeof this.privateClient.getIncomeHistory === "function");
    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const venueTrades = this.trades.filter((t) => this.isTradeOnVenue(t, this.s.venue, runById));

    const localClosedToday = venueTrades.filter(
      (t) => t.status === "closed" && t.closed_ts != null && t.closed_ts >= dayStartSec && t.pnl_usdt != null
    );
    const localRealizedToday = localClosedToday.reduce((a, t) => a + (t.pnl_usdt || 0), 0);
    const localFeesToday = localClosedToday.reduce((a, t) => a + (t.fees || 0), 0);
    const localNetToday = localRealizedToday - localFeesToday;

    let warning: string | null = null;
    let complete = false;
    let fetchError = false;
    let manualEventsAdded = 0;
    let newTransferDelta = 0;

    if (hasIncomeApi) {
      try {
        const res = await this.privateClient!.getIncomeHistory({
          startTime: dayStartMs,
          endTime: nowMs + 60_000,
          limit: 1000,
        });
        complete = Boolean(res.complete);
        warning = res.warning || null;

        const seen = new Set(this.riskState.seen_income_ids);
        const USD_ASSETS = new Set(["USDT", "USDC", "BUSD", "FDUSD", "USD", ""]);
        const prevBaselineExisted = this.riskState.day_start_equity != null;

        for (const row of res.rows) {
          if (row.time > 0 && row.time < dayStartMs) continue;
          if (seen.has(row.id)) continue;
          seen.add(row.id);
          this.riskState.seen_income_ids.push(row.id);

          const isUsd = USD_ASSETS.has(row.asset);
          if (!isUsd && Math.abs(row.income) > 1e-8) {
            const isFeeDiscountOnly = row.income_type === "COMMISSION" || row.income_type === "COMMISSION_REBATE";
            if (!isFeeDiscountOnly) {
              complete = false;
              warning = warning || `Non-USD income asset (${row.asset} ${row.income_type}) cannot be summed in USDT`;
            }
            this.riskState.income_ledger.push({
              id: row.id,
              tran_id: row.tran_id,
              time: row.time,
              symbol: row.symbol,
              income_type: row.income_type,
              income: row.income,
              asset: row.asset,
            });
            continue;
          }

          let isManual = false;
          if (row.income_type === "TRANSFER" || row.income_type === "INTERNAL_TRANSFER") {
            this.riskState.day_transfers += row.income;
            newTransferDelta += row.income;
          } else if (row.income_type === "REALIZED_PNL") {
            this.riskState.day_realized_pnl += row.income;
            const rowSec = row.time / 1000;
            let matchedById = false;
            let matchedByTime = false;
            const matchedBot = venueTrades.some((t) => {
              if (t.symbol !== row.symbol) return false;
              if (t.status !== "closed" && t.status !== "open") return false;
              if (row.trade_id) {
                const tid = String(row.trade_id);
                if (
                  String(t.order_id || "") === tid ||
                  String(t.client_order_id || "") === tid ||
                  String(t.sl_order_id || "") === tid ||
                  String(t.sl_spawned_order_id || "") === tid ||
                  String(t.tp_order_id || "") === tid ||
                  String(t.tp_spawned_order_id || "") === tid ||
                  (Array.isArray(t.exit_order_ids) && t.exit_order_ids.includes(tid)) ||
                  (Array.isArray(t.partial_closes) && t.partial_closes.some((p) => String(p?.order_id || "") === tid))
                ) {
                  matchedById = true;
                  return true;
                }
              }
              const timeMatch =
                (t.closed_ts != null && Math.abs(t.closed_ts - rowSec) <= 120) ||
                (Array.isArray(t.partial_closes) && t.partial_closes.some((p) => Math.abs(p.ts - rowSec) <= 120));
              if (timeMatch) {
                matchedByTime = true;
                return true;
              }
              return false;
            });
            if (matchedBot && !matchedById && matchedByTime) {
              this.recordDiagnostic(
                "reconciliation",
                "warn",
                `Bot/manual PnL attribution for ${row.symbol} used time-only fallback for income ${row.tran_id}`,
                row.symbol
              );
            }
            if (matchedBot) {
              this.riskState.day_bot_realized_pnl += row.income;
            } else {
              isManual = true;
              this.riskState.day_manual_pnl += row.income;
              manualEventsAdded++;
            }
          } else if (row.income_type === "COMMISSION" || row.income_type === "COMMISSION_REBATE") {
            this.riskState.day_commissions += row.income;
          } else if (row.income_type === "FUNDING_FEE") {
            this.riskState.day_funding_fees += row.income;
          } else {
            this.riskState.day_other_adjustments += row.income;
          }

          this.riskState.income_ledger.push({
            id: row.id,
            tran_id: row.tran_id,
            time: row.time,
            symbol: row.symbol,
            income_type: row.income_type,
            income: row.income,
            asset: row.asset,
            ...(isManual ? { manual: true } : {}),
          });
        }

        const trimmed = this.trimIncomeRecordsForStorage(dayStartMs);
        this.riskState.seen_income_ids = trimmed.seenIds;
        this.riskState.income_ledger = trimmed.ledger;

        // Detect missing exchange history if local closed trades occurred today yet zero REALIZED_PNL returned
        const hasRealizedInLedger = this.riskState.income_ledger.some(
          (r) => r.time >= dayStartMs && r.income_type === "REALIZED_PNL"
        );
        if (Math.abs(localRealizedToday) > 0.01 && !hasRealizedInLedger) {
          complete = false;
          warning = warning || "Local closed trade PnL exists today without matching exchange REALIZED_PNL income records";
        }

        // Bootstrap persistent day_start_equity on first sync of the day cleanly
        if (!prevBaselineExisted && wallet.equity > 0) {
          const allCashDelta =
            this.riskState.day_realized_pnl +
            this.riskState.day_commissions +
            this.riskState.day_funding_fees +
            this.riskState.day_other_adjustments +
            this.riskState.day_transfers +
            Number(wallet.unrealized_pnl || 0);
          this.riskState.day_start_equity = roundTo(wallet.equity - allCashDelta, 4);
        }

        this.riskState.last_income_sync_ms = nowMs;
      } catch (err: any) {
        complete = false;
        fetchError = true;
        warning = `Exchange income history fetch failed: ${redactSecrets(String(err?.message || err))}`;
      }
    } else {
      complete = false;
      warning = "Exchange income endpoint unavailable; using partial local closed-trade fallback";
      if (this.riskState.day_start_equity == null && wallet.equity > 0) {
        this.riskState.day_start_equity = roundTo(wallet.equity - localNetToday - Number(wallet.unrealized_pnl || 0), 4);
      }
    }

    const prevWarn = this.riskState.income_warning;
    this.riskState.income_complete = complete;
    this.riskState.income_warning = warning;

    if (warning && warning !== prevWarn) {
      this.recordDiagnostic("reconciliation", "warn", warning);
    }
    if (manualEventsAdded > 0) {
      this.recordDiagnostic(
        "reconciliation",
        "info",
        `Reconciled ${manualEventsAdded} external/manual exchange realized PnL record(s) (day manual PnL: ${roundTo(this.riskState.day_manual_pnl, 2)} USDT)`
      );
    }

    // Attribute accumulated FUNDING_FEE rows in the exchange income ledger to overlapping trades on active venue
    const fundingByTrade = attributeFundingFeesToTrades(venueTrades, this.riskState.income_ledger || [], nowMs / 1000);
    for (const t of venueTrades) {
      if (t.status === "closed" && t.reconciled === false && t.pnl_usdt == null) {
        if (fundingByTrade.has(t.id)) {
          t.funding_usdt = roundTo(fundingByTrade.get(t.id)!, 4);
        }
        t.r_multiple = null;
        t.r_mult = null;
      } else if (t.status === "open" || t.status === "closed") {
        syncTradeFinancialFields(t, fundingByTrade.has(t.id) ? fundingByTrade.get(t.id)! : null);
      }
    }

    const unrealizedPnl = Number(wallet.unrealized_pnl || 0);
    const unrealizedDelta = unrealizedPnl - (this.riskState.day_start_unrealized_pnl || 0);

    const hasSyncedIncome = hasIncomeApi && this.riskState.last_income_sync_ms != null;
    const dailyPnl = hasSyncedIncome
      ? this.riskState.day_realized_pnl +
        this.riskState.day_commissions +
        this.riskState.day_funding_fees +
        this.riskState.day_other_adjustments +
        unrealizedDelta
      : localNetToday + unrealizedDelta;

    const equityDelta =
      wallet.equity > 0 && this.riskState.day_start_equity != null
        ? roundTo(wallet.equity - this.riskState.day_start_equity - this.riskState.day_transfers, 4)
        : null;

    if (hasSyncedIncome && equityDelta != null && Math.abs(equityDelta - dailyPnl) > Math.max(5, wallet.equity * 0.01)) {
      this.riskState.income_complete = false;
      const gapMsg = `Equity delta (${roundTo(equityDelta, 2)}) diverges from income ledger (${roundTo(dailyPnl, 2)}); history may be incomplete`;
      if (this.riskState.income_warning !== gapMsg) {
        this.riskState.income_warning = gapMsg;
        this.recordDiagnostic("reconciliation", "warn", gapMsg);
      }
    }

    // Final accounting state machine — consumed by the automatic-entry gate.
    // UNAVAILABLE: no income endpoint at all. ERROR: exchange fetch threw.
    // INCOMPLETE: partial/truncated/divergent history (income_complete=false).
    // COMPLETE: exchange ledger fully synced for the UTC day.
    this.riskState.accounting_state = !hasIncomeApi
      ? "UNAVAILABLE"
      : fetchError
        ? "ERROR"
        : this.riskState.income_complete
          ? "COMPLETE"
          : "INCOMPLETE";
    this.riskState.accounting_error = this.riskState.income_warning;

    // Track peak equity (adjusted for capital transfers so withdrawals don't trigger fake drawdowns)
    if (wallet.equity > 0) {
      if (newTransferDelta !== 0 && this.riskState.peak_equity > 0) {
        this.riskState.peak_equity = Math.max(0, this.riskState.peak_equity + newTransferDelta);
      }
      if (this.riskState.peak_equity <= 0) {
        this.riskState.peak_equity = wallet.equity;
      } else {
        this.riskState.peak_equity = Math.max(this.riskState.peak_equity, wallet.equity);
      }
    }
    const drawdownPct =
      wallet.equity > 0 && this.riskState.peak_equity > 0
        ? Math.max(0, ((this.riskState.peak_equity - wallet.equity) / this.riskState.peak_equity) * 100)
        : 0;
    this.riskState.max_drawdown_pct = Math.max(this.riskState.max_drawdown_pct || 0, drawdownPct);

    const consecutiveLosses = this.computeConsecutiveLosses();
    this.riskState.consecutive_losses = consecutiveLosses;

    // Enforce account-wide halts independently; persistent drawdown/streak halts upgrade transient daily_loss halts
    const dailyBasis =
      this.riskState.day_start_equity && this.riskState.day_start_equity > 0 ? this.riskState.day_start_equity : wallet.equity;
    if (
      dailyBasis > 0 &&
      dailyPnl <= -(dailyBasis * this.s.daily_loss_limit_pct) / 100 &&
      this.riskState.halt_origin !== "daily_loss" &&
      this.riskState.halt_origin !== "drawdown" &&
      this.riskState.halt_origin !== "consec_losses"
    ) {
      this.haltTrading(
        `Daily loss limit (−${this.s.daily_loss_limit_pct}%) reached (${roundTo(dailyPnl, 2)} USDT)`,
        "halt",
        null,
        "daily_loss"
      );
    }
    if (this.s.max_drawdown_pct > 0 && drawdownPct >= this.s.max_drawdown_pct && this.riskState.halt_origin !== "drawdown") {
      this.haltTrading(
        `Max equity drawdown (${roundTo(drawdownPct, 2)}% >= ${this.s.max_drawdown_pct}%) reached`,
        "halt",
        null,
        "drawdown"
      );
    }
    if (
      this.s.max_consec_losses > 0 &&
      consecutiveLosses >= this.s.max_consec_losses &&
      this.riskState.halt_origin !== "consec_losses" &&
      this.riskState.halt_origin !== "drawdown"
    ) {
      this.haltTrading(
        `Max consecutive losing trades (${consecutiveLosses} >= ${this.s.max_consec_losses}) reached`,
        "halt",
        null,
        "consec_losses"
      );
    }

    return {
      dailyPnl,
      drawdownPct,
      consecutiveLosses,
      incomeComplete: this.riskState.income_complete,
      accountingState: this.riskState.accounting_state || "SYNCING",
      warning: this.riskState.income_warning,
      equityDelta,
    };
  }

  private syncInFlight: Promise<void> | null = null;
  private syncQueued = false;
  private syncDepth = 0;

  async syncAccount(): Promise<void> {
    // Reentrancy-safe: calls originating inside syncAccountImpl must never await
    // the in-flight promise (which would deadlock). They schedule a trailing
    // resync and return immediately.
    if (this.syncDepth > 0) {
      this.syncQueued = true;
      return Promise.resolve();
    }
    if (this.syncInFlight) {
      this.syncQueued = true;
      return this.syncInFlight;
    }
    this.syncQueued = false;
    this.syncInFlight = (async () => {
      this.syncDepth++;
      try {
        await this.syncAccountImpl();
      } finally {
        this.syncDepth--;
        this.syncInFlight = null;
        if (this.syncQueued) {
          this.syncQueued = false;
          void this.syncAccount();
        }
      }
    })();
    return this.syncInFlight;
  }

  async syncAccountImpl(): Promise<void> {
    if (!this.privateClient) {
      this.accountState = null;
      this.syncError = `no Binance ${this.s.venue} keys configured`;
      return;
    }
    try {
      // Open-order sync has an explicit state machine: a failed fetch is UNKNOWN,
      // never silently "zero orders". Entries are gated on this; reconciliation
      // falls back to per-order getOrder lookups which fail safe to "uncertain".
      const openOrdersSync: { state: "SYNCING" | "COMPLETE" | "UNKNOWN" | "ERROR"; error: string | null } = {
        state: "SYNCING",
        error: null,
      };
      const nowSec = Date.now() / 1000;
      const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
      const knownExitIds = this.trades
        .filter(
          (t) =>
            this.isTradeOnVenue(t, this.s.venue, runById) &&
            (t.status === "open" ||
              t.status === "opening" ||
              (t.status === "closed" && !t.reconciled && (t.closed_ts == null || nowSec - t.closed_ts <= 7 * 86400)))
        )
        .flatMap((t) => [t.sl_order_id, t.sl_spawned_order_id, t.tp_order_id, t.tp_spawned_order_id, ...(t.exit_order_ids || [])])
        .filter((id): id is string => Boolean(id));
      let openOrders: any[] = [];
      const openOrdersPromise = this.privateClient
        .getOpenOrders()
        .then((orders) => {
          openOrders = orders;
          openOrdersSync.state = "COMPLETE";
          return orders;
        })
        .catch((err: any) => {
          openOrdersSync.state = "ERROR";
          openOrdersSync.error = redactSecrets(String(err?.message || err)).slice(0, 300);
          this.recordDiagnostic(
            "reconciliation",
            "warn",
            `Open-order synchronization failed (${openOrdersSync.error}); order state is UNKNOWN, not zero`,
          );
          return null;
        });

      const [wallet, preloadedOrders, closedRows] = await Promise.all([
        this.privateClient.getWalletBalance(),
        openOrdersPromise,
        this.privateClient.getClosedPnl(undefined, 50, knownExitIds.length ? { includeOrderIds: knownExitIds } : undefined).catch(() => []),
      ]);
      const positions = await this.privateClient.getPositions(
        false,
        preloadedOrders ?? undefined
      );
      this.privateStream?.seedPositions(positions);

      const { reconciledAny } = await this.reconcileWithExchange(wallet, positions, openOrders, closedRows, {
        exchangeSnapshotComplete: openOrdersSync.state === "COMPLETE",
      });
      if (reconciledAny) {
        this.validationEpoch++;
        this.emit("trade", { reconciled: true });
      }

      const acctRisk = await this.reconcileDailyAccounting(wallet);
      const unrealizedDelta = Number(wallet.unrealized_pnl || 0) - (this.riskState.day_start_unrealized_pnl || 0);

      const uncertainOrders = this.trades
        .filter((t) => (t.status === "opening" || t.status === "open") && t.order_state === "uncertain")
        .map((t) => ({
          id: t.id,
          symbol: t.symbol,
          side: t.side,
          position_side: t.position_side || "BOTH",
          client_order_id: t.client_order_id || null,
          order_id: t.order_id || null,
          opened_ts: t.opened_ts,
        }));

      this.accountState = {
        wallet: {
          equity: wallet.equity,
          available: wallet.available,
          unrealized_pnl: wallet.unrealized_pnl ?? 0,
          ...(wallet.initial_margin != null ? { initial_margin: wallet.initial_margin } : {}),
          ...(wallet.maint_margin != null ? { maint_margin: wallet.maint_margin } : {}),
        },
        daily_pnl: roundTo(acctRisk.dailyPnl, 2),
        daily_pnl_complete: acctRisk.incomeComplete,
        daily_pnl_breakdown: {
          day_key: this.riskState.day_key,
          baseline_equity: this.riskState.day_start_equity,
          realized_pnl: roundTo(this.riskState.day_realized_pnl, 4),
          bot_realized_pnl: roundTo(this.riskState.day_bot_realized_pnl, 4),
          manual_pnl: roundTo(this.riskState.day_manual_pnl, 4),
          unrealized_pnl: roundTo(Number(wallet.unrealized_pnl || 0), 4),
          unrealized_delta: roundTo(unrealizedDelta, 4),
          commissions: roundTo(this.riskState.day_commissions, 4),
          funding_fees: roundTo(this.riskState.day_funding_fees, 4),
          other_adjustments: roundTo(this.riskState.day_other_adjustments, 4),
          transfers: roundTo(this.riskState.day_transfers, 4),
          equity_delta: acctRisk.equityDelta,
          income_complete: acctRisk.incomeComplete,
          accounting_state: acctRisk.accountingState,
          warning: acctRisk.warning,
          last_income_sync_ms: this.riskState.last_income_sync_ms,
        },
        risk: {
          peak_equity: roundTo(this.riskState.peak_equity, 2),
          drawdown_pct: roundTo(acctRisk.drawdownPct, 2),
          max_drawdown_pct: roundTo(this.riskState.max_drawdown_pct, 2),
          consecutive_losses: acctRisk.consecutiveLosses,
          halt_origin: this.riskState.halt_origin,
        },
        realism_adj_today: 0,
        cost_realism: this.s.cost_realism,
        positions: positions.map((p: any) => ({
          symbol: p.symbol,
          side: p.side,
          positionSide: p.positionSide || (p.side === "long" ? "LONG" : "SHORT"),
          size: p.size,
          upnl: roundTo(p.unrealised_pnl, 2),
          entry: p.entry_price,
          mark: p.mark_price,
          sl: p.stop_loss,
          tp: p.take_profit,
          sl_order_id: p.sl_order_id || null,
          tp_order_id: p.tp_order_id || null,
          sl_close_position: p.sl_close_position,
          sl_qty: p.sl_qty ?? null,
        })),
        external_positions: this.externalPositions,
        emergency_failures: this.emergencyFailures.filter((f) => !f.resolved),
        uncertain_orders: uncertainOrders,
        open_orders: openOrdersSync.state === "COMPLETE" ? openOrders.length : null,
        sync: {
          accounting_state: acctRisk.accountingState,
          accounting_error: acctRisk.warning,
          open_orders: {
            state: openOrdersSync.state,
            error: openOrdersSync.error,
            count: openOrdersSync.state === "COMPLETE" ? openOrders.length : null,
          },
          last_account_sync: this.riskState.last_income_sync_ms,
        },
        last_sync: Date.now() / 1000,
        private_stream: this.privateStreamConnected,
        private_stream_health: this.privateStreamHealth,
        reconciliation_pending: this.reconciliationPending,
        trading_enabled: this.s.trading_enabled,
        halted_reason: this.haltedReason,
      };
      this.syncError = null;
      this.emit("account", this.accountState);
      this.scheduleSave(reconciledAny);
    } catch (err: any) {
      this.syncError = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("exchange", "error", `Account sync failed: ${this.syncError}`);
    }
  }

  async setBinanceKeys(key: string, secret: string, venue: VenueName) {
    const spec = (await import("./config.ts")).VENUES[venue];
    const client = this.makePrivateClient(key, secret, spec);
    const wallet = await client.getWalletBalance();
    // Names come from config.ts, which is also what Settings reads on restart.
    const names = binanceKeyEnvNames(venue);
    const kEnv = names.key;
    const sEnv = names.secret;
    saveEnv({ [kEnv]: key, [sEnv]: secret });
    this.s.binance_keys[venue] = [key, secret];
    const active = venue === this.s.venue;
    if (active) {
      this.privateClient = client;
      this.syncError = null;
      await this.syncAccount();
      this.startPrivateStream();
    }
    this.recordDiagnostic("security", "info", `Binance ${venue} API keys updated and verified`);
    this.emit("event", this.recordEvent("info", "keys", `Binance ${venue} keys saved & verified`));
    this.emit("settings", {});
    return { ok: true, venue, active, equity: wallet.total, connected: true };
  }

  async testModel(provider = "gemini") {
    return this.kairos.testModel(provider);
  }

  async setGeminiKey(apiKey: string) {
    const trimmed = (apiKey || "").trim();
    if (!trimmed) throw new Error("Gemini API key is required");
    const candidate = new ModelClient(this.s, trimmed);
    const test = await candidate.testModel("gemini");
    if (!test.ok) {
      throw new Error(`Gemini test failed: ${test.error}`);
    }
    saveEnv({ GEMINI_API_KEY: trimmed });
    this.kairos = new ModelClient(this.s);
    this.providerRegistry.dispose();
    this.providerRegistry = new ProviderRegistry(
      this.s,
      { healthTtlMs: Math.max(5_000, (this.s.health_ttl_s || 300) * 1000) },
      () => this.kairos
    );
    this.syncProviderHealthFromRegistry();
    this.invalidateConsensusCaches("Gemini API key rotated");
    this.emit("event", this.recordEvent("info", "keys", `Custom Gemini API key saved & verified (${test.model}, ${test.latency_ms}ms)`));
    this.emit("settings", {});
    return { ok: true, latency_ms: test.latency_ms, model: test.model };
  }

  hasReadyAiProvider(): boolean {
    if (this.kairos.configured) return true;
    const opMode = normalizeOperatingMode(this.s.consensus_mode);
    const primProv = this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
    if (this.s.consensus_mode === "CONSENSUS_DISABLED" || opMode === "SINGLE_PROVIDER") {
      return Boolean(this.providerRegistry?.getAdapter(primProv)?.getConfigurationStatus().configured);
    }
    if (opMode === "ADAPTIVE_PROVIDER") {
      const approved = new Set((this.s.approved_providers || []).map((p) => p.toLowerCase()));
      return (
        this.providerRegistry
          ?.listAdapters()
          .some((a) => approved.has(a.getIdentity().providerId.toLowerCase()) && a.getConfigurationStatus().configured) ?? false
      );
    }
    return this.providerRegistry?.listAdapters().some((a) => a.getConfigurationStatus().configured) ?? false;
  }

  resolveEffectiveAiProvider(): AIProviderId | null {
    if (this.kairos.configured) {
      return normalizeProviderId(this.kairos.provider) || this.s.primary_provider || "gemini";
    }
    const opMode = normalizeOperatingMode(this.s.consensus_mode);
    const primProv = this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
    const isConfigured = (id: AIProviderId): boolean =>
      Boolean(this.providerRegistry?.getAdapter(id)?.getConfigurationStatus().configured);
    if (this.s.consensus_mode === "CONSENSUS_DISABLED" || opMode === "SINGLE_PROVIDER") {
      return isConfigured(primProv) ? primProv : null;
    }
    const approved = new Set((this.s.approved_providers || []).map((p) => p.toLowerCase()));
    const sec = this.s.resolveSecondaryProvider();
    const candidates: AIProviderId[] = Array.from(
      new Set<AIProviderId>([primProv, sec, "gemini", "openai_compatible", "apple", "apple_bridge"])
    );
    for (const c of candidates) {
      if (opMode === "ADAPTIVE_PROVIDER" && approved.size > 0 && !approved.has(c.toLowerCase())) {
        continue;
      }
      if (isConfigured(c)) return c;
    }
    return null;
  }

  async setModel(provider: string) {
    if (!Object.hasOwn(MODELS, provider)) throw new Error(`unknown model ${provider}`);
    if (this.s.gemini_only_mode && provider !== "gemini") {
      throw new Error(`Provider '${provider}' cannot be activated while in Gemini-only SINGLE_PROVIDER mode`);
    }
    if (provider === "apple" && !appleIntelligenceAvailable()) {
      throw new Error(appleIntelligenceStatus().reason || "Apple Intelligence is not available on this Mac");
    }
    const openTrades = this.trades.some((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain");
    const unresolvedEmergencies = this.emergencyFailures.some((f) => !f.resolved);
    if (openTrades || unresolvedEmergencies) throw new Error("close open bot trades and resolve emergency failures before switching model");
    const norm = normalizeProviderId(provider);
    if (
      norm &&
      normalizeOperatingMode(this.s.consensus_mode) === "DUAL_PROVIDER_REQUIRED" &&
      this.s.consensus_secondary_provider !== "auto" &&
      this.s.consensus_secondary_provider === norm
    ) {
      throw new Error(`Primary provider (${norm}) and secondary provider (${this.s.consensus_secondary_provider}) must be distinct`);
    }
    const prevModel = this.s.model_provider;
    this.s.model_provider = provider;
    if (norm) this.s.primary_provider = norm;
    if (prevModel !== provider) {
      this.calibrator = {
        weights: {
          bracket: { model: 0.5, base: 0.5 },
          long_bracket: { model: 0.5, base: 0.5 },
          short_bracket: { model: 0.5, base: 0.5 },
          return_distribution: { model: 0.5, base: 0.5 },
          direction: { model: 0.5, base: 0.5 },
          big_move: { model: 0.5, base: 0.5 },
        },
        fitted_at: null,
        overrides: {},
        report: {},
      };
      this.validationEpoch++;
    }
    const envOut: Record<string, string> = {
      CTB_MODEL_PROVIDER: provider,
      ...(norm ? { CTB_PRIMARY_PROVIDER: norm } : {}),
    };
    if (norm && normalizeOperatingMode(this.s.consensus_mode) !== "SINGLE_PROVIDER") {
      const nextApproved = new Set<AIProviderId>(this.s.approved_providers || []);
      nextApproved.add(norm);
      const mergedApproved = Array.from(nextApproved);
      if (JSON.stringify(mergedApproved) !== JSON.stringify(this.s.approved_providers)) {
        this.s.approved_providers = mergedApproved;
        envOut.CTB_APPROVED_PROVIDERS = mergedApproved.join(",");
      }
    }
    saveEnv(envOut);
    this.invalidateConsensusCaches(`primary model switched to ${MODELS[provider].label}`);
    this.createRun(`Run ${this.nextId.run} (${MODELS[provider].label})`, `Switched model to ${MODELS[provider].label}`);
    this.emit("event", this.recordEvent("warn", "model", `Model switched to ${MODELS[provider].label}`));
    this.emit("settings", {});
    return { ok: true, provider, run: this.run };
  }

  async setStrategy(updates: Record<string, any>) {
    const openTrades = this.trades.some((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain");
    const unresolvedEmergencies = this.emergencyFailures.some((f) => !f.resolved);
    if (openTrades || unresolvedEmergencies) throw new Error("close open bot trades and resolve emergency failures before changing strategy");
    const envOut: Record<string, string> = {};
    const changed: Record<string, any> = {};
    const stratKeys = this.s.strategyView();
    const readOnlyKeys = new Set(["operating_mode", "consensus_secondary_resolved"]);
    const preserveCaseKeys = new Set(["pinned_strategy_id", "secondary_ai_model"]);
    const validConsensusModes = new Set([
      "DUAL_PROVIDER_REQUIRED",
      "ADAPTIVE_PROVIDER",
      "SINGLE_PROVIDER",
      "SINGLE_PROVIDER_FALLBACK",
      "CONSENSUS_DISABLED",
    ]);
    const prevCanonicalMode = this.s.operating_mode;
    if (this.s.gemini_only_mode) {
      if ("consensus_mode" in updates && updates.consensus_mode != null) {
        const candMode = String(updates.consensus_mode).trim().toUpperCase();
        if (candMode !== "SINGLE_PROVIDER") {
          throw new Error("Cannot switch consensus_mode away from SINGLE_PROVIDER while in Gemini-only mode");
        }
      }
      if ("consensus_secondary_provider" in updates && updates.consensus_secondary_provider != null) {
        const candSec = String(updates.consensus_secondary_provider).trim().toLowerCase();
        if (candSec && candSec !== "disabled" && candSec !== "none") {
          throw new Error("Secondary provider cannot be enabled while in Gemini-only SINGLE_PROVIDER mode");
        }
      }
      if ("consensus_single_provider_fallback_enabled" in updates && Boolean(updates.consensus_single_provider_fallback_enabled)) {
        throw new Error("Secondary/fallback provider cannot be enabled while in Gemini-only SINGLE_PROVIDER mode");
      }
    }
    if ("consensus_mode" in updates && updates.consensus_mode != null) {
      const candMode = String(updates.consensus_mode).trim().toUpperCase();
      if (!validConsensusModes.has(candMode)) {
        throw new Error(`consensus_mode must be one of ${Array.from(validConsensusModes).join(", ")}`);
      }
      const nextCanonicalMode = normalizeOperatingMode(candMode);
      const isWeakening =
        (prevCanonicalMode === "DUAL_PROVIDER_REQUIRED" && nextCanonicalMode !== "DUAL_PROVIDER_REQUIRED") ||
        (prevCanonicalMode === "ADAPTIVE_PROVIDER" && nextCanonicalMode === "SINGLE_PROVIDER");
      if (isWeakening && updates.confirm_weaken_authorization !== true) {
        throw new Error(
          "Explicit confirmation (confirm_weaken_authorization=true) is required before weakening consensus authorization"
        );
      }
    }
    const pending: Array<{ k: string; val: any }> = [];
    for (const [k, raw] of Object.entries(updates)) {
      if (!(k in stratKeys) || readOnlyKeys.has(k)) continue;
      const cur = (this.s as any)[k];
      let val: any = raw;
      if (typeof cur === "boolean") {
        val = typeof raw === "boolean" ? raw : ["1", "true", "yes", "on"].includes(String(raw).toLowerCase());
      } else if (Array.isArray(cur)) {
        val = Array.isArray(raw)
          ? raw.map((x) => String(x).trim().toLowerCase()).filter(Boolean)
          : String(raw).split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      } else if (typeof cur === "number") {
        val = Number(raw);
        if (!Number.isFinite(val) || val < 0) throw new Error(`${k} must be a non-negative number`);
        if ((k === "sl_sigma" || k === "reward_risk" || k === "maker_wait_s") && val <= 0) {
          throw new Error(`${k} must be > 0`);
        }
      } else if (k === "consensus_mode") {
        val = String(raw).trim().toUpperCase();
        if (!validConsensusModes.has(val)) {
          throw new Error(`${k} must be one of ${Array.from(validConsensusModes).join(", ")}`);
        }
      } else if (preserveCaseKeys.has(k)) {
        val = String(raw ?? "").trim();
      } else {
        val = String(raw).trim().toLowerCase();
        const choices = STRATEGY_CHOICES[k];
        if (choices && !choices.includes(val)) {
          throw new Error(`${k} must be one of ${choices.join(", ")}`);
        }
      }
      if (JSON.stringify(val) !== JSON.stringify(cur)) {
        pending.push({ k, val });
      }
    }
    for (const { k, val } of pending) {
      (this.s as any)[k] = val;
      changed[k] = val;
      const envKey = STRATEGY_ENV_MAP[k];
      if (envKey) {
        envOut[envKey] = typeof val === "boolean" ? (val ? "1" : "0") : Array.isArray(val) ? val.join(",") : String(val);
      }
    }
    if ("consensus_mode" in changed && normalizeOperatingMode(this.s.consensus_mode) !== "SINGLE_PROVIDER") {
      const nextApproved = new Set<AIProviderId>(this.s.approved_providers || []);
      nextApproved.add(this.s.primary_provider);
      nextApproved.add(this.s.resolveSecondaryProvider());
      const mergedApproved = Array.from(nextApproved);
      if (JSON.stringify(mergedApproved) !== JSON.stringify(this.s.approved_providers)) {
        this.s.approved_providers = mergedApproved;
        envOut.CTB_APPROVED_PROVIDERS = mergedApproved.join(",");
      }
    }
    if (Object.keys(changed).length) {
      saveEnv(envOut);
      if ("consensus_mode" in changed) {
        this.invalidateConsensusCaches(`consensus_mode switched to ${this.s.consensus_mode}`);
      }
      this.validationEpoch++;
      this.createRun(`Run ${this.nextId.run} · ${this.s.bracket_mode}/${this.s.entry_mode}`, `Strategy updated: ${Object.keys(changed).join(", ")}`);
      this.emit("event", this.recordEvent("warn", "strategy", `Strategy updated (${Object.keys(changed).join(", ")}), started ${this.run.name}`));
      this.emit("settings", {});
    }
    return { strategy: this.s.strategyView(), run: this.run, changed, unchanged: Object.keys(changed).length === 0 };
  }

  private getDriftStatus() {
    const val = this.computeValidation({});
    return val.drift;
  }

  private isSymbolValidated(symbol: string): { ok: boolean; why: string } {
    const val = this.computeValidation({});
    return val.validated?.[symbol] || { ok: false, why: "no validation data yet" };
  }

  async decide(
    symbol: string,
    forceProbe = false,
    options: { manual?: boolean; barTimeMs?: number } = {}
  ): Promise<DecisionRecord | null> {
    const st = this.store.state[symbol];
    if (!st) return null;
    if (this.inflight.has(symbol)) return null;
    const geminiOnly = Boolean(this.s.gemini_only_mode);
    const secProv = this.s.resolveSecondaryProvider();
    const primProv = geminiOnly
      ? "gemini"
      : this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
    const primConfigured = geminiOnly
      ? Boolean(this.s.getModelApiKey("gemini"))
      : primProv === "openai_compatible" || primProv === "apple_bridge"
        ? Boolean(this.providerRegistry?.getAdapter(primProv)?.getConfigurationStatus().configured)
        : Boolean(this.s.getModelApiKey(primProv));
    const isSingleOp = geminiOnly || normalizeOperatingMode(this.s.consensus_mode) === "SINGLE_PROVIDER";
    const hasGeminiCandidate = Boolean(this.dualProviderOverrides?.gemini || this.s.getModelApiKey("gemini"));
    const hasDualCandidate =
      !geminiOnly &&
      this.s.consensus_mode !== "CONSENSUS_DISABLED" &&
      (isSingleOp
        ? Boolean(this.dualProviderOverrides?.[primProv] || primConfigured)
        : (Boolean(this.dualProviderOverrides?.gemini) ||
          Boolean(this.dualProviderOverrides?.apple) ||
          Boolean(this.dualProviderOverrides?.[primProv]) ||
          Boolean(this.dualProviderOverrides?.[secProv]) ||
          primConfigured ||
          Boolean(this.s.getModelApiKey("gemini")) ||
          this.s.secondaryProviderStatus().configured ||
          appleIntelligenceAvailable()));
    if (geminiOnly) {
      if (!hasGeminiCandidate && !this.kairos.configured) return null;
    } else if (!this.kairos.configured && !hasDualCandidate) {
      return null;
    }

    if (!options.manual && !forceProbe && options.barTimeMs != null) {
      if (this.lastDecidedBarT.get(symbol) === options.barTimeMs) {
        return null;
      }
    }

    const preview = buildLiveState(st, this.store, this.s, this.recentNewsForSymbol(symbol));
    if (!preview.meta.price || preview.meta.price <= 0) {
      if (options.manual) throw new Error(`Market price for ${symbol} is not ready yet`);
      return null;
    }
    this.latest_state[symbol] = preview;
    const { state, meta } = preview;

    // Local pre-filtering & quota protection on automatic bar closes (manual ASK always executes)
    if (!options.manual && !forceProbe && !this.s.exploration_mode) {
      const noEvent = this.s.trade_trigger === "events" && (!meta.events?.length || meta.events[0] === "none");
      const regimeBlocked = this.s.allowed_regimes.length > 0 && !this.s.allowed_regimes.includes(String(meta.regime).toLowerCase());
      const wideSpread = Boolean(state.order_book?.available && state.order_book?.spread_bp != null && state.order_book.spread_bp > this.s.max_spread_bp);
      const staleTicker = meta.freshness?.ticker_age_s != null && meta.freshness.ticker_age_s > 45;
      const budgetRatio = this.budget.perHour > 0 ? this.budget.used() / this.budget.perHour : 0;

      if (this.s.prefilter_quiet_bars && (noEvent || regimeBlocked || wideSpread || staleTicker)) {
        return null;
      }
      if (budgetRatio >= 0.85 && noEvent) {
        return null;
      }
    }

    if (!options.manual && !forceProbe && options.barTimeMs != null) {
      this.lastDecidedBarT.set(symbol, options.barTimeMs);
    }

    const neuralDecisionId = `ncd-${this.run.id}-${symbol}-${options.barTimeMs ?? Date.now()}`;
    const ncStartTs = Date.now();
    const requestedProvider = geminiOnly ? "gemini" : this.s.model_provider;
    const effectivePrimaryProvider = geminiOnly
      ? "gemini"
      : this.s.consensus_mode !== "CONSENSUS_DISABLED"
        ? this.s.primary_provider || normalizeProviderId(requestedProvider) || "gemini"
        : requestedProvider;
    const providerStage: NeuralCoreStage =
      geminiOnly || effectivePrimaryProvider === "gemini" ? "AI_GEMINI" : "AI_PRIMARY";

    this.inflight.add(symbol);
    this.emit("settings", {});

    this.emitNeural({
      decisionId: neuralDecisionId,
      timestamp: ncStartTs,
      symbol,
      stage: "MARKET_DATA",
      eventType: "completed",
      status: "completed",
      durationMs: 0,
      provider: null,
      direction: null,
      confidence: null,
      expectedValue: null,
      integrityState: null,
      message: `${symbol} market snapshot ready @ ${meta.price}`,
      metadata: {
        price: meta.price,
        spread_bp: state.order_book?.spread_bp ?? null,
        ticker_age_s: meta.freshness?.ticker_age_s ?? null,
        book_available: Boolean(state.order_book?.available),
        manual: Boolean(options.manual),
      },
    });

    this.emitNeural({
      decisionId: neuralDecisionId,
      timestamp: Date.now(),
      symbol,
      stage: "FEATURE_ENGINE",
      eventType: "completed",
      status: "completed",
      durationMs: null,
      provider: null,
      direction: null,
      confidence: null,
      expectedValue: null,
      integrityState: null,
      message: `Features computed · regime ${meta.regime || "unknown"} · SL ${meta.sl_bp}bp / TP ${meta.tp_bp}bp`,
      metadata: {
        regime: meta.regime ?? null,
        events: meta.events ?? [],
        flow_score: meta.flow_score ?? null,
        sl_bp: meta.sl_bp,
        tp_bp: meta.tp_bp,
        horizon_min: meta.horizon_min,
        volatility_sigma_bp: meta.bracket?.sigma_horizon_bp ?? null,
        timeframes: Object.keys(state.trend_by_timeframe || {}),
      },
    });

    let providerStageCompleted = false;
    try {
      const questions = buildQuestions(meta.sl_bp, meta.tp_bp, meta.horizon_min);
      const snapBuiltAtMs = Date.now();
      const decClosed = st.closedBars(this.s.decision_tf);
      const latestClosedBarTsMs = decClosed.length ? Number(decClosed[decClosed.length - 1].t || 0) : 0;
      const snapshotId = `snap-${this.run.id}-${symbol}-${options.barTimeMs ?? snapBuiltAtMs}`;
      this.liveMarketSnapshots.set(symbol, {
        snapshotId,
        capturedAtMs: snapBuiltAtMs,
        latestClosedBarTsMs,
        decisionTf: this.s.decision_tf,
      });
      const consensusMode: ConsensusOperatingMode = geminiOnly ? "SINGLE_PROVIDER" : this.s.consensus_mode;
      const executionMode: "live" | "testnet" | "paper" =
        this.s.venue === "binance-testnet" ? "testnet" : "live";

      // Pipeline order: Market Data -> Feature Engine -> Gemini AI -> Forecast Validation -> Calibration -> Strategy Selection -> Quant EV -> Signal Integrity -> Risk Gate -> Decision -> Execution
      // Strategy Selection runs strictly on market features before AI inference so provider forecasts cannot bias strategy choice.
      let stratSelection: StrategySelectionResult | null = null;
      let stratSelLegacy: ReturnType<AdaptiveStrategyManager["selectForContext"]> | null = null;
      if (this.s.strategy_selection_enabled) {
        try {
          const registryRecords = this.adaptiveStrategy.listStrategies();
          stratSelection = this.strategySelector.select({
            symbol,
            marketType: this.s.market_type || "futures",
            timeframe: this.s.decision_tf,
            regime: meta.regime_detail || meta.regime || "unknown",
            marketState: state,
            evLongR: null,
            evShortR: null,
            setupQuality: null,
            pUp: null,
            executionMode,
            allowDegradedEntries: this.s.allow_degraded_strategy_entries,
            maxDataAgeS: Math.max(this.s.signal_max_age_s || 60, 120),
            records: registryRecords,
            pinnedStrategyId: this.s.adaptive_strategy_mode === "pinned" ? this.s.pinned_strategy_id : null,
            operationalBlockReason: this.haltedReason || (this.reconciliationPending ? "reconciliation pending" : null),
          });
          this.lastStrategySelections.set(symbol, stratSelection);
        } catch (selErr: any) {
          stratSelection = {
            selectedStrategyId: null,
            selectedStrategyVersion: null,
            selectedStrategyName: null,
            selectedStrategyFamily: null,
            selectedConfigVersion: null,
            selectedLifecycleState: null,
            selectedDirectionalPreference: null,
            selectedScore: null,
            selectedExpectedValueR: null,
            selectedRiskScale: null,
            selectionStatus: "BLOCKED",
            marketRegime: "UNKNOWN",
            rawRegime: meta.regime ?? null,
            registeredCount: 0,
            eligibleCount: 0,
            candidates: [],
            reasons: [`strategy selection failed closed: ${String(selErr?.message || selErr).slice(0, 180)}`],
            evaluatedAt: Date.now(),
          };
          this.lastStrategySelections.set(symbol, stratSelection);
        }
      } else {
        stratSelLegacy = this.adaptiveStrategy.selectForContext(meta.regime_detail || meta.regime || "unknown", this.s);
      }

      const consensusSnapshot: Record<string, any> = {
        ...state,
        snapshot_id: snapshotId,
        selected_strategy: stratSelection
          ? {
              strategy_id: stratSelection.selectedStrategyId,
              version: stratSelection.selectedStrategyVersion,
              family: stratSelection.selectedStrategyFamily,
              config_version: stratSelection.selectedConfigVersion,
              market_regime: stratSelection.marketRegime,
              directional_preference: stratSelection.selectedDirectionalPreference,
              selection_status: stratSelection.selectionStatus,
            }
          : stratSelLegacy
            ? {
                strategy_id: stratSelLegacy.strategy_id,
                name: stratSelLegacy.strategy_name,
              }
            : null,
      };
      const reqBytes = Buffer.byteLength(JSON.stringify({ state: consensusSnapshot, questions }), "utf8");

      const t0 = Date.now();
      let sysRes: SystemOneResult;
      let origParsed: Record<string, ParsedAnswer>;
      let issues: string[];
      let latencyMs: number;
      let primaryAttempts: number;
      let actualProvider: string;
      let consensusResult: ConsensusResult | null = null;
      let consensusId: string | null = null;
      let providerForecastMeta: Array<Record<string, any>> = [];
      let geminiForecastValidationMeta: Record<string, any> | null = null;

      if (geminiOnly) {
        const timeoutMs = Math.max(100, Math.round((this.s.consensus_timeout_s || 20) * 1000));
        const configuredGeminiModel =
          this.dualProviderOverrides?.gemini?.model || this.s.getModelId("gemini") || this.kairos.model;
        const fcId = `fc-gemini-${this.run.id}-${symbol}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const expectedRegime = stratSelection?.marketRegime || meta.regime || null;

        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "AI_GEMINI",
          eventType: "started",
          status: "processing",
          durationMs: null,
          provider: "gemini",
          direction: null,
          confidence: null,
          expectedValue: null,
          integrityState: null,
          message: `Gemini (${configuredGeminiModel}) forecast started for ${symbol}`,
          metadata: {
            forecast_id: fcId,
            snapshot_id: snapshotId,
            model: configuredGeminiModel,
            provider_mode: "SINGLE_PROVIDER",
            provider_name: "Gemini",
            strategy_id: stratSelection?.selectedStrategyId ?? null,
          },
        });

        const recordGeminiOutcome = (
          status: ProviderForecastInput["status"],
          latMs: number,
          errorMsg: string | null,
          modelUsed: string | null,
          parsedObj?: Record<string, any> | null
        ) => {
          this.updateProviderHealth({
            provider: "gemini",
            model: modelUsed || configuredGeminiModel,
            forecastId: fcId,
            snapshotId,
            symbol,
            timeframe: this.s.decision_tf,
            horizonMin: meta.horizon_min,
            marketRegime: expectedRegime,
            status,
            latencyMs: latMs,
            error: errorMsg ? redactSecrets(errorMsg) : null,
            parsed: parsedObj ?? null,
          });
        };

        const ac = new AbortController();
        const timer = setTimeout(() => {
          ac.abort(new Error(`Gemini inference timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        let rawForecastObj: any = null;
        let geminiMeta: Record<string, any> = {};
        let rawUsage: SystemOneResult["usage"] = undefined;
        let actualModel = configuredGeminiModel;
        let attemptsUsed = 1;

        try {
          const ov = this.dualProviderOverrides?.gemini;
          if (ov) {
            if (!ov.available) {
              const unavailMsg = ov.unavailableReason || "Gemini provider is unavailable";
              recordGeminiOutcome("unavailable", Date.now() - t0, unavailMsg, configuredGeminiModel, null);
              throw new Error(unavailMsg);
            }
            const ovRaw = await Promise.race([
              Promise.resolve(ov.forecast(consensusSnapshot, questions, ac.signal)),
              new Promise<never>((_, reject) => {
                ac.signal.addEventListener(
                  "abort",
                  () => reject(new Error(String(ac.signal.reason?.message || ac.signal.reason || `Gemini timed out after ${timeoutMs}ms`))),
                  { once: true }
                );
              }),
            ]);
            if (ovRaw && typeof ovRaw === "object" && "raw" in ovRaw) {
              geminiMeta = ovRaw as Record<string, any>;
              rawForecastObj = (ovRaw as any).raw;
              actualModel = String((ovRaw as any).model || ov.model || configuredGeminiModel);
              rawUsage = (ovRaw as any).usage;
              attemptsUsed = Number((ovRaw as any).attempts || 1);
            } else {
              rawForecastObj = ovRaw;
              actualModel = String(ov.model || configuredGeminiModel);
            }
          } else {
            if (!this.s.getModelApiKey("gemini")) {
              const uncfgMsg = "GEMINI_API_KEY not configured";
              recordGeminiOutcome("unavailable", Date.now() - t0, uncfgMsg, configuredGeminiModel, null);
              throw new Error(uncfgMsg);
            }
            if (!this.budget.take()) {
              const budgetMsg = `hourly model budget (${this.budget.perHour}/h) reached`;
              recordGeminiOutcome("error", Date.now() - t0, budgetMsg, configuredGeminiModel, null);
              throw new Error(budgetMsg);
            }
            const kRes = await this.kairos.systemOne(consensusSnapshot, questions, "gemini", {
              noFallback: true,
              signal: ac.signal,
              onAttempt: () => {
                if (!this.budget.take()) {
                  throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
                }
              },
            });
            if (kRes.actualProvider && kRes.actualProvider !== "gemini") {
              const fbMsg = `Hidden fallback blocked: expected gemini, got ${kRes.actualProvider}`;
              recordGeminiOutcome("error", kRes.latencyMs || Date.now() - t0, fbMsg, configuredGeminiModel, null);
              throw new Error(fbMsg);
            }
            rawForecastObj = kRes.raw;
            actualModel = String(kRes.actualModel || configuredGeminiModel);
            rawUsage = kRes.usage;
            attemptsUsed = Number(kRes.attempts || 1);
            latencyMs = kRes.latencyMs || Date.now() - t0;
          }
        } catch (callErr: any) {
          clearTimeout(timer);
          const errText = redactSecrets(String(callErr?.message || callErr));
          const isTimeout =
            callErr?.name === "AbortError" ||
            /timed?\s*out|aborted/i.test(errText);
          const isUnavail =
            /not configured|unavailable|missing.*api.?key/i.test(errText);
          const errStatus: ProviderForecastInput["status"] = isTimeout
            ? "timeout"
            : isUnavail
              ? "unavailable"
              : "error";
          // Avoid double-recording if already recorded inside the try block
          if (!/GEMINI_API_KEY not configured|provider is unavailable|hourly model budget|Hidden fallback blocked/i.test(errText)) {
            recordGeminiOutcome(errStatus, Date.now() - t0, errText, actualModel, null);
          }
          throw new Error(`Gemini forecast failed (${errStatus}): ${errText}`);
        } finally {
          clearTimeout(timer);
        }

        latencyMs = Date.now() - t0;
        primaryAttempts = attemptsUsed;
        actualProvider = "gemini";

        // Strict schema validation & completeness check BEFORE emitting AI_GEMINI completed
        const parsedRes = parseSystemOneResponse(rawForecastObj, questions, true);
        origParsed = parsedRes.parsed;
        issues = parsedRes.issues;

        const validationErrors: string[] = [];
        if (!origParsed.long_bracket?.probs) validationErrors.push("missing or invalid long_bracket probabilities");
        if (!origParsed.short_bracket?.probs) validationErrors.push("missing or invalid short_bracket probabilities");
        if (origParsed.direction?.p == null || !Number.isFinite(origParsed.direction.p)) {
          validationErrors.push("missing or invalid direction probability");
        }
        if (issues.length > 0 && validationErrors.length === 0) {
          // Strict rejection of malformed fields in the forecast response
          for (const iss of issues) {
            if (/missing|non-finite|out-of-range|does not equal|invalid/i.test(iss)) {
              validationErrors.push(iss);
            }
          }
        }

        // Metadata freshness & snapshot consistency checks when metadata is supplied
        const maxForecastAgeS = Math.max(this.s.signal_max_age_s || 60, 120);
        const decisionNowMs = Date.now();
        if (geminiMeta.snapshotId && String(geminiMeta.snapshotId) !== snapshotId) {
          validationErrors.push(`stale/mismatched snapshotId (${String(geminiMeta.snapshotId)} != ${snapshotId})`);
        }
        if (geminiMeta.symbol && String(geminiMeta.symbol).toUpperCase() !== symbol.toUpperCase()) {
          validationErrors.push(`mismatched symbol (${String(geminiMeta.symbol)} != ${symbol})`);
        }
        if (geminiMeta.timeframe && String(geminiMeta.timeframe) !== this.s.decision_tf) {
          validationErrors.push(`mismatched timeframe (${String(geminiMeta.timeframe)} != ${this.s.decision_tf})`);
        }
        if (geminiMeta.horizonMin != null && Number(geminiMeta.horizonMin) !== Number(meta.horizon_min)) {
          validationErrors.push(`mismatched horizonMin (${String(geminiMeta.horizonMin)} != ${meta.horizon_min})`);
        }
        if (geminiMeta.forecastTs != null) {
          const fcTsMs = Number(geminiMeta.forecastTs);
          if (!Number.isFinite(fcTsMs) || decisionNowMs - fcTsMs > maxForecastAgeS * 1000) {
            validationErrors.push(`stale forecast timestamp (${String(geminiMeta.forecastTs)})`);
          }
        }

        if (validationErrors.length > 0) {
          const invMsg = `Invalid Gemini forecast schema/metadata: ${validationErrors.join("; ")}`;
          recordGeminiOutcome("invalid", latencyMs, invMsg, actualModel, origParsed);
          this.emitNeural({
            decisionId: neuralDecisionId,
            timestamp: Date.now(),
            symbol,
            stage: "FORECAST_VALIDATION",
            eventType: "failed",
            status: "failed",
            durationMs: 0,
            provider: "gemini",
            direction: null,
            confidence: null,
            expectedValue: null,
            integrityState: "INVALID",
            message: invMsg.slice(0, 260),
            metadata: {
              forecast_id: fcId,
              snapshot_id: snapshotId,
              model: actualModel,
              errors: validationErrors,
            },
          });
          throw new Error(invMsg);
        }

        const dirProb = origParsed.direction!.p!;
        const aiDirRaw: "LONG" | "SHORT" | "FLAT" =
          Math.abs(dirProb - 0.5) < 1e-6
            ? "FLAT"
            : dirProb > 0.5
              ? "LONG"
              : "SHORT";
        const aiConfRaw = Math.max(dirProb, 1 - dirProb);
        recordGeminiOutcome("ok", latencyMs, null, actualModel, origParsed);
        providerStageCompleted = true;

        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "AI_GEMINI",
          eventType: "completed",
          status: "completed",
          durationMs: latencyMs,
          provider: "gemini",
          direction: aiDirRaw,
          confidence: aiConfRaw,
          expectedValue: null,
          integrityState: null,
          message: `Gemini (${actualModel}) returned ${aiDirRaw} (${(aiConfRaw * 100).toFixed(0)}%) in ${Math.round(latencyMs)} ms`,
          metadata: {
            forecast_id: fcId,
            snapshot_id: snapshotId,
            model: actualModel,
            provider_mode: "SINGLE_PROVIDER",
            provider_name: "Gemini",
            provider_health: this.providerHealth.gemini?.state || "AVAILABLE",
            fallback_occurred: false,
            attempts: primaryAttempts,
            uncertainty: geminiMeta.uncertainty ?? null,
            reasoning_summary: geminiMeta.reasoningSummary ?? null,
            invalidating_conditions: Array.isArray(geminiMeta.invalidatingConditions) ? geminiMeta.invalidatingConditions : [],
          },
        });

        providerForecastMeta = [
          {
            provider: "gemini",
            model: actualModel,
            forecast_id: fcId,
            snapshot_id: snapshotId,
            status: "ok",
            direction: aiDirRaw,
            p_up: origParsed.direction.p,
            setup_quality: origParsed.setup_quality?.score ?? null,
            latency_ms: latencyMs,
            usable: true,
            error: null,
            rejection_reasons: [],
            calibrated: false,
          },
        ];

        geminiForecastValidationMeta = {
          forecastId: fcId,
          snapshotId,
          model: actualModel,
          schemaValid: true,
          metadataFresh: true,
          issues,
          uncertainty: geminiMeta.uncertainty ?? null,
          reasoningSummary: geminiMeta.reasoningSummary ?? null,
          invalidatingConditions: Array.isArray(geminiMeta.invalidatingConditions) ? geminiMeta.invalidatingConditions : [],
        };

        sysRes = {
          raw: rawForecastObj,
          latencyMs,
          attempts: primaryAttempts,
          requestedProvider: "gemini",
          actualProvider: "gemini",
          actualModel,
          fallbackOccurred: false,
          fallbackReason: null,
          responseStatus: "success",
          usage: rawUsage,
        };
      } else if (consensusMode !== "CONSENSUS_DISABLED") {
        const fallbackPolicy: SingleProviderFallbackPolicy =
          consensusMode === "DUAL_PROVIDER_REQUIRED"
            ? "require_dual_consensus"
            : this.s.consensus_single_provider_fallback_enabled
              ? "allow_single_provider"
              : "paper_only_single_provider";
        const timeoutMs = Math.max(100, Math.round((this.s.consensus_timeout_s || 20) * 1000));
        const expectedRegime = stratSelection?.marketRegime || meta.regime || null;

        const isSingleMode = normalizeOperatingMode(consensusMode) === "SINGLE_PROVIDER";
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "AI_CONSENSUS",
          eventType: isSingleMode ? "skipped" : "started",
          status: isSingleMode ? "not_executed" : "processing",
          durationMs: null,
          provider: isSingleMode ? this.s.primary_provider || "gemini" : "consensus",
          direction: null,
          confidence: null,
          expectedValue: null,
          integrityState: null,
          message: isSingleMode
            ? `Single-provider forecast started (${this.s.primary_provider || "gemini"}) for ${symbol}`
            : `Independent dual-AI consensus started (${consensusMode}) for ${symbol}`,
          metadata: {
            snapshot_id: snapshotId,
            operating_mode: consensusMode,
            fallback_policy: fallbackPolicy,
            strategy_id: stratSelection?.selectedStrategyId ?? null,
          },
        });

        const secStatus = this.s.secondaryProviderStatus();
        const primaryProv: AIProviderId = this.s.primary_provider || normalizeProviderId(this.s.model_provider) || "gemini";
        const secondaryProv: SecondaryProviderKind = secStatus.provider;
        const canonicalMode = normalizeOperatingMode(consensusMode);
        const approvedProviders = (this.s.approved_providers?.length ? this.s.approved_providers : [primaryProv, secondaryProv]).map((p) => p.toLowerCase());
        const selectionReliability = this.getProviderReliabilityStats(Date.now());
        const allCandidateIds: AIProviderId[] = ["gemini", "openai_compatible", "apple_bridge", "apple"];
        const effectiveMinProviders =
          consensusMode === "SINGLE_PROVIDER_FALLBACK" || canonicalMode === "SINGLE_PROVIDER"
            ? 1
            : this.s.min_providers;
        const adaptiveTargetCount = Math.max(2, Math.min(approvedProviders.length || 2, effectiveMinProviders));
        let preSelectionLog: ProviderSelectionRecord[] = [];
        let adaptiveStandby: AIProviderId[] = [];
        let adaptiveRoles: Record<string, "primary" | "secondary" | "fallback"> = {};
        let requiredPair: AIProviderId[];
        if (canonicalMode === "SINGLE_PROVIDER") {
          requiredPair = [primaryProv];
        } else if (canonicalMode === "ADAPTIVE_PROVIDER") {
          const allHealthMap = this.providerRegistry?.getAllHealth() ?? ({} as Record<AIProviderId, ProviderHealthRecord>);
          const sel = selectAdaptiveProviderCandidates({
            approvedProviders,
            preferredPrimary: primaryProv,
            preferredSecondary: secondaryProv,
            targetCount: adaptiveTargetCount,
            candidates: allCandidateIds.map((id) => {
              const ov = this.dualProviderOverrides?.[id];
              const ad = this.providerRegistry?.getAdapter(id);
              const cfg = ad?.getConfigurationStatus();
              const h = allHealthMap[id];
              const modelId = ov?.model || ad?.getIdentity().modelId || this.s.getModelId(id) || null;
              const calKey = `${id}::${String(modelId || "").trim().toLowerCase()}`;
              const rel = selectionReliability[calKey] ?? selectionReliability[id];
              const configured = ov ? Boolean(ov.available) : Boolean(cfg?.configured);
              const healthState = ov
                ? ov.available
                  ? "AVAILABLE"
                  : "UNAVAILABLE"
                : h?.state || (cfg?.configured ? "CONFIGURED" : "NOT_CONFIGURED");
              return {
                providerId: id,
                modelId,
                configured,
                healthState,
                latencyMs: h?.latencyMs ?? null,
                calibrated: Boolean(rel && rel.calibrated && rel.status === "sufficient"),
                sampleSize: rel?.sampleSize ?? 0,
                unavailableReason: ov?.unavailableReason || h?.failureReason || cfg?.reason || null,
              };
            }),
          });
          requiredPair = sel.selected as AIProviderId[];
          adaptiveStandby = sel.standby as AIProviderId[];
          adaptiveRoles = sel.roles;
          preSelectionLog = sel.selectionLog;
          if (requiredPair.length === 0) {
            requiredPair = Array.from(new Set([primaryProv, secondaryProv])).filter((p) => approvedProviders.includes(p));
          }
        } else {
          requiredPair = [primaryProv, secondaryProv];
        }
        const providerDisplayLabel = (prov: string): string => {
          const ad = this.providerRegistry?.getAdapter(prov);
          if (ad) {
            const id = ad.getIdentity();
            return id.modelId && id.providerId === "openai_compatible" ? `${id.providerName} (${id.modelId})` : id.providerName;
          }
          if (prov === "gemini") return "Gemini";
          if (prov === "apple") return "Apple Intelligence";
          if (prov === "openai_compatible") return secStatus.model ? `OpenAI-Compatible (${secStatus.model})` : "OpenAI-Compatible Secondary";
          if (prov === "apple_bridge") return "Apple Intelligence Bridge";
          return prov;
        };

        const buildProviderSpec = (prov: AIProviderId) => {
          const ov = this.dualProviderOverrides?.[prov];
          if (ov) {
            return {
              provider: prov,
              model:
                ov.model ||
                (prov === "gemini" || prov === "apple"
                  ? this.s.getModelId(prov)
                  : secStatus.model) ||
                `${prov}-override`,
              available: ov.available,
              unavailableReason: ov.unavailableReason ?? null,
              forecast: async (isolatedSnapshot: Record<string, any>, signal: AbortSignal) => {
                const rawRes = await ov.forecast(isolatedSnapshot, questions, signal);
                const rawObj = rawRes?.raw ?? rawRes;
                const { parsed, issues: pIssues } = parseSystemOneResponse(rawObj, questions);
                if (pIssues.length > 0 && (!parsed.long_bracket?.probs || !parsed.short_bracket?.probs || parsed.direction?.p == null)) {
                  throw new Error(`Incomplete ${prov} response: ${pIssues.join("; ")}`);
                }
                if (rawRes && typeof rawRes === "object" && "raw" in rawRes) {
                  return Object.assign(parsed, { __meta: rawRes });
                }
                return parsed;
              },
            };
          }

          if (prov === "openai_compatible") {
            const cfg = this.providerRegistry?.getAdapter("openai_compatible")?.getConfigurationStatus();
            return {
              provider: prov,
              model: secStatus.model || "openai-compatible",
              available: Boolean(cfg?.configured ?? secStatus.configured),
              unavailableReason: cfg?.reason || secStatus.reason,
              forecast: async (isolatedSnapshot: Record<string, any>, signal: AbortSignal) => {
                if (!this.budget.take()) {
                  throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
                }
                const res = await callOpenAiCompatibleForecast({
                  baseUrl: this.s.secondary_ai_base_url,
                  model: this.s.secondary_ai_model,
                  apiKey: this.s.secondary_ai_api_key,
                  state: isolatedSnapshot,
                  questions,
                  signal,
                  timeoutMs,
                  allowLocalEndpoint: Boolean(this.s.secondary_ai_allow_local),
                  enforceSsrf: true,
                });
                const { parsed, issues: pIssues } = parseSystemOneResponse(res.raw, questions);
                if (pIssues.length > 0 && (!parsed.long_bracket?.probs || !parsed.short_bracket?.probs || parsed.direction?.p == null)) {
                  throw new Error(`Incomplete ${prov} response: ${pIssues.join("; ")}`);
                }
                return Object.assign(parsed, {
                  __meta: {
                    model: res.actualModel,
                    usage: res.usage,
                    attempts: 1,
                  },
                });
              },
            };
          }

          if (prov === "apple_bridge") {
            const cfg = this.providerRegistry?.getAdapter("apple_bridge")?.getConfigurationStatus();
            return {
              provider: prov,
              model: secStatus.model || "apple-bridge",
              available: Boolean(cfg?.configured ?? secStatus.configured),
              unavailableReason: cfg?.reason || secStatus.reason,
              forecast: async (isolatedSnapshot: Record<string, any>, signal: AbortSignal) => {
                if (!this.budget.take()) {
                  throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
                }
                const res = await callAppleBridgeForecast({
                  bridgeUrl: this.s.apple_bridge_url,
                  token: this.s.apple_bridge_token,
                  state: isolatedSnapshot,
                  questions,
                  signal,
                  timeoutMs,
                  allowLocalEndpoint: Boolean(this.s.apple_bridge_allow_local),
                  enforceSsrf: true,
                });
                const { parsed, issues: pIssues } = parseSystemOneResponse(res.raw, questions);
                if (pIssues.length > 0 && (!parsed.long_bracket?.probs || !parsed.short_bracket?.probs || parsed.direction?.p == null)) {
                  throw new Error(`Incomplete ${prov} response: ${pIssues.join("; ")}`);
                }
                return Object.assign(parsed, {
                  __meta: {
                    model: res.actualModel,
                    usage: res.usage,
                    attempts: 1,
                  },
                });
              },
            };
          }

          const avail =
            prov === "gemini"
              ? Boolean(this.s.getModelApiKey("gemini"))
              : appleIntelligenceAvailable();
          const reason =
            prov === "gemini"
              ? (avail ? null : "GEMINI_API_KEY not configured")
              : (avail ? null : (appleIntelligenceStatus().reason || "Apple Intelligence unavailable on this platform"));
          return {
            provider: prov,
            model: this.s.getModelId(prov) || prov,
            available: avail,
            unavailableReason: reason,
            forecast: async (isolatedSnapshot: Record<string, any>, signal: AbortSignal) => {
              if (!this.budget.take()) {
                throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
              }
              // CRITICAL: pass noFallback: true so secondary never silently substitutes Gemini during dual consensus!
              const res = await this.kairos.systemOne(isolatedSnapshot, questions, prov, {
                noFallback: true,
                signal,
                onAttempt: () => {
                  if (!this.budget.take()) {
                    throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
                  }
                },
              });
              const { parsed, issues: pIssues } = parseSystemOneResponse(res.raw, questions);
              if (pIssues.length > 0 && (!parsed.long_bracket?.probs || !parsed.short_bracket?.probs || parsed.direction?.p == null)) {
                throw new Error(`Incomplete ${prov} response: ${pIssues.join("; ")}`);
              }
              return Object.assign(parsed, {
                __meta: {
                  model: res.actualModel,
                  usage: res.usage,
                  attempts: res.attempts,
                },
              });
            },
          };
        };

        const consensusCallbacks = {
          snapshotId,
          symbol,
          timeframe: this.s.decision_tf,
          horizonMin: meta.horizon_min,
          marketRegime: expectedRegime,
          onProviderStart: (prov: string, model: string | undefined, fcId: string) => {
            const role: "primary" | "secondary" | "fallback" =
              canonicalMode === "ADAPTIVE_PROVIDER" && adaptiveRoles[prov]
                ? adaptiveRoles[prov]
                : prov === primaryProv
                  ? "primary"
                  : "secondary";
            const isPrimaryRole = role === "primary" || prov === primaryProv;
            const stage: NeuralCoreStage = isPrimaryRole
              ? prov === "gemini"
                ? "AI_GEMINI"
                : "AI_PRIMARY"
              : prov === "apple" || prov === "apple_bridge"
                ? "AI_APPLE"
                : "AI_SECONDARY";
            this.emitNeural({
              decisionId: neuralDecisionId,
              timestamp: Date.now(),
              symbol,
              stage,
              eventType: "started",
              status: "processing",
              durationMs: null,
              provider: prov,
              direction: null,
              confidence: null,
              expectedValue: null,
              integrityState: null,
              message: `${providerDisplayLabel(prov)} independent forecast started${role === "fallback" ? " (adaptive fallback)" : ""}`,
              metadata: {
                forecast_id: fcId,
                snapshot_id: snapshotId,
                model: model ?? null,
                provider_name: providerDisplayLabel(prov),
                role,
              },
            });
          },
          onProviderFinish: (pf: ProviderForecastInput) => {
            this.updateProviderHealth(pf);
            const role: "primary" | "secondary" | "fallback" =
              canonicalMode === "ADAPTIVE_PROVIDER" && adaptiveRoles[pf.provider]
                ? adaptiveRoles[pf.provider]
                : pf.provider === primaryProv
                  ? "primary"
                  : "secondary";
            const isPrimaryRole = role === "primary" || pf.provider === primaryProv;
            const stage: NeuralCoreStage = isPrimaryRole
              ? pf.provider === "gemini"
                ? "AI_GEMINI"
                : "AI_PRIMARY"
              : pf.provider === "apple" || pf.provider === "apple_bridge"
                ? "AI_APPLE"
                : "AI_SECONDARY";
            if (pf.status === "ok" && (isPrimaryRole || stage === providerStage)) {
              providerStageCompleted = true;
            }
            const label = providerDisplayLabel(pf.provider);
            const pDir =
              pf.status === "ok" && pf.parsed?.direction?.p != null
                ? Math.abs(pf.parsed.direction.p - 0.5) < 1e-6
                  ? "FLAT"
                  : pf.parsed.direction.p > 0.5
                    ? "LONG"
                    : "SHORT"
                : null;
            const pConf =
              pf.status === "ok" && pf.parsed?.direction?.p != null
                ? Math.max(pf.parsed.direction.p, 1 - pf.parsed.direction.p)
                : null;
            this.emitNeural({
              decisionId: neuralDecisionId,
              timestamp: Date.now(),
              symbol,
              stage,
              eventType: pf.status === "ok" ? "completed" : pf.status === "unavailable" ? "skipped" : "failed",
              status: pf.status === "ok" ? "completed" : pf.status === "unavailable" ? "unavailable" : "failed",
              durationMs: pf.latencyMs,
              provider: pf.provider,
              direction: pDir,
              confidence: pConf,
              expectedValue: null,
              integrityState: null,
              message:
                pf.status === "ok"
                  ? `${label} returned ${pDir || "NEUTRAL"} in ${pf.latencyMs} ms`
                  : `${label} ${pf.status}: ${redactSecrets(pf.error || "unavailable")}`,
              metadata: {
                forecast_id: pf.forecastId ?? null,
                snapshot_id: pf.snapshotId ?? snapshotId,
                model: pf.model ?? null,
                provider_name: label,
                role,
                status: pf.status,
                aborted: Boolean(pf.aborted),
              },
            });
          },
        };

        let rawProviderResults = await runIndependentConsensusForecast(
          consensusSnapshot,
          requiredPair.map(buildProviderSpec),
          timeoutMs,
          {
            ...consensusCallbacks,
            dedupeKey: `${snapshotId}:${this.s.decision_tf}`,
            dedupeMap: this.consensusInFlight,
          }
        );

        // Adaptive runtime fallback: if initial batch falls short of target usable count, promote healthy approved standby provider(s) on the exact same frozen snapshot
        if (canonicalMode === "ADAPTIVE_PROVIDER" && adaptiveStandby.length > 0) {
          let usableSoFar = rawProviderResults.filter((r) => r.status === "ok" && Boolean(r.parsed)).length;
          let standbyIdx = 0;
          while (usableSoFar < adaptiveTargetCount && standbyIdx < adaptiveStandby.length) {
            const needed = adaptiveTargetCount - usableSoFar;
            const promote = adaptiveStandby.slice(standbyIdx, standbyIdx + needed);
            standbyIdx += promote.length;
            for (const pId of promote) {
              adaptiveRoles[pId] = "fallback";
              const existingIdx = preSelectionLog.findIndex((x) => x.provider === pId);
              const rec: ProviderSelectionRecord = {
                provider: pId,
                model: this.dualProviderOverrides?.[pId]?.model || this.s.getModelId(pId) || null,
                role: "fallback",
                selected: true,
                reason: `adaptive fallback promoted (${usableSoFar}/${adaptiveTargetCount} usable after prior batch)`,
              };
              if (existingIdx >= 0) preSelectionLog[existingIdx] = rec;
              else preSelectionLog.push(rec);
            }
            const fallbackResults = await runIndependentConsensusForecast(
              consensusSnapshot,
              promote.map(buildProviderSpec),
              timeoutMs,
              consensusCallbacks
            );
            rawProviderResults = [...rawProviderResults, ...fallbackResults];
            usableSoFar = rawProviderResults.filter((r) => r.status === "ok" && Boolean(r.parsed)).length;
          }
        }

        // Unwrap optional __meta envelope from provider responses cleanly without mutating parsed answer keys
        const normalizedInputs: ProviderForecastInput[] = rawProviderResults.map((pf) => {
          if (!pf.parsed || !(pf.parsed as any).__meta) return pf;
          const { __meta, ...cleanParsed } = pf.parsed as Record<string, any>;
          return {
            ...pf,
            model: __meta.model ?? pf.model,
            snapshotId: __meta.snapshotId ?? pf.snapshotId,
            forecastTs: __meta.forecastTs ?? pf.forecastTs,
            symbol: __meta.symbol ?? pf.symbol,
            timeframe: __meta.timeframe ?? pf.timeframe,
            horizonMin: __meta.horizonMin ?? pf.horizonMin,
            marketRegime: __meta.marketRegime ?? pf.marketRegime,
            uncertainty: __meta.uncertainty ?? pf.uncertainty,
            reasoningSummary: __meta.reasoningSummary ?? pf.reasoningSummary,
            invalidatingConditions: Array.isArray(__meta.invalidatingConditions) ? __meta.invalidatingConditions : pf.invalidatingConditions,
            rawUsage: __meta.usage ?? null,
            attempts: __meta.attempts ?? pf.attempts,
            parsed: cleanParsed,
          };
        });

        const decisionNowMs = Date.now();
        const reliability = this.getProviderReliabilityStats(decisionNowMs);
        consensusResult = evaluateConsensus(normalizedInputs, reliability, {
          operatingMode: consensusMode,
          fallbackPolicy,
          isLiveVenue: this.s.venue === "binance",
          maxProbDisagreement: this.s.consensus_max_prob_disagreement,
          maxEvDisagreementR: this.s.consensus_max_ev_disagreement_r,
          minSampleForWeighting: this.s.consensus_min_calibration_samples,
          requireCalibrationForLive: this.s.consensus_require_calibration_for_live,
          requireProviderMetadata: true,
          approvedProviders: this.s.approved_providers,
          minProviders: effectiveMinProviders,
          allowSingleProviderLive: this.s.consensus_live_single_confirmed,
          requiredProviders: requiredPair,
          preSelectionLog,
          slBp: meta.sl_bp,
          tpBp: meta.tp_bp,
          costs: meta.costs,
          costsLong: meta.costs_long,
          costsShort: meta.costs_short,
          expectedSnapshotId: snapshotId,
          expectedSymbol: symbol,
          expectedTimeframe: this.s.decision_tf,
          expectedHorizonMin: meta.horizon_min,
          expectedMarketRegime: expectedRegime,
          maxForecastAgeS: Math.max(this.s.signal_max_age_s || 60, 120),
          nowMs: decisionNowMs,
        });
        consensusId = `con-${this.run.id}-${symbol}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        providerForecastMeta = consensusResult.providerResults.map((pr) => ({
          provider: pr.provider,
          model: pr.model,
          forecast_id: pr.forecastId,
          snapshot_id: pr.snapshotId,
          status: pr.status,
          direction: pr.direction,
          ev_long_r: pr.evLong,
          ev_short_r: pr.evShort,
          p_up: pr.pUp,
          hold_prob: pr.holdProb,
          setup_quality: pr.setupQuality,
          latency_ms: pr.latencyMs,
          usable: pr.usable,
          error: pr.error ? redactSecrets(pr.error) : null,
          rejection_reasons: pr.rejectionReasons.map((r) => redactSecrets(r)),
          calibration_version: pr.calibrationVersion,
          calibrated: pr.calibrated,
        }));

        const conStatus =
          !consensusResult.consensusPerformed && canonicalMode === "SINGLE_PROVIDER"
            ? "not_executed"
            : consensusResult.status === "AGREEMENT" && consensusResult.authorized
              ? "completed"
              : consensusResult.status === "PROVIDER_FAILURE"
                ? "failed"
                : consensusResult.allowPaperOnly
                  ? "paper_only"
                  : "blocked";
        const conDir: NeuralCoreEvent["direction"] =
          consensusResult.direction === "LONG"
            ? "LONG"
            : consensusResult.direction === "SHORT"
              ? "SHORT"
              : "FLAT";
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "AI_CONSENSUS",
          eventType: !consensusResult.consensusPerformed && canonicalMode === "SINGLE_PROVIDER"
            ? "skipped"
            : conStatus === "completed"
              ? "completed"
              : conStatus === "failed"
                ? "failed"
                : "blocked",
          status: conStatus,
          durationMs: Date.now() - t0,
          provider: consensusResult.usableProviders.join("+") || "consensus",
          direction: conDir,
          confidence: consensusResult.confidence,
          expectedValue: consensusResult.combinedExpectedValue,
          integrityState: consensusResult.integrityImpact === "invalid" ? "INVALID" : consensusResult.integrityImpact === "restricted" ? "RESTRICTED" : consensusResult.integrityImpact === "caution" ? "CAUTION" : "VALID",
          message:
            !consensusResult.consensusPerformed && canonicalMode === "SINGLE_PROVIDER"
              ? `Single-provider forecast (${consensusResult.direction}) · ${consensusResult.usableProviders.join("+") || this.s.primary_provider}`
              : `${consensusResult.status} (${consensusResult.direction}) · ${consensusResult.usableProviders.length}/${rawProviderResults.length || requiredPair.length} providers · ${consensusResult.reasons[0] || ""}`.slice(0, 260),
          metadata: {
            consensus_id: consensusId,
            snapshot_id: snapshotId,
            operating_mode: consensusMode,
            canonical_mode: consensusResult.canonicalMode,
            consensus_performed: consensusResult.consensusPerformed,
            single_provider: consensusResult.singleProvider,
            consensus_status: consensusResult.status,
            consensus_direction: consensusResult.direction,
            disagreement_score: consensusResult.disagreementScore,
            probability_disagreement: consensusResult.probabilityDisagreement,
            max_prob_disagreement: consensusResult.maxProbDisagreement,
            ev_disagreement_r: consensusResult.evDisagreementR,
            ev_disagreement_long_r: consensusResult.evDisagreementLongR,
            ev_disagreement_short_r: consensusResult.evDisagreementShortR,
            max_ev_disagreement_r: consensusResult.maxEvDisagreementR,
            provider_identity_valid: consensusResult.providerIdentityValid,
            provider_identity_errors: consensusResult.providerIdentityErrors.map((r) => redactSecrets(r)),
            calibrated: consensusResult.calibrated,
            calibration_required_for_live: consensusResult.calibrationRequiredForLive,
            calibration_versions: consensusResult.calibrationVersions,
            primary_provider: consensusResult.primaryProvider,
            primary_forecast_id: consensusResult.primaryForecastId,
            gemini_forecast_id: consensusResult.geminiForecastId,
            apple_forecast_id: consensusResult.appleForecastId,
            secondary_provider: consensusResult.secondaryProvider ?? secondaryProv,
            secondary_forecast_id: consensusResult.secondaryForecastId ?? consensusResult.appleForecastId,
            usable_providers: consensusResult.usableProviders,
            unavailable_or_failed: consensusResult.unavailableOrFailed.map((u) => ({
              ...u,
              error: u.error ? redactSecrets(u.error) : null,
            })),
            selection_log: consensusResult.selectionLog,
            authorized: consensusResult.authorized,
            reasons: consensusResult.reasons.map((r) => redactSecrets(r)),
          },
        });

        if (!consensusResult.blendedParsed) {
          const failRow: ConsensusRecordDbRow = {
            consensus_id: consensusId,
            decision_id: null,
            snapshot_id: snapshotId,
            symbol,
            timeframe: this.s.decision_tf,
            ts: consensusResult.createdAt,
            operating_mode: consensusMode,
            status: consensusResult.status,
            direction: consensusResult.direction,
            disagreement_score: consensusResult.disagreementScore,
            combined_ev_r: null,
            gemini_forecast_id: consensusResult.geminiForecastId,
            apple_forecast_id: consensusResult.appleForecastId,
            strategy_id: stratSelection?.selectedStrategyId ?? null,
            strategy_version: stratSelection?.selectedStrategyVersion ?? null,
            calibrated: consensusResult.calibrated,
            payload: {
              authorized: consensusResult.authorized,
              allow_paper_only: consensusResult.allowPaperOnly,
              probability_disagreement: consensusResult.probabilityDisagreement,
              max_prob_disagreement: consensusResult.maxProbDisagreement,
              ev_disagreement_r: consensusResult.evDisagreementR,
              ev_disagreement_long_r: consensusResult.evDisagreementLongR,
              ev_disagreement_short_r: consensusResult.evDisagreementShortR,
              max_ev_disagreement_r: consensusResult.maxEvDisagreementR,
              provider_identity_valid: consensusResult.providerIdentityValid,
              provider_identity_errors: consensusResult.providerIdentityErrors.map((r) => redactSecrets(r)),
              calibration_required_for_live: consensusResult.calibrationRequiredForLive,
              reasons: consensusResult.reasons.map((r) => redactSecrets(r)),
              providers: providerForecastMeta,
              calibration_versions: consensusResult.calibrationVersions,
              fallback_policy: fallbackPolicy,
            },
          };
          this.lastConsensusBySymbol.set(symbol, failRow);
          recordConsensusDb(failRow);
          throw new Error(`Dual-AI consensus failed (${consensusResult.status}): ${consensusResult.reasons.join("; ")}`);
        }

        origParsed = consensusResult.blendedParsed;
        issues = [];
        latencyMs = Date.now() - t0;
        primaryAttempts = 1;
        actualProvider =
          consensusResult.usableProviders.length > 1
            ? "consensus"
            : consensusResult.usableProviders[0] || requestedProvider;
        sysRes = {
          raw: { answers: origParsed },
          latencyMs,
          attempts: 1,
          requestedProvider: "consensus",
          actualProvider,
          actualModel: consensusResult.providersEvaluated
            .filter((p) => p.usable)
            .map((p) => `${p.provider}:${p.model || p.provider}`)
            .join("+"),
          fallbackOccurred: consensusResult.mode === "single_provider_fallback",
          fallbackReason:
            consensusResult.mode === "single_provider_fallback"
              ? consensusResult.reasons[0] || "single-provider fallback"
              : null,
          responseStatus: consensusResult.mode === "single_provider_fallback" ? "fallback" : "success",
        };
      } else {
        if (!this.budget.canTake()) {
          throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
        }
        const providerDisplay = (p: string) =>
          p === "apple"
            ? "Apple Intelligence"
            : p === "apple_bridge"
              ? "Apple Bridge"
              : p === "openai_compatible"
                ? "OpenAI-compatible"
                : "Gemini";

        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: t0,
          symbol,
          stage: providerStage,
          eventType: "started",
          status: "processing",
          durationMs: null,
          provider: requestedProvider,
          direction: null,
          confidence: null,
          expectedValue: null,
          integrityState: null,
          message: `${providerDisplay(requestedProvider)} forecast requested for ${symbol}`,
        });
        sysRes = await this.callKairosSystemOne(state, questions);
        latencyMs = sysRes.latencyMs;
        primaryAttempts = sysRes.attempts;
        const parsedRes = parseSystemOneResponse(sysRes.raw, questions);
        origParsed = parsedRes.parsed;
        issues = parsedRes.issues;

        if (!origParsed.long_bracket?.probs || !origParsed.short_bracket?.probs || origParsed.direction?.p == null) {
          throw new Error(`Incomplete model response: ${issues.join("; ") || "missing bracket or direction probabilities"}`);
        }

        actualProvider = sysRes.actualProvider || requestedProvider;
        const actualStage: NeuralCoreStage =
          sysRes.fallbackOccurred && actualProvider !== requestedProvider
            ? actualProvider === "apple" || actualProvider === "apple_bridge"
              ? "AI_APPLE"
              : "AI_SECONDARY"
            : actualProvider === "gemini"
              ? "AI_GEMINI"
              : "AI_PRIMARY";
        const aiDirRaw: "LONG" | "SHORT" = origParsed.direction.p >= 0.5 ? "LONG" : "SHORT";
        const aiConfRaw = origParsed.direction.p >= 0.5 ? origParsed.direction.p : 1 - origParsed.direction.p;

        if (sysRes.fallbackOccurred && actualStage !== providerStage) {
          this.emitNeural({
            decisionId: neuralDecisionId,
            timestamp: Date.now(),
            symbol,
            stage: providerStage,
            eventType: "failed",
            status: "failed",
            durationMs: latencyMs || Date.now() - t0,
            provider: requestedProvider,
            direction: null,
            confidence: null,
            expectedValue: null,
            integrityState: null,
            message: redactSecrets(sysRes.fallbackReason || `${requestedProvider} fell back to ${actualProvider}`),
          });
        }
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: actualStage,
          eventType: "completed",
          status: "completed",
          durationMs: sysRes.latencyMs || latencyMs || Date.now() - t0,
          provider: actualProvider,
          direction: aiDirRaw,
          confidence: aiConfRaw,
          expectedValue: null,
          integrityState: null,
          message: `${providerDisplay(actualProvider)} returned ${aiDirRaw} (${(aiConfRaw * 100).toFixed(0)}%) in ${Math.round(sysRes.latencyMs || latencyMs || Date.now() - t0)} ms`,
          metadata: {
            model: sysRes.actualModel || this.kairos.model,
            fallback_occurred: Boolean(sysRes.fallbackOccurred),
            fallback_reason: sysRes.fallbackReason || null,
            attempts: sysRes.attempts || primaryAttempts || 1,
          },
        });
        if (actualStage === providerStage) {
          providerStageCompleted = true;
        }
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "AI_CONSENSUS",
          eventType: "skipped",
          status: "not_executed",
          durationMs: 0,
          provider: null,
          direction: null,
          confidence: null,
          expectedValue: null,
          integrityState: null,
          message: `Dual-provider consensus disabled (single-provider ${actualProvider} forecast)`,
          metadata: { consensus_performed: false, operating_mode: "CONSENSUS_DISABLED", fallback_policy: "single_provider" },
        });
      }

      const costs = meta.costs;
      const costsLong = meta.costs_long || costs;
      const costsShort = meta.costs_short || costs;
      const preEvL = origParsed.long_bracket?.probs ? bracketEv(origParsed.long_bracket.probs, meta.sl_bp, meta.tp_bp, costsLong) : -99;
      const preEvS = origParsed.short_bracket?.probs ? bracketEv(origParsed.short_bracket.probs, meta.sl_bp, meta.tp_bp, costsShort) : -99;
      const nearActionable = Math.max(preEvL, preEvS) >= this.s.min_edge_r - 0.25;
      const budgetHealthy = this.budget.perHour > 0 ? this.budget.used() / this.budget.perHour < 0.75 : true;

      let usedParsed = origParsed;
      let symmetrized = false;
      let mirrorAgree: boolean | null = null;
      let mirParsedForProbe: Record<string, ParsedAnswer> | null = null;
      let totalAttempts = primaryAttempts;
      const isSingleProviderMode =
        geminiOnly ||
        consensusMode === "CONSENSUS_DISABLED" ||
        normalizeOperatingMode(consensusMode) === "SINGLE_PROVIDER";
      const canSymmetrizeWithKairos =
        geminiOnly
          ? actualProvider === "gemini" && !this.dualProviderOverrides?.gemini
          : actualProvider === "gemini" || actualProvider === "apple";
      if (isSingleProviderMode && canSymmetrizeWithKairos && this.s.symmetrize && (forceProbe || options.manual || nearActionable || budgetHealthy) && this.budget.canTake()) {
        try {
          const mState = mirrorState(state);
          const { raw: mRaw, attempts: mirAttempts } = await this.callKairosSystemOne(mState, questions, geminiOnly ? "gemini" : actualProvider, geminiOnly);
          totalAttempts += mirAttempts;
          const { parsed: mParsed, issues: mIssues } = parseSystemOneResponse(mRaw, questions);
          if (mParsed.long_bracket?.probs && mParsed.short_bracket?.probs && mParsed.direction?.p != null) {
            mirParsedForProbe = mParsed;
            usedParsed = symmetrizeParsed(origParsed, mParsed);
            symmetrized = true;
            const oP = origParsed.direction?.p ?? 0.5;
            const mP = mParsed.direction.p;
            const origTie = Math.abs(oP - 0.5) < 1e-6;
            const mirTie = Math.abs(mP - 0.5) < 1e-6;
            if (origTie && mirTie) mirrorAgree = true;
            else if (origTie || mirTie) mirrorAgree = false;
            else mirrorAgree = (oP > 0.5) === (1 - mP > 0.5);
          } else if (mIssues.length) {
            issues.push(...mIssues.map((m) => `mirror:${m}`));
          }
        } catch {
          // fallback to unsymmetrized
        }
      }

      const lbRaw = origParsed.long_bracket?.probs;
      const sbRaw = origParsed.short_bracket?.probs;
      const lbUsed = usedParsed.long_bracket?.probs;
      const sbUsed = usedParsed.short_bracket?.probs;
      const base = meta.base_rates;

      const evLongRaw = lbRaw ? bracketEv(lbRaw, meta.sl_bp, meta.tp_bp, costsLong) : null;
      const evShortRaw = sbRaw ? bracketEv(sbRaw, meta.sl_bp, meta.tp_bp, costsShort) : null;
      const evLongBase = base?.long_bracket ? bracketEv(base.long_bracket, meta.sl_bp, meta.tp_bp, costsLong) : null;
      const evShortBase = base?.short_bracket ? bracketEv(base.short_bracket, meta.sl_bp, meta.tp_bp, costsShort) : null;

      const pUpRaw = origParsed.direction?.p ?? 0.5;
      const pUpUsed = usedParsed.direction?.p ?? 0.5;
      const pBigRaw = usedParsed.big_move?.p ?? null;

      // Phase 2 STEP 4-6: Probability Validation -> Forecast Coherence -> Integrity State
      // MUST execute BEFORE calibration, EV authorization, and final action selection!
      const integrityCfg = {
        requireAllSevenDimensions: this.s.require_all_seven_questions,
        cautionEvMultiplier: this.s.integrity_caution_ev_mult,
        cautionCoherenceThreshold: this.s.integrity_caution_threshold,
        restrictedCoherenceThreshold: this.s.integrity_restricted_threshold,
        invalidCoherenceThreshold: this.s.integrity_invalid_threshold,
      };
      const forecastValidation = validateSevenQuestionForecast(usedParsed, integrityCfg);
      const evLongCoherence = lbUsed ? bracketEv(lbUsed, meta.sl_bp, meta.tp_bp, costsLong) : evLongRaw;
      const evShortCoherence = sbUsed ? bracketEv(sbUsed, meta.sl_bp, meta.tp_bp, costsShort) : evShortRaw;
      const coherenceResult = evaluateForecastCoherence({
        lbUsed,
        sbUsed,
        evLongRaw: evLongCoherence,
        evShortRaw: evShortCoherence,
        pUpUsed,
        pBigRaw,
        returnDistribution: usedParsed.return_distribution?.probs,
        mirrorAgree,
      });
      const integrity = classifyIntegrityState(forecastValidation, coherenceResult, integrityCfg);
      if (consensusResult) {
        const rank: Record<typeof integrity.state, number> = {
          VALID: 0,
          CAUTION: 1,
          RESTRICTED: 2,
          INVALID: 3,
        };
        const conImpactState =
          consensusResult.integrityImpact === "invalid"
            ? "INVALID"
            : consensusResult.integrityImpact === "restricted"
              ? "RESTRICTED"
              : consensusResult.integrityImpact === "caution"
                ? "CAUTION"
                : null;
        if (conImpactState && rank[conImpactState] > rank[integrity.state]) {
          integrity.state = conImpactState;
        }
        if (conImpactState === "RESTRICTED" || conImpactState === "INVALID") {
          for (const cr of consensusResult.reasons) {
            const safe = redactSecrets(cr);
            if (safe && !integrity.reasons.includes(safe)) integrity.reasons.push(safe);
          }
        } else if (conImpactState === "CAUTION") {
          for (const cr of consensusResult.reasons) {
            const safe = redactSecrets(cr);
            if (safe && !integrity.warnings.includes(safe)) integrity.warnings.push(safe);
          }
        }
      }
      const coherence = integrity.coherence;
      const coherenceFlags = integrity.flags;

      if (geminiOnly) {
        const fvStatus = !forecastValidation.ok || integrity.state === "INVALID"
          ? "failed"
          : integrity.state === "RESTRICTED"
            ? "blocked"
            : integrity.state === "CAUTION"
              ? "caution"
              : "completed";
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "FORECAST_VALIDATION",
          eventType: fvStatus === "completed" || fvStatus === "caution" ? "completed" : fvStatus === "failed" ? "failed" : "blocked",
          status: fvStatus,
          durationMs: null,
          provider: "gemini",
          direction: origParsed.direction?.p != null ? (Math.abs(origParsed.direction.p - 0.5) < 1e-6 ? "FLAT" : origParsed.direction.p > 0.5 ? "LONG" : "SHORT") : null,
          confidence: origParsed.direction?.p != null ? Math.max(origParsed.direction.p, 1 - origParsed.direction.p) : null,
          expectedValue: null,
          integrityState: integrity.state,
          message:
            fvStatus === "completed"
              ? `Schema & coherence validated (coherence ${coherence.toFixed(2)})`
              : `Forecast validation ${integrity.state}: ${(integrity.reasons[0] || integrity.warnings[0] || "validation issue")}`.slice(0, 260),
          metadata: {
            ...(geminiForecastValidationMeta || {}),
            forecast_validation_ok: forecastValidation.ok,
            coherence,
            flags: coherenceFlags,
            warnings: integrity.warnings,
            reasons: integrity.reasons,
            missing_dimensions: integrity.missingDimensions,
          },
        });
      }

      this.emitNeural({
        decisionId: neuralDecisionId,
        timestamp: Date.now(),
        symbol,
        stage: "FORECAST_INTEGRITY",
        eventType: integrity.state === "INVALID" || integrity.state === "RESTRICTED" ? "blocked" : "completed",
        status:
          integrity.state === "VALID"
            ? "completed"
            : integrity.state === "CAUTION"
              ? "caution"
              : "blocked",
        durationMs: null,
        provider: null,
        direction: null,
        confidence: null,
        expectedValue: null,
        integrityState: integrity.state,
        message:
          integrity.state === "VALID"
            ? `Integrity VALID (coherence ${coherence.toFixed(2)})`
            : integrity.state === "CAUTION"
              ? `Integrity CAUTION: ${(integrity.warnings[0] || "stricter EV margin applied")}`
              : `Integrity ${integrity.state}: ${(integrity.reasons.join("; ") || "coherence failure")}`,
        metadata: {
          coherence,
          flags: coherenceFlags,
          warnings: integrity.warnings,
          reasons: integrity.reasons,
          missing_dimensions: integrity.missingDimensions,
        },
      });

      // Phase 2 STEP 7: Apply calibration weights (zeroing weight on drift alarm if drift_action === "base")
      const drift = this.getDriftStatus();
      const bracketDrift = drift.bracket?.alarm;
      const dirDrift = drift.direction?.alarm;
      const bigDrift = drift.big_move?.alarm;
      const wBrk = this.s.drift_action === "base" && bracketDrift ? 0 : this.calibrator.weights.bracket.model;
      const wDir = this.s.drift_action === "base" && dirDrift ? 0 : this.calibrator.weights.direction.model;
      const wBig = this.s.drift_action === "base" && bigDrift ? 0 : this.calibrator.weights.big_move.model;
      this.calibrator.overrides = {
        long_bracket: this.s.drift_action === "base" && !!bracketDrift,
        direction: this.s.drift_action === "base" && !!dirDrift,
        big_move: this.s.drift_action === "base" && !!bigDrift,
      };

      const blendBracket = (mod?: Record<string, number>, bas?: Record<string, number>) => {
        if (!mod) return undefined;
        if (!bas) return mod;
        return {
          target_first: wBrk * mod.target_first + (1 - wBrk) * bas.target_first,
          stop_first: wBrk * mod.stop_first + (1 - wBrk) * bas.stop_first,
          neither: wBrk * mod.neither + (1 - wBrk) * bas.neither,
        };
      };

      // Phase 2 STEP 8: Net Expected Value (after calibration, using directional cost model)
      const lbCal = blendBracket(lbUsed, base?.long_bracket);
      const sbCal = blendBracket(sbUsed, base?.short_bracket);
      const evLong = lbCal ? bracketEv(lbCal, meta.sl_bp, meta.tp_bp, costsLong) : evLongRaw;
      const evShort = sbCal ? bracketEv(sbCal, meta.sl_bp, meta.tp_bp, costsShort) : evShortRaw;

      const setupQ = usedParsed.setup_quality?.score ?? 0;
      const pUp = base?.direction_up != null ? wDir * pUpUsed + (1 - wDir) * base.direction_up : pUpUsed;
      const pBigBase = base?.big_move ?? null;
      const pBig = pBigRaw != null && pBigBase != null ? wBig * pBigRaw + (1 - wBig) * pBigBase : pBigRaw;

      let expMoveInD: number | null = null;
      let distRiskLong: ReturnType<typeof evaluateReturnDistributionRisk> | null = null;
      let distRiskShort: ReturnType<typeof evaluateReturnDistributionRisk> | null = null;
      if (usedParsed.return_distribution?.probs) {
        distRiskLong = evaluateReturnDistributionRisk(usedParsed.return_distribution.probs, meta.sl_bp, meta.tp_bp, "long");
        distRiskShort = evaluateReturnDistributionRisk(usedParsed.return_distribution.probs, meta.sl_bp, meta.tp_bp, "short");
        expMoveInD = distRiskLong.expected_r;
      }
      const evLongAdj = evLong != null ? evLong - (distRiskLong?.skew_penalty_r ?? 0) : null;
      const evShortAdj = evShort != null ? evShort - (distRiskShort?.skew_penalty_r ?? 0) : null;

      // Phase 2 STEP 9: Risk & Integrity Authorization -> Position Direction Selection
      // Use tail-skew-adjusted EV consistently and NEVER break exact ties toward LONG.
      const effEvLong = evLongAdj ?? evLong;
      const effEvShort = evShortAdj ?? evShort;
      const evTie =
        effEvLong == null || effEvShort == null || Math.abs(effEvLong - effEvShort) < 1e-6;
      const modelPreferred: "long" | "short" | "flat" = evTie
        ? "flat"
        : effEvLong! > effEvShort!
          ? "long"
          : "short";
      const netBestRaw =
        modelPreferred === "long"
          ? effEvLong
          : modelPreferred === "short"
            ? effEvShort
            : effEvLong != null && effEvShort != null
              ? Math.max(effEvLong, effEvShort)
              : null;
      const chosenCosts = modelPreferred === "short" ? costsShort : costsLong;
      this.emitNeural({
        decisionId: neuralDecisionId,
        timestamp: Date.now(),
        symbol,
        stage: "QUANT_ANALYSIS",
        eventType: "completed",
        status: "completed",
        durationMs: null,
        provider: null,
        direction: modelPreferred === "long" ? "LONG" : modelPreferred === "short" ? "SHORT" : "FLAT",
        confidence: null,
        expectedValue: netBestRaw != null ? roundTo(netBestRaw, 3) : null,
        integrityState: integrity.state,
        message: `Quant EV: L ${effEvLong != null ? effEvLong.toFixed(2) : "—"}R / S ${effEvShort != null ? effEvShort.toFixed(2) : "—"}R · costs ${chosenCosts.target_bp ?? "—"}/${chosenCosts.stop_bp ?? "—"} bp`,
        metadata: {
          ev_long_r: evLong != null ? roundTo(evLong, 3) : null,
          ev_short_r: evShort != null ? roundTo(evShort, 3) : null,
          ev_long_adj_r: evLongAdj != null ? roundTo(evLongAdj, 3) : null,
          ev_short_adj_r: evShortAdj != null ? roundTo(evShortAdj, 3) : null,
          ev_long_raw_r: evLongRaw != null ? roundTo(evLongRaw, 3) : null,
          ev_short_raw_r: evShortRaw != null ? roundTo(evShortRaw, 3) : null,
          target_bp: chosenCosts.target_bp ?? null,
          stop_bp: chosenCosts.stop_bp ?? null,
          time_bp: chosenCosts.time_bp ?? null,
          funding_bp: chosenCosts.funding_bp ?? null,
          spread_bp: state.order_book?.spread_bp ?? null,
        },
      });
      const flowPreferred: "long" | "short" | null = meta.flow_score > 0.02 ? "long" : meta.flow_score < -0.02 ? "short" : null;
      let candidateSide: "long" | "short" = modelPreferred === "short" ? "short" : "long";
      const reasons: string[] = [];

      if (this.s.direction_source === "flow") {
        if (!flowPreferred) reasons.push("neutral order flow");
        else candidateSide = flowPreferred;
      } else if (this.s.direction_source === "agree") {
        if (!flowPreferred || modelPreferred === "flat" || flowPreferred !== modelPreferred) {
          reasons.push(`model (${modelPreferred}) & flow (${flowPreferred || "neutral"}) disagree`);
        }
      } else if (modelPreferred === "flat") {
        reasons.push("neutral expected value tie (no directional edge)");
      }

      const bestEv = modelPreferred === "flat" ? netBestRaw : (candidateSide === "long" ? effEvLong : effEvShort);
      let action: "long" | "short" | "flat" = "flat";
      let strictAction: "long" | "short" | "flat" = "flat";
      let exploration = false;
      let explorationModeClass: "none" | "paper_experimental" | "live_experimental" = "none";

      const safetyReasons: string[] = [];
      const alphaReasons: string[] = [];

      // Evaluate consensus authorization & direction consistency across consensus, calibrated EV side, and selected strategy
      const consensusSide: "long" | "short" | null =
        consensusResult && consensusResult.direction === "LONG"
          ? "long"
          : consensusResult && consensusResult.direction === "SHORT"
            ? "short"
            : null;
      if (consensusResult && !consensusResult.authorized) {
        if (consensusResult.reasons.length > 0) {
          for (const r of consensusResult.reasons) {
            safetyReasons.push(redactSecrets(r));
          }
        } else {
          safetyReasons.push(`consensus ${consensusResult.status}`);
        }
      } else if (consensusSide && consensusSide !== candidateSide) {
        safetyReasons.push(
          `consensus direction ${consensusResult!.direction} conflicts with calibrated EV side ${candidateSide.toUpperCase()}`
        );
      }
      const strategyCheckSide: "long" | "short" = consensusSide ?? candidateSide;

      // Second post-AI strategy compatibility and suitability evaluation using actual calibrated probabilities and EV.
      // Keeps pre-AI strategy selection independent while validating the selected strategy against post-AI forecast metrics.
      let postAiStratSelection: StrategySelectionResult | null = null;
      if (stratSelection && stratSelection.selectedStrategyId && stratSelection.selectionStatus === "SELECTED") {
        try {
          const registryRecords = this.adaptiveStrategy.listStrategies();
          postAiStratSelection = this.strategySelector.select({
            symbol,
            marketType: this.s.market_type || "futures",
            timeframe: this.s.decision_tf,
            regime: meta.regime_detail || meta.regime || "unknown",
            marketState: state,
            evLongR: evLong,
            evShortR: evShort,
            setupQuality: Math.max(0, Math.min(1, setupQ / 4)),
            pUp: pUp,
            proposedDirection: strategyCheckSide,
            executionMode,
            allowDegradedEntries: this.s.allow_degraded_strategy_entries,
            maxDataAgeS: Math.max(this.s.signal_max_age_s || 60, 120),
            records: registryRecords,
            pinnedStrategyId: stratSelection.selectedStrategyId, // Pinned to pre-AI selected strategy — prevents silent strategy switching!
          });
        } catch (postErr: any) {
          const errMsg = redactSecrets(String(postErr?.message || postErr)).slice(0, 180);
          this.recordDiagnostic("model", "warn", `post-AI strategy check failed: ${errMsg}`, symbol);
          postAiStratSelection = {
            selectedStrategyId: stratSelection.selectedStrategyId,
            selectedStrategyVersion: stratSelection.selectedStrategyVersion,
            selectedStrategyName: stratSelection.selectedStrategyName,
            selectedStrategyFamily: stratSelection.selectedStrategyFamily,
            selectedConfigVersion: stratSelection.selectedConfigVersion,
            selectedLifecycleState: stratSelection.selectedLifecycleState,
            selectedDirectionalPreference: stratSelection.selectedDirectionalPreference,
            selectedScore: null,
            selectedExpectedValueR: null,
            selectedRiskScale: null,
            selectionStatus: "BLOCKED",
            marketRegime: stratSelection.marketRegime,
            rawRegime: stratSelection.rawRegime,
            registeredCount: stratSelection.registeredCount,
            eligibleCount: 0,
            candidates: [],
            reasons: [`post-AI evaluation error: ${errMsg}`],
            evaluatedAt: Date.now(),
          };
        }
      }

      if (postAiStratSelection && postAiStratSelection.selectionStatus !== "SELECTED") {
        safetyReasons.push(`post-AI strategy evaluation failed: ${postAiStratSelection.reasons[0] || postAiStratSelection.selectionStatus}`);
      }

      if (stratSelection) {
        const evDirCompat =
          stratSelection.selectionStatus === "SELECTED"
            ? checkStrategyDirectionCompatibility(stratSelection.selectedDirectionalPreference, candidateSide)
            : {
                compatible: false,
                strategyDirection: stratSelection.selectedDirectionalPreference,
                proposedDirection: candidateSide,
                reason: stratSelection.reasons[0] || `strategy selection ${stratSelection.selectionStatus}`,
              };
        const conDirCompat =
          stratSelection.selectionStatus === "SELECTED" && consensusSide
            ? checkStrategyDirectionCompatibility(stratSelection.selectedDirectionalPreference, consensusSide)
            : evDirCompat;
        const dirCompat = !conDirCompat.compatible ? conDirCompat : evDirCompat;

        if (stratSelection.selectionStatus !== "SELECTED") {
          safetyReasons.push(stratSelection.reasons[0] || `strategy selection ${stratSelection.selectionStatus}`);
          const staleTickerReason = stratSelection.candidates
            .flatMap((c) => c.reasons)
            .find((r) => r.includes("stale ticker"));
          if (staleTickerReason) {
            this.recordDiagnostic("market_data", "warn", `stale market ticker blocked strategy selection (${staleTickerReason})`, symbol);
          }
        } else if (!dirCompat.compatible) {
          safetyReasons.push(dirCompat.reason);
        }

        const neuralStrategyDir: "LONG" | "SHORT" | "FLAT" =
          stratSelection.selectedDirectionalPreference === "LONG"
            ? "LONG"
            : stratSelection.selectedDirectionalPreference === "SHORT"
              ? "SHORT"
              : stratSelection.selectedDirectionalPreference === "BOTH"
                ? (candidateSide === "long" ? "LONG" : "SHORT")
                : "FLAT";
        const strategyStageOk = stratSelection.selectionStatus === "SELECTED" && dirCompat.compatible;

        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "STRATEGY_SELECTION",
          eventType: strategyStageOk ? "completed" : "blocked",
          status: strategyStageOk ? "completed" : "blocked",
          durationMs: null,
          provider: null,
          direction: neuralStrategyDir,
          confidence: stratSelection.selectedScore != null ? Math.max(0, Math.min(1, stratSelection.selectedScore)) : null,
          expectedValue: stratSelection.selectedExpectedValueR,
          integrityState: integrity.state,
          message: strategyStageOk
            ? `${stratSelection.selectedStrategyName} (${stratSelection.selectedStrategyVersion}) · ${stratSelection.selectedDirectionalPreference} matches ${candidateSide.toUpperCase()} · ${stratSelection.marketRegime} · ${stratSelection.eligibleCount}/${stratSelection.registeredCount} eligible`
            : stratSelection.selectionStatus === "SELECTED"
              ? dirCompat.reason
              : (stratSelection.reasons[0] || `${stratSelection.selectionStatus} in ${stratSelection.marketRegime}`),
          metadata: {
            selection_status: stratSelection.selectionStatus,
            market_regime: stratSelection.marketRegime,
            raw_regime: stratSelection.rawRegime,
            registered_count: stratSelection.registeredCount,
            eligible_count: stratSelection.eligibleCount,
            selected_strategy_id: stratSelection.selectedStrategyId,
            selected_strategy_version: stratSelection.selectedStrategyVersion,
            selected_strategy_name: stratSelection.selectedStrategyName,
            selected_strategy_family: stratSelection.selectedStrategyFamily,
            selected_config_version: stratSelection.selectedConfigVersion,
            selected_lifecycle_state: stratSelection.selectedLifecycleState,
            strategy_directional_preference: stratSelection.selectedDirectionalPreference,
            proposed_direction: candidateSide.toUpperCase(),
            direction_compatible: dirCompat.compatible,
            direction_reason: dirCompat.reason,
            ev_long_r: evLong != null ? roundTo(evLong, 3) : null,
            ev_short_r: evShort != null ? roundTo(evShort, 3) : null,
            integrity_state: integrity.state,
            strategy_selection_ts: stratSelection.evaluatedAt,
            selected_score: stratSelection.selectedScore,
            selected_expected_value_r: stratSelection.selectedExpectedValueR,
            post_ai_evaluation: postAiStratSelection ? {
              selection_status: postAiStratSelection.selectionStatus,
              selected_score: postAiStratSelection.selectedScore,
              selected_expected_value_r: postAiStratSelection.selectedExpectedValueR,
              reasons: postAiStratSelection.reasons,
            } : null,
            reasons: strategyStageOk ? stratSelection.reasons : [...stratSelection.reasons, dirCompat.reason],
            candidates: stratSelection.candidates.slice(0, 10),
          },
        });
      } else if (stratSelLegacy && stratSelLegacy.blocked) {
        safetyReasons.push(stratSelLegacy.reason);
      }

      const activeStrategyId = stratSelection ? stratSelection.selectedStrategyId : stratSelLegacy?.strategy_id ?? null;
      const activeStrategyName = stratSelection ? stratSelection.selectedStrategyName : stratSelLegacy?.strategy_name ?? null;
      const activeStrategyVersion = stratSelection ? stratSelection.selectedStrategyVersion : null;
      const activeStrategyFamily = stratSelection ? stratSelection.selectedStrategyFamily : null;
      const activeStrategyConfigVersion = stratSelection ? stratSelection.selectedConfigVersion : null;
      const activeStrategyRiskScale = stratSelection ? stratSelection.selectedRiskScale : stratSelLegacy?.risk_scale ?? null;
      const activeStrategyReason = stratSelection ? stratSelection.reasons.join(" · ") : stratSelLegacy?.reason ?? null;
      const activeStrategyStatus = stratSelection
        ? stratSelection.selectionStatus
        : stratSelLegacy && !stratSelLegacy.blocked
          ? "SELECTED"
          : "BLOCKED";
      const activeStrategyRegime = stratSelection ? stratSelection.marketRegime : (meta.regime ?? null);
      const activeStrategyScore = stratSelection ? stratSelection.selectedScore : null;
      const activeStrategyEvR = stratSelection ? stratSelection.selectedExpectedValueR : null;
      const activeStrategyReasons = stratSelection ? stratSelection.reasons : stratSelLegacy ? [stratSelLegacy.reason] : [];
      const activeStrategyCandidates = stratSelection ? stratSelection.candidates : [];
      const activeStrategyEvaluatedAt = stratSelection ? stratSelection.evaluatedAt : Date.now();
      const activeStrategyDirPref = stratSelection ? stratSelection.selectedDirectionalPreference : null;
      const activeDirCompat =
        stratSelection && stratSelection.selectionStatus === "SELECTED"
          ? checkStrategyDirectionCompatibility(stratSelection.selectedDirectionalPreference, strategyCheckSide)
          : null;
      const activeEvDirCompat =
        stratSelection && stratSelection.selectionStatus === "SELECTED"
          ? checkStrategyDirectionCompatibility(stratSelection.selectedDirectionalPreference, candidateSide)
          : null;
      const activeStrategyDirCompatible = stratSelection
        ? Boolean(activeDirCompat?.compatible && activeEvDirCompat?.compatible)
        : null;
      const activeStrategyDirReason = stratSelection
        ? (!activeDirCompat?.compatible
            ? activeDirCompat?.reason
            : activeEvDirCompat?.reason) ?? (stratSelection.reasons[0] || `strategy selection ${stratSelection.selectionStatus}`)
        : null;

      // Integrity state machine gates live entries BEFORE alpha/exploration authorization!
      if (integrity.state === "INVALID") {
        safetyReasons.push(`forecast INVALID (${integrity.reasons.join("; ") || "integrity failure"})`);
      } else if (integrity.state === "RESTRICTED") {
        safetyReasons.push(`forecast RESTRICTED (${integrity.reasons.join("; ") || "coherence restriction"})`);
      } else if (integrity.state === "CAUTION" && integrity.warnings.length > 0) {
        // Record warnings; stricter EV threshold applied below
        issues.push(...integrity.warnings.map((w) => `caution:${w}`));
      }

      if (this.s.drift_action === "pause" && drift.alarm) {
        safetyReasons.push("paused on drift alarm");
      }
      if (this.s.require_validated) {
        const valRes = this.isSymbolValidated(symbol);
        if (!valRes.ok) safetyReasons.push(`unvalidated (${valRes.why})`);
      }
      if (state.order_book?.available && state.order_book?.spread_bp != null && state.order_book.spread_bp > this.s.max_spread_bp) {
        safetyReasons.push(`spread ${state.order_book.spread_bp}bp > max ${this.s.max_spread_bp}bp`);
      }
      if (this.s.min_depth_mult > 0 && state.order_book?.available) {
        const equity = this.accountState?.wallet?.equity || 1000;
        const slFrac = meta.sl_bp / 10000;
        const estNotional = Math.min(this.s.max_notional_usdt, ((equity * this.s.risk_per_trade_pct) / 100) / Math.max(0.0005, slFrac));
        if (meta.depth10_usd < estNotional * this.s.min_depth_mult) {
          safetyReasons.push(`depth $${meta.depth10_usd} < ${this.s.min_depth_mult}× size`);
        }
      }
      if (candidateSide === "short" && !this.s.allow_short) {
        safetyReasons.push("shorts disabled");
      }
      if (candidateSide === "short" && this.s.market_type === "spot") {
        safetyReasons.push("spot market does not allow short entries");
      }

      const regimeHurdle = this.getRegimeEdgeAdjustment(meta.regime);
      const setupCal = this.getSetupQualityCalibration();
      const setupBucket = setupQ < 2 ? "low" : setupQ < 3 ? "mid" : "high";
      const setupBucketStats = setupCal.buckets[setupBucket];
      const setupPenaltyR =
        setupCal.n >= 25 && setupBucketStats.n >= 10 && setupBucketStats.mean_r != null && setupBucketStats.mean_r < -0.1
          ? 0.05
          : 0;
      const baseRequiredEdgeR =
        integrity.state === "CAUTION"
          ? Math.max(this.s.min_edge_r, this.s.min_edge_r * integrity.evMarginMultiplier)
          : this.s.min_edge_r;
      const requiredEdgeR = Math.max(baseRequiredEdgeR, regimeHurdle.effective_min_edge_r) + setupPenaltyR;

      const chosenDistRisk = candidateSide === "long" ? distRiskLong : distRiskShort;
      const bestEvAdj = candidateSide === "long" ? evLongAdj : evShortAdj;
      if (chosenDistRisk && chosenDistRisk.skew_penalty_r > 0) {
        issues.push(`tail_skew:${candidateSide}:-${chosenDistRisk.skew_penalty_r.toFixed(2)}R`);
      }
      if (regimeHurdle.hurdle_bump_r > 0) {
        issues.push(`regime_hurdle:${regimeHurdle.regime}:+${regimeHurdle.hurdle_bump_r.toFixed(2)}R`);
      }
      if (setupPenaltyR > 0) {
        issues.push(`setup_cal:${setupBucket}:+${setupPenaltyR.toFixed(2)}R`);
      }

      if (this.s.trade_trigger === "events" && (!meta.events?.length || meta.events[0] === "none")) {
        alphaReasons.push("no market event");
      }
      if (this.s.allowed_regimes.length && !this.s.allowed_regimes.includes(String(meta.regime).toLowerCase())) {
        alphaReasons.push(`regime ${meta.regime} filtered`);
      }
      if (this.s.require_big_move && pBig != null && pBigBase != null && pBig < pBigBase) {
        alphaReasons.push(`P(big move) ${(pBig * 100).toFixed(0)}% < base ${(pBigBase * 100).toFixed(0)}%`);
      }
      const evForGate = bestEvAdj ?? bestEv;
      if (evForGate == null || evForGate < requiredEdgeR) {
        const adjNote =
          chosenDistRisk && chosenDistRisk.skew_penalty_r > 0 && bestEv != null
            ? ` (raw ${bestEv.toFixed(2)}R, tail -${chosenDistRisk.skew_penalty_r.toFixed(2)}R)`
            : "";
        alphaReasons.push(`EV ${evForGate?.toFixed(2) ?? "—"}R${adjNote} < min ${requiredEdgeR.toFixed(2)}R`);
      }
      if (setupQ < this.s.min_setup_quality) {
        alphaReasons.push(`setup ${setupQ.toFixed(2)} < ${this.s.min_setup_quality}`);
      }
      if (candidateSide === "long" && pUp < 0.5 + this.s.min_direction_margin) {
        alphaReasons.push(`P(up) ${(pUp * 100).toFixed(1)}% < ${(50 + this.s.min_direction_margin * 100).toFixed(1)}%`);
      }
      if (candidateSide === "short" && 1 - pUp < 0.5 + this.s.min_direction_margin) {
        alphaReasons.push(`P(down) ${((1 - pUp) * 100).toFixed(1)}% < ${(50 + this.s.min_direction_margin * 100).toFixed(1)}%`);
      }

      reasons.push(...safetyReasons, ...alphaReasons);

      // Phase 2 STEP 10: Preliminary Strategy/Alpha Authorization (subject to hard Phase 4 quality gates below)
      if (reasons.length === 0 && integrity.allowLiveNormal) {
        strictAction = candidateSide;
        action = candidateSide;
        reasons.push(`EV +${bestEv!.toFixed(2)}R, setup ${setupQ.toFixed(2)}/4, integrity ${integrity.state}`);
      } else if (this.s.exploration_mode) {
        const expAuth = authorizeExploration({
          explorationMode: this.s.exploration_mode,
          explorationLiveAuthorized: this.s.exploration_live_authorized,
          isLiveVenue: this.s.venue === "binance",
          integrityState: integrity.state,
          bestEv,
          evLong: effEvLong,
          evShort: effEvShort,
          minLeanR: this.s.explore_min_lean_r,
          safetyReasons,
          alphaReasonsCount: alphaReasons.length,
          exploreRiskPct: this.s.explore_risk_pct,
          normalRiskPct: this.s.risk_per_trade_pct,
        });
        if (expAuth.authorized) {
          action = candidateSide;
          exploration = true;
          explorationModeClass = expAuth.mode;
          reasons.push(expAuth.reason);
        } else {
          reasons.push(expAuth.reason);
        }
      }

      // Phase 4.1: Structured Market-Data Integrity, Honest Calibration Semantics & Authoritative Quality Gates
      const nowMs = Date.now();
      const marketTypeNorm: "futures" | "spot" = this.s.market_type === "spot" ? "spot" : "futures";
      const decTfLabel = TF_LABEL[this.s.decision_tf] || this.s.decision_tf;
      const decBars = st.bars[this.s.decision_tf] || [];
      let barsMonotonic = true;
      for (let bi = 1; bi < decBars.length; bi++) {
        if (Number(decBars[bi]?.t ?? 0) <= Number(decBars[bi - 1]?.t ?? 0)) {
          barsMonotonic = false;
          break;
        }
      }
      const unfinalizedCount = decBars.filter((b) => b.closed === false).length;
      const decTfBlock = state.trend_by_timeframe?.[decTfLabel];
      const indicatorsValid = Boolean(
        decTfBlock &&
        Number.isFinite(decTfBlock.atr14_pct) &&
        Number.isFinite(decTfBlock.rsi14) &&
        meta.sigma_bp != null &&
        Number.isFinite(meta.sigma_bp) &&
        meta.sigma_bp > 0
      );
      const equityForDepth = this.accountState?.wallet?.equity || 1000;
      const slFracForDepth = Math.max(0.0005, meta.sl_bp / 10000);
      const estNotionalForDepth = Math.min(
        this.s.max_notional_usdt,
        ((equityForDepth * this.s.risk_per_trade_pct) / 100) / slFracForDepth
      );
      const minRequiredDepthUsd = this.s.min_depth_mult > 0 ? estNotionalForDepth * this.s.min_depth_mult : 0;
      const orderBookRequired = Boolean(
        (this.s.entry_mode === "maker" && !this.s.maker_allow_market_fallback) ||
        this.s.venue === "binance" ||
        (this.s as any).require_order_book ||
        activeStrategyId === "order-flow-imbalance-v1"
      );
      const maxTickerAgeGateS = Math.min(45, Math.max(15, this.s.signal_max_age_s || 45));
      const maxBookAgeGateS =
        this.s.entry_mode === "maker"
          ? Math.max(1, this.s.maker_max_book_age_s || 15)
          : Math.max(45, this.s.signal_max_age_s || 60);

      const mdReport: MarketDataIntegrityReport = evaluateMarketDataIntegrity({
        price: meta.price,
        tickerAgeS: meta.freshness?.ticker_age_s ?? null,
        maxTickerAgeS: maxTickerAgeGateS,
        candlesFinalized: unfinalizedCount === 0,
        decisionBarsCount: decBars.length,
        minDecisionBars: 20,
        candlesMonotonic: barsMonotonic,
        candleGapsCount: Number(st.missing_candle_gaps?.[this.s.decision_tf] ?? 0),
        requiredTimeframesPresent: Boolean(decTfBlock),
        indicatorsValid,
        orderBookRequired,
        bookAvailable: Boolean(state.order_book?.available),
        bookAgeS: meta.freshness?.book_age_s ?? null,
        maxBookAgeS: maxBookAgeGateS,
        spreadBp: state.order_book?.spread_bp ?? null,
        maxSpreadBp: this.s.max_spread_bp,
        depth10Usd: meta.depth10_usd ?? null,
        minRequiredDepthUsd,
        marketType: marketTypeNorm,
        derivativesAvailable: Boolean(state.derivatives && state.derivatives.funding_rate_bp != null),
        derivativesFresh: meta.freshness?.derivs_fresh,
      });
      if (mdReport.components.priceTicker?.status === "STALE_DATA") {
        const ageTxt = meta.freshness?.ticker_age_s != null ? `${meta.freshness.ticker_age_s}s old` : "stale";
        this.recordDiagnostic("market_data", "warn", `Blocked ${symbol} entry: stale market ticker (${ageTxt})`, symbol);
      }

      // Honest component-level calibration flags (never use default 0.5 weight as calibrated evidence)
      const bracketCalReport = this.calibrator.report?.bracket;
      const directionCalReport = this.calibrator.report?.direction;
      const retDistCalReport = this.calibrator.report?.return_distribution;
      const directionCalibrated = consensusResult
        ? consensusResult.calibrated
        : Boolean(directionCalReport?.fitted === true);
      const bracketCalibrated = consensusResult
        ? consensusResult.calibrated
        : Boolean(bracketCalReport?.fitted === true);
      const returnDistributionCalibrated = Boolean(retDistCalReport?.fitted === true);

      // Gemini-specific historical calibration lookup segmented by provider|model|symbol|marketType|horizon|regime|strategy
      const activeModelIdForCal = String(sysRes.actualModel || this.s.getModelId("gemini") || "default").trim().toLowerCase();
      const calSegmentKey = makeCalibrationSegmentKey({
        provider: "gemini",
        modelId: activeModelIdForCal,
        symbol,
        marketType: marketTypeNorm,
        horizonMin: meta.horizon_min,
        marketRegime: activeStrategyRegime || meta.regime,
        strategyId: activeStrategyId,
      });
      const calByKey = geminiOnly ? this.getProviderReliabilityStats(nowMs) : {};
      const geminiRelKey = `gemini::${activeModelIdForCal}`;
      const geminiRel = geminiOnly ? (calByKey[geminiRelKey] ?? calByKey.gemini ?? null) : null;
      const geminiSegStats = geminiOnly && geminiRel?.segmentStats ? (geminiRel.segmentStats[calSegmentKey] ?? null) : null;
      const geminiSampleCount = geminiSegStats?.sampleSize ?? geminiRel?.sampleSize ?? 0;
      const geminiMinRequired = this.s.consensus_min_calibration_samples;
      const geminiHistoricalCalibrated = Boolean(
        geminiOnly && geminiRel?.calibrated && geminiRel?.status === "sufficient" && (!geminiSegStats || geminiSegStats.sampleSize >= geminiMinRequired)
      );

      const threeClass = deriveThreeClassProbabilities({
        pUp,
        longBracket: lbCal,
        shortBracket: sbCal,
        returnDistribution: usedParsed.return_distribution?.probs,
        directionCalibrated: geminiOnly ? Boolean(directionCalibrated && geminiHistoricalCalibrated) : directionCalibrated,
        bracketCalibrated: geminiOnly ? Boolean(bracketCalibrated && geminiHistoricalCalibrated) : bracketCalibrated,
        returnDistributionCalibrated,
      });
      const providerCalibrated = geminiOnly
        ? geminiHistoricalCalibrated
        : consensusResult
          ? consensusResult.calibrated
          : Boolean(directionCalibrated && bracketCalibrated);
      const signalCalibrated = Boolean(providerCalibrated && threeClass.probabilitiesCalibrated);
      const rawReturnDistUsed = threeClass.probabilitySource === "return_distribution" && !returnDistributionCalibrated;
      const calibrationSource = signalCalibrated
        ? consensusResult
          ? "provider_consensus+empirical"
          : "gemini_empirical_calibrator"
        : rawReturnDistUsed && providerCalibrated
          ? "uncalibrated_return_distribution"
          : "uncalibrated";
      const rawConfidenceVal = roundTo(
        Math.max(threeClass.probabilityUp, threeClass.probabilityDown, threeClass.probabilityNeutral),
        4
      );
      const calibrationMetadata: CalibrationComponentMetadata = {
        directionCalibrated: geminiOnly ? Boolean(directionCalibrated && geminiHistoricalCalibrated) : directionCalibrated,
        bracketCalibrated: geminiOnly ? Boolean(bracketCalibrated && geminiHistoricalCalibrated) : bracketCalibrated,
        returnDistributionCalibrated,
        multiclassCalibrated: signalCalibrated,
        providerCalibrated,
        rawReturnDistributionUsed: rawReturnDistUsed,
        probabilitiesCalibrated: threeClass.probabilitiesCalibrated,
        calibrationSource,
        rawConfidence: rawConfidenceVal,
      };
      const calibratedConfidenceVal = signalCalibrated
        ? consensusResult?.confidence != null
          ? roundTo(Math.min(consensusResult.confidence, rawConfidenceVal), 4)
          : rawConfidenceVal
        : null;

      if (geminiOnly) {
        const calStatusMsg = signalCalibrated
          ? `Gemini calibrated (${geminiSampleCount} samples · ${calSegmentKey})`
          : `Insufficient Gemini calibration data (${geminiSampleCount}/${geminiMinRequired}) — raw probabilities uncalibrated; safe-entry policy active`;
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "CALIBRATION",
          eventType: "completed",
          status: signalCalibrated ? "completed" : "caution",
          durationMs: null,
          provider: "gemini",
          direction: null,
          confidence: calibratedConfidenceVal,
          expectedValue: null,
          integrityState: integrity.state,
          message: calStatusMsg.slice(0, 260),
          metadata: {
            provider: "gemini",
            model: sysRes.actualModel || this.s.getModelId("gemini"),
            symbol,
            market_type: marketTypeNorm,
            horizon_min: meta.horizon_min,
            regime: meta.regime ?? null,
            strategy_id: activeStrategyId,
            segment_key: calSegmentKey,
            calibrated: signalCalibrated,
            sample_size: geminiSampleCount,
            min_required: geminiMinRequired,
            safe_entry_policy: !signalCalibrated,
            calibration_source: calibrationSource,
            brier_score: geminiSegStats?.brierScore ?? geminiRel?.brierScore ?? null,
            log_loss: geminiSegStats?.logLoss ?? geminiRel?.logLoss ?? null,
            excludes_other_providers: true,
          },
        });
      }

      const entropy = computePredictiveEntropy(
        threeClass.probabilityUp,
        threeClass.probabilityDown,
        threeClass.probabilityNeutral
      );
      const proposedSideForContract: "long" | "short" | "flat" =
        action !== "flat" ? action : modelPreferred;
      const featEv = extractFeatureEvidence(state, proposedSideForContract, decTfLabel);
      const rewardRiskRatio = meta.sl_bp > 0 ? meta.tp_bp / meta.sl_bp : 0;
      const isPaperOnlySig = Boolean(exploration && explorationModeClass === "paper_experimental");
      const calibrationRequired = Boolean(
        this.s.venue === "binance" &&
        (consensusResult ? consensusResult.calibrationRequiredForLive : this.s.consensus_require_calibration_for_live)
      );

      const gateEval = evaluateSignalQualityGates({
        dataIntegrityOk: mdReport.dataIntegrityOk,
        snapshotFresh: mdReport.snapshotFresh,
        tickerAgeS: meta.freshness?.ticker_age_s ?? null,
        maxDataAgeS: maxTickerAgeGateS,
        liquidityOk: mdReport.liquidityOk,
        spreadBp: state.order_book?.spread_bp ?? null,
        maxSpreadBp: this.s.max_spread_bp,
        depth10Usd: meta.depth10_usd ?? null,
        forecastValid: forecastValidation.ok,
        integrityState: integrity.state,
        calibrated: signalCalibrated,
        calibrationRequired,
        consensusOk: !consensusResult || consensusResult.authorized,
        consensusStatus: consensusResult?.status ?? null,
        strategyEligible: !stratSelection || (stratSelection.selectionStatus === "SELECTED" && Boolean(activeStrategyDirCompatible)),
        strategyReason: activeStrategyDirReason,
        netEvR: evForGate,
        requiredEdgeR,
        rewardRiskRatio,
        regimeCompatible: !stratSelection || stratSelection.selectionStatus === "SELECTED",
        marketRegime: String(meta.regime || "UNKNOWN"),
        executionFeasible: !(candidateSide === "short" && (!this.s.allow_short || marketTypeNorm === "spot")),
        executionReason:
          candidateSide === "short" && marketTypeNorm === "spot"
            ? "spot market does not allow short entries"
            : candidateSide === "short" && !this.s.allow_short
              ? "shorts disabled"
              : null,
        isPaperExploration: isPaperOnlySig,
        marketDataReport: mdReport,
      });

      // MANDATORY AUTHORIZATION ENFORCEMENT:
      // Any failed hard quality gate forces FLAT / REJECTED; high confidence or exploration never overrides it.
      if (!gateEval.allHardPassed) {
        action = "flat";
        strictAction = "flat";
        exploration = false;
        explorationModeClass = "none";
        for (const gr of gateEval.failedHardReasons) {
          if (!reasons.includes(gr)) reasons.push(gr);
        }
      }

      const signalId = `sig-${this.run.id}-${symbol}-${this.nextId.dec}-${nowMs}`;
      const finalIsPaperOnly = Boolean(action !== "flat" && exploration && explorationModeClass === "paper_experimental");
      const rawVenueAuth: SignalAuthorizationStatus | null = finalIsPaperOnly
        ? "AUTHORIZED_PAPER"
        : this.s.venue === "binance-testnet"
          ? "AUTHORIZED_TESTNET"
          : this.s.venue === "binance"
            ? "AUTHORIZED_LIVE"
            : null;
      if (action !== "flat" && !rawVenueAuth) {
        action = "flat";
        strictAction = "flat";
        exploration = false;
        explorationModeClass = "none";
        const venueErr = `unknown or unconfigured venue (${String(this.s.venue || "missing")})`;
        if (!reasons.includes(venueErr)) reasons.push(venueErr);
      }
      const finalProposedSide: "long" | "short" | "flat" = action !== "flat" ? action : "flat";
      const sigAction: SignalDecisionAction =
        action === "long" ? "BUY" : action === "short" ? "SELL" : "FLAT";
      const sigAuthStatus: SignalAuthorizationStatus =
        action === "flat" || !rawVenueAuth ? "REJECTED" : rawVenueAuth;
      const sigLifecycle: SignalLifecycleState =
        action === "flat" ? "REJECTED" : "APPROVED";
      const providerIdentities = consensusResult
        ? consensusResult.usableProviders
        : [sysRes.actualProvider || this.s.model_provider];
      const modelIdentities = consensusResult
        ? consensusResult.providersEvaluated
            .filter((p) => p.usable)
            .map((p) => String(p.model || p.provider))
        : [String(sysRes.actualModel || this.kairos.model)];
      const combinedRejectionReasons =
        action === "flat"
          ? Array.from(new Set([...gateEval.failedHardReasons, ...safetyReasons, ...alphaReasons, ...reasons.filter((r) => !r.startsWith("EV +"))]))
          : [];
      const signalContract: SignalContract = {
        signalId,
        decisionId: this.nextId.dec,
        symbol,
        marketType: marketTypeNorm,
        direction: sigAction,
        proposedSide: finalProposedSide,
        forecastTimestamp: nowMs,
        snapshotId,
        snapshotTimestamp: snapBuiltAtMs,
        expiresAt: nowMs + Math.max(60, this.s.signal_max_age_s || 120) * 1000,
        strategyId: activeStrategyId,
        strategyVersion: activeStrategyVersion,
        providerIdentities,
        modelIdentities,
        forecastHorizon: meta.horizon_min,
        targetReturnDef: `SL ${meta.sl_bp}bp / TP ${meta.tp_bp}bp bracket within ${meta.horizon_min}m`,
        marketRegime: String(meta.regime || "UNKNOWN"),
        probabilityUp: threeClass.probabilityUp,
        probabilityDown: threeClass.probabilityDown,
        probabilityNeutral: threeClass.probabilityNeutral,
        expectedReturn: expMoveInD != null ? roundTo(expMoveInD, 4) : null,
        expectedValue: evForGate != null ? roundTo(evForGate, 4) : bestEv != null ? roundTo(bestEv, 4) : null,
        uncertainty: consensusResult?.disagreementScore != null
          ? roundTo(Math.max(entropy, consensusResult.disagreementScore), 4)
          : entropy,
        confidence: calibratedConfidenceVal,
        volatilityEstimate: meta.sigma_bp ?? null,
        invalidationConditions: featEv.invalidationConditions,
        supportingFeatures: featEv.supportingFeatures,
        opposingFeatures: featEv.opposingFeatures,
        riskMetadata: {
          slBp: meta.sl_bp,
          tpBp: meta.tp_bp,
          rewardRiskRatio: roundTo(rewardRiskRatio, 3),
          requiredEdgeR: Number.isFinite(requiredEdgeR) ? roundTo(requiredEdgeR, 3) : 0,
          rawEvLongR: evLongRaw != null ? roundTo(evLongRaw, 4) : null,
          rawEvShortR: evShortRaw != null ? roundTo(evShortRaw, 4) : null,
          adjEvLongR: evLongAdj != null ? roundTo(evLongAdj, 4) : null,
          adjEvShortR: evShortAdj != null ? roundTo(evShortAdj, 4) : null,
          costEntryBp: chosenCosts.entry_bp ?? null,
          costTargetBp: chosenCosts.target_bp ?? null,
          costStopBp: chosenCosts.stop_bp ?? null,
          costTimeBp: chosenCosts.time_bp ?? null,
          fundingCostBp: chosenCosts.funding_bp ?? null,
          spreadBp: state.order_book?.spread_bp ?? null,
          depth10Usd: meta.depth10_usd ?? null,
          tailSkewPenaltyR: chosenDistRisk?.skew_penalty_r ?? null,
          riskScale: activeStrategyRiskScale ?? null,
          costUncertaintyBp: (chosenCosts as any).uncertainty_bp ?? 0,
        },
        forecastValidationStatus: integrity.state,
        authorizationStatus: sigAuthStatus,
        lifecycleState: sigLifecycle,
        qualityGates: gateEval.gates,
        rejectionReasons: combinedRejectionReasons,
        calibrated: signalCalibrated,
        calibrationMetadata,
        marketDataIntegrity: mdReport,
        consensusStatus: consensusResult?.status ?? null,
        consensusPerformed: consensusResult?.consensusPerformed ?? false,
        providerConfigHash: this.getCurrentProviderConfigHash(),
      };
      const contractCheck = validateSignalContract(signalContract);
      if (!contractCheck.ok) {
        issues.push(...contractCheck.errors.map((e) => `contract:${e}`));
        action = "flat";
        strictAction = "flat";
        exploration = false;
        explorationModeClass = "none";
        signalContract.direction = "FLAT";
        signalContract.proposedSide = "flat";
        signalContract.authorizationStatus = "REJECTED";
        signalContract.lifecycleState = "REJECTED";
        signalContract.rejectionReasons = Array.from(new Set([...signalContract.rejectionReasons, ...contractCheck.errors]));
      }

      const rec: DecisionRecord = {
        id: this.nextId.dec++,
        run_id: this.run.id,
        ts: nowMs / 1000,
        symbol,
        decision_tf: this.s.decision_tf,
        model_provider: this.s.model_provider,
        action,
        price: meta.price,
        sl_bp: meta.sl_bp,
        tp_bp: meta.tp_bp,
        horizon_min: meta.horizon_min,
        latency_ms: latencyMs || Date.now() - t0,
        error_kind: null,
        error_msg: null,
        issues_json: issues,
        parsed_json: origParsed,
        answers_json: origParsed,
        questions_json: questions,
        request_bytes: reqBytes,
        attempts: totalAttempts,
        request_id: `dec-${this.nextId.dec - 1}`,
        usage_json: sysRes.usage || { approx_input_tokens: Math.round(reqBytes / 3.6) },
        model_meta_json: {
          requested_provider: sysRes.requestedProvider || this.s.model_provider,
          actual_provider: sysRes.actualProvider || this.s.model_provider,
          actual_model: sysRes.actualModel || this.kairos.model,
          fallback_occurred: Boolean(sysRes.fallbackOccurred),
          fallback_reason: sysRes.fallbackReason || null,
          attempts: sysRes.attempts || totalAttempts || 1,
          latency_ms: sysRes.latencyMs || latencyMs,
          response_status: sysRes.responseStatus || "success",
          token_usage: sysRes.usage || null,
          symmetrized,
        },
        decision_json: {
          reason: reasons.join(" · "),
          ev_long_r: evLong != null ? roundTo(evLong, 3) : null,
          ev_short_r: evShort != null ? roundTo(evShort, 3) : null,
          ev_long_adj_r: evLongAdj != null ? roundTo(evLongAdj, 3) : null,
          ev_short_adj_r: evShortAdj != null ? roundTo(evShortAdj, 3) : null,
          ev_long_raw_r: evLongRaw != null ? roundTo(evLongRaw, 3) : null,
          ev_short_raw_r: evShortRaw != null ? roundTo(evShortRaw, 3) : null,
          ev_long_base_r: evLongBase != null ? roundTo(evLongBase, 3) : null,
          ev_short_base_r: evShortBase != null ? roundTo(evShortBase, 3) : null,
          setup_quality: setupQ,
          setup_quality_calibration: {
            n: setupCal.n,
            spearman_rho: setupCal.spearman_rho,
            reliable: setupCal.reliable,
            bucket: setupBucket,
            bucket_mean_r: setupBucketStats.mean_r,
            hurdle_bump_r: setupPenaltyR,
          },
          dist_risk: chosenDistRisk,
          regime_hurdle: regimeHurdle,
          data_sufficient: true,
          integrity_state: integrity.state,
          integrity_reasons: integrity.reasons,
          integrity_warnings: integrity.warnings,
          missing_dimensions: integrity.missingDimensions,
          required_edge_r: Number.isFinite(requiredEdgeR) ? roundTo(requiredEdgeR, 3) : null,
          coherence,
          coherence_flags: coherenceFlags,
          expected_move_in_d: expMoveInD != null ? roundTo(expMoveInD, 3) : null,
          parsed_used: usedParsed,
          exploration,
          exploration_mode_class: explorationModeClass,
          strict_action: strictAction,
          p_up: roundTo(pUp, 4),
          p_up_raw: roundTo(pUpRaw, 4),
          p_big_move: pBig != null ? roundTo(pBig, 4) : null,
          p_big_move_base: pBigBase,
          weights: this.calibrator.weights,
          events: meta.events,
          regime: meta.regime,
          regime_detail: meta.regime_detail ?? null,
          strategy_id: activeStrategyId,
          strategy_version: activeStrategyVersion,
          strategy_name: activeStrategyName,
          strategy_family: activeStrategyFamily,
          strategy_config_version: activeStrategyConfigVersion,
          strategy_selection_status: activeStrategyStatus,
          strategy_directional_preference: activeStrategyDirPref,
          strategy_direction_compatible: activeStrategyDirCompatible,
          strategy_direction_reason: activeStrategyDirReason,
          strategy_regime: activeStrategyRegime,
          strategy_score: activeStrategyScore,
          strategy_expected_value_r: activeStrategyEvR,
          strategy_risk_scale: activeStrategyRiskScale,
          strategy_selection_reason: activeStrategyReason,
          strategy_reasons: activeStrategyReasons,
          strategy_candidates: activeStrategyCandidates,
          strategy_selection_ts: activeStrategyEvaluatedAt,
          strategy_evaluated_at: activeStrategyEvaluatedAt,
          strategy_post_ai_evaluation: postAiStratSelection
            ? {
                selection_status: postAiStratSelection.selectionStatus,
                selected_score: postAiStratSelection.selectedScore,
                selected_expected_value_r: postAiStratSelection.selectedExpectedValueR,
                proposed_direction: strategyCheckSide,
                reasons: postAiStratSelection.reasons,
              }
            : null,
          snapshot_id: snapshotId,
          consensus_id: consensusId,
          consensus_mode: geminiOnly ? "SINGLE_PROVIDER" : consensusMode,
          consensus_canonical_mode: geminiOnly ? "SINGLE_PROVIDER" : (consensusResult?.canonicalMode ?? null),
          consensus_performed: geminiOnly ? false : (consensusResult?.consensusPerformed ?? false),
          consensus_single_provider: geminiOnly ? true : (consensusResult?.singleProvider ?? false),
          consensus_status: geminiOnly ? "SINGLE_PROVIDER" : (consensusResult?.status ?? null),
          consensus_direction: consensusResult?.direction ?? null,
          consensus_authorized: geminiOnly ? null : (consensusResult ? consensusResult.authorized : null),
          consensus_disagreement_score: consensusResult?.disagreementScore ?? null,
          consensus_probability_disagreement: consensusResult?.probabilityDisagreement ?? null,
          consensus_max_prob_disagreement: consensusResult?.maxProbDisagreement ?? null,
          consensus_ev_disagreement_r: consensusResult?.evDisagreementR ?? null,
          consensus_ev_disagreement_long_r: consensusResult?.evDisagreementLongR ?? null,
          consensus_ev_disagreement_short_r: consensusResult?.evDisagreementShortR ?? null,
          consensus_max_ev_disagreement_r: consensusResult?.maxEvDisagreementR ?? null,
          consensus_provider_identity_valid: consensusResult ? consensusResult.providerIdentityValid : null,
          consensus_provider_identity_errors: (consensusResult?.providerIdentityErrors ?? []).map((r) => redactSecrets(r)),
          consensus_combined_ev_r: consensusResult?.combinedExpectedValue ?? null,
          consensus_calibrated: consensusResult?.calibrated ?? null,
          consensus_calibration_required_for_live: consensusResult ? consensusResult.calibrationRequiredForLive : null,
          consensus_calibration_versions: consensusResult?.calibrationVersions ?? null,
          consensus_primary_provider: consensusResult?.primaryProvider ?? null,
          consensus_primary_forecast_id: consensusResult?.primaryForecastId ?? null,
          consensus_gemini_forecast_id: consensusResult?.geminiForecastId ?? null,
          consensus_apple_forecast_id: consensusResult?.appleForecastId ?? null,
          consensus_secondary_provider: consensusResult?.secondaryProvider ?? null,
          consensus_secondary_forecast_id: consensusResult?.secondaryForecastId ?? null,
          consensus_selection_log: consensusResult?.selectionLog ?? [],
          consensus_reasons: (consensusResult?.reasons ?? []).map((r) => redactSecrets(r)),
          consensus_fallback_policy: consensusResult?.fallbackPolicyApplied ?? null,
          provider_forecasts: providerForecastMeta,
          side_source: this.s.direction_source,
          flow_score: meta.flow_score,
          model_side: modelPreferred,
          symmetrized,
          mirror_agree: mirrorAgree,
          signal_id: signalContract.signalId,
          signal_lifecycle: signalContract.lifecycleState,
          signal_contract: signalContract,
          quality_gates: gateEval.gates,
          meta,
        },
        state_json: state,
        label_json: null,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      };

      if (consensusResult && consensusId) {
        const cRow: ConsensusRecordDbRow = {
          consensus_id: consensusId,
          decision_id: rec.id,
          snapshot_id: snapshotId,
          symbol,
          timeframe: this.s.decision_tf,
          ts: consensusResult.createdAt,
          operating_mode: consensusMode,
          status: consensusResult.status,
          direction: consensusResult.direction,
          disagreement_score: consensusResult.disagreementScore,
          combined_ev_r: consensusResult.combinedExpectedValue,
          gemini_forecast_id: consensusResult.geminiForecastId,
          apple_forecast_id: consensusResult.appleForecastId,
          strategy_id: activeStrategyId,
          strategy_version: activeStrategyVersion,
          calibrated: consensusResult.calibrated,
          payload: {
            authorized: consensusResult.authorized,
            allow_paper_only: consensusResult.allowPaperOnly,
            probability_disagreement: consensusResult.probabilityDisagreement,
            max_prob_disagreement: consensusResult.maxProbDisagreement,
            ev_disagreement_r: consensusResult.evDisagreementR,
            ev_disagreement_long_r: consensusResult.evDisagreementLongR,
            ev_disagreement_short_r: consensusResult.evDisagreementShortR,
            max_ev_disagreement_r: consensusResult.maxEvDisagreementR,
            provider_identity_valid: consensusResult.providerIdentityValid,
            provider_identity_errors: consensusResult.providerIdentityErrors.map((r) => redactSecrets(r)),
            calibration_required_for_live: consensusResult.calibrationRequiredForLive,
            weights_used: consensusResult.weightsUsed,
            calibration_versions: consensusResult.calibrationVersions,
            fallback_policy: consensusResult.fallbackPolicyApplied,
            reasons: consensusResult.reasons.map((r) => redactSecrets(r)),
            providers: providerForecastMeta,
          },
        };
        this.lastConsensusBySymbol.set(symbol, cRow);
        recordConsensusDb(cRow);
      }

      if (!this.s.symbols.includes(symbol) || !this.store.state[symbol]) {
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: "FINAL_DECISION",
          eventType: "cancelled",
          status: "rejected",
          durationMs: Date.now() - ncStartTs,
          provider: sysRes.actualProvider || requestedProvider,
          direction: "FLAT",
          confidence: null,
          expectedValue: null,
          integrityState: integrity.state,
          message: `${symbol} removed from active universe during analysis`,
        });
        return null;
      }

      this.decisions.unshift(rec);
      if (this.decisions.length > 2000) this.decisions.pop();
      this.decisionNeuralIds.set(rec.id, neuralDecisionId);
      if (this.decisionNeuralIds.size > 500) {
        const oldest = this.decisionNeuralIds.keys().next().value;
        if (oldest != null) this.decisionNeuralIds.delete(oldest);
      }
      this.validationEpoch++;
      this.last_decision_error = null;
      this.recordReadingFromDecision(rec, false);
      try {
        const initHistory = [
          { from: null, to: "GENERATED", ts: nowMs, reason: "forecast generated" },
          { from: "GENERATED", to: "VALIDATING", ts: nowMs, reason: "evaluating signal contract and quality gates" },
          {
            from: "VALIDATING",
            to: signalContract.lifecycleState,
            ts: nowMs,
            reason:
              signalContract.lifecycleState === "APPROVED"
                ? `authorized (${signalContract.authorizationStatus})`
                : signalContract.rejectionReasons[0] || "rejected by quality gates",
          },
        ];
        recordSignalDb({
          signal_id: signalContract.signalId,
          decision_id: rec.id,
          snapshot_id: signalContract.snapshotId,
          symbol: signalContract.symbol,
          market_type: signalContract.marketType,
          direction: signalContract.direction,
          proposed_side: signalContract.proposedSide,
          strategy_id: signalContract.strategyId,
          strategy_version: signalContract.strategyVersion,
          market_regime: signalContract.marketRegime,
          forecast_horizon: signalContract.forecastHorizon,
          forecast_ts: signalContract.forecastTimestamp,
          expires_at: signalContract.expiresAt,
          probability_up: signalContract.probabilityUp,
          probability_down: signalContract.probabilityDown,
          probability_neutral: signalContract.probabilityNeutral,
          expected_return: signalContract.expectedReturn,
          expected_value: signalContract.expectedValue,
          uncertainty: signalContract.uncertainty,
          confidence: signalContract.confidence,
          validation_status: signalContract.forecastValidationStatus,
          authorization_status: signalContract.authorizationStatus,
          lifecycle_state: signalContract.lifecycleState,
          calibrated: signalContract.calibrated,
          payload: {
            ...(signalContract as unknown as Record<string, any>),
            lifecycleHistory: initHistory,
          },
        });
      } catch {
        // non-fatal signal persistence
      }
      this.scheduleSave();
      this.emit("decision", this.decisionView(rec));

      const riskBlocked = action === "flat" && (gateEval.failedHardReasons.length > 0 || safetyReasons.length > 0 || alphaReasons.length > 0);
      const isPaperOnly = exploration && explorationModeClass === "paper_experimental";
      const finalDir = action === "long" ? "BUY" : action === "short" ? "SELL" : "FLAT";
      const finalConf = signalContract.confidence;
      const riskStatus = action === "flat" ? "blocked" : isPaperOnly ? "paper_only" : "completed";
      this.emitNeural({
        decisionId: neuralDecisionId,
        timestamp: Date.now(),
        symbol,
        stage: "RISK_AUTHORIZATION",
        eventType: action === "flat" ? "blocked" : "completed",
        status: riskStatus,
        durationMs: null,
        provider: null,
        direction: finalDir,
        confidence: finalConf,
        expectedValue: signalContract.expectedValue != null ? roundTo(signalContract.expectedValue, 3) : null,
        integrityState: integrity.state,
        message:
          action === "flat"
            ? (gateEval.failedHardReasons[0] || safetyReasons[0] || alphaReasons[0] || reasons[0] || "Blocked by risk/quality gates")
            : isPaperOnly
              ? "Authorized for paper experimental exploration only"
              : `All quality & risk gates passed (req EV ≥ ${requiredEdgeR.toFixed(2)}R)`,
        metadata: {
          signal_id: signalContract.signalId,
          lifecycle_state: signalContract.lifecycleState,
          authorization_status: signalContract.authorizationStatus,
          safety_reasons: safetyReasons,
          alpha_reasons: alphaReasons,
          failed_hard_gates: gateEval.failedHardReasons,
          quality_gates: gateEval.gates,
          required_edge_r: Number.isFinite(requiredEdgeR) ? roundTo(requiredEdgeR, 3) : null,
          exploration_mode_class: explorationModeClass,
        },
      });
      this.emitNeural({
        decisionId: neuralDecisionId,
        timestamp: Date.now(),
        symbol,
        stage: "FINAL_DECISION",
        eventType: action === "flat" ? "blocked" : "completed",
        status: action === "flat" ? "rejected" : isPaperOnly ? "paper_only" : "authorized",
        durationMs: Date.now() - ncStartTs,
        provider: sysRes.actualProvider || requestedProvider,
        direction: finalDir,
        confidence: finalConf,
        expectedValue: signalContract.expectedValue != null ? roundTo(signalContract.expectedValue, 3) : null,
        integrityState: integrity.state,
        message:
          action === "flat"
            ? `FLAT — ${riskBlocked ? (gateEval.failedHardReasons[0] || reasons[0] || "rejected") : "no trade"}`
            : `${finalDir} ${isPaperOnly ? "(paper)" : "authorized"} · EV ${signalContract.expectedValue != null ? `${signalContract.expectedValue >= 0 ? "+" : ""}${signalContract.expectedValue.toFixed(2)}R` : "—"}`,
        metadata: {
          persistedDecisionId: rec.id,
          signal_id: signalContract.signalId,
          lifecycle_state: signalContract.lifecycleState,
          authorization_status: signalContract.authorizationStatus,
          calibrated: signalContract.calibrated,
          calibration_source: signalContract.calibrationMetadata?.calibrationSource ?? "uncalibrated",
          forecast_horizon_min: signalContract.forecastHorizon,
          uncertainty: signalContract.uncertainty,
          probability_distribution: {
            up: signalContract.probabilityUp,
            down: signalContract.probabilityDown,
            neutral: signalContract.probabilityNeutral,
          },
          supporting_features: signalContract.supportingFeatures,
          opposing_features: signalContract.opposingFeatures,
          invalidation_conditions: signalContract.invalidationConditions,
          rejection_reasons: signalContract.rejectionReasons,
          action,
          exploration,
          exploration_mode_class: explorationModeClass,
          reason: reasons.join(" · "),
        },
      });

      const shouldProbe = forceProbe || Math.random() < this.probe_rate;
      if (shouldProbe) {
        this.runConsistencyProbes(rec, state, questions, mirParsedForProbe).catch(() => {});
      }

      if (action !== "flat" && this.s.trading_enabled && this.privateClient && !this.haltedReason && !this.reconciliationPending) {
        const fresh = st.freshnessSummary();
        if (fresh.ticker_age_s != null && fresh.ticker_age_s > 45) {
          this.recordDiagnostic("market_data", "warn", `Skipped ${symbol} ${action}: stale market ticker (${fresh.ticker_age_s}s old)`, symbol);
          this.emit("event", this.recordEvent("warn", "stale_data", `Skipped ${symbol} execution: stale market data (${fresh.ticker_age_s}s)`, symbol));
        } else {
          await this.executeSignal(rec);
        }
      }

      return rec;
    } catch (err: any) {
      if (!this.s.symbols.includes(symbol) || !this.store.state[symbol]) {
        return null;
      }
      const msg = redactSecrets(String(err?.message || err));
      this.last_decision_error = msg;
      this.recordDiagnostic("model", "error", `${symbol}: ${msg}`, symbol);
      const errRec: DecisionRecord = {
        id: this.nextId.dec++,
        run_id: this.run.id,
        ts: Date.now() / 1000,
        symbol,
        decision_tf: this.s.decision_tf,
        model_provider: this.s.model_provider,
        action: "flat",
        price: Number(st.ticker.lastPrice) || 0,
        sl_bp: 0,
        tp_bp: 0,
        horizon_min: this.s.horizon_bars * this.s.decision_tf_minutes,
        latency_ms: null,
        error_kind: "model_error",
        error_msg: msg,
        issues_json: [],
        parsed_json: null,
        decision_json: { reason: msg },
        state_json: null,
        label_json: null,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      };
      this.decisions.unshift(errRec);
      if (this.decisions.length > 2000) this.decisions.pop();
      this.decisionNeuralIds.set(errRec.id, neuralDecisionId);
      if (!providerStageCompleted) {
        this.emitNeural({
          decisionId: neuralDecisionId,
          timestamp: Date.now(),
          symbol,
          stage: providerStage,
          eventType: "failed",
          status: "failed",
          durationMs: Date.now() - ncStartTs,
          provider: requestedProvider,
          direction: null,
          confidence: null,
          expectedValue: null,
          integrityState: null,
          message: msg,
        });
      }
      this.emitNeural({
        decisionId: neuralDecisionId,
        timestamp: Date.now(),
        symbol,
        stage: "FINAL_DECISION",
        eventType: "failed",
        status: "failed",
        durationMs: Date.now() - ncStartTs,
        provider: requestedProvider,
        direction: "FLAT",
        confidence: null,
        expectedValue: null,
        integrityState: null,
        message: `Analysis failed: ${msg}`,
        metadata: { persistedDecisionId: errRec.id, error: msg },
      });
      this.emit("decision", this.decisionView(errRec));
      this.emit("event", this.recordEvent("error", "model_error", `${symbol}: ${msg}`, symbol));
      return errRec;
    } finally {
      this.inflight.delete(symbol);
      this.emit("settings", {});
    }
  }

  private async runConsistencyProbes(
    parent: DecisionRecord,
    state: Record<string, any>,
    questions: Record<string, any>,
    existingMirror: Record<string, ParsedAnswer> | null
  ) {
    const pushProbe = (kind: "repeat" | "mirror", parsed: Record<string, ParsedAnswer>, lat: number | null) => {
      const pRec: DecisionRecord = {
        ...parent,
        id: this.nextId.dec++,
        ts: Date.now() / 1000,
        latency_ms: lat,
        parsed_json: parsed,
        answers_json: parsed,
        probe: kind,
        probe_of: parent.id,
      };
      this.decisions.unshift(pRec);
      if (this.decisions.length > 2000) this.decisions.pop();
      this.emit("probe", { id: pRec.id, probe_of: parent.id, kind, symbol: parent.symbol });
    };

    if (existingMirror) {
      pushProbe("mirror", existingMirror, parent.latency_ms);
    } else if (this.budget.canTake()) {
      try {
        const mState = mirrorState(state);
        const { raw, latencyMs } = await this.callKairosSystemOne(mState, questions);
        const { parsed } = parseSystemOneResponse(raw, questions);
        pushProbe("mirror", parsed, latencyMs);
      } catch {
        // ignore probe failure
      }
    }

    if (this.budget.canTake()) {
      try {
        const { raw, latencyMs } = await this.callKairosSystemOne(state, questions);
        const { parsed } = parseSystemOneResponse(raw, questions);
        pushProbe("repeat", parsed, latencyMs);
      } catch {
        // ignore probe failure
      }
    }
  }

  private async callKairosSystemOne(
    state: Record<string, any>,
    questions: Record<string, any>,
    providerOverride?: string,
    noFallback?: boolean,
  ): Promise<SystemOneResult> {
    const limit = Math.max(1, this.s.kairos_concurrency || 2);
    if (this.kairosActive >= limit) {
      await new Promise<void>((resolve) => this.kairosWaiters.push(resolve));
    } else {
      this.kairosActive++;
    }
    try {
      if (!this.budget.take()) {
        throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
      }
      const res = await this.kairos.systemOne(state, questions, this.s.gemini_only_mode ? "gemini" : providerOverride, {
        noFallback: noFallback ?? Boolean(this.s.gemini_only_mode),
        onAttempt: () => {
          if (!this.budget.take()) {
            throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
          }
        },
      });
      return res;
    } finally {
      const next = this.kairosWaiters.shift();
      if (next) {
        // Transfer the active slot directly so no concurrent arrival can overshoot limit.
        next();
      } else {
        this.kairosActive = Math.max(0, this.kairosActive - 1);
      }
    }
  }

  private async getVenueBbo(symbol: string, refreshIfTestnet = false): Promise<{ bid1: number; ask1: number }> {
    const res = await this.getVenueBboWithAge(symbol, refreshIfTestnet);
    return { bid1: res.bid1, ask1: res.ask1 };
  }

  private async getVenueBboWithAge(
    symbol: string,
    refreshIfTestnet = false
  ): Promise<{ bid1: number; ask1: number; bookAgeS: number | null; source: "testnet_ticker" | "orderbook" | "ticker" | "none" }> {
    const st = this.store.state[symbol];
    const nowSec = Date.now() / 1000;
    if (this.s.venue === "binance-testnet") {
      if (refreshIfTestnet) {
        await this.feed.pollVenueTicker(symbol).catch(() => {});
      }
      const tnBid = Number(st?.testnet_ticker?.bid1Price || 0);
      const tnAsk = Number(st?.testnet_ticker?.ask1Price || 0);
      if (tnBid > 0 && tnAsk > 0) {
        const age = st?.testnet_ticker_ts && st.testnet_ticker_ts > 0 ? Math.max(0, nowSec - st.testnet_ticker_ts) : null;
        return { bid1: tnBid, ask1: tnAsk, bookAgeS: age, source: "testnet_ticker" };
      }
    }
    const obBid = Number(st?.bids?.[0]?.[0] || 0);
    const obAsk = Number(st?.asks?.[0]?.[0] || 0);
    if (obBid > 0 && obAsk > 0) {
      const age = st?.book_ts && st.book_ts > 0 ? Math.max(0, nowSec - st.book_ts) : null;
      return { bid1: obBid, ask1: obAsk, bookAgeS: age, source: "orderbook" };
    }
    const tBid = Number(st?.ticker?.bid1Price || st?.testnet_ticker?.bid1Price || 0);
    const tAsk = Number(st?.ticker?.ask1Price || st?.testnet_ticker?.ask1Price || 0);
    if (tBid > 0 && tAsk > 0) {
      const refTs = st?.ticker?.bid1Price ? st?.ticker_ts : st?.testnet_ticker_ts;
      const age = refTs && refTs > 0 ? Math.max(0, nowSec - refTs) : null;
      return { bid1: tBid, ask1: tAsk, bookAgeS: age, source: "ticker" };
    }
    return { bid1: 0, ask1: 0, bookAgeS: null, source: "none" };
  }

  private recordRiskIncident(inc: Omit<RiskIncidentRow, "ts"> & { ts?: number }): RiskIncidentRow {
    const row: RiskIncidentRow = { ...inc, ts: inc.ts ?? Date.now() / 1000 };
    this.riskIncidents.unshift(row);
    if (this.riskIncidents.length > 200) this.riskIncidents.pop();
    recordRiskIncidentDb(row);
    this.emit("event", this.recordEvent("error", "risk_incident", row.message, row.symbol));
    return row;
  }

  /**
   * Phase 1.3: Post-fill risk authorization.
   * Recalculates actual position risk from the fill price/qty/SL, compares strictly
   * against the authorized risk budget (never raises the budget), records incidents,
   * halts new entries, and attempts safe partial risk reduction while preserving SL/TP.
   */
  async authorizePostFillRisk(
    tr: TradeRecord,
    filters: InstrumentFilters
  ): Promise<{ ok: boolean; actualRiskUsd: number; authorizedRiskUsd: number; actionTaken: string }> {
    const authorizedRiskUsd = tr.authorized_risk_usd ?? 0;
    const authorizedNotional = tr.authorized_notional ?? 0;
    const actualPrice = Number(tr.entry_price || 0);
    const actualQty = Number(tr.qty || 0);
    const slPrice = Number(tr.sl_price || 0);
    const actualNotional = actualQty * actualPrice;
    const actualRiskUsd = actualPrice > 0 && slPrice > 0 && actualQty > 0 ? roundTo(actualQty * Math.abs(actualPrice - slPrice), 4) : tr.risk_usd;

    if (actualQty <= 0) {
      return { ok: true, actualRiskUsd: 0, authorizedRiskUsd, actionTaken: "none" };
    }

    const tolFrac = Math.max(0, Number(this.s.risk_budget_tolerance_pct ?? 5)) / 100;
    const riskExceeded = authorizedRiskUsd > 0 && actualRiskUsd > authorizedRiskUsd * (1 + tolFrac);
    const notionalExceeded = authorizedNotional > 0 && actualNotional > authorizedNotional * (1 + tolFrac);

    if (!riskExceeded && !notionalExceeded) {
      return { ok: true, actualRiskUsd, authorizedRiskUsd, actionTaken: "within_budget" };
    }

    tr.risk_breach = true;
    const reasonParts: string[] = [];
    if (riskExceeded) {
      reasonParts.push(`actual risk $${actualRiskUsd.toFixed(2)} > authorized $${authorizedRiskUsd.toFixed(2)} (+${(tolFrac * 100).toFixed(1)}% tol)`);
    }
    if (notionalExceeded) {
      reasonParts.push(`actual notional $${actualNotional.toFixed(2)} > authorized $${authorizedNotional.toFixed(2)}`);
    }

    let actionTaken = "halted_new_entries";
    // Attempt safe partial reduction when excess qty is executable on the exchange
    if (this.privateClient && actualPrice > 0 && slPrice > 0 && (riskExceeded || notionalExceeded)) {
      const stopDist = Math.abs(actualPrice - slPrice);
      const targetQtyRisk = riskExceeded && stopDist > 0 && authorizedRiskUsd > 0 ? authorizedRiskUsd / stopDist : actualQty;
      const targetQtyNotional = notionalExceeded && authorizedNotional > 0 ? authorizedNotional / actualPrice : actualQty;
      const targetQty = Math.min(targetQtyRisk, targetQtyNotional);
      const excessRaw = actualQty - targetQty;
      const reduceQtyStr = formatStep(Math.max(0, excessRaw), filters.marketQtyStep || filters.qtyStep, "floor");
      const reduceQty = Number(reduceQtyStr);
      if (reduceQty >= (filters.marketMinQty || filters.minQty) && reduceQty * actualPrice >= filters.minNotional && reduceQty < actualQty) {
        try {
          const closeSide = tr.side === "long" ? "Sell" : "Buy";
          const redRes = await this.privateClient.placeOrder(
            {
              symbol: tr.symbol,
              side: closeSide,
              qty: reduceQtyStr,
              orderType: "Market",
              reduceOnly: true,
              positionSide: tr.position_side,
              refPrice: actualPrice,
              clientOrderId: generateClientOrderId(`cb_rr${tr.id}`),
            },
            filters
          );
          const redOid = redRes?.order_id ? String(redRes.order_id) : null;
          if (redOid) {
            if (!tr.exit_order_ids) tr.exit_order_ids = [];
            if (!tr.exit_order_ids.includes(redOid)) tr.exit_order_ids.push(redOid);
          }
          const postPositions = await this.privateClient.getPositions(true).catch(() => []);
          const livePos = postPositions.find((p: any) => this.matchesTradePosition(tr, p));
          const execTrim = redRes?.executed_qty && redRes.executed_qty > 0 ? redRes.executed_qty : reduceQty;
          const remainingQty =
            livePos && livePos.size > 0
              ? livePos.size
              : roundTo(Math.max(0, actualQty - execTrim), 8);
          const trimmedQty = roundTo(Math.max(0, actualQty - remainingQty), 8);
          const closedRows = await this.privateClient
            .getClosedPnl(tr.symbol, 10, redOid ? { includeOrderIds: [redOid] } : undefined)
            .catch(() => []);
          const exactRedRows = redOid
            ? closedRows.filter((r: any) => String(r.order_id || "") === redOid)
            : [];
          const redRow = exactRedRows.length ? this.mergeClosedRows(exactRedRows) : null;
          const trimExitPx = Number(redRow?.exit_price || redRes?.avg_price || actualPrice);
          const sideSign = tr.side === "long" ? 1 : -1;
          const trimGross = redRow
            ? Number(redRow.closed_pnl || 0)
            : trimmedQty * (trimExitPx - actualPrice) * sideSign;
          const trimComm = redRow
            ? Number(redRow.close_fee || 0)
            : trimmedQty * trimExitPx * (this.s.taker_fee_bp / 10000);
          if (trimmedQty > 0) {
            recordPartialClose(tr, {
              closedQty: trimmedQty,
              remainingQty,
              exitPrice: trimExitPx > 0 ? trimExitPx : null,
              grossPnlUsdt: trimGross,
              commissionUsdt: trimComm,
              ts: redRow?.updated_ms ? Number(redRow.updated_ms) / 1000 : Date.now() / 1000,
              source: redRow ? "exchange" : "reconcile",
              orderId: redRow && redOid ? redOid : null,
            });
          } else {
            tr.qty = remainingQty;
          }
          tr.notional = roundTo(tr.qty * actualPrice, 4);
          tr.risk_usd = roundTo(tr.qty * stopDist, 4);
          if (tr.risk_usd > 0) tr.initial_risk_usd = tr.risk_usd;
          if (
            livePos &&
            livePos.size > 0 &&
            ((livePos.stop_loss && livePos.sl_close_position === false) ||
              (livePos.take_profit && livePos.tp_close_position === false)) &&
            typeof this.privateClient.setTradingStop === "function"
          ) {
            try {
              const slTarget = tr.exchange_sl_price || tr.sl_price || undefined;
              const tpTarget = tr.tp_price || undefined;
              const resized = await this.privateClient.setTradingStop({
                symbol: tr.symbol,
                positionSide: tr.side,
                ...(slTarget ? { stopLoss: slTarget } : {}),
                ...(tpTarget ? { takeProfit: tpTarget } : {}),
                slTriggerBy: this.s.tpsl_trigger,
                tpTriggerBy: this.s.tpsl_trigger,
                filters,
              });
              if (resized.slOrder?.order_id) tr.sl_order_id = resized.slOrder.order_id;
              if (resized.tpOrder?.order_id) tr.tp_order_id = resized.tpOrder.order_id;
              tr.protection_verified = resized.verified;
            } catch (resizeErr: any) {
              tr.protection_verified = false;
              this.recordDiagnostic(
                "order",
                "warn",
                `Post-trim SL/TP resize failed on ${tr.symbol}: ${redactSecrets(String(resizeErr?.message || resizeErr))}`,
                tr.symbol
              );
            }
          }
          actionTaken = `reduced_${reduceQtyStr}_and_halted`;
        } catch (redErr: any) {
          actionTaken = `reduction_failed_halted: ${redactSecrets(String(redErr?.message || redErr)).slice(0, 120)}`;
        }
      }
    }

    const msg = `Post-fill risk breach on ${tr.symbol} (#${tr.id}): ${reasonParts.join("; ")}. Action: ${actionTaken}`;
    this.recordDiagnostic("halt", "critical", msg, tr.symbol);
    this.recordRiskIncident({
      symbol: tr.symbol,
      trade_id: tr.id,
      kind: "post_fill_risk_breach",
      severity: "critical",
      authorized_risk_usd: authorizedRiskUsd || null,
      actual_risk_usd: actualRiskUsd,
      authorized_notional: authorizedNotional || null,
      actual_notional: actualNotional,
      action_taken: actionTaken,
      message: msg,
      resolved: false,
    });
    this.haltTrading(`Post-fill risk breach on ${tr.symbol}: ${reasonParts.join("; ")}`, "halt", tr.symbol);
    this.scheduleSave(true);
    return { ok: false, actualRiskUsd, authorizedRiskUsd, actionTaken };
  }

  private async maybeMoveBreakEven(tr: TradeRecord, refPrice: number): Promise<boolean> {
    if (!this.privateClient || this.s.be_trigger_r <= 0 || tr.be_moved || !tr.entry_price || !tr.sl_price) return false;
    if (tr.status !== "open" || this.isClosingSide(tr.symbol, tr.side) || this.beInFlight.has(tr.id)) return false;
    const stopDist = Math.abs(tr.entry_price - tr.sl_price);
    const favMove = tr.side === "long" ? refPrice - tr.entry_price : tr.entry_price - refPrice;
    if (stopDist <= 0 || favMove / stopDist < this.s.be_trigger_r) return false;

    const filters = this.getInstrumentFilters(tr.symbol);
    const off = this.s.be_offset_bp / 10000;
    const bePx = roundStep(tr.side === "long" ? tr.entry_price * (1 + off) : tr.entry_price * (1 - off), filters.tickSize, "nearest");
    const shouldMove = tr.side === "long" ? bePx > tr.sl_price : bePx < tr.sl_price;
    if (!shouldMove) return false;

    this.beInFlight.add(tr.id);
    try {
      if (this.s.exit_mode === "exchange") {
        const res = await this.privateClient.setTradingStop({
          symbol: tr.symbol,
          positionSide: tr.side,
          stopLoss: String(bePx),
          slTriggerBy: this.s.tpsl_trigger,
          filters,
        });
        tr.sl_price = bePx;
        tr.exchange_sl_price = bePx;
        tr.be_moved = true;
        if (res.slOrder?.order_id) tr.sl_order_id = res.slOrder.order_id;
      } else {
        tr.sl_price = bePx;
        tr.be_moved = true;
      }
      this.emit("event", this.recordEvent("info", "break_even", `Moved stop to break-even @ ${bePx}`, tr.symbol));
      this.scheduleSave();
      return true;
    } catch (err: any) {
      this.recordDiagnostic("exchange", "warn", `Break-even stop update failed on ${tr.symbol}: ${String(err?.message || err)}`, tr.symbol);
      return false;
    } finally {
      this.beInFlight.delete(tr.id);
    }
  }

  private async ensureTradeProtection(tr: TradeRecord): Promise<boolean> {
    if (!this.privateClient || tr.status !== "open" || tr.protection_verified || this.isClosingSide(tr.symbol, tr.side)) {
      return false;
    }
    if (this.protectionInFlight.has(tr.id)) return false;
    this.protectionInFlight.add(tr.id);
    try {
      const filters = this.getInstrumentFilters(tr.symbol);
      const positions = await this.privateClient.getPositions(true);
      const livePos = positions.find((p: any) => this.matchesTradePosition(tr, p));
      if (!livePos || livePos.size <= 0) {
        await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
        return false;
      }
      tr.qty = livePos.size;
      if (livePos.entry_price > 0) tr.entry_price = livePos.entry_price;
      tr.notional = tr.qty * (tr.entry_price || tr.decision_price);

      const qtyTol = Math.max(Number(filters.qtyStep || 0), livePos.size * 0.005);
      const needSlOrder = Boolean(tr.exchange_sl_price || tr.sl_price);
      const needTpOrder = Boolean(tr.tp_price);
      const missingSl = needSlOrder && !livePos.stop_loss;
      const missingTp = needTpOrder && !livePos.take_profit;
      const badSizedSl =
        needSlOrder &&
        Boolean(livePos.stop_loss) &&
        livePos.sl_close_position === false &&
        livePos.sl_qty != null &&
        Math.abs(livePos.sl_qty - livePos.size) > qtyTol;
      const badSizedTp =
        needTpOrder &&
        Boolean(livePos.take_profit) &&
        livePos.tp_close_position === false &&
        livePos.tp_qty != null &&
        Math.abs(livePos.tp_qty - livePos.size) > qtyTol;
      const needSl = missingSl || badSizedSl;
      const needTp = missingTp || badSizedTp;
      if (!needSl && !needTp) {
        tr.sl_order_id = livePos.sl_order_id || tr.sl_order_id;
        tr.tp_order_id = livePos.tp_order_id || tr.tp_order_id;
        tr.protection_verified = true;
        this.scheduleSave();
        this.emit("trade", tr);
        return true;
      }

      try {
        const slTarget = needSl ? (livePos.stop_loss || tr.exchange_sl_price || tr.sl_price) : null;
        const tpTarget = needTp ? (livePos.take_profit || tr.tp_price) : null;
        let prot: { slOrder: any; tpOrder: any; verified: boolean };
        if ((badSizedSl || badSizedTp) && typeof this.privateClient.setTradingStop === "function") {
          prot = await this.privateClient.setTradingStop({
            symbol: tr.symbol,
            positionSide: tr.side,
            ...(slTarget ? { stopLoss: slTarget } : {}),
            ...(tpTarget ? { takeProfit: tpTarget } : {}),
            slTriggerBy: this.s.tpsl_trigger,
            tpTriggerBy: this.s.tpsl_trigger,
            filters,
          });
        } else {
          prot = await this.privateClient.placeProtectiveOrders({
            symbol: tr.symbol,
            positionSide: tr.side,
            stopLoss: slTarget,
            takeProfit: tpTarget,
            workingType: this.s.tpsl_trigger,
            filters,
            clientPrefix: `cb_sp${tr.id}`,
          });
        }
        tr.sl_order_id = prot.slOrder?.order_id || tr.sl_order_id;
        tr.tp_order_id = prot.tpOrder?.order_id || tr.tp_order_id;
        tr.protection_verified = prot.verified;
        if (!prot.verified) {
          throw new Error("Protective SL/TP orders missing from openOrders after placement");
        }
        this.scheduleSave(true);
        this.emit("trade", tr);
        return true;
      } catch (protErr: any) {
        const msg = `Protective SL/TP failed on ${tr.symbol} (${tr.side}): ${String(protErr?.message || protErr)}; triggering emergency closure`;
        this.recordDiagnostic("order", "critical", msg, tr.symbol);
        this.emit("event", this.recordEvent("error", "protection_fail", msg, tr.symbol));
        await this.emergencyCloseExposedPosition(tr, "protective_order_failure", filters);
        return false;
      }
    } catch (lookupErr: any) {
      const msg = `Trade protection lookup failed on ${tr.symbol} (${tr.side}): ${String(lookupErr?.message || lookupErr)}`;
      this.recordDiagnostic("order", "warn", msg, tr.symbol);
      tr.protection_verified = false;
      tr.reconciled = false;
      this.scheduleSave(true);
      this.emit("trade", tr);
      await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
      return false;
    } finally {
      this.protectionInFlight.delete(tr.id);
    }
  }

  private async emergencyCloseExposedPosition(
    tr: TradeRecord,
    context: EmergencyFailureRecord["context"],
    filters?: InstrumentFilters
  ): Promise<{ closed: boolean; remainingSize: number; error: string | null }> {
    if (!this.privateClient) {
      return { closed: false, remainingSize: tr.qty || 0, error: "No private client configured" };
    }
    const instFilters = filters || this.getInstrumentFilters(tr.symbol);
    const lockKey = this.closingKey(tr.symbol, tr.side);
    this.closingSymbols.add(lockKey);

    const mTimer = this.makerTimers.get(tr.id);
    if (mTimer) {
      clearTimeout(mTimer);
      this.makerTimers.delete(tr.id);
    }

    let remainingSize = tr.qty || 0;
    let errMsg: string | null = null;
    let closeRes: Awaited<ReturnType<BinancePrivateClient["closePositionMarket"]>> | null = null;

    try {
      // Cancel any active resting entry order on this trade first so further fills cannot open behind the close
      if (tr.order_id && typeof this.privateClient.cancelOrder === "function" && (tr.status === "opening" || tr.order_state === "new" || tr.order_state === "partially_filled")) {
        await this.privateClient.cancelOrder(tr.symbol, tr.order_id).catch(() => null);
      }

      closeRes = await this.privateClient.closePositionMarket(
        tr.symbol,
        instFilters,
        generateClientOrderId(`cb_emg${tr.id}`),
        {
          preferredSide: tr.side,
          positionSide: tr.position_side,
          preserveStopsIfPartial: true,
        }
      );

      // Independent post-close exchange exposure verification scoped to (symbol, side)
      const verifyPositions = await this.privateClient.getPositions(false);
      const stillOpen = verifyPositions.find((p: any) => this.matchesTradePosition(tr, p));
      remainingSize = stillOpen ? Number(stillOpen.size || 0) : closeRes?.remainingSize ?? 0;

      if (!closeRes.closed || remainingSize > 0) {
        errMsg =
          remainingSize > 0
            ? `Emergency closure incomplete on ${tr.symbol} (${tr.side}): remaining exposure ${remainingSize}`
            : `Emergency closure on ${tr.symbol} (${tr.side}) could not confirm closed position`;
      }
    } catch (err: any) {
      errMsg = redactSecrets(String(err?.message || err));
      // Best-effort check of actual remaining exposure even after close/verify threw
      try {
        const checkPos = await this.privateClient.getPositions(false);
        const stillOpen = checkPos.find((p: any) => this.matchesTradePosition(tr, p));
        remainingSize = stillOpen ? Number(stillOpen.size || 0) : tr.qty || 0;
      } catch {
        remainingSize = Math.max(tr.qty || 0, tr.requested_qty || 0);
      }
    } finally {
      this.closingSymbols.delete(lockKey);
    }

    if (errMsg) {
      tr.status = "open";
      if (remainingSize > 0) tr.qty = remainingSize;
      tr.notional = (tr.qty || 0) * (tr.entry_price || tr.decision_price);
      tr.risk_usd = tr.sl_price && tr.entry_price ? roundTo((tr.qty || 0) * Math.abs(tr.entry_price - tr.sl_price), 4) : tr.risk_usd;
      tr.protection_verified = false;
      tr.close_error = errMsg;
      tr.reconciled = false;

      // Mark originating signal as EXECUTED since the entry fill created live exchange exposure.
      const openDec = tr.decision_id != null ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
      const openSigId = String(tr.signal_id || openDec?.decision_json?.signal_id || openDec?.decision_json?.signal_contract?.signalId || "");
      if (openSigId) {
        updateSignalLifecycleDb(openSigId, "EXECUTED", `entry filled; emergency close pending/failed (${context})`);
        if (openDec?.decision_json) {
          openDec.decision_json.signal_lifecycle = "EXECUTED";
          if (openDec.decision_json.signal_contract) openDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
        }
      }

      this.recordEmergencyFailure({
        symbol: tr.symbol,
        side: tr.side,
        position_side: tr.position_side || this.sideToPositionSide(tr.side, false),
        context,
        remaining_size: remainingSize,
        error: errMsg,
      });
      this.emit("trade", tr);
      this.haltTrading(
        `Emergency closure failed on ${tr.symbol} (${tr.side}): ${errMsg}`,
        "halt",
        tr.symbol
      );
      this.scheduleSave(true);
      await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
      return { closed: false, remainingSize, error: errMsg };
    }

    // Verified 0 remaining exposure on exchange
    if (closeRes?.order?.order_id) {
      if (!tr.exit_order_ids) tr.exit_order_ids = [];
      const emOid = String(closeRes.order.order_id);
      if (!tr.exit_order_ids.includes(emOid)) tr.exit_order_ids.push(emOid);
    }
    const emIncludeIds = [closeRes?.order?.order_id, tr.sl_order_id, tr.sl_spawned_order_id, tr.tp_order_id, tr.tp_spawned_order_id, ...(tr.exit_order_ids || [])].filter((id): id is string => Boolean(id));
    const closedRows = typeof this.privateClient.getClosedPnl === "function"
      ? await this.privateClient.getClosedPnl(tr.symbol, 20, emIncludeIds.length ? { includeOrderIds: emIncludeIds } : undefined).catch(() => [])
      : [];
    const recordedPartialIds = new Set(
      (tr.partial_closes || []).map((p) => String(p?.order_id || "")).filter(Boolean)
    );
    const exactMatchRows = closedRows.filter(
      (r: any) =>
        Boolean(r.order_id) &&
        !recordedPartialIds.has(String(r.order_id)) &&
        ((closeRes?.order?.order_id && String(r.order_id) === String(closeRes.order.order_id)) ||
          (Array.isArray(tr.exit_order_ids) && tr.exit_order_ids.includes(String(r.order_id))))
    );
    const fallbackMatchRows = closedRows.filter(
      (r: any) =>
        String(r.symbol || "").toUpperCase() === tr.symbol &&
        this.positionSideCompatible(tr, r) &&
        Number(r.updated_ms || 0) >= tr.opened_ts * 1000 - 15_000 &&
        (!r.order_id || !recordedPartialIds.has(String(r.order_id)))
    );
    const row =
      (exactMatchRows.length ? this.mergeClosedRows(exactMatchRows) : null) ||
      (fallbackMatchRows.length ? this.mergeClosedRows(fallbackMatchRows) : null);
    const exitPx =
      (closeRes?.order?.avg_price && closeRes.order.avg_price > 0 ? closeRes.order.avg_price : 0) ||
      row?.exit_price ||
      closeRes?.prevPosition?.mark_price ||
      tr.entry_price ||
      tr.decision_price;

    if (tr.qty <= 0 && closeRes?.prevPosition?.size) {
      tr.qty = closeRes.prevPosition.size;
      tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
    }
    const partialGross = Number(tr.partial_realized_pnl_usdt ?? 0) || 0;
    const partialComm = Number(tr.partial_commissions_usdt ?? 0) || 0;
    tr.status = "closed";
    tr.closed_ts = Date.now() / 1000;
    tr.close_reason = context === "kill_switch" ? "kill_switch" : "unverified_protection";
    tr.emergency_closed = true;
    tr.close_error = row ? null : "No closed PnL row found after emergency exit; accounting unverified";
    tr.exit_price = exitPx;
    if (row) {
      const finalGross = Number(row.closed_pnl || 0);
      tr.gross_pnl_usdt = roundTo(finalGross + partialGross, 4);
      tr.pnl_usdt = tr.gross_pnl_usdt;
      tr.realized_pnl = tr.gross_pnl_usdt;
      const entryFee = Number(tr.entry_fee ?? Math.max(0, (tr.fees ?? 0) - partialComm)) || 0;
      const totalFees = roundTo(entryFee + partialComm + (row.close_fee || 0), 4);
      tr.fees = totalFees;
      tr.commissions_usdt = totalFees;
      const fMap = attributeFundingFeesToTrades([tr], this.riskState?.income_ledger || [], tr.closed_ts);
      syncTradeFinancialFields(tr, fMap.has(tr.id) ? fMap.get(tr.id)! : null);
      tr.exit_fills = row.fill_count || 1;
      tr.reconciled = true;
    } else {
      tr.gross_pnl_usdt = null;
      tr.net_pnl_usdt = null;
      tr.pnl_usdt = null;
      tr.realized_pnl = null;
      tr.exit_fills = null;
      tr.reconciled = false;
      this.riskState.accounting_state = "INCOMPLETE";
      this.riskState.accounting_error = `No closed PnL row after emergency exit for ${tr.symbol} (${tr.side})`;
    }
    this.recordClosedTradeSignalOutcome(tr, tr.closed_ts);
    this.resolveEmergencyFailuresForSide(tr.symbol, tr.side);
    this.refreshStrategyEvaluations(true);
    this.validationEpoch++;
    this.emit("trade", tr);
    this.emit("event", this.recordEvent("warn", "emergency_close", `Emergency closed ${tr.symbol} (${tr.side}) after protection failure`, tr.symbol));
    this.scheduleSave(true);
    await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
    return { closed: true, remainingSize: 0, error: null };
  }

  private validatePreSubmissionExecution(
    dec: DecisionRecord,
    sc: SignalContract | undefined,
    ctx: {
      nowMs: number;
      startKillEpoch: number;
      allowExecutionPending?: boolean;
      bboMidFallback?: number;
      checkMarketData?: boolean;
    }
  ): {
    ok: boolean;
    kind: string;
    reason: string;
    targetLifecycle: "REJECTED" | "EXPIRED" | "INVALIDATED" | "CANCELLED";
    allReasons?: string[];
  } {
    const nowSec = ctx.nowMs / 1000;
    const dj = dec.decision_json || {};
    const st = this.store.state[dec.symbol];
    const marketTypeNorm: "futures" | "spot" = this.s.market_type === "spot" ? "spot" : "futures";

    if (this.killEpoch !== ctx.startKillEpoch) {
      return {
        ok: false,
        kind: "kill_switch",
        reason: "kill switch activated prior to order submission",
        targetLifecycle: "CANCELLED",
      };
    }
    if (!this.s.trading_enabled || this.haltedReason || this.reconciliationPending || this.emergencyFailures.some((f) => !f.resolved)) {
      const msg =
        this.haltedReason ||
        (this.reconciliationPending
          ? "reconciliation pending"
          : this.emergencyFailures.some((f) => !f.resolved)
            ? "unresolved emergency closure failure"
            : "trading disabled");
      return { ok: false, kind: "trading_halt", reason: msg, targetLifecycle: "REJECTED" };
    }
    if (!Number.isFinite(dec.ts) || dec.ts <= 0 || dec.ts > nowSec + 15) {
      return {
        ok: false,
        kind: "stale_signal",
        reason: `invalid signal timestamp (${dec.ts})`,
        targetLifecycle: "REJECTED",
      };
    }
    const contractExpiresSec =
      sc?.expiresAt != null && Number.isFinite(Number(sc.expiresAt))
        ? Number(sc.expiresAt) / 1000
        : 0;
    const expiresAt = Number(dj.expires_at || contractExpiresSec || 0);
    if (expiresAt > 0 && nowSec > expiresAt) {
      return {
        ok: false,
        kind: "stale_signal",
        reason: `signal expired ${(nowSec - expiresAt).toFixed(1)}s ago`,
        targetLifecycle: "EXPIRED",
      };
    }
    const signalAge = nowSec - dec.ts;
    if (this.s.signal_max_age_s > 0 && signalAge > this.s.signal_max_age_s) {
      return {
        ok: false,
        kind: "stale_signal",
        reason: `signal age ${signalAge.toFixed(1)}s > max ${this.s.signal_max_age_s}s`,
        targetLifecycle: "EXPIRED",
      };
    }

    const dbAvail = getDbHealth().available;
    const persistedSig = sc?.signalId ? readSignalByIdDb(sc.signalId) : null;
    const authRes = verifyExecutionAuthorization({
      signal: sc,
      venue: this.s.venue,
      symbol: dec.symbol,
      marketType: marketTypeNorm,
      action: dec.action,
      persistedSignal: persistedSig,
      requirePersistedRecord: dbAvail,
      forExchangeOrder: true,
      allowExecutionPending: ctx.allowExecutionPending,
    });
    if (!authRes.authorized || !sc) {
      return {
        ok: false,
        kind: sc ? "gate_skip" : "contract_invalid",
        reason: authRes.reasons[0] || "execution authorization failed",
        targetLifecycle: authRes.targetLifecycle,
        allReasons: authRes.reasons,
      };
    }

    const isLiveVenue = this.s.venue === "binance";
    const assignedStrategyId =
      typeof dj.strategy_id === "string" && dj.strategy_id.trim()
        ? dj.strategy_id.trim()
        : sc.strategyId || null;
    const decStrategyVersion =
      typeof dj.strategy_version === "string" && dj.strategy_version.trim()
        ? dj.strategy_version.trim()
        : null;
    const decConfigVersion =
      typeof dj.strategy_config_version === "string" && dj.strategy_config_version.trim()
        ? dj.strategy_config_version.trim()
        : null;
    const hasExplicitDirPref = Object.prototype.hasOwnProperty.call(dj, "strategy_directional_preference");
    const hasExplicitStrategyField =
      Object.prototype.hasOwnProperty.call(dj, "strategy_selection_status") ||
      Object.prototype.hasOwnProperty.call(dj, "strategy_id") ||
      Object.prototype.hasOwnProperty.call(dj, "strategy_version") ||
      Object.prototype.hasOwnProperty.call(dj, "strategy_config_version") ||
      hasExplicitDirPref;

    if (!dj.exploration) {
      if (
        dj.consensus_mode &&
        dj.consensus_mode !== "CONSENSUS_DISABLED" &&
        dj.consensus_mode !== "SINGLE_PROVIDER" &&
        dj.consensus_authorized !== true
      ) {
        const cReason =
          Array.isArray(dj.consensus_reasons) && dj.consensus_reasons[0]
            ? String(dj.consensus_reasons[0])
            : `consensus ${dj.consensus_status || "blocked"}`;
        return {
          ok: false,
          kind: "gate_skip",
          reason: `dual-AI consensus blocked entry: ${cReason}`,
          targetLifecycle: "REJECTED",
        };
      }
      if (dj.consensus_mode === "DUAL_PROVIDER_REQUIRED" && dj.consensus_status !== "AGREEMENT") {
        const cReason =
          Array.isArray(dj.consensus_reasons) && dj.consensus_reasons[0]
            ? String(dj.consensus_reasons[0])
            : `consensus status ${dj.consensus_status || "missing"}`;
        return {
          ok: false,
          kind: "gate_skip",
          reason: `dual-AI consensus requires AGREEMENT: ${cReason}`,
          targetLifecycle: "REJECTED",
        };
      }
      if (
        this.s.strategy_selection_enabled &&
        dj.strategy_selection_status !== undefined &&
        dj.strategy_selection_status !== "SELECTED"
      ) {
        return {
          ok: false,
          kind: "gate_skip",
          reason: `strategy selection ${dj.strategy_selection_status} (${dj.strategy_selection_reason || "no eligible strategy"})`,
          targetLifecycle: "REJECTED",
        };
      }
      if (this.s.strategy_selection_enabled && (isLiveVenue || hasExplicitStrategyField) && !assignedStrategyId) {
        return {
          ok: false,
          kind: "gate_skip",
          reason: "no eligible strategy assigned to decision",
          targetLifecycle: "REJECTED",
        };
      }
      if (this.s.strategy_selection_enabled && isLiveVenue && dj.strategy_selection_status !== "SELECTED") {
        return {
          ok: false,
          kind: "gate_skip",
          reason: "live entry requires verified strategy_selection_status=SELECTED",
          targetLifecycle: "REJECTED",
        };
      }
      if (this.s.strategy_selection_enabled && isLiveVenue && (!decStrategyVersion || !decConfigVersion)) {
        return {
          ok: false,
          kind: "gate_skip",
          reason: "live entry missing required strategy_version or strategy_config_version",
          targetLifecycle: "REJECTED",
        };
      }
      const rawSelTs = dj.strategy_selection_ts ?? dj.strategy_evaluated_at;
      if (rawSelTs !== undefined && rawSelTs !== null) {
        const selTsNum = Number(rawSelTs);
        const selTsSec = selTsNum > 1e11 ? selTsNum / 1000 : selTsNum;
        if (!Number.isFinite(selTsSec) || selTsSec <= 0 || selTsSec > nowSec + 15) {
          return {
            ok: false,
            kind: "stale_signal",
            reason: `invalid strategy_selection_ts (${String(rawSelTs)})`,
            targetLifecycle: "INVALIDATED",
          };
        }
        const selAge = nowSec - selTsSec;
        if (this.s.signal_max_age_s > 0 && selAge > this.s.signal_max_age_s) {
          return {
            ok: false,
            kind: "stale_signal",
            reason: `strategy selection expired (age ${selAge.toFixed(1)}s > max ${this.s.signal_max_age_s}s)`,
            targetLifecycle: "EXPIRED",
          };
        }
      }
      if (this.s.strategy_selection_enabled && (hasExplicitDirPref || isLiveVenue)) {
        const execDirCompat = checkStrategyDirectionCompatibility(dj.strategy_directional_preference, dec.action);
        if (!execDirCompat.compatible) {
          return {
            ok: false,
            kind: "gate_skip",
            reason: execDirCompat.reason,
            targetLifecycle: "REJECTED",
          };
        }
      }
      if (assignedStrategyId) {
        const stratRec = this.adaptiveStrategy.registry.get(assignedStrategyId);
        if (!stratRec && this.s.strategy_selection_enabled) {
          return {
            ok: false,
            kind: "signal_invalidated",
            reason: `assigned strategy ${assignedStrategyId} not found in registry`,
            targetLifecycle: "INVALIDATED",
          };
        }
        if (stratRec) {
          const allowedStates = new Set<string>(["ACTIVE"]);
          if (this.s.allow_degraded_strategy_entries) allowedStates.add("DEGRADED");
          if (!isLiveVenue) {
            allowedStates.add("TESTNET_VALIDATED");
            allowedStates.add("APPROVED");
          }
          if (!allowedStates.has(stratRec.lifecycle_state)) {
            return {
              ok: false,
              kind: "signal_invalidated",
              reason: `strategy ${stratRec.name} is ${stratRec.lifecycle_state} (${stratRec.suspended_reason || "approval required"})`,
              targetLifecycle: "INVALIDATED",
            };
          }
          if (decStrategyVersion !== null && decStrategyVersion !== stratRec.version) {
            return {
              ok: false,
              kind: "signal_invalidated",
              reason: `strategy version mismatch for ${assignedStrategyId}: decision=${decStrategyVersion}, registry=${stratRec.version}`,
              targetLifecycle: "INVALIDATED",
            };
          }
          const currentConfigVersion = resolveStrategyConfigVersion(stratRec);
          if (decConfigVersion !== null && decConfigVersion !== currentConfigVersion) {
            return {
              ok: false,
              kind: "signal_invalidated",
              reason: `strategy config version mismatch for ${assignedStrategyId}: decision=${decConfigVersion}, registry=${currentConfigVersion}`,
              targetLifecycle: "INVALIDATED",
            };
          }
        }
      }
    }

    const liveStratRec = sc.strategyId ? this.adaptiveStrategy.registry.get(sc.strategyId) : null;
    const liveStratId = liveStratRec ? liveStratRec.strategy_id : sc.strategyId;
    const liveStratVer = liveStratRec ? liveStratRec.version : sc.strategyVersion;
    const liveRegime = this.latest_state[dec.symbol]?.meta?.regime ?? null;
    const evGate = Array.isArray(sc.qualityGates) ? sc.qualityGates.find((g) => g.gate === "net_expected_value") : undefined;
    const enforceNetEv = sc.authorizationStatus !== "AUTHORIZED_PAPER" && evGate?.hard !== false;
    const liveNetEv = enforceNetEv
      ? dec.action === "long"
        ? (dj.ev_long_adj_r ?? dj.ev_long_r ?? null)
        : (dj.ev_short_adj_r ?? dj.ev_short_r ?? null)
      : null;

    const snapMeta = this.getCurrentMarketSnapshotMeta(dec.symbol);
    const snapOriginMs =
      sc.snapshotTimestamp != null && Number.isFinite(sc.snapshotTimestamp)
        ? sc.snapshotTimestamp
        : sc.forecastTimestamp;
    const snapshotAgeMs = Math.max(0, ctx.nowMs - snapOriginMs);
    const maxSnapshotAgeMs = Math.max(1000, (this.s.signal_max_age_s || 60) * 1000);

    const inv = shouldInvalidateSignal({
      signal: sc,
      currentSnapshotId: snapMeta.snapshotId ?? undefined,
      snapshotAgeMs,
      maxSnapshotAgeMs,
      currentStrategyId: liveStratId,
      currentStrategyVersion: liveStratVer,
      currentMarketRegime: liveRegime,
      currentNetEvR: liveNetEv,
      currentProviderConfigHash: this.getCurrentProviderConfigHash(),
      riskConditionChanged: Boolean(this.haltedReason || this.reconciliationPending || !this.s.trading_enabled),
      nowMs: ctx.nowMs,
    });
    if (inv.invalid) {
      const target = inv.targetState ?? "INVALIDATED";
      return {
        ok: false,
        kind: target === "EXPIRED" ? "stale_signal" : "signal_invalidated",
        reason: inv.reasons.join("; "),
        targetLifecycle: target,
        allReasons: inv.reasons,
      };
    }

    if (ctx.checkMarketData) {
      const hasMarketContext = Boolean(
        this.store.ws_messages > 0 ||
        (st &&
          (st.ticker_ts > 0 ||
            st.testnet_ticker_ts > 0 ||
            st.book_ts > 0 ||
            Object.keys(st.ticker || {}).length > 0 ||
            st.bids.length > 0)) ||
        dec.state_json != null
      );
      if (hasMarketContext) {
        const fresh = st?.freshnessSummary(nowSec);
        if (!fresh || fresh.ticker_age_s == null || fresh.ticker_age_s > 45) {
          return {
            ok: false,
            kind: "stale_signal",
            reason: `stale market ticker (${fresh?.ticker_age_s ?? "missing"}s)`,
            targetLifecycle: "INVALIDATED",
          };
        }
        if (this.s.entry_mode === "maker") {
          const makerAgeLimit = Math.max(1, this.s.maker_max_book_age_s || 15);
          if (fresh.book_age_s == null || fresh.book_age_s > makerAgeLimit) {
            if (!this.s.maker_allow_market_fallback) {
              return {
                ok: false,
                kind: "stale_signal",
                reason: `maker mode requires fresh orderbook (${fresh.book_age_s ?? "missing"}s > ${makerAgeLimit}s)`,
                targetLifecycle: "INVALIDATED",
              };
            }
          }
        }
        const execOrderBookRequired = Boolean(
          (this.s.entry_mode === "maker" && !this.s.maker_allow_market_fallback) ||
            this.s.venue === "binance" ||
            (this.s as any).require_order_book ||
            dj.strategy_id === "order-flow-imbalance-v1"
        );
        if (execOrderBookRequired && (!st?.bids?.length || !st?.asks?.length)) {
          return {
            ok: false,
            kind: "gate_skip",
            reason: "required order book unavailable at execution",
            targetLifecycle: "REJECTED",
          };
        }

        const decBars = st?.bars?.[this.s.decision_tf] || [];
        if (decBars.length > 0 || sc.marketDataIntegrity != null) {
          const decTfLabel = TF_LABEL[this.s.decision_tf] || this.s.decision_tf;
          const livePreview = this.latest_state[dec.symbol];
          const decTfBlock = livePreview?.state?.trend_by_timeframe?.[decTfLabel];
          const liveMeta = livePreview?.meta;
          let barsMonotonic = true;
          for (let bi = 1; bi < decBars.length; bi++) {
            if (Number(decBars[bi]?.t ?? 0) <= Number(decBars[bi - 1]?.t ?? 0)) {
              barsMonotonic = false;
              break;
            }
          }
          const unfinalizedCount = decBars.filter((b) => b.closed === false).length;
          const lastBarPrice = Number(decBars[decBars.length - 1]?.c || 0);
          const bookMidPx =
            st?.bids?.length && st?.asks?.length ? (st.bids[0][0] + st.asks[0][0]) / 2 : null;
          const bookSpr =
            bookMidPx && bookMidPx > 0
              ? ((st.asks[0][0] - st.bids[0][0]) / bookMidPx) * 10000
              : null;
          const maxTickerAgeGateS = Math.min(45, Math.max(15, this.s.signal_max_age_s || 45));
          const maxBookAgeGateS =
            this.s.entry_mode === "maker"
              ? Math.max(1, this.s.maker_max_book_age_s || 15)
              : Math.max(45, this.s.signal_max_age_s || 60);
          const equityForDepth = this.accountState?.wallet?.equity || 1000;
          const slFracForDepth = Math.max(0.0005, (dec.sl_bp || 40) / 10000);
          const estNotionalForDepth = Math.min(
            this.s.max_notional_usdt,
            ((equityForDepth * this.s.risk_per_trade_pct) / 100) / slFracForDepth
          );
          const minReqDepth = this.s.min_depth_mult > 0 ? estNotionalForDepth * this.s.min_depth_mult : 0;
          const liveMd = evaluateMarketDataIntegrity({
            price: Number(st?.ticker?.lastPrice || st?.testnet_ticker?.lastPrice || lastBarPrice || dec.price),
            tickerAgeS: fresh.ticker_age_s,
            maxTickerAgeS: maxTickerAgeGateS,
            candlesFinalized: decBars.length > 0 ? unfinalizedCount === 0 : true,
            decisionBarsCount: decBars.length,
            minDecisionBars: 20,
            candlesMonotonic: barsMonotonic,
            candleGapsCount: Number(st?.missing_candle_gaps?.[this.s.decision_tf] ?? 0),
            requiredTimeframesPresent: livePreview ? Boolean(decTfBlock) : decBars.length >= 20,
            indicatorsValid: liveMeta
              ? Boolean(
                  decTfBlock &&
                    Number.isFinite(decTfBlock.atr14_pct) &&
                    Number.isFinite(decTfBlock.rsi14) &&
                    liveMeta.sigma_bp != null &&
                    Number.isFinite(liveMeta.sigma_bp) &&
                    liveMeta.sigma_bp > 0
                )
              : decBars.length >= 20,
            orderBookRequired: execOrderBookRequired,
            bookAvailable: Boolean(st?.bids?.length && st?.asks?.length),
            bookAgeS: fresh.book_age_s,
            maxBookAgeS: maxBookAgeGateS,
            spreadBp: bookSpr,
            maxSpreadBp: this.s.max_spread_bp,
            depth10Usd: liveMeta?.depth10_usd ?? sc.riskMetadata?.depth10Usd ?? null,
            minRequiredDepthUsd: minReqDepth,
            marketType: marketTypeNorm,
            derivativesAvailable: livePreview
              ? Boolean(livePreview.state?.derivatives && livePreview.state.derivatives.funding_rate_bp != null)
              : true,
            derivativesFresh: livePreview ? fresh.derivs_fresh : true,
          });
          if (!liveMd.dataIntegrityOk || !liveMd.snapshotFresh || !liveMd.liquidityOk) {
            return {
              ok: false,
              kind: "stale_signal",
              reason: liveMd.reasons[0] || "live market-data integrity check failed",
              targetLifecycle: "INVALIDATED",
              allReasons: liveMd.reasons,
            };
          }
        }
      }

      const tn = st?.testnet_ticker;
      const mainPx = Number(st?.ticker?.lastPrice || 0);
      const livePx = Number(tn?.lastPrice || mainPx || ctx.bboMidFallback || 0);
      if (livePx > 0 && dec.price > 0 && this.s.max_signal_drift_bp > 0) {
        const driftBp = Math.abs((livePx / dec.price - 1) * 10000);
        if (driftBp > this.s.max_signal_drift_bp) {
          return {
            ok: false,
            kind: "stale_signal",
            reason: `price drifted ${driftBp.toFixed(1)}bp > max ${this.s.max_signal_drift_bp}bp`,
            targetLifecycle: "INVALIDATED",
          };
        }
      }
      if (st?.bids?.length && st?.asks?.length && st.bids[0][0] > 0 && st.asks[0][0] > 0) {
        const bookMid = (st.bids[0][0] + st.asks[0][0]) / 2;
        if (bookMid > 0) {
          const bookSpr = ((st.asks[0][0] - st.bids[0][0]) / bookMid) * 10000;
          if (bookSpr > this.s.max_spread_bp) {
            return {
              ok: false,
              kind: "gate_skip",
              reason: `orderbook spread ${bookSpr.toFixed(1)}bp > ${this.s.max_spread_bp}bp`,
              targetLifecycle: "INVALIDATED",
            };
          }
        }
      }
      if (tn?.bid1Price && tn?.ask1Price) {
        const mid = (Number(tn.bid1Price) + Number(tn.ask1Price)) / 2;
        if (mid > 0) {
          const spr = ((Number(tn.ask1Price) - Number(tn.bid1Price)) / mid) * 10000;
          if (spr > this.s.max_testnet_spread_bp) {
            return {
              ok: false,
              kind: "gate_skip",
              reason: `venue spread ${spr.toFixed(1)}bp > ${this.s.max_testnet_spread_bp}bp`,
              targetLifecycle: "INVALIDATED",
            };
          }
        }
      }
      const divRefPx = mainPx > 0 ? mainPx : dec.price;
      if (tn?.lastPrice && divRefPx > 0) {
        const divBp = Math.abs((Number(tn.lastPrice) / divRefPx - 1) * 10000);
        if (divBp > this.s.max_venue_divergence_bp) {
          return {
            ok: false,
            kind: "gate_skip",
            reason: `venue divergence ${divBp.toFixed(1)}bp > ${this.s.max_venue_divergence_bp}bp`,
            targetLifecycle: "INVALIDATED",
          };
        }
      }
    }

    return { ok: true, kind: "ok", reason: "authorized", targetLifecycle: "REJECTED" };
  }

  private async executeSignal(dec: DecisionRecord): Promise<void> {
    const preDj = dec.decision_json || {};
    const preSigId = String(preDj.signal_id || preDj.signal_contract?.signalId || "");
    if (preSigId && this.executingSignalIds.has(preSigId)) {
      this.recordDiagnostic("order", "warn", `Rejected duplicate concurrent execution for ${dec.symbol} (${preSigId})`, dec.symbol);
      return;
    }
    const prev = this.execChain;
    let release!: () => void;
    this.execChain = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      await this.executeSignalUnlocked(dec);
    } finally {
      release();
    }
  }

  private async executeSignalUnlocked(dec: DecisionRecord): Promise<void> {
    const startKillEpoch = this.killEpoch;
    if (!this.privateClient || dec.action === "flat" || !this.s.trading_enabled || this.haltedReason || this.reconciliationPending || this.killEpoch !== startKillEpoch) return;
    if (this.emergencyFailures.some((f) => !f.resolved)) return;
    if (this.trades.some((t) => (t.status === "opening" || t.status === "open") && t.order_state === "uncertain")) return;

    const st = this.store.state[dec.symbol];
    let provisionalTr: TradeRecord | null = null;
    const removeProvisionalIfUntouched = () => {
      if (provisionalTr && provisionalTr.status === "opening" && provisionalTr.qty === 0 && provisionalTr.order_state !== "uncertain") {
        const idx = this.trades.indexOf(provisionalTr);
        if (idx >= 0) this.trades.splice(idx, 1);
      }
    };
    const execNeuralId = this.decisionNeuralIds.get(dec.id) || `ncd-dec-${dec.id}`;
    const dj = dec.decision_json || {};
    const originSigId = String(dj.signal_id || dj.signal_contract?.signalId || "");
    const rejectSignal = (
      kind: string,
      reason: string,
      targetLifecycle: "REJECTED" | "EXPIRED" | "INVALIDATED" | "CANCELLED" = "REJECTED",
      allReasons?: string[]
    ) => {
      if (originSigId) {
        updateSignalLifecycleDb(originSigId, targetLifecycle, reason, {
          authorizationStatus: "REJECTED",
          reasons: allReasons && allReasons.length ? allReasons : [reason],
        });
        dj.signal_lifecycle = targetLifecycle;
        if (dj.signal_contract) {
          dj.signal_contract.lifecycleState = targetLifecycle;
          dj.signal_contract.authorizationStatus = "REJECTED";
          dj.signal_contract.rejectionReasons = Array.from(
            new Set([...(dj.signal_contract.rejectionReasons || []), ...(allReasons && allReasons.length ? allReasons : [reason])])
          );
        }
      }
      this.recordDiagnostic("order", "warn", `Rejected ${dec.symbol} ${dec.action}: ${reason}`, dec.symbol);
      this.emit("event", this.recordEvent("warn", kind, `Rejected ${dec.symbol}: ${reason}`, dec.symbol));
      this.emitNeural({
        decisionId: execNeuralId,
        timestamp: Date.now(),
        symbol: dec.symbol,
        stage: "EXECUTION",
        eventType: "blocked",
        status: "blocked",
        durationMs: null,
        provider: null,
        direction: dec.action === "long" ? "BUY" : "SELL",
        confidence: null,
        expectedValue: null,
        integrityState: dj.integrity_state ?? null,
        message: `Execution blocked (${kind}): ${reason}`,
        metadata: originSigId ? { signal_id: originSigId, lifecycle_state: targetLifecycle, reason } : { reason },
      });
    };

    const sc = dj.signal_contract as SignalContract | undefined;
    const sigIdForLock = String(sc?.signalId || originSigId || "");
    if (sigIdForLock && this.executingSignalIds.has(sigIdForLock)) {
      rejectSignal("duplicate_signal", `concurrent execution already in flight for ${sigIdForLock}`, "REJECTED");
      return;
    }
    if (
      this.trades.some(
        (t) =>
          (sigIdForLock && t.signal_id === sigIdForLock) ||
          (dec.id > 0 && t.decision_id === dec.id && (t.status === "opening" || t.status === "open" || t.status === "closed"))
      )
    ) {
      rejectSignal("duplicate_signal", `signal ${sigIdForLock || dec.id} already executed/opening`, "REJECTED");
      return;
    }
    if (sigIdForLock) this.executingSignalIds.add(sigIdForLock);
    this.activeExecutionDecisions.set(dec.id, dec);

    try {
      // 1. Phase 4.2 Mandatory SignalContract, Strict Venue Authorization, Snapshot & Strategy Pre-Check
      const nowMsExec = Date.now();
      const nowSec = nowMsExec / 1000;
      const preCheck = this.validatePreSubmissionExecution(dec, sc, {
        nowMs: nowMsExec,
        startKillEpoch,
        allowExecutionPending: false,
        checkMarketData: false,
      });
      if (!preCheck.ok) {
        rejectSignal(preCheck.kind, preCheck.reason, preCheck.targetLifecycle, preCheck.allReasons);
        return;
      }

      if (this.s.venue === "binance-testnet") {
        await this.feed.pollVenueTicker(dec.symbol).catch(() => {});
      }

      const bboPre = await this.getVenueBbo(dec.symbol, false);
      const bboMidPre = bboPre.bid1 > 0 && bboPre.ask1 > 0 ? (bboPre.bid1 + bboPre.ask1) / 2 : 0;

      // 2. Market data freshness, snapshot age, spread & price drift validation (after pollVenueTicker!)
      const mdCheck = this.validatePreSubmissionExecution(dec, sc, {
        nowMs: Date.now(),
        startKillEpoch,
        allowExecutionPending: false,
        bboMidFallback: bboMidPre,
        checkMarketData: true,
      });
      if (!mdCheck.ok) {
        rejectSignal(mdCheck.kind, mdCheck.reason, mdCheck.targetLifecycle, mdCheck.allReasons);
        return;
      }

      const tn = st?.testnet_ticker;
      const mainPx = Number(st?.ticker?.lastPrice || 0);
      const livePx = Number(tn?.lastPrice || mainPx || bboMidPre || 0);

      // 3. Fetch authoritative live account, exposure & bracket state inside mutex
      const [wallet, positions, openOrdersResult, dualSideResult, bracketInfo] = await Promise.all([
        this.privateClient.getWalletBalance(),
        this.privateClient.getPositions(false),
        this.privateClient.getOpenOrders(dec.symbol).then(
          (orders) => ({ state: "COMPLETE" as const, orders, error: null as string | null }),
          (err: any) => ({
            state: "ERROR" as const,
            orders: [] as any[],
            error: redactSecrets(String(err?.message || err)).slice(0, 300),
          })
        ),
        typeof this.privateClient.getDualSidePosition === "function"
          ? this.privateClient.getDualSidePosition().then(
              (dual) => ({ state: "COMPLETE" as const, dualSide: Boolean(dual), error: null as string | null }),
              (err: any) => ({
                state: "ERROR" as const,
                dualSide: false,
                error: redactSecrets(String(err?.message || err)).slice(0, 300),
              })
            )
          : Promise.resolve({ state: "COMPLETE" as const, dualSide: false, error: null as string | null }),
        typeof this.privateClient.getSymbolLeverageBracket === "function"
          ? this.privateClient.getSymbolLeverageBracket(dec.symbol, this.s.max_notional_usdt).catch(() => null)
          : Promise.resolve(null),
      ]);
      const openOrders = openOrdersResult.orders;
      if (dualSideResult.state !== "COMPLETE") {
        rejectSignal(
          "gate_skip",
          `position-mode lookup failed (${dualSideResult.error || "unable to verify One-Way vs Hedge mode"})`
        );
        return;
      }
      const dualSide = dualSideResult.dualSide;

      if (!wallet || !Number.isFinite(wallet.equity) || wallet.equity <= 0) {
        rejectSignal("gate_skip", `non-positive account equity (${wallet?.equity ?? 0})`);
        return;
      }

      // Re-evaluate daily loss, drawdown, and consecutive-loss limits BEFORE sizing/submission
      const acctRisk = await this.reconcileDailyAccounting(wallet);
      if (this.haltedReason || !this.s.trading_enabled) {
        rejectSignal("trading_halt", this.haltedReason || "trading halted by risk gate");
        return;
      }

      // Mandatory accounting gate: automatic entries require a COMPLETE daily
      // income ledger. INCOMPLETE/UNAVAILABLE/ERROR/SYNCING all block — a partial
      // ledger must never bypass daily-loss controls. Positions, protective
      // orders and manual close/kill are unaffected (they never pass this gate).
      if (acctRisk.accountingState !== "COMPLETE") {
        rejectSignal(
          "accounting_incomplete",
          `daily accounting ${acctRisk.accountingState}: ${acctRisk.warning || "exchange income history not fully synced"}`
        );
        return;
      }

      // Open-order gate: entries that depend on verified order state must not
      // proceed while the exchange order list is unknown — a failed fetch is
      // not "zero orders" and could hide a resting duplicate entry order.
      if (openOrdersResult.state !== "COMPLETE") {
        rejectSignal(
          "open_orders_unknown",
          `open-order sync ${openOrdersResult.state}: ${openOrdersResult.error || "exchange order state unavailable"}`
        );
        return;
      }

      const positionSide = this.sideToPositionSide(dec.action, dualSide);

      // Mode-aware conflict guard backed by positionIntelligence
      const matchingSymPositions = positions.filter((p: any) => p.symbol === dec.symbol);
      const marketMode = this.s.market_type === "spot" ? "spot" : dualSide ? "futures_hedge" : "futures_one_way";
      const existingPosForCheck = dualSide
        ? matchingSymPositions.find((p: any) => p.side === dec.action)
        : matchingSymPositions[0];
      const unifiedAction = legacyActionToUnifiedAction(
        dec.action,
        existingPosForCheck ? (existingPosForCheck.side as "long" | "short") : null
      );
      const intent = resolvePositionIntent({
        action: unifiedAction,
        marketMode,
        currentSide: existingPosForCheck ? (existingPosForCheck.side as "long" | "short") : null,
        currentQty: Number(existingPosForCheck?.size || 0),
        targetSide: dec.action,
      });
      if (!intent.allowed || !intent.executionIntent.placeOrder) {
        if (intent.executionIntent.requireTwoStepReverse && existingPosForCheck) {
          rejectSignal(
            "gate_skip",
            `One-Way mode has active ${String(existingPosForCheck.side).toUpperCase()} position; opposite ${dec.action.toUpperCase()} signal skipped`
          );
        }
        return;
      }

      const hasOpenOrdConflict = openOrders.some((o: any) => {
        if (o.symbol !== dec.symbol || o.reduce_only || o.close_position) return false;
        if (!dualSide) return true;
        const oPs = String(o.positionSide || "").toUpperCase();
        if (oPs === "LONG" || oPs === "SHORT") return oPs === positionSide;
        const ordSide = o.side === "Buy" ? "long" : o.side === "Sell" ? "short" : null;
        return !ordSide || ordSide === dec.action;
      });
      if (hasOpenOrdConflict) return;

      const hasLocalConflict = dualSide
        ? this.trades.some((t) => t.symbol === dec.symbol && t.side === dec.action && (t.status === "open" || t.status === "opening"))
        : this.trades.some((t) => t.symbol === dec.symbol && (t.status === "open" || t.status === "opening"));
      if (hasLocalConflict) return;

      const representedPosKeys = new Set(positions.map((p: any) => `${String(p.symbol || "").toUpperCase()}:${p.side}`));
      const pendingOpening = this.trades.filter(
        (t) => t.status === "opening" && !representedPosKeys.has(`${t.symbol}:${t.side}`)
      );
      const effectivePositionCount = positions.length + pendingOpening.length;
      if (effectivePositionCount >= this.s.max_positions) {
        rejectSignal("gate_skip", `max positions reached (${effectivePositionCount}/${this.s.max_positions})`);
        return;
      }
      const pendingSameSide = pendingOpening.filter((t) => t.side === dec.action).length;
      const sameSide = positions.filter((p: any) => p.side === dec.action).length + pendingSameSide;
      if (sameSide >= this.s.max_same_side) {
        rejectSignal("gate_skip", `max same-side positions reached (${sameSide}/${this.s.max_same_side})`);
        return;
      }

      // Fail closed: if the exchange leverage-bracket lookup was attempted but
      // returned nothing (timeout/auth/rate-limit), the leverage ceiling and
      // notional-cap checks below cannot run — block the entry rather than
      // silently bypassing them. Symbols without brackets fail at the exchange
      // anyway, so this only adds safety on transient lookup failures.
      if (typeof this.privateClient.getSymbolLeverageBracket === "function" && bracketInfo == null) {
        rejectSignal("gate_skip", "exchange leverage bracket unavailable — risk ceilings unverifiable");
        return;
      }

      // Check maximum leverage ceiling (config max_leverage vs exchange bracket ceiling)
      const bracketMaxLev = bracketInfo?.maxLeverage && bracketInfo.maxLeverage > 0 ? bracketInfo.maxLeverage : null;
      if (bracketMaxLev != null && this.s.max_leverage > bracketMaxLev) {
        rejectSignal("gate_skip", `configured leverage ${this.s.max_leverage}x exceeds exchange symbol cap ${bracketMaxLev}x`);
        return;
      }
      const effectiveLeverage = Math.max(1, Math.min(20, this.s.max_leverage, bracketMaxLev ?? this.s.max_leverage));

      // Check per-symbol gross exposure cap across active exchange legs + opening orders
      const liveSymNotional = positions
        .filter((p: any) => String(p.symbol || "").toUpperCase() === dec.symbol)
        .reduce((acc: number, p: any) => acc + Math.abs(Number(p.notional || p.size * p.mark_price || 0)), 0);
      const openingSymNotional = this.trades
        .filter((t) => t.symbol === dec.symbol && t.status === "opening")
        .reduce((acc, t) => acc + Math.abs(Number(t.notional || (t.requested_qty || 0) * (t.entry_price || t.decision_price || 0))), 0);
      const currentSymNotional = liveSymNotional + openingSymNotional;
      const symbolCap = this.s.max_symbol_exposure_usdt > 0 ? this.s.max_symbol_exposure_usdt : Infinity;
      const remainingSymbolRoom = Math.max(0, symbolCap - currentSymNotional);

      // Phase 1.1: Revalidate assigned strategy identity, selection status, freshness,
      // direction compatibility, lifecycle state, version, and config version before opening
      // new entries. Never silently substitute current version/config for originating version.
      // Existing protective exits and position management are unaffected.
      const hasExplicitStrategyField =
        Object.prototype.hasOwnProperty.call(dj, "strategy_selection_status") ||
        Object.prototype.hasOwnProperty.call(dj, "strategy_id") ||
        Object.prototype.hasOwnProperty.call(dj, "strategy_version") ||
        Object.prototype.hasOwnProperty.call(dj, "strategy_config_version") ||
        Object.prototype.hasOwnProperty.call(dj, "strategy_directional_preference");
      const rawAssignedStrategyId = dj.strategy_id;
      const assignedStrategyId =
        typeof rawAssignedStrategyId === "string" && rawAssignedStrategyId.trim()
          ? rawAssignedStrategyId.trim()
          : null;
      const decStrategyVersion =
        typeof dj.strategy_version === "string" && dj.strategy_version.trim()
          ? dj.strategy_version.trim()
          : null;
      const decConfigVersion =
        typeof dj.strategy_config_version === "string" && dj.strategy_config_version.trim()
          ? dj.strategy_config_version.trim()
          : null;
      const hasExplicitDirPref = Object.prototype.hasOwnProperty.call(dj, "strategy_directional_preference");
      const decDirPref = dj.strategy_directional_preference;
      const decSelectionStatus = dj.strategy_selection_status;
      const isLiveVenue = this.s.venue === "binance";

      if (!dj.exploration) {
        if (
          dj.consensus_mode &&
          dj.consensus_mode !== "CONSENSUS_DISABLED" &&
          dj.consensus_mode !== "SINGLE_PROVIDER" &&
          dj.consensus_authorized !== true
        ) {
          const cReason = Array.isArray(dj.consensus_reasons) && dj.consensus_reasons[0]
            ? String(dj.consensus_reasons[0])
            : `consensus ${dj.consensus_status || "blocked"}`;
          rejectSignal("gate_skip", `dual-AI consensus blocked entry: ${cReason}`);
          return;
        }
        if (
          dj.consensus_mode === "DUAL_PROVIDER_REQUIRED" &&
          dj.consensus_status !== "AGREEMENT"
        ) {
          const cReason = Array.isArray(dj.consensus_reasons) && dj.consensus_reasons[0]
            ? String(dj.consensus_reasons[0])
            : `consensus status ${dj.consensus_status || "missing"}`;
          rejectSignal("gate_skip", `dual-AI consensus requires AGREEMENT: ${cReason}`);
          return;
        }
        if (this.s.strategy_selection_enabled && decSelectionStatus !== undefined && decSelectionStatus !== "SELECTED") {
          rejectSignal("gate_skip", `strategy selection ${decSelectionStatus} (${dj.strategy_selection_reason || "no eligible strategy"})`);
          return;
        }
        if (this.s.strategy_selection_enabled && (isLiveVenue || hasExplicitStrategyField) && !assignedStrategyId) {
          rejectSignal("gate_skip", "no eligible strategy assigned to decision");
          return;
        }
        if (this.s.strategy_selection_enabled && isLiveVenue && decSelectionStatus !== "SELECTED") {
          rejectSignal("gate_skip", "live entry requires verified strategy_selection_status=SELECTED");
          return;
        }
        if (this.s.strategy_selection_enabled && isLiveVenue && (!decStrategyVersion || !decConfigVersion)) {
          rejectSignal("gate_skip", "live entry missing required strategy_version or strategy_config_version");
          return;
        }
        // Strategy selection timestamp freshness (do not duplicate ticker/book/drift checks above)
        const rawSelTs = dj.strategy_selection_ts ?? dj.strategy_evaluated_at;
        if (rawSelTs !== undefined && rawSelTs !== null) {
          const selTsNum = Number(rawSelTs);
          const selTsSec = selTsNum > 1e11 ? selTsNum / 1000 : selTsNum;
          if (!Number.isFinite(selTsSec) || selTsSec <= 0 || selTsSec > nowSec + 15) {
            rejectSignal("stale_signal", `invalid strategy_selection_ts (${String(rawSelTs)})`);
            return;
          }
          const selAge = nowSec - selTsSec;
          if (this.s.signal_max_age_s > 0 && selAge > this.s.signal_max_age_s) {
            rejectSignal("stale_signal", `strategy selection expired (age ${selAge.toFixed(1)}s > max ${this.s.signal_max_age_s}s)`);
            return;
          }
        }
        // Direction consistency check against proposed entry action
        if (this.s.strategy_selection_enabled && (hasExplicitDirPref || isLiveVenue)) {
          const execDirCompat = checkStrategyDirectionCompatibility(decDirPref, dec.action);
          if (!execDirCompat.compatible) {
            rejectSignal("gate_skip", execDirCompat.reason);
            return;
          }
        }
        if (assignedStrategyId) {
          const stratRec = this.adaptiveStrategy.registry.get(assignedStrategyId);
          if (!stratRec && this.s.strategy_selection_enabled) {
            rejectSignal("gate_skip", `assigned strategy ${assignedStrategyId} not found in registry`);
            return;
          }
          if (stratRec) {
            const allowedStates = new Set<string>(["ACTIVE"]);
            if (this.s.allow_degraded_strategy_entries) allowedStates.add("DEGRADED");
            if (!isLiveVenue) {
              allowedStates.add("TESTNET_VALIDATED");
              allowedStates.add("APPROVED");
            }
            if (!allowedStates.has(stratRec.lifecycle_state)) {
              rejectSignal("gate_skip", `strategy ${stratRec.name} is ${stratRec.lifecycle_state} (${stratRec.suspended_reason || "approval required"})`);
              return;
            }
            if (decStrategyVersion !== null && decStrategyVersion !== stratRec.version) {
              rejectSignal(
                "gate_skip",
                `strategy version mismatch for ${assignedStrategyId}: decision=${decStrategyVersion}, registry=${stratRec.version}`
              );
              return;
            }
            const currentConfigVersion = resolveStrategyConfigVersion(stratRec);
            if (decConfigVersion !== null && decConfigVersion !== currentConfigVersion) {
              rejectSignal(
                "gate_skip",
                `strategy config version mismatch for ${assignedStrategyId}: decision=${decConfigVersion}, registry=${currentConfigVersion}`
              );
              return;
            }
          }
        }
      }

      const strategyRiskScale = !dec.decision_json.exploration
        ? clamp(Number(dec.decision_json?.strategy_risk_scale ?? 1), 0.1, 1.5)
        : 1;

      // Position sizing (+ empirical correlation risk evaluation & drawdown throttle)
      let riskPct = dec.decision_json.exploration ? this.s.explore_risk_pct : this.s.risk_per_trade_pct * strategyRiskScale;
      const slFracPrelim = Math.max(0.0005, (dec.sl_bp || 40) / 10000);
      const prelimRiskUsd = (wallet.equity * riskPct) / 100;
      const prelimNotional = Math.min(this.s.max_notional_usdt, remainingSymbolRoom, prelimRiskUsd / slFracPrelim);
      const prelimActualRiskUsd = Math.min(prelimRiskUsd, prelimNotional * slFracPrelim);
      const activeTradeExposures = this.trades
        .filter((t) => t.status === "open" || t.status === "opening")
        .map((t) => ({
          symbol: t.symbol,
          side: t.side,
          notional: Number(t.notional || (t.requested_qty || 0) * (t.entry_price || t.decision_price || 0)),
          risk_usd: Number(t.risk_usd || 0),
        }));
      const preRisk = evaluatePreTradePortfolioRisk(
        {
          symbol: dec.symbol,
          side: dec.action,
          notional_usdt: prelimNotional,
          risk_usd: prelimActualRiskUsd,
        },
        activeTradeExposures,
        positions,
        this.store,
        this.s,
        wallet.equity
      );
      if (!preRisk.allowed) {
        rejectSignal("gate_skip", preRisk.reason || "correlated portfolio risk limit reached");
        return;
      }

      if (this.s.dynamic_sizing && !dec.decision_json.exploration) {
        const chosenEv = dec.action === "long" ? (dec.decision_json.ev_long_r ?? 0.15) : (dec.decision_json.ev_short_r ?? 0.15);
        const evScale = clamp(chosenEv / Math.max(0.05, this.s.min_edge_r), 0.75, 1.35);
        const corrScale = preRisk.corr_scale;
        riskPct *= evScale * corrScale;

        // Drawdown throttle: halve risk when reconciled drawdown OR run drawdown exceeds dd_throttle_pct
        if (this.s.dd_throttle_pct > 0 && wallet.equity > 0) {
          let cum = 0, peak = 0, curDd = 0;
          const runClosed = this.trades
            .filter((t) => t.run_id === dec.run_id && t.status === "closed")
            .sort((a, b) => (a.closed_ts || 0) - (b.closed_ts || 0));
          for (const t of runClosed) {
            cum += computeTradeFinancials(t).net_pnl_usdt;
            peak = Math.max(peak, cum);
            curDd = peak - cum;
          }
          const peakEq = Math.max(wallet.equity, wallet.equity + curDd);
          const runDdPct = (curDd / Math.max(1, peakEq)) * 100;
          const ddPct = Math.max(runDdPct, acctRisk.drawdownPct);
          if (ddPct >= this.s.dd_throttle_pct) {
            riskPct *= 0.5;
            this.emit("event", this.recordEvent("warn", "dd_throttle", `${dec.symbol}: drawdown ${ddPct.toFixed(1)}% >= ${this.s.dd_throttle_pct}%, risk halved`, dec.symbol));
          }
        }
      }

      const openRiskUsd = this.trades
        .filter((t) => t.status === "open" || t.status === "opening")
        .reduce((a, t) => a + (t.risk_usd || 0), 0);
      const maxOpenRiskUsd = (wallet.equity * this.s.max_open_risk_pct) / 100;
      const riskUsd = (wallet.equity * riskPct) / 100;
      if (openRiskUsd >= maxOpenRiskUsd) {
        rejectSignal("gate_skip", `open risk cap (${this.s.max_open_risk_pct}%) reached`);
        return;
      }

      const filters = await this.resolveLiveFilters(dec.symbol);
      const slFrac = dec.sl_bp / 10000;
      const tpFrac = dec.tp_bp / 10000;
      if (!Number.isFinite(slFrac) || slFrac <= 0 || !Number.isFinite(tpFrac) || tpFrac <= 0) {
        rejectSignal("gate_skip", `invalid bracket distances sl=${dec.sl_bp}bp tp=${dec.tp_bp}bp`);
        return;
      }

      const maxLevNotional = Math.min(
        wallet.equity * effectiveLeverage,
        bracketInfo?.notionalCap && bracketInfo.notionalCap > 0 ? bracketInfo.notionalCap : Infinity
      );
      let feeRateEst = ((this.s.entry_mode === "maker" ? this.s.maker_fee_bp : this.s.taker_fee_bp) + this.s.taker_fee_bp) / 10000;
      let maxMarginNotional = Math.max(0, wallet.available) / (1 / effectiveLeverage + feeRateEst);
      let maxNotional = Math.min(this.s.max_notional_usdt, maxLevNotional, remainingSymbolRoom, maxMarginNotional);

      if (maxNotional < filters.minNotional) {
        const why =
          remainingSymbolRoom < filters.minNotional
            ? `symbol exposure cap (${this.s.max_symbol_exposure_usdt} USDT) reached`
            : maxMarginNotional < filters.minNotional
              ? `insufficient available margin (${roundTo(wallet.available, 2)} USDT)`
              : `max notional cap (${roundTo(maxNotional, 2)} < minNotional ${filters.minNotional})`;
        rejectSignal("gate_skip", why);
        return;
      }

      let notional = Math.min(maxNotional, riskUsd / Math.max(0.0005, slFrac));
      const clampedRiskUsd = notional * slFrac;
      if (openRiskUsd + clampedRiskUsd > maxOpenRiskUsd + 1e-6) {
        rejectSignal("gate_skip", `open risk cap (${this.s.max_open_risk_pct}%) reached`);
        return;
      }
      if (notional < filters.minNotional) {
        if (filters.minNotional <= maxNotional && openRiskUsd + filters.minNotional * slFrac <= maxOpenRiskUsd) {
          notional = filters.minNotional;
        } else {
          rejectSignal("gate_skip", `below minNotional (${filters.minNotional} USDT)`);
          return;
        }
      }

      // Re-sample latest BBO right before order pricing (after account & accounting REST round-trips)
      const bboLatestWithAge = await this.getVenueBboWithAge(dec.symbol, false);
      const requestedExecutionMode: "maker" | "taker" = this.s.entry_mode === "maker" ? "maker" : "taker";
      let actualExecutionMode: "maker" | "taker" | "maker_fallback_taker" = requestedExecutionMode;
      let fallbackOccurred = false;
      let fallbackReason: string | null = null;
      let bboEff = bboLatestWithAge;
      let useMaker = false;
      let bboSpreadBpVal: number | null = null;
      let bboAgeSVal: number | null = bboLatestWithAge.bookAgeS;

      if (requestedExecutionMode === "maker") {
        // Strict maker execution: NEVER silently downgrade to Market without explicit policy!
        const maxAge = Math.max(1, this.s.maker_max_book_age_s || 15);
        const makerCheck = validateMakerBbo(
          bboLatestWithAge,
          bboLatestWithAge.bookAgeS,
          maxAge,
          this.s.max_spread_bp
        );
        bboSpreadBpVal = makerCheck.spreadBp;
        bboAgeSVal = makerCheck.bookAgeS;
        if (makerCheck.ok) {
          useMaker = true;
          actualExecutionMode = "maker";
        } else if (this.s.maker_allow_market_fallback) {
          useMaker = false;
          actualExecutionMode = "maker_fallback_taker";
          fallbackOccurred = true;
          fallbackReason = `${makerCheck.reason}: ${makerCheck.detail}`;
          this.recordDiagnostic("order", "warn", `Explicit maker→market fallback authorized for ${dec.symbol}: ${fallbackReason}`, dec.symbol);
        } else {
          rejectSignal("gate_skip", `strict maker rejected (${makerCheck.reason}): ${makerCheck.detail}`);
          recordExecutionAuditDb({
            ts: Date.now() / 1000,
            symbol: dec.symbol,
            trade_id: null,
            client_order_id: null,
            requested_mode: requestedExecutionMode,
            actual_mode: "rejected",
            fallback_occurred: false,
            fallback_reason: `${makerCheck.reason}: ${makerCheck.detail}`,
            bbo_age_s: makerCheck.bookAgeS,
            bbo_spread_bp: makerCheck.spreadBp,
            authorized_risk_usd: riskUsd,
            actual_risk_usd: null,
            status: "rejected_maker_bbo",
          });
          return;
        }
      } else {
        bboEff = bboLatestWithAge.bid1 > 0 && bboLatestWithAge.ask1 > 0 ? bboLatestWithAge : { ...bboPre, bookAgeS: bboLatestWithAge.bookAgeS, source: bboLatestWithAge.source };
        const mid = bboEff.bid1 > 0 && bboEff.ask1 > 0 ? (bboEff.bid1 + bboEff.ask1) / 2 : 0;
        bboSpreadBpVal = mid > 0 ? roundTo(((bboEff.ask1 - bboEff.bid1) / mid) * 10000, 3) : null;
      }

      const sizeAndValidateOrder = (
        isMakerMode: boolean,
        refPx: number,
        feeRate: number,
        capNotional: number
      ): { qtyStr: string; qty: number } | null => {
        const stepStr = isMakerMode ? filters.qtyStep : filters.marketQtyStep;
        const minQ = isMakerMode ? filters.minQty : filters.marketMinQty;
        const maxQ = isMakerMode ? filters.maxQty : filters.marketMaxQty;
        if (!Number.isFinite(refPx) || refPx <= 0) {
          rejectSignal("gate_skip", `invalid entry reference price (${refPx})`);
          return null;
        }
        const maxQtyAllowed = Math.min(maxQ, capNotional / refPx);
        const rawQty = Math.min(maxQtyAllowed, notional / refPx);
        let nextQtyStr = formatStep(rawQty, stepStr, "floor");
        let nextQty = Number(nextQtyStr);
        if (!Number.isFinite(nextQty) || nextQty < minQ) {
          const minQNotional = minQ * refPx;
          if (
            minQ <= maxQ &&
            minQNotional <= capNotional + 1e-6 &&
            minQNotional >= filters.minNotional &&
            openRiskUsd + minQNotional * slFrac <= maxOpenRiskUsd
          ) {
            nextQtyStr = formatStep(minQ, stepStr, "nearest");
            nextQty = Number(nextQtyStr);
          } else {
            rejectSignal("gate_skip", `rounded qty ${nextQtyStr} < minQty ${minQ} within risk/margin limits`);
            return null;
          }
        }

        const actualNotional = nextQty * refPx;
        if (actualNotional < filters.minNotional - 1e-6) {
          rejectSignal("gate_skip", `actual notional ${actualNotional.toFixed(2)} < minNotional ${filters.minNotional}`);
          return null;
        }
        if (this.s.max_symbol_exposure_usdt > 0 && currentSymNotional + actualNotional > this.s.max_symbol_exposure_usdt + 1e-6) {
          rejectSignal("gate_skip", `symbol exposure ${roundTo(currentSymNotional + actualNotional, 2)} > max ${this.s.max_symbol_exposure_usdt}`);
          return null;
        }
        const requiredInitialMargin = actualNotional / effectiveLeverage;
        const estFeeBuffer = actualNotional * feeRate;
        if (wallet.available < requiredInitialMargin + estFeeBuffer) {
          rejectSignal(
            "gate_skip",
            `insufficient available margin (${roundTo(wallet.available, 2)} < required ${roundTo(requiredInitialMargin + estFeeBuffer, 2)} USDT)`
          );
          return null;
        }
        return { qtyStr: nextQtyStr, qty: nextQty };
      };

      const livePxFresh = Number(st?.testnet_ticker?.lastPrice || st?.ticker?.lastPrice || (bboEff.bid1 && bboEff.ask1 ? (bboEff.bid1 + bboEff.ask1) / 2 : 0) || livePx || 0);
      let entryRefPx = useMaker
        ? roundStep(dec.action === "long" ? bboEff.bid1 : bboEff.ask1, filters.tickSize, "nearest")
        : (livePxFresh > 0 ? livePxFresh : dec.price);
      const initialSized = sizeAndValidateOrder(useMaker, entryRefPx, feeRateEst, maxNotional);
      if (!initialSized) return;
      let { qtyStr, qty } = initialSized;

      await this.privateClient.setLeverage(dec.symbol, effectiveLeverage);

      // Re-sample latest WS BBO after setLeverage when posting a GTX maker limit so top-of-book is as fresh as possible
      let bboFinal = bboEff;
      if (useMaker) {
        const bboPostLev = await this.getVenueBboWithAge(dec.symbol, false);
        const postCheck = validateMakerBbo(
          bboPostLev,
          bboPostLev.bookAgeS,
          Math.max(1, this.s.maker_max_book_age_s || 15),
          this.s.max_spread_bp
        );
        if (postCheck.ok) {
          bboFinal = bboPostLev;
          bboSpreadBpVal = postCheck.spreadBp;
          bboAgeSVal = postCheck.bookAgeS;
        } else {
          // Only reuse bboEff if it itself was fresh and valid
          const prevCheck = validateMakerBbo(bboEff, bboEff.bookAgeS, Math.max(1, this.s.maker_max_book_age_s || 15), this.s.max_spread_bp);
          if (!prevCheck.ok) {
            if (!this.s.maker_allow_market_fallback) {
              rejectSignal("gate_skip", `strict maker post-leverage BBO invalid (${postCheck.reason}): ${postCheck.detail}`);
              return;
            }
            useMaker = false;
            actualExecutionMode = "maker_fallback_taker";
            fallbackOccurred = true;
            fallbackReason = `post_leverage_${postCheck.reason}: ${postCheck.detail}`;
            const livePxPost = Number(
              st?.testnet_ticker?.lastPrice ||
              st?.ticker?.lastPrice ||
              (bboPostLev.bid1 && bboPostLev.ask1 ? (bboPostLev.bid1 + bboPostLev.ask1) / 2 : 0) ||
              livePxFresh ||
              0
            );
            entryRefPx = livePxPost > 0 ? livePxPost : dec.price;
            feeRateEst = (this.s.taker_fee_bp + this.s.taker_fee_bp) / 10000;
            maxMarginNotional = Math.max(0, wallet.available) / (1 / effectiveLeverage + feeRateEst);
            maxNotional = Math.min(this.s.max_notional_usdt, maxLevNotional, remainingSymbolRoom, maxMarginNotional);
            const fallbackSized = sizeAndValidateOrder(false, entryRefPx, feeRateEst, maxNotional);
            if (!fallbackSized) return;
            qtyStr = fallbackSized.qtyStr;
            qty = fallbackSized.qty;
          }
        }
      }
      const limitPrice = useMaker
        ? roundStepNum(dec.action === "long" ? bboFinal.bid1 : bboFinal.ask1, filters.tickSize, "nearest")
        : undefined;
      const finalEntryAnchor = limitPrice ?? entryRefPx;

      // Anchor SL/TP brackets to intended entry price (instead of stale signal price) so risk:reward stays true
      const slPrice = roundStepNum(dec.action === "long" ? finalEntryAnchor * (1 - slFrac) : finalEntryAnchor * (1 + slFrac), filters.tickSize, "nearest");
      const tpPrice = roundStepNum(dec.action === "long" ? finalEntryAnchor * (1 + tpFrac) : finalEntryAnchor * (1 - tpFrac), filters.tickSize, "nearest");
      const isManaged = this.s.exit_mode === "managed";
      const backstopFrac = slFrac * Math.max(1, this.s.backstop_mult);
      const exchangeSlPrice = isManaged
        ? roundStepNum(dec.action === "long" ? finalEntryAnchor * (1 - backstopFrac) : finalEntryAnchor * (1 + backstopFrac), filters.tickSize, "nearest")
        : slPrice;

      if (slPrice <= 0 || tpPrice <= 0 || exchangeSlPrice <= 0 || slPrice < filters.minPrice || tpPrice > filters.maxPrice) {
        rejectSignal("gate_skip", `formatted SL/TP (${slPrice}/${tpPrice}) outside exchange price limits`);
        return;
      }
      if (dec.action === "long" ? !(slPrice < finalEntryAnchor && tpPrice > finalEntryAnchor) : !(slPrice > finalEntryAnchor && tpPrice < finalEntryAnchor)) {
        rejectSignal("gate_skip", `non-monotonic SL/entry/TP (${slPrice} / ${finalEntryAnchor} / ${tpPrice})`);
        return;
      }

      const clientOrderId = generateClientOrderId(`cb_e${dec.id}`);
      const evR = dec.action === "long" ? dec.decision_json.ev_long_r : dec.decision_json.ev_short_r;
      const openTs = Date.now() / 1000;

      // Phase B: Final pre-submission revalidation immediately before EXECUTION_PENDING & private placeOrder
      // Catches any async drift across REST lookups (venue, snapshot, expiry, strategy, provider, regime, spread, kill-switch, reconciliation).
      const finalCheck = this.validatePreSubmissionExecution(dec, sc, {
        nowMs: Date.now(),
        startKillEpoch,
        allowExecutionPending: false,
        bboMidFallback: bboFinal.bid1 > 0 && bboFinal.ask1 > 0 ? (bboFinal.bid1 + bboFinal.ask1) / 2 : bboMidPre,
        checkMarketData: true,
      });
      if (!finalCheck.ok) {
        rejectSignal(finalCheck.kind, finalCheck.reason, finalCheck.targetLifecycle, finalCheck.allReasons);
        return;
      }

      // Register AND persist provisional opening trade BEFORE placeOrder so crashes / WS races never lose clientOrderId or cause duplicate orders
      if (originSigId) {
        updateSignalLifecycleDb(originSigId, "EXECUTION_PENDING", "order submission initiated");
        dj.signal_lifecycle = "EXECUTION_PENDING";
        if (dj.signal_contract) dj.signal_contract.lifecycleState = "EXECUTION_PENDING";
      }
      provisionalTr = {
        id: this.nextId.trade++,
        run_id: dec.run_id,
        venue: this.s.venue,
        decision_id: dec.id,
        signal_id: originSigId || null,
        symbol: dec.symbol,
        side: dec.action,
        position_side: positionSide,
        order_state: "submitting",
        mode: dec.decision_json.exploration ? "exploration" : "strict",
        status: "opening",
        entry_mode: fallbackOccurred ? "taker_fallback" : (useMaker ? "maker" : "taker"),
        requested_execution_mode: requestedExecutionMode,
        actual_execution_mode: actualExecutionMode,
        fallback_occurred: fallbackOccurred,
        fallback_reason: fallbackReason,
        bbo_age_s: bboAgeSVal,
        bbo_spread_bp: bboSpreadBpVal,
        authorized_risk_usd: roundTo(Math.min(riskUsd, qty * Math.abs(finalEntryAnchor - slPrice)), 4),
        authorized_notional: roundTo(maxNotional, 4),
        risk_breach: false,
        opened_ts: openTs,
        closed_ts: null,
        ref_price: dec.price,
        decision_price: dec.price,
        entry_price: limitPrice ?? dec.price,
        exit_price: null,
        requested_qty: qty,
        qty: 0,
        notional: 0,
        risk_usd: roundTo(qty * Math.abs((limitPrice ?? dec.price) - slPrice), 4),
        initial_risk_usd: roundTo(qty * Math.abs((limitPrice ?? dec.price) - slPrice), 4),
        ev_r: evR ?? null,
        sl_price: slPrice,
        tp_price: tpPrice,
        exchange_sl_price: exchangeSlPrice,
        horizon_min: dec.horizon_min,
        horizon_ts: openTs + dec.horizon_min * 60,
        fees: 0,
        pnl_usdt: null,
        realized_pnl: null,
        gross_pnl_usdt: 0,
        commissions_usdt: 0,
        funding_usdt: 0,
        net_pnl_usdt: 0,
        partial_realized_pnl_usdt: 0,
        partial_commissions_usdt: 0,
        partial_closes: [],
        strategy_id: assignedStrategyId,
        strategy_version: dec.decision_json?.strategy_version ?? null,
        strategy_name: dec.decision_json?.strategy_name ?? assignedStrategyId,
        strategy_family: dec.decision_json?.strategy_family ?? null,
        strategy_config_version: dec.decision_json?.strategy_config_version ?? dec.decision_json?.strategy_version ?? null,
        strategy_regime: dec.decision_json?.strategy_regime ?? dec.decision_json?.regime ?? null,
        strategy_selection_ts: dec.decision_json?.strategy_evaluated_at ?? null,
        strategy_selection_reasons: Array.isArray(dec.decision_json?.strategy_reasons) ? dec.decision_json.strategy_reasons : null,
        strategy_risk_scale: strategyRiskScale,
        estimated_commission_usdt: roundTo(qty * (limitPrice ?? dec.price) * feeRateEst, 6),
        decision_tf: dec.decision_tf ?? null,
        model_provider: dec.model_provider ?? null,
        qset_version: dec.qset_version ?? null,
        r_multiple: null,
        r_mult: null,
        close_reason: null,
        entry_slip_bp: 0,
        exit_slip_bp: null,
        exit_fills: null,
        entry_wait_ms: 0,
        entry_latency_ms: dec.latency_ms,
        order_id: null,
        client_order_id: clientOrderId,
        sl_order_id: null,
        tp_order_id: null,
        reconciled: false,
        protection_verified: false,
      };
      this.trades.unshift(provisionalTr);
      this.scheduleSave(true);

      let orderRes: Awaited<ReturnType<BinancePrivateClient["placeOrder"]>>;
      this.submittingTrades.add(provisionalTr.id);
      try {
        if (this.killEpoch !== startKillEpoch) {
          removeProvisionalIfUntouched();
          if (originSigId) {
            updateSignalLifecycleDb(originSigId, "CANCELLED", "kill switch triggered prior to placeOrder", { authorizationStatus: "REJECTED" });
          }
          return;
        }
        orderRes = await this.privateClient.placeOrder(
          {
            symbol: dec.symbol,
            side: dec.action === "long" ? "Buy" : "Sell",
            qty: qtyStr,
            orderType: useMaker ? "Limit" : "Market",
            ...(useMaker ? { price: String(limitPrice), timeInForce: "PostOnly" as const } : {}),
            positionSide,
            refPrice: finalEntryAnchor,
            clientOrderId,
          },
          filters
        );
      } catch (orderErr: any) {
        const isUncertain = Boolean(orderErr?.uncertain || (orderErr instanceof BinanceError && orderErr.retryable));
        const msg = redactSecrets(String(orderErr?.message || orderErr));
        if (isUncertain) {
          // NEVER delete uncertain provisional order or retry blindly: persist and halt pending exchange verification
          provisionalTr.order_state = "uncertain";
          provisionalTr.reconciled = false;
          this.scheduleSave(true);
          this.emit("trade", provisionalTr);
          this.haltTrading(
            `Uncertain order submission for ${dec.symbol} (${clientOrderId}): ${msg}`,
            "order",
            dec.symbol
          );
          return;
        }
        const isPostOnlyReject =
          useMaker &&
          ((orderErr instanceof BinanceError && orderErr.code === -5022) || /post only|would immediately match/i.test(msg));
        if (isPostOnlyReject && this.s.maker_fallback_taker && provisionalTr.qty === 0) {
          this.submittingTrades.delete(provisionalTr.id);
          this.recordDiagnostic("order", "warn", `Maker GTX rejected immediately for ${dec.symbol}; attempting IOC fallback`, dec.symbol);
          const fbOk = await this.attemptMakerFallbackTaker(provisionalTr, filters, startKillEpoch, "maker_postonly_reject");
          if (!fbOk && provisionalTr.order_state !== "uncertain") {
            if (provisionalTr.status === "opening" && provisionalTr.qty === 0) {
              removeProvisionalIfUntouched();
              rejectSignal("order_rejected", `Maker GTX rejected and IOC fallback did not execute`);
              this.scheduleSave(true);
            }
            await this.syncAccount();
          }
          return;
        }
        throw orderErr;
      } finally {
        this.submittingTrades.delete(provisionalTr.id);
      }

      provisionalTr.order_id = orderRes.order_id || provisionalTr.order_id || null;

      if (orderRes.status === "Rejected" || ((orderRes.status === "Cancelled" || orderRes.status === "Expired") && orderRes.executed_qty <= 0 && provisionalTr.qty === 0)) {
        if (useMaker && this.s.maker_fallback_taker) {
          this.recordDiagnostic("order", "warn", `Maker ${orderRes.status} for ${dec.symbol} (${clientOrderId}); attempting IOC fallback`, dec.symbol);
          const fbOk = await this.attemptMakerFallbackTaker(provisionalTr, filters, startKillEpoch, `maker_${orderRes.status.toLowerCase()}`);
          if (!fbOk && provisionalTr.order_state !== "uncertain") {
            if (provisionalTr.status === "opening" && provisionalTr.qty === 0) {
              removeProvisionalIfUntouched();
              rejectSignal("order_rejected", `Maker ${orderRes.status} and IOC fallback did not execute`);
              this.scheduleSave(true);
            }
            await this.syncAccount();
          }
          return;
        }
        removeProvisionalIfUntouched();
        if (originSigId) {
          const stTarget: SignalLifecycleState =
            orderRes.status === "Expired" ? "EXPIRED" : orderRes.status === "Cancelled" ? "CANCELLED" : "REJECTED";
          updateSignalLifecycleDb(originSigId, stTarget, `exchange order ${orderRes.status}`, {
            authorizationStatus: "REJECTED",
          });
          dj.signal_lifecycle = stTarget;
          if (dj.signal_contract) dj.signal_contract.lifecycleState = stTarget;
        }
        this.scheduleSave(true);
        this.recordDiagnostic("order", "warn", `Entry ${orderRes.status} for ${dec.symbol} (${clientOrderId})`, dec.symbol);
        this.emit("event", this.recordEvent("warn", "order_rejected", `Entry ${dec.symbol} ${orderRes.status}`, dec.symbol));
        return;
      }

      const hasImmediateFill = orderRes.executed_qty > 0 || provisionalTr.qty > 0;
      const isCancelledWithPartial = (orderRes.status === "Cancelled" || orderRes.status === "Expired") && hasImmediateFill;
      const isResting = useMaker && !isCancelledWithPartial && (orderRes.status === "New" || orderRes.status === "PartiallyFilled");

      if (!isResting && !hasImmediateFill) {
        // Check live position scoped by side in case exchange filled asynchronously
        const liveAfter = (await this.privateClient.getPositions(false)).find((p: any) =>
          this.matchesTradePosition(provisionalTr!, p)
        );
        if (!liveAfter || liveAfter.size <= 0) {
          removeProvisionalIfUntouched();
          if (originSigId) {
            updateSignalLifecycleDb(originSigId, "REJECTED", `order ${orderRes.status} left 0 fill`, {
              authorizationStatus: "REJECTED",
            });
            dj.signal_lifecycle = "REJECTED";
            if (dj.signal_contract) dj.signal_contract.lifecycleState = "REJECTED";
          }
          this.scheduleSave(true);
          this.recordDiagnostic("order", "warn", `Order ${orderRes.order_id} (${dec.symbol}) left status=${orderRes.status} with 0 fill`, dec.symbol);
          return;
        }
      }

      const filledAtSec = Date.now() / 1000;
      const wsFilledQty = provisionalTr.qty > 0 ? provisionalTr.qty : 0;
      const execQty = Math.max(orderRes.executed_qty || 0, wsFilledQty);
      const resolvedQty = execQty > 0 ? execQty : (!isResting ? qty : 0);
      const fillRef = (orderRes.avg_price > 0 ? orderRes.avg_price : wsFilledQty > 0 && provisionalTr.entry_price ? provisionalTr.entry_price : limitPrice) ?? dec.price;

      // If actual fill differs from initial quote anchor before SL/TP are placed, re-anchor SL/TP to fillRef
      let effSlPrice = slPrice;
      let effTpPrice = tpPrice;
      let effExchSlPrice = exchangeSlPrice;
      if ((!isResting || hasImmediateFill) && !provisionalTr.sl_order_id && !provisionalTr.protection_verified && fillRef > 0) {
        const candSl = roundStepNum(dec.action === "long" ? fillRef * (1 - slFrac) : fillRef * (1 + slFrac), filters.tickSize, "nearest");
        const candTp = roundStepNum(dec.action === "long" ? fillRef * (1 + tpFrac) : fillRef * (1 - tpFrac), filters.tickSize, "nearest");
        const candExSl = isManaged
          ? roundStepNum(dec.action === "long" ? fillRef * (1 - backstopFrac) : fillRef * (1 + backstopFrac), filters.tickSize, "nearest")
          : candSl;
        const candMono = dec.action === "long" ? candSl < fillRef && candTp > fillRef : candSl > fillRef && candTp < fillRef;
        if (candMono && candSl > 0 && candTp > 0 && candExSl > 0 && candSl >= filters.minPrice && candTp <= filters.maxPrice) {
          effSlPrice = candSl;
          effTpPrice = candTp;
          effExchSlPrice = candExSl;
        }
      }

      const tr = provisionalTr;
      tr.status = isResting && resolvedQty === 0 ? "opening" : "open";
      tr.order_state =
        orderRes.status === "Filled" || (resolvedQty >= qty - 1e-9 && !isResting)
          ? "filled"
          : isCancelledWithPartial
            ? (orderRes.status.toLowerCase() as any)
            : orderRes.status === "PartiallyFilled" || (isResting && resolvedQty > 0)
              ? "partially_filled"
              : "new";
      tr.opened_ts = filledAtSec;
      tr.entry_price = fillRef;
      tr.sl_price = effSlPrice;
      tr.tp_price = effTpPrice;
      tr.exchange_sl_price = effExchSlPrice;
      tr.qty = resolvedQty;
      tr.notional = resolvedQty * fillRef;
      tr.risk_usd = roundTo((resolvedQty > 0 ? resolvedQty : qty) * Math.abs(fillRef - effSlPrice), 4);
      if (!tr.partial_closes?.length && !tr.partial_realized_pnl_usdt) tr.initial_risk_usd = tr.risk_usd;
      tr.horizon_ts = filledAtSec + dec.horizon_min * 60;
      if (tr.ws_entry_fee == null && (hasImmediateFill || !isResting)) {
        const feeQty = orderRes.executed_qty > 0 ? orderRes.executed_qty : resolvedQty;
        tr.fees = roundTo(feeQty * fillRef * ((useMaker ? this.s.maker_fee_bp : this.s.taker_fee_bp) / 10000), 4);
      }
      tr.entry_fee = tr.fees;
      tr.entry_slip_bp = roundTo(((dec.action === "long" ? fillRef - dec.price : dec.price - fillRef) / dec.price) * 10000, 2);

      let slOrderId: string | null = tr.sl_order_id || null;
      let tpOrderId: string | null = tr.tp_order_id || null;
      let protectionVerified = Boolean(tr.protection_verified);

      if ((!isResting || hasImmediateFill) && !protectionVerified && !this.protectionInFlight.has(tr.id)) {
        // Position exists now (full fill, partial fill, or market fill): place and VERIFY exchange SL/TP immediately
        this.protectionInFlight.add(tr.id);
        try {
          const prot = await this.privateClient.placeProtectiveOrders({
            symbol: dec.symbol,
            positionSide: dec.action,
            stopLoss: effExchSlPrice,
            takeProfit: effTpPrice,
            workingType: this.s.tpsl_trigger,
            filters,
            clientPrefix: `cb_p${dec.id}`,
          });
          slOrderId = prot.slOrder?.order_id || null;
          tpOrderId = prot.tpOrder?.order_id || null;
          protectionVerified = prot.verified;
          if (!prot.verified) {
            throw new Error("Protective SL/TP orders missing from openOrders after placement");
          }
        } catch (protErr: any) {
          this.protectionInFlight.delete(tr.id);
          const msg = `Protective SL/TP failed on ${dec.symbol} (${dec.action}): ${String(protErr?.message || protErr)}; closing exposed position`;
          this.recordDiagnostic("order", "critical", msg, dec.symbol);
          this.emit("event", this.recordEvent("error", "protection_fail", msg, dec.symbol));
          await this.emergencyCloseExposedPosition(tr, "protective_order_failure", filters);
          return;
        } finally {
          this.protectionInFlight.delete(tr.id);
        }
      }

      tr.sl_order_id = slOrderId;
      tr.tp_order_id = tpOrderId;
      tr.reconciled = !isResting;
      tr.protection_verified = protectionVerified;

      // Phase 1.3: Verify actual post-fill risk vs authorized risk budget (after protection is placed!)
      if (!isResting || resolvedQty > 0) {
        await this.authorizePostFillRisk(tr, filters);
      }
      recordExecutionAuditDb({
        ts: Date.now() / 1000,
        symbol: tr.symbol,
        trade_id: tr.id,
        client_order_id: tr.client_order_id ?? null,
        requested_mode: tr.requested_execution_mode ?? requestedExecutionMode,
        actual_mode: tr.actual_execution_mode ?? actualExecutionMode,
        fallback_occurred: Boolean(tr.fallback_occurred),
        fallback_reason: tr.fallback_reason ?? null,
        bbo_age_s: tr.bbo_age_s ?? null,
        bbo_spread_bp: tr.bbo_spread_bp ?? null,
        authorized_risk_usd: tr.authorized_risk_usd ?? null,
        actual_risk_usd: tr.risk_usd,
        status: isResting ? "resting" : tr.risk_breach ? "filled_risk_breach" : "filled",
      });

      if ((!isResting || resolvedQty > 0) && originSigId) {
        updateSignalLifecycleDb(originSigId, "EXECUTED", `filled qty=${resolvedQty} @ ${fillRef}`);
        dj.signal_lifecycle = "EXECUTED";
        if (dj.signal_contract) dj.signal_contract.lifecycleState = "EXECUTED";
      }

      this.scheduleSave(true);
      this.emit("trade", tr);
      this.recordDiagnostic(
        "order",
        "info",
        `${isResting ? "Placed maker" : "Opened"} ${dec.action.toUpperCase()} ${dec.symbol} qty=${resolvedQty} @ ${fillRef} (prot=${protectionVerified})`,
        dec.symbol
      );
      this.emit("event", this.recordEvent("trade", "trade_open", `${isResting ? "Placed maker" : "Opened"} ${dec.action.toUpperCase()} ${dec.symbol} (${resolvedQty}) @ ${fillRef}`, dec.symbol));
      this.emitNeural({
        decisionId: execNeuralId,
        timestamp: Date.now(),
        symbol: dec.symbol,
        stage: "EXECUTION",
        eventType: "completed",
        status: tr.risk_breach ? "caution" : "authorized",
        durationMs: null,
        provider: null,
        direction: dec.action === "long" ? "BUY" : "SELL",
        confidence: null,
        expectedValue: evR ?? null,
        integrityState: dec.decision_json?.integrity_state ?? null,
        message: `${isResting ? "Resting maker order placed" : "Order filled"} qty=${resolvedQty} @ ${fillRef}${tr.risk_breach ? " (risk breach logged)" : ""}`,
        metadata: {
          trade_id: tr.id,
          signal_id: originSigId || null,
          lifecycle_state: originSigId ? dj.signal_lifecycle : null,
          requested_mode: requestedExecutionMode,
          actual_mode: actualExecutionMode,
          fallback_occurred: fallbackOccurred,
        },
      });

      if (isResting) {
        this.watchMakerFill(tr);
      }

      await this.syncAccount();
    } catch (err: any) {
      removeProvisionalIfUntouched();
      const msg = redactSecrets(String(err?.message || err));
      if (originSigId && (!provisionalTr || provisionalTr.qty === 0) && provisionalTr?.order_state !== "uncertain") {
        updateSignalLifecycleDb(originSigId, "REJECTED", `execution error: ${msg}`, { authorizationStatus: "REJECTED" });
        dj.signal_lifecycle = "REJECTED";
        if (dj.signal_contract) dj.signal_contract.lifecycleState = "REJECTED";
      }
      this.scheduleSave(true);
      this.recordDiagnostic("order", "error", `${dec.symbol} order failed: ${msg}`, dec.symbol);
      this.emit("event", this.recordEvent("error", "order_error", `${dec.symbol}: ${msg}`, dec.symbol));
      this.emitNeural({
        decisionId: execNeuralId,
        timestamp: Date.now(),
        symbol: dec.symbol,
        stage: "EXECUTION",
        eventType: "failed",
        status: "failed",
        durationMs: null,
        provider: null,
        direction: dec.action === "long" ? "BUY" : "SELL",
        confidence: null,
        expectedValue: null,
        integrityState: dec.decision_json?.integrity_state ?? null,
        message: `Execution failed: ${msg}`,
      });
    } finally {
      if (sigIdForLock) this.executingSignalIds.delete(sigIdForLock);
      this.activeExecutionDecisions.delete(dec.id);
    }
  }

  /**
   * Wait for a resting maker entry. Poll every second so a fill gets its protective
   * SL/TP long before the maker_wait_s timeout, instead of staying unprotected.
   */
  private watchMakerFill(tr: TradeRecord): void {
    const existingTimer = this.makerTimers.get(tr.id);
    if (existingTimer) clearTimeout(existingTimer);
    const deadline = Date.now() + Math.max(3, this.s.maker_wait_s) * 1000;
    const finish = () => {
      const timer = this.makerTimers.get(tr.id);
      if (timer) clearTimeout(timer);
      this.makerTimers.delete(tr.id);
      if (this.stopped) return;
      this.reconcileMakerEntry(tr).catch((err) => {
        this.recordDiagnostic("order", "error", `Maker reconciliation error for ${tr.symbol}: ${String(err?.message || err)}`, tr.symbol);
      });
    };
    const tick = async () => {
      if (this.stopped) {
        this.makerTimers.delete(tr.id);
        return;
      }
      const stillPendingFill =
        tr.status === "opening" ||
        (tr.status === "open" && (tr.order_state === "partially_filled" || tr.order_state === "new"));
      if (!stillPendingFill || !this.privateClient) {
        this.makerTimers.delete(tr.id);
        return;
      }
      if (tr.order_state === "filled" || tr.order_state === "cancelled" || tr.order_state === "expired") {
        finish();
        return;
      }
      let filled = false;
      try {
        const positions = await this.privateClient.getPositions(false);
        filled = positions.some((p: any) => this.matchesTradePosition(tr, p) && p.size >= tr.requested_qty - 1e-9);
      } catch {
        // network hiccup: try again on the next tick
      }
      if (this.stopped) {
        this.makerTimers.delete(tr.id);
        return;
      }
      if (filled || Date.now() >= deadline) {
        finish();
        return;
      }
      this.makerTimers.set(tr.id, setTimeout(tick, 1000));
    };
    if (!this.stopped) {
      this.makerTimers.set(tr.id, setTimeout(tick, 1000));
    }
  }

  private async reconcileMakerEntry(tr: TradeRecord) {
    const stillActive =
      tr.status === "opening" ||
      (tr.status === "open" && (tr.order_state === "partially_filled" || tr.order_state === "new"));
    if (!this.privateClient || !stillActive || this.makerReconciling.has(tr.id)) return;
    const startKillEpoch = this.killEpoch;
    this.makerReconciling.add(tr.id);
    const filters = this.getInstrumentFilters(tr.symbol);
    try {
      let cancelRes: Awaited<ReturnType<BinancePrivateClient["cancelOrder"]>> = null;
      let cancelConfirmed = false;
      const isTerminal = (status: string | undefined) =>
        /^(cancelled|canceled|expired|filled|closed|rejected|expired_in_match)/i.test(String(status || ""));
      if (tr.order_id && typeof this.privateClient.cancelOrder === "function") {
        cancelRes = await this.privateClient.cancelOrder(tr.symbol, tr.order_id).catch(() => null);
        if (cancelRes && isTerminal(cancelRes.status)) cancelConfirmed = true;
      } else if (!tr.order_id && tr.client_order_id && typeof this.privateClient.getOrder === "function") {
        const found = await this.privateClient.getOrder(tr.symbol, { clientOrderId: tr.client_order_id }).catch(() => null);
        if (found?.order_id && typeof this.privateClient.cancelOrder === "function") {
          tr.order_id = found.order_id;
          cancelRes = await this.privateClient.cancelOrder(tr.symbol, found.order_id).catch(() => null);
          if (cancelRes && isTerminal(cancelRes.status)) cancelConfirmed = true;
        }
      }
      // Verify cancellation actually landed; never assume a failed cancel or lookup error succeeded.
      let lookedUpOrd: Awaited<ReturnType<BinancePrivateClient["getOrder"]>> = null;
      let orderLookupFailed = false;
      if (!cancelConfirmed && tr.order_id && typeof this.privateClient.getOrder === "function") {
        try {
          lookedUpOrd = await this.privateClient.getOrder(tr.symbol, { orderId: tr.order_id });
          if (!lookedUpOrd) cancelConfirmed = true; // exchange explicitly returned not found (-2013)
          else if (isTerminal(lookedUpOrd.status)) cancelConfirmed = true;
        } catch (lookupErr: any) {
          orderLookupFailed = true;
          this.recordDiagnostic(
            "order",
            "warn",
            `Maker order lookup failed for ${tr.symbol} (${tr.order_id}): ${redactSecrets(String(lookupErr?.message || lookupErr))}`,
            tr.symbol
          );
        }
      }
      if (!cancelConfirmed && !orderLookupFailed && typeof this.privateClient.getOpenOrders === "function") {
        try {
          const open = await this.privateClient.getOpenOrders(tr.symbol);
          if (!open.some((o: any) => String(o.order_id) === String(tr.order_id) || String(o.client_order_id) === String(tr.client_order_id))) {
            cancelConfirmed = true;
          }
        } catch {
          // state unknown; leave unconfirmed
        }
      }

      const positions = await this.privateClient.getPositions(true);
      const livePos = positions.find((p: any) => this.matchesTradePosition(tr, p));
      const confirmedFillQty = Math.max(cancelRes?.executed_qty || 0, lookedUpOrd?.executed_qty || 0, tr.qty || 0);

      if (livePos && livePos.size > 0 && confirmedFillQty > 0) {
        tr.status = "open";
        tr.qty = livePos.size;
        tr.order_state =
          tr.requested_qty > 0 && tr.qty >= tr.requested_qty - 1e-9
            ? "filled"
            : cancelRes?.status === "Cancelled" || cancelRes?.status === "Expired"
              ? (cancelRes.status.toLowerCase() as any)
              : "partially_filled";
        tr.entry_price = livePos.entry_price || (cancelRes?.avg_price && cancelRes.avg_price > 0 ? cancelRes.avg_price : tr.entry_price);
        tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
        tr.risk_usd = tr.sl_price && tr.entry_price ? roundTo(tr.qty * Math.abs(tr.entry_price - tr.sl_price), 4) : tr.risk_usd;
        if (!tr.partial_closes?.length && !tr.partial_realized_pnl_usdt) tr.initial_risk_usd = tr.risk_usd;
        if (tr.ws_entry_fee == null && !tr.fees) {
          tr.fees = roundTo(tr.notional * (this.s.maker_fee_bp / 10000), 4);
        }
        tr.entry_fee = tr.fees;
        tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
        tr.reconciled = true;
        if (!livePos.stop_loss || (tr.tp_price && !livePos.take_profit)) {
          if (!this.protectionInFlight.has(tr.id)) {
            this.protectionInFlight.add(tr.id);
            try {
              const prot = await this.privateClient.placeProtectiveOrders({
                symbol: tr.symbol,
                positionSide: tr.side,
                stopLoss: tr.exchange_sl_price || tr.sl_price,
                takeProfit: tr.tp_price,
                workingType: this.s.tpsl_trigger,
                filters,
                clientPrefix: `cb_mp${tr.id}`,
              });
              tr.sl_order_id = prot.slOrder?.order_id || tr.sl_order_id;
              tr.tp_order_id = prot.tpOrder?.order_id || tr.tp_order_id;
              tr.protection_verified = prot.verified;
              if (!prot.verified) {
                throw new Error("Protective SL/TP orders missing from openOrders after maker fill");
              }
            } catch (protErr: any) {
              this.protectionInFlight.delete(tr.id);
              const msg = `Maker fill protective SL/TP failed on ${tr.symbol} (${tr.side}): ${String(protErr?.message || protErr)}`;
              this.recordDiagnostic("order", "critical", msg, tr.symbol);
              await this.emergencyCloseExposedPosition(tr, "protective_order_failure", filters);
              return;
            } finally {
              this.protectionInFlight.delete(tr.id);
            }
          }
        } else {
          tr.protection_verified = true;
        }
        if (tr.protection_verified && !tr.risk_breach) {
          await this.authorizePostFillRisk(tr, filters);
        }
        const makerDec = tr.decision_id != null ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
        const makerSigId = String(tr.signal_id || makerDec?.decision_json?.signal_id || makerDec?.decision_json?.signal_contract?.signalId || "");
        if (makerSigId) {
          updateSignalLifecycleDb(makerSigId, "EXECUTED", `maker filled qty=${tr.qty} @ ${tr.entry_price}`);
          if (makerDec?.decision_json) {
            makerDec.decision_json.signal_lifecycle = "EXECUTED";
            if (makerDec.decision_json.signal_contract) makerDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
          }
        }
        this.emit("trade", tr);
        this.scheduleSave(true);
      } else if (confirmedFillQty > 0) {
        // Order had fills and was already closed externally before reconciliation ran
        await this.syncAccount();
        return;
      } else if (!cancelConfirmed) {
        tr.order_state = "uncertain";
        tr.reconciled = false;
        this.recordDiagnostic("order", "critical", `Maker cancel unconfirmed for ${tr.symbol}; keeping trade opening for retry`, tr.symbol);
        await this.syncAccount();
        return;
      } else if (this.s.maker_fallback_taker && tr.ev_r != null && tr.ev_r >= this.s.min_edge_r) {
        await this.attemptMakerFallbackTaker(tr, filters, startKillEpoch, "maker_timeout");
      } else {
        tr.status = "unfilled";
        tr.order_state = "expired";
        tr.closed_ts = Date.now() / 1000;
        tr.close_reason = "maker_timeout";
        tr.entry_wait_ms = this.s.maker_wait_s * 1000;
        tr.qty = 0;
        tr.fees = 0;
        tr.reconciled = true;
        const makerDec = tr.decision_id ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
        const makerSigId = String(makerDec?.decision_json?.signal_id || makerDec?.decision_json?.signal_contract?.signalId || "");
        if (makerSigId) {
          updateSignalLifecycleDb(makerSigId, "EXPIRED", "maker timeout with 0 fill", { authorizationStatus: "REJECTED" });
          if (makerDec?.decision_json) makerDec.decision_json.signal_lifecycle = "EXPIRED";
        }
        this.emit("trade", tr);
        this.scheduleSave(true);
      }
      await this.syncAccount();
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("order", "error", `Maker entry reconciliation failed for ${tr.symbol}: ${msg}`, tr.symbol);
      tr.reconciled = false;
      await this.syncAccount().catch((err: any) => { this.recordDiagnostic("reconciliation", "warn", `syncAccount failed: ${String(err?.message || err)}`); });
    } finally {
      this.makerReconciling.delete(tr.id);
    }
  }

  private async attemptMakerFallbackTaker(
    tr: TradeRecord,
    filters: InstrumentFilters,
    startKillEpoch: number,
    missReason = "maker_timeout"
  ): Promise<boolean> {
    if (!this.privateClient) return false;
    const fbDec =
      (tr.decision_id ? this.decisions.find((d) => d.id === tr.decision_id) : undefined) ||
      (tr.decision_id ? this.activeExecutionDecisions.get(tr.decision_id) : undefined);
    const fbSigId = String(tr.signal_id || fbDec?.decision_json?.signal_id || fbDec?.decision_json?.signal_contract?.signalId || "");
    const persistedFb = fbSigId ? readSignalByIdDb(fbSigId) : null;
    const fbSc =
      (fbDec?.decision_json?.signal_contract as SignalContract | undefined) ||
      (persistedFb?.payload as SignalContract | undefined);
    const markFbTerminated = (state: "EXPIRED" | "INVALIDATED" | "CANCELLED" | "REJECTED", reason: string) => {
      if (fbSigId) {
        updateSignalLifecycleDb(fbSigId, state, reason, { authorizationStatus: "REJECTED" });
        if (fbDec?.decision_json) {
          fbDec.decision_json.signal_lifecycle = state;
          if (fbDec.decision_json.signal_contract) {
            fbDec.decision_json.signal_contract.lifecycleState = state;
            fbDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
          }
        }
      }
    };
    const rejectFallback = (state: "EXPIRED" | "INVALIDATED" | "CANCELLED" | "REJECTED", reason: string) => {
      markFbTerminated(state, reason);
      tr.status = "unfilled";
      tr.order_state = state === "CANCELLED" ? "cancelled" : state === "EXPIRED" ? "expired" : "rejected";
      tr.closed_ts = Date.now() / 1000;
      tr.close_reason = state.toLowerCase();
      tr.qty = 0;
      tr.fees = 0;
      tr.reconciled = true;
      this.recordDiagnostic("order", "warn", `IOC fallback blocked for ${tr.symbol}: ${reason}`, tr.symbol);
      this.emit("trade", tr);
      this.scheduleSave(true);
    };
    if (!(this.s.maker_fallback_taker && tr.ev_r != null && tr.ev_r >= this.s.min_edge_r)) {
      rejectFallback(
        missReason === "maker_timeout" ? "EXPIRED" : "CANCELLED",
        `maker miss (${missReason}) skipped IOC fallback (ev_r=${tr.ev_r ?? "none"} < min_edge_r=${this.s.min_edge_r})`
      );
      return false;
    }
    const fbAuth = verifyExecutionAuthorization({
      signal: fbSc,
      venue: this.s.venue,
      symbol: tr.symbol,
      marketType: this.s.market_type || "futures",
      action: tr.side,
      persistedSignal: persistedFb,
      requirePersistedRecord: getDbHealth().available,
      forExchangeOrder: true,
      allowExecutionPending: true,
    });
    if (!fbAuth.authorized || !fbSc) {
      rejectFallback(fbAuth.targetLifecycle, fbAuth.reasons[0] || "IOC fallback missing valid SignalContract authorization");
      return false;
    }
    const fbNowMs = Date.now();
    const fbSnapMeta = this.getCurrentMarketSnapshotMeta(tr.symbol);
    const fbSnapOriginMs =
      fbSc.snapshotTimestamp != null && Number.isFinite(fbSc.snapshotTimestamp)
        ? fbSc.snapshotTimestamp
        : fbSc.forecastTimestamp;
    const fbLiveStrat = fbSc.strategyId ? this.adaptiveStrategy.registry.get(fbSc.strategyId) : null;
    const inv = shouldInvalidateSignal({
      signal: fbSc,
      currentSnapshotId: fbSnapMeta.snapshotId ?? undefined,
      snapshotAgeMs: Math.max(0, fbNowMs - fbSnapOriginMs),
      maxSnapshotAgeMs: Math.max(1000, (this.s.signal_max_age_s || 60) * 1000),
      currentStrategyId: fbLiveStrat ? fbLiveStrat.strategy_id : fbSc.strategyId,
      currentStrategyVersion: fbLiveStrat ? fbLiveStrat.version : fbSc.strategyVersion,
      currentMarketRegime: this.latest_state[tr.symbol]?.meta?.regime ?? null,
      currentProviderConfigHash: this.getCurrentProviderConfigHash(),
      riskConditionChanged: Boolean(this.haltedReason || this.reconciliationPending || !this.s.trading_enabled),
      nowMs: fbNowMs,
    });
    if (inv.invalid) {
      rejectFallback(inv.targetState ?? "INVALIDATED", inv.reasons.join("; "));
      return false;
    }
    if (this.killEpoch !== startKillEpoch) {
      rejectFallback("CANCELLED", "kill switch activated prior to IOC fallback");
      return false;
    }
    const { bid1, ask1 } = await this.getVenueBbo(tr.symbol, true);
    const mid = bid1 && ask1 ? (bid1 + ask1) / 2 : 0;
    const spreadBp = mid > 0 ? ((ask1 - bid1) / mid) * 10000 : 999;
    if (spreadBp <= this.s.max_spread_bp && bid1 && ask1) {
      const cap = this.s.max_entry_slip_bp / 10000;
      const capPx = roundStep(tr.side === "long" ? ask1 * (1 + cap) : bid1 * (1 - cap), filters.tickSize, "nearest");
      if (this.killEpoch !== startKillEpoch) {
        markFbTerminated("CANCELLED", "kill switch activated prior to IOC fallback");
        tr.status = "unfilled";
        tr.order_state = "cancelled";
        tr.closed_ts = Date.now() / 1000;
        tr.close_reason = "kill_switch";
        tr.qty = 0;
        tr.fees = 0;
        tr.reconciled = true;
        this.emit("trade", tr);
        this.scheduleSave(true);
        return false;
      }
      const fbClientOrderId = generateClientOrderId(`cb_fb${tr.decision_id || tr.id}`);
      tr.client_order_id = fbClientOrderId;
      tr.order_state = "submitting";
      this.scheduleSave(true);

      let fbRes: Awaited<ReturnType<BinancePrivateClient["placeOrder"]>>;
      this.submittingTrades.add(tr.id);
      try {
        fbRes = await this.privateClient.placeOrder(
          {
            symbol: tr.symbol,
            side: tr.side === "long" ? "Buy" : "Sell",
            qty: String(tr.requested_qty),
            orderType: "Limit",
            price: String(capPx),
            timeInForce: "IOC",
            positionSide: tr.position_side,
            refPrice: capPx,
            clientOrderId: fbClientOrderId,
          },
          filters
        );
      } catch (fbErr: any) {
        const isUncertain = Boolean(fbErr?.uncertain || (fbErr instanceof BinanceError && fbErr.retryable));
        const msg = redactSecrets(String(fbErr?.message || fbErr));
        if (isUncertain) {
          tr.status = "opening";
          tr.order_state = "uncertain";
          tr.reconciled = false;
          tr.fallback_occurred = true;
          tr.fallback_reason = missReason;
          this.scheduleSave(true);
          this.emit("trade", tr);
          this.haltTrading(
            `Uncertain IOC fallback order submission for ${tr.symbol} (${fbClientOrderId}): ${msg}`,
            "order",
            tr.symbol
          );
          return false;
        }
        this.recordDiagnostic("order", "warn", `IOC fallback failed for ${tr.symbol} (${fbClientOrderId}): ${msg}`, tr.symbol);
        markFbTerminated("REJECTED", `IOC fallback rejected: ${msg}`);
        tr.status = "unfilled";
        tr.order_state = "rejected";
        tr.closed_ts = Date.now() / 1000;
        tr.close_reason = missReason;
        tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
        tr.qty = 0;
        tr.fees = 0;
        tr.reconciled = true;
        this.emit("trade", tr);
        this.scheduleSave(true);
        return false;
      } finally {
        this.submittingTrades.delete(tr.id);
      }
      const afterPos = (await this.privateClient.getPositions(true)).find((p: any) =>
        this.matchesTradePosition(tr, p)
      );
      const fbQty = afterPos && afterPos.size > 0 ? afterPos.size : (fbRes?.executed_qty || 0);
      if (fbQty > 0) {
        tr.status = "open";
        tr.order_state = fbQty >= tr.requested_qty - 1e-9 ? "filled" : "partially_filled";
        tr.entry_mode = "taker_fallback";
        tr.requested_execution_mode = tr.requested_execution_mode || "maker";
        tr.actual_execution_mode = "maker_fallback_taker";
        tr.fallback_occurred = true;
        tr.fallback_reason = missReason;
        tr.order_id = fbRes.order_id || tr.order_id;
        tr.qty = fbQty;
        const fillPx = Number(afterPos?.entry_price || fbRes.avg_price || capPx);
        tr.entry_price = fillPx;
        tr.notional = tr.qty * fillPx;

        // Re-anchor SL/TP to actual IOC fill price when decision brackets are available
        const dec = tr.decision_id ? this.decisions.find((d) => d.id === tr.decision_id) : undefined;
        if (dec && dec.sl_bp > 0 && dec.tp_bp > 0 && fillPx > 0) {
          const slFrac = dec.sl_bp / 10000;
          const tpFrac = dec.tp_bp / 10000;
          const isManaged = this.s.exit_mode === "managed";
          const backstopFrac = slFrac * Math.max(1, this.s.backstop_mult);
          const candSl = roundStepNum(tr.side === "long" ? fillPx * (1 - slFrac) : fillPx * (1 + slFrac), filters.tickSize, "nearest");
          const candTp = roundStepNum(tr.side === "long" ? fillPx * (1 + tpFrac) : fillPx * (1 - tpFrac), filters.tickSize, "nearest");
          const candExSl = isManaged
            ? roundStepNum(tr.side === "long" ? fillPx * (1 - backstopFrac) : fillPx * (1 + backstopFrac), filters.tickSize, "nearest")
            : candSl;
          const candMono = tr.side === "long" ? candSl < fillPx && candTp > fillPx : candSl > fillPx && candTp < fillPx;
          if (candMono && candSl > 0 && candTp > 0 && candExSl > 0) {
            tr.sl_price = candSl;
            tr.tp_price = candTp;
            tr.exchange_sl_price = candExSl;
          }
        }

        tr.risk_usd = tr.sl_price ? roundTo(tr.qty * Math.abs(fillPx - tr.sl_price), 4) : tr.risk_usd;
        if (!tr.partial_closes?.length && !tr.partial_realized_pnl_usdt) tr.initial_risk_usd = tr.risk_usd;
        if (tr.ws_entry_fee == null) {
          tr.fees = roundTo(tr.notional * (this.s.taker_fee_bp / 10000), 4);
        }
        tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
        tr.entry_slip_bp = roundTo(((tr.side === "long" ? fillPx - tr.decision_price : tr.decision_price - fillPx) / tr.decision_price) * 10000, 2);
        tr.entry_fee = tr.fees;
        tr.reconciled = true;
        if (this.killEpoch !== startKillEpoch) {
          this.recordDiagnostic("order", "critical", `Kill switch activated during IOC fallback fill on ${tr.symbol} (${tr.side}); closing exposed position`, tr.symbol);
          await this.emergencyCloseExposedPosition(tr, "kill_switch", filters);
          return true;
        }
        this.protectionInFlight.add(tr.id);
        try {
          const prot = await this.privateClient.placeProtectiveOrders({
            symbol: tr.symbol,
            positionSide: tr.side,
            stopLoss: tr.exchange_sl_price || tr.sl_price,
            takeProfit: tr.tp_price,
            workingType: this.s.tpsl_trigger,
            filters,
            clientPrefix: `cb_fp${tr.id}`,
          });
          tr.sl_order_id = prot.slOrder?.order_id || null;
          tr.tp_order_id = prot.tpOrder?.order_id || null;
          tr.protection_verified = prot.verified;
          if (!prot.verified) {
            throw new Error("IOC fallback protective orders missing from openOrders");
          }
        } catch (protErr: any) {
          this.protectionInFlight.delete(tr.id);
          this.recordDiagnostic("order", "critical", `IOC fallback SL/TP failed on ${tr.symbol} (${tr.side}): ${String(protErr?.message || protErr)}`, tr.symbol);
          await this.emergencyCloseExposedPosition(tr, "protective_order_failure", filters);
          return true;
        } finally {
          this.protectionInFlight.delete(tr.id);
        }
        await this.authorizePostFillRisk(tr, filters);
        recordExecutionAuditDb({
          ts: Date.now() / 1000,
          symbol: tr.symbol,
          trade_id: tr.id,
          client_order_id: tr.client_order_id ?? null,
          requested_mode: tr.requested_execution_mode ?? "maker",
          actual_mode: tr.actual_execution_mode ?? "maker_fallback_taker",
          fallback_occurred: true,
          fallback_reason: tr.fallback_reason ?? missReason,
          bbo_age_s: tr.bbo_age_s ?? null,
          bbo_spread_bp: tr.bbo_spread_bp ?? null,
          authorized_risk_usd: tr.authorized_risk_usd ?? null,
          actual_risk_usd: tr.risk_usd,
          status: tr.risk_breach ? "filled_risk_breach" : "filled",
        });
        this.validationEpoch++;
        if (fbSigId) {
          updateSignalLifecycleDb(fbSigId, "EXECUTED", `IOC fallback filled qty=${tr.qty} @ ${fillPx}`);
          if (fbDec?.decision_json) {
            fbDec.decision_json.signal_lifecycle = "EXECUTED";
            if (fbDec.decision_json.signal_contract) fbDec.decision_json.signal_contract.lifecycleState = "EXECUTED";
          }
        }
        this.emit("trade", tr);
        this.emit("event", this.recordEvent("trade", "maker_fallback", `Maker ${missReason === "maker_timeout" ? "timeout" : "reject"} → IOC filled ${tr.symbol} (${tr.qty}) @ ${fillPx}`, tr.symbol));
        this.scheduleSave(true);
        await this.syncAccount();
        return true;
      }
    }
    tr.status = "unfilled";
    tr.order_state = "expired";
    tr.closed_ts = Date.now() / 1000;
    tr.close_reason = missReason;
    tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
    tr.qty = 0;
    tr.fees = 0;
    tr.reconciled = true;
    markFbTerminated("EXPIRED", `IOC fallback unfilled (${missReason})`);
    this.emit("trade", tr);
    this.scheduleSave(true);
    return false;
  }

  private async manageOpenTrades(): Promise<void> {
    if (!this.privateClient || this.managingTrades) return;
    this.managingTrades = true;
    try {
      const now = Date.now() / 1000;
      for (const tr of this.trades) {
        if (tr.status !== "open") continue;
        if (this.isClosingSide(tr.symbol, tr.side)) continue;
        const st = this.store.state[tr.symbol];
        if (!st) continue;

        // 1. Horizon expiration exit (time-based; does not depend on price freshness)
        if (tr.horizon_ts && now >= tr.horizon_ts) {
          await this.managedClose(tr, "time_exit");
          continue;
        }

        // Price-triggered exits (break-even ratchet, stop-loss) must never act on
        // stale market data: a dead feed would otherwise fire stops at phantom prices.
        const fresh = st.freshnessSummary(now);
        const tickerFresh = fresh.ticker_age_s != null && fresh.ticker_age_s <= 45;
        const markFresh = this.s.tpsl_trigger !== "MarkPrice" || fresh.derivs_fresh || tickerFresh;
        if (!tickerFresh || !markFresh) continue;

        const trigPx =
          this.s.tpsl_trigger === "MarkPrice"
            ? Number(st.ticker?.markPrice || st.ticker?.lastPrice || 0)
            : Number(st.ticker?.lastPrice || 0);
        if (!trigPx || trigPx <= 0) continue;

        // Immediate break-even check on live ticker via unified guarded helper
        await this.maybeMoveBreakEven(tr, trigPx);

        // 2. Active managed stop-loss watcher with IOC chase
        if (this.s.exit_mode === "managed" && tr.sl_price) {
          const hitStop = tr.side === "long" ? trigPx <= tr.sl_price : trigPx >= tr.sl_price;
          if (hitStop) {
            await this.managedClose(tr, "stop");
          }
        }
      }
    } finally {
      this.managingTrades = false;
    }
  }

  private async managedClose(tr: TradeRecord, reason: "stop" | "time_exit"): Promise<boolean> {
    const lockKey = this.closingKey(tr.symbol, tr.side);
    if (!this.privateClient || this.isClosingSide(tr.symbol, tr.side)) return false;
    this.closingSymbols.add(lockKey);
    try {
      const positions = await this.privateClient.getPositions(false);
      const pos = positions.find((p: any) => this.matchesTradePosition(tr, p));
      if (!pos || pos.size <= 0) {
        await this.syncAccount();
        return false;
      }
      const closeSide: "Buy" | "Sell" = pos.side === "long" ? "Sell" : "Buy";
      const filters = this.getInstrumentFilters(tr.symbol);
      let remQty = pos.size;
      let fills = 0;
      const exitOrderIds: string[] = [];

      if (this.s.exit_mode === "managed") {
        const stepBp = Math.max(1, this.s.exit_chase_step_bp);
        const maxBp = Math.max(stepBp, this.s.exit_chase_max_bp);
        const effStepBp = maxBp / stepBp > 9 ? Math.ceil(maxBp / 9) : stepBp;
        for (let chaseBp = 0; chaseBp <= maxBp && remQty > 0; chaseBp += effStepBp) {
          const bbo = await this.getVenueBbo(tr.symbol, chaseBp === 0);
          const bid1 = bbo.bid1 || pos.mark_price;
          const ask1 = bbo.ask1 || pos.mark_price;
          const basePx = closeSide === "Sell" ? bid1 : ask1;
          const slip = chaseBp / 10000;
          const limitPx = roundStep(closeSide === "Sell" ? basePx * (1 - slip) : basePx * (1 + slip), filters.tickSize, "nearest");
          const qStr = formatStep(remQty, filters.qtyStep, "floor");
          if (Number(qStr) < filters.minQty) break;
          const chaseRes = await this.privateClient
            .placeOrder(
              {
                symbol: tr.symbol,
                side: closeSide,
                qty: qStr,
                orderType: "Limit",
                price: String(limitPx),
                timeInForce: "IOC",
                reduceOnly: true,
                positionSide: pos.positionSide,
                clientOrderId: generateClientOrderId(`cb_mc${tr.id}`),
              },
              filters
            )
            .catch((err) => {
              this.recordDiagnostic("order", "warn", `Managed IOC close attempt on ${tr.symbol} failed: ${String(err?.message || err)}`, tr.symbol);
              return null;
            });
          if (chaseRes?.order_id) exitOrderIds.push(chaseRes.order_id);
          fills++;
          await new Promise((r) => setTimeout(r, 250));
          const updated = (await this.privateClient.getPositions(false)).find((p: any) =>
            this.matchesTradePosition(tr, p)
          );
          remQty = updated?.size || 0;
          if (remQty <= 0) break;
        }
      }

      if (remQty > 0) {
        const clsRes = await this.privateClient.closePositionMarket(
          tr.symbol,
          filters,
          generateClientOrderId(`cb_mk${tr.id}`),
          { preferredSide: pos.side, positionSide: pos.positionSide, preserveStopsIfPartial: true }
        );
        if (clsRes.order?.order_id) exitOrderIds.push(clsRes.order.order_id);
        fills++;
        remQty = clsRes.remainingSize;
      }

      if (remQty > 0) {
        const msg = `Incomplete managed exit on ${tr.symbol} (${tr.side}): remaining qty ${remQty}`;
        tr.qty = remQty;
        tr.close_error = msg;
        this.recordEmergencyFailure({
          symbol: tr.symbol,
          side: tr.side,
          position_side: tr.position_side || pos.positionSide || "BOTH",
          context: "managed_exit",
          remaining_size: remQty,
          error: msg,
        });
        this.recordDiagnostic("order", "critical", msg, tr.symbol);
        this.haltTrading(msg, "order", tr.symbol);
        this.scheduleSave(true);
        return false;
      }

      // Cancel leftover protective orders scoped to this side. If the order list
      // cannot be fetched we must NOT pretend there is nothing to cancel — the
      // position is already closed, so log critically and let reconciliation
      // handle any leftovers rather than silently skipping.
      let remOrders: any[] = [];
      try {
        remOrders = await this.privateClient.getOpenOrders(tr.symbol);
      } catch (err: any) {
        this.recordDiagnostic(
          "order",
          "critical",
          `Post-close open-order fetch failed for ${tr.symbol} (${redactSecrets(String(err?.message || err))}); leftover protective orders unverified`,
          tr.symbol
        );
      }
      for (const o of remOrders) {
        const sameSide =
          pos.positionSide !== "BOTH"
            ? o.positionSide === pos.positionSide
            : o.side === closeSide || o.close_position || o.reduce_only;
        if (sameSide) {
          await this.privateClient.cancelOrder(tr.symbol, o.order_id).catch(() => null);
        }
      }
      const closedRows = await this.privateClient
        .getClosedPnl(tr.symbol, 20, exitOrderIds.length ? { includeOrderIds: exitOrderIds } : undefined)
        .catch(() => []);
      // Match the exit by order id first; time + side compatibility is fallback.
      // A managed chase can close through several orders, so merge every row that
      // belongs to this exit instead of crediting only the first one.
      const recordedPartialIds = new Set((tr.partial_closes || []).map((p) => p.order_id).filter(Boolean));
      const exactRows = closedRows.filter((r: any) => exitOrderIds.includes(String(r.order_id)));
      const row =
        (exactRows.length ? this.mergeClosedRows(exactRows) : null) ||
        closedRows.find(
          (r: any) =>
            this.positionSideCompatible(tr, r) &&
            r.updated_ms >= tr.opened_ts * 1000 - 15_000 &&
            (!r.order_id || !recordedPartialIds.has(String(r.order_id)))
        );

      const exitPx = row?.exit_price || Number(this.store.state[tr.symbol]?.ticker?.lastPrice || pos.mark_price);
      const refExit = reason === "stop" && tr.sl_price ? tr.sl_price : pos.mark_price || exitPx;
      const partialGross = Number(tr.partial_realized_pnl_usdt ?? 0) || 0;
      const partialComm = Number(tr.partial_commissions_usdt ?? 0) || 0;
      tr.status = "closed";
      tr.closed_ts = Date.now() / 1000;
      tr.close_reason = reason;
      tr.close_error = row ? null : "No closed PnL row found after managed exit; accounting unverified";
      tr.exit_price = exitPx;
      const mergedExitIds = new Set<string>((tr.exit_order_ids || []).map((id) => String(id)).filter(Boolean));
      for (const oid of exitOrderIds) {
        if (oid) mergedExitIds.add(String(oid));
      }
      tr.exit_order_ids = Array.from(mergedExitIds);
      tr.exit_fills = fills || row?.fill_count || 1;
      tr.reconciled = Boolean(row);
      if (refExit > 0) {
        tr.exit_slip_bp = roundTo(((tr.side === "long" ? refExit - exitPx : exitPx - refExit) / refExit) * 10000, 2);
      }
      const finalGross = row ? Number(row.closed_pnl || 0) : Number(pos.unrealised_pnl || 0);
      tr.gross_pnl_usdt = roundTo(finalGross + partialGross, 4);
      tr.pnl_usdt = tr.gross_pnl_usdt;
      tr.realized_pnl = tr.gross_pnl_usdt;
      const entryFee = Number(tr.entry_fee ?? Math.max(0, (tr.fees ?? 0) - partialComm)) || 0;
      const totalFees = row
        ? roundTo(entryFee + partialComm + (row.close_fee || 0), 4)
        : roundTo(entryFee + partialComm + tr.qty * exitPx * (this.s.taker_fee_bp / 10000), 4);
      tr.fees = totalFees;
      tr.commissions_usdt = totalFees;
      const fMap = attributeFundingFeesToTrades([tr], this.riskState?.income_ledger || [], tr.closed_ts);
      syncTradeFinancialFields(tr, fMap.has(tr.id) ? fMap.get(tr.id)! : null);
      this.recordClosedTradeSignalOutcome(tr, tr.closed_ts);
      this.resolveEmergencyFailuresForSide(tr.symbol, tr.side);
      this.refreshStrategyEvaluations(true);

      this.validationEpoch++;
      this.emit("trade", tr);
      this.emit("event", this.recordEvent("trade", "trade_close", `Managed exit ${tr.symbol} (${reason}, ${tr.exit_fills ?? 1} fill${(tr.exit_fills ?? 1) > 1 ? "s" : ""}) Net ${tr.net_pnl_usdt ?? tr.pnl_usdt} USDT`, tr.symbol));
      this.managedCloseFailureCounts.delete(tr.id);
      this.scheduleSave(true);
      await this.syncAccount();
      return true;
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      tr.close_error = msg;
      const count = (this.managedCloseFailureCounts.get(tr.id) || 0) + 1;
      this.managedCloseFailureCounts.set(tr.id, count);
      this.recordDiagnostic("order", "error", `Managed exit failed on ${tr.symbol}: ${msg}`, tr.symbol);
      this.emit("event", this.recordEvent("error", "managed_exit_err", `${tr.symbol}: ${msg}`, tr.symbol));
      if (count >= 2) {
        this.recordEmergencyFailure({
          symbol: tr.symbol,
          side: tr.side,
          position_side: tr.position_side || "BOTH",
          context: "managed_exit",
          remaining_size: tr.qty || 0,
          error: msg,
        });
        this.haltTrading(`Managed exit failed on ${tr.symbol}: ${msg}`, "order", tr.symbol);
      }
      this.scheduleSave(true);
      return false;
    } finally {
      this.closingSymbols.delete(lockKey);
    }
  }

  async closePosition(
    symbol: string,
    reason = "manual",
    opts: { side?: "long" | "short"; positionSide?: "BOTH" | "LONG" | "SHORT"; skipSync?: boolean } = {}
  ): Promise<boolean> {
    if (!this.privateClient) return false;
    const upper = symbol.toUpperCase();
    const targetSide =
      opts.side ||
      (opts.positionSide === "LONG" ? "long" : opts.positionSide === "SHORT" ? "short" : undefined);
    const lockKey = this.closingKey(upper, targetSide);
    if (this.isClosingSide(upper, targetSide)) {
      throw new BinanceValidationError(`Close already in progress for ${upper}${targetSide ? ` (${targetSide})` : ""}`);
    }
    this.closingSymbols.add(lockKey);
    const filters = this.getInstrumentFilters(upper);
    try {
      const res = await this.privateClient.closePositionMarket(
        upper,
        filters,
        generateClientOrderId("cb_man"),
        targetSide || opts.positionSide
          ? { preferredSide: targetSide, positionSide: opts.positionSide, preserveStopsIfPartial: true }
          : { preserveStopsIfPartial: true }
      );
      if (!res.prevPosition) {
        await this.syncAccount();
        return false;
      }

      const pos = res.prevPosition;
      const closedSide: "long" | "short" | undefined =
        pos.side || (pos.positionSide === "LONG" ? "long" : pos.positionSide === "SHORT" ? "short" : targetSide);
      const matchesTargetTrade = (t: TradeRecord) =>
        t.symbol === upper &&
        (t.status === "open" || t.status === "opening") &&
        (!closedSide || t.side === closedSide) &&
        (!opts.positionSide || opts.positionSide === "BOTH" || !t.position_side || t.position_side === "BOTH" || t.position_side === opts.positionSide);

      // Independent post-close verification against exchange positions
      let rem = res.remainingSize;
      try {
        const after = await this.privateClient.getPositions(false);
        const remPos = after.find(
          (p: any) =>
            String(p.symbol || "").toUpperCase() === upper &&
            (!closedSide || p.side === closedSide) &&
            (!pos.positionSide || pos.positionSide === "BOTH" || !p.positionSide || p.positionSide === "BOTH" || p.positionSide === pos.positionSide)
        );
        if (remPos) rem = Math.max(rem, Number(remPos.size || 0));
      } catch (verifyErr: any) {
        const msg = `Post-close exposure verification failed for ${upper} (${closedSide || "any"}): ${redactSecrets(String(verifyErr?.message || verifyErr))}`;
        this.recordEmergencyFailure({
          symbol: upper,
          side: closedSide || null,
          position_side: pos.positionSide || (closedSide ? this.sideToPositionSide(closedSide, true) : "BOTH"),
          context: reason === "manual" ? "manual_close" : "emergency_close",
          remaining_size: res.remainingSize || pos.size || 0,
          error: msg,
        });
        for (const t of this.trades) {
          if (matchesTargetTrade(t)) t.close_error = msg;
        }
        this.haltTrading(msg, "order", upper);
        this.scheduleSave(true);
        return false;
      }

      if (!res.closed || rem > 0) {
        const msg = `Close of ${upper}${closedSide ? ` (${closedSide})` : ""} incomplete: remaining size ${rem}`;
        this.recordDiagnostic("order", "critical", msg, upper);
        for (const t of this.trades) {
          if (matchesTargetTrade(t)) {
            t.qty = rem;
            t.notional = rem * (t.entry_price || t.decision_price);
            t.risk_usd = t.sl_price && t.entry_price ? roundTo(rem * Math.abs(t.entry_price - t.sl_price), 4) : t.risk_usd;
            t.close_error = msg;
          }
        }
        if (reason !== "manual") {
          this.recordEmergencyFailure({
            symbol: upper,
            side: closedSide || null,
            position_side: pos.positionSide || (closedSide ? this.sideToPositionSide(closedSide, true) : "BOTH"),
            context: "kill_switch",
            remaining_size: rem,
            error: msg,
          });
        }
        this.scheduleSave(true);
        await this.syncAccount();
        return false;
      }

      const matchedTrades = this.trades.filter((t) => matchesTargetTrade(t));
      const earliestOpenedMs = matchedTrades.length
        ? Math.min(...matchedTrades.map((t) => Number(t.opened_ts || 0) * 1000))
        : 0;
      const closeIncludeIds = [
        res.order?.order_id,
        ...matchedTrades.flatMap((t) => [t.sl_order_id, t.sl_spawned_order_id, t.tp_order_id, t.tp_spawned_order_id, ...(t.exit_order_ids || [])]),
      ].filter((id): id is string => Boolean(id));
      const closedRows = await this.privateClient
        .getClosedPnl(upper, 20, closeIncludeIds.length ? { includeOrderIds: closeIncludeIds } : undefined)
        .catch(() => []);
      const recordedPartialIds = new Set(
        matchedTrades.flatMap((t) => (t.partial_closes || []).map((p) => String(p?.order_id || ""))).filter(Boolean)
      );
      const exactMatchRows = closedRows.filter(
        (r: any) => r.order_id && closeIncludeIds.includes(String(r.order_id)) && !recordedPartialIds.has(String(r.order_id))
      );
      const fallbackMatchRows = closedRows.filter(
        (r: any) =>
          String(r.symbol || "").toUpperCase() === upper &&
          (!closedSide || !r.positionSide || r.positionSide === "BOTH" || r.positionSide === (closedSide === "long" ? "LONG" : "SHORT")) &&
          (earliestOpenedMs <= 0 || Number(r.updated_ms || 0) >= earliestOpenedMs) &&
          (!r.order_id || !recordedPartialIds.has(String(r.order_id)))
      );
      const row =
        (exactMatchRows.length ? this.mergeClosedRows(exactMatchRows) : null) ||
        (fallbackMatchRows.length ? this.mergeClosedRows(fallbackMatchRows) : null);
      const exitPx = res.order?.avg_price && res.order.avg_price > 0 ? res.order.avg_price : row?.exit_price || pos.mark_price;
      const totalMatchedQty = matchedTrades.reduce((acc, t) => acc + Math.max(0, Number(t.qty || 0)), 0);
      for (const t of matchedTrades) {
        const timer = this.makerTimers.get(t.id);
        if (timer) {
          clearTimeout(timer);
          this.makerTimers.delete(t.id);
        }
        if (res.order?.order_id) {
          if (!t.exit_order_ids) t.exit_order_ids = [];
          const closeOid = String(res.order.order_id);
          if (!t.exit_order_ids.includes(closeOid)) t.exit_order_ids.push(closeOid);
        }
        const share = matchedTrades.length === 1
          ? 1
          : totalMatchedQty > 0
            ? Math.max(0, Number(t.qty || 0)) / totalMatchedQty
            : 1 / matchedTrades.length;
        const partialGross = Number(t.partial_realized_pnl_usdt ?? 0) || 0;
        const partialComm = Number(t.partial_commissions_usdt ?? 0) || 0;
        t.status = "closed";
        t.closed_ts = Date.now() / 1000;
        t.close_reason = reason;
        t.close_error = row ? null : "No closed PnL row found after close; accounting unverified";
        t.exit_price = exitPx;
        const finalGross = (row ? Number(row.closed_pnl || 0) : Number(pos.unrealised_pnl || 0)) * share;
        t.gross_pnl_usdt = roundTo(finalGross + partialGross, 4);
        t.pnl_usdt = t.gross_pnl_usdt;
        t.realized_pnl = t.gross_pnl_usdt;
        const entryFee = Number(t.entry_fee ?? Math.max(0, (t.fees ?? 0) - partialComm)) || 0;
        const totalFees = row
          ? roundTo(entryFee + partialComm + (row.close_fee || 0) * share, 4)
          : roundTo(entryFee + partialComm + t.qty * exitPx * (this.s.taker_fee_bp / 10000), 4);
        t.fees = totalFees;
        t.commissions_usdt = totalFees;
        const fMap = attributeFundingFeesToTrades([t], this.riskState?.income_ledger || [], t.closed_ts);
        syncTradeFinancialFields(t, fMap.has(t.id) ? fMap.get(t.id)! : null);
        t.exit_fills = row?.fill_count || 1;
        t.reconciled = Boolean(row);
        this.recordClosedTradeSignalOutcome(t, t.closed_ts);
      }
      if (closedSide) {
        this.resolveEmergencyFailuresForSide(upper, closedSide);
      }
      this.refreshStrategyEvaluations(true);
      this.validationEpoch++;
      const lastClosed = matchedTrades[matchedTrades.length - 1];
      this.emit("trade", {
        symbol: upper,
        side: closedSide,
        reason,
        close_reason: reason,
        status: "closed",
        pnl_usdt: lastClosed?.pnl_usdt ?? null,
        net_pnl_usdt: lastClosed?.net_pnl_usdt ?? null,
        exit_price: lastClosed?.exit_price ?? exitPx,
      });
      this.emit("event", this.recordEvent("trade", "trade_close", `Closed ${upper}${closedSide ? ` (${closedSide})` : ""} (${reason})`, upper));
      this.scheduleSave(true);
      if (!opts.skipSync) {
        await this.syncAccount();
      }
      return true;
    } catch (err: any) {
      if (!(err instanceof BinanceValidationError)) {
        const msg = redactSecrets(String(err?.message || err));
        this.recordEmergencyFailure({
          symbol: upper,
          side: targetSide || null,
          position_side: opts.positionSide || (targetSide ? this.sideToPositionSide(targetSide, true) : "BOTH"),
          context: reason === "manual" ? "manual_close" : "kill_switch",
          remaining_size: 0,
          error: msg,
        });
        for (const t of this.trades) {
          if (
            t.symbol === upper &&
            (t.status === "open" || t.status === "opening") &&
            (!targetSide || t.side === targetSide)
          ) {
            t.close_error = msg;
          }
        }
        this.scheduleSave(true);
      }
      throw err;
    } finally {
      this.closingSymbols.delete(lockKey);
    }
  }

  async killAll(reason = "dashboard kill switch"): Promise<KillResult> {
    this.killEpoch++;
    // Immediately block all new entries and pending maker fallback/entry timers before awaiting exchange calls
    this.s.trading_enabled = false;
    this.haltedReason = `Kill switch active: ${redactSecrets(reason)}`;
    saveEnv({ CTB_TRADING_ENABLED: "0" });
    for (const timer of this.makerTimers.values()) clearTimeout(timer);
    this.makerTimers.clear();
    this.emit("settings", {});

    const failures: string[] = [];
    let cancelledOrders = 0;
    let closedPositions = 0;
    let remainingPos: any[] = [];
    let verifiedPositions = !this.privateClient;

    if (this.privateClient) {
      try {
        const cRes = await this.privateClient.cancelAll();
        cancelledOrders = cRes?.cancelledSymbols?.length ?? 0;
      } catch (err: any) {
        failures.push(`cancelAll: ${redactSecrets(String(err?.message || err))}`);
      }

      let positions: any[] = [];
      try {
        positions = await this.privateClient.getPositions(false);
      } catch (err: any) {
        failures.push(`getPositions: ${redactSecrets(String(err?.message || err))}`);
      }

      if (positions.length > 0) {
        const results = await Promise.allSettled(
          positions.map((p) =>
            this.closePosition(p.symbol, reason, {
              side: p.side,
              positionSide: p.positionSide,
              skipSync: true,
            })
          )
        );
        results.forEach((res, idx) => {
          const p = positions[idx];
          if (res.status === "fulfilled") {
            if (res.value) closedPositions++;
            else failures.push(`${p.symbol}${p.side ? ` (${p.side})` : ""} close failed or partial`);
          } else {
            failures.push(`${p.symbol}${p.side ? ` (${p.side})` : ""}: ${redactSecrets(String(res.reason?.message || res.reason))}`);
          }
        });
        await this.syncAccount().catch((err: any) => {
          this.recordDiagnostic("reconciliation", "warn", `syncAccount after killAll failed: ${String(err?.message || err)}`);
        });
      }

      try {
        remainingPos = await this.privateClient.getPositions(false);
        verifiedPositions = true;
        if (remainingPos.length > 0) {
          const desc = remainingPos
            .map((p: any) => `${p.symbol} (${p.side || p.positionSide || "?"} ${p.size})`)
            .join(", ");
          failures.push(`${remainingPos.length} position(s) still open after kill switch: ${desc}`);
        }
      } catch (err: any) {
        verifiedPositions = false;
        failures.push(`verifyPositions: ${redactSecrets(String(err?.message || err))}`);
      }

      let verifiedOpenOrders = false;
      let remainingOpenOrders: any[] = [];
      try {
        remainingOpenOrders = await this.privateClient.getOpenOrders();
        verifiedOpenOrders = true;
        if (remainingOpenOrders.length > 0) {
          failures.push(`${remainingOpenOrders.length} open order(s) remain after kill switch`);
        }
      } catch (err: any) {
        // Unverifiable open orders mean we cannot prove flat — never report killed=true
        failures.push(`open-order verification failed: ${redactSecrets(String(err?.message || err))}`);
      }

      if (verifiedPositions && verifiedOpenOrders) {
        const nowSec = Date.now() / 1000;
        let resolvedOpeningAny = false;
        for (const t of this.trades) {
          if (t.status !== "opening") continue;
          const hasLivePos = remainingPos.some((p: any) => this.matchesTradePosition(t, p));
          const hasLiveOrd = remainingOpenOrders.some(
            (o: any) =>
              o.symbol === t.symbol &&
              ((t.order_id && String(o.order_id || o.orderId || "") === String(t.order_id)) ||
                (t.client_order_id && o.client_order_id === t.client_order_id))
          );
          if (hasLivePos || hasLiveOrd) continue;

          // Check authoritative order state best-effort when order id/cid exists so any partial fill before cancel is not silently zeroed
          let ord: any = null;
          if ((t.order_id || t.client_order_id) && typeof this.privateClient.getOrder === "function") {
            ord = await this.privateClient
              .getOrder(t.symbol, {
                orderId: t.order_id || undefined,
                clientOrderId: t.client_order_id || undefined,
              })
              .catch(() => null);
          }
          if (ord && Number(ord.executed_qty || 0) > 0) {
            const killIncludeIds = [
              t.sl_order_id,
              t.sl_spawned_order_id,
              t.tp_order_id,
              t.tp_spawned_order_id,
              ...(t.exit_order_ids || []),
            ].filter((id): id is string => Boolean(id));
            const killClosedRows =
              typeof this.privateClient.getClosedPnl === "function"
                ? await this.privateClient
                    .getClosedPnl(t.symbol, 20, killIncludeIds.length ? { includeOrderIds: killIncludeIds } : undefined)
                    .catch(() => [])
                : [];
            const recordedPartialIds = new Set(
              (t.partial_closes || []).map((p) => String(p?.order_id || "")).filter(Boolean)
            );
            const exactRows = killClosedRows.filter(
              (r: any) =>
                Boolean(r.order_id) &&
                !recordedPartialIds.has(String(r.order_id)) &&
                (this.orderIdMatches(r.order_id, t.sl_order_id, t.sl_spawned_order_id) ||
                  this.orderIdMatches(r.order_id, t.tp_order_id, t.tp_spawned_order_id) ||
                  (Array.isArray(t.exit_order_ids) && t.exit_order_ids.includes(String(r.order_id))))
            );
            const fallbackRows = killClosedRows.filter(
              (r: any) =>
                String(r.symbol || "").toUpperCase() === t.symbol &&
                this.positionSideCompatible(t, r) &&
                Number(r.updated_ms || 0) >= t.opened_ts * 1000 - 15_000 &&
                Number(r.updated_ms || 0) <= nowSec * 1000 + 15_000 &&
                (!r.order_id || !recordedPartialIds.has(String(r.order_id)))
            );
            const matchRow =
              (exactRows.length ? this.mergeClosedRows(exactRows) : null) ||
              (fallbackRows.length ? this.mergeClosedRows(fallbackRows) : null);
            this.applyClosedTradeRow(t, matchRow || null, "kill_switch", nowSec, "kill_switch");
            t.order_state = String(ord.status || "cancelled").toLowerCase() as any;
          } else {
            t.status = "unfilled";
            t.order_state = "cancelled";
            t.closed_ts = nowSec;
            t.close_reason = "kill_switch";
            t.qty = 0;
            t.fees = 0;
            t.reconciled = true;
            const termDec = t.decision_id != null ? this.decisions.find((d) => d.id === t.decision_id) : undefined;
            const termSigId = String(
              t.signal_id || termDec?.decision_json?.signal_id || termDec?.decision_json?.signal_contract?.signalId || ""
            );
            if (termSigId) {
              updateSignalLifecycleDb(termSigId, "CANCELLED", "cancelled by kill switch (0 fill)", {
                authorizationStatus: "REJECTED",
              });
              if (termDec?.decision_json) {
                termDec.decision_json.signal_lifecycle = "CANCELLED";
                if (termDec.decision_json.signal_contract) {
                  termDec.decision_json.signal_contract.lifecycleState = "CANCELLED";
                  termDec.decision_json.signal_contract.authorizationStatus = "REJECTED";
                }
              }
            }
          }
          resolvedOpeningAny = true;
          this.emit("trade", t);
        }
        if (resolvedOpeningAny) {
          this.validationEpoch++;
        }
      }
    }

    const verifiedFlat = verifiedPositions && remainingPos.length === 0 && failures.length === 0;
    if (!verifiedFlat) {
      this.haltTrading(`Kill switch incomplete: ${failures.join("; ") || "remaining exposure unverified"}`, "halt");
    } else {
      this.haltedReason = `Kill switch completed: ${redactSecrets(reason)}`;
      this.riskState.halt_origin = "halt";
      this.recordDiagnostic("halt", "warn", `Kill switch executed cleanly and verified flat: ${reason}`);
    }
    this.emit("event", this.recordEvent(verifiedFlat ? "warn" : "error", "kill", `Kill switch triggered (${verifiedFlat ? "verified flat" : "incomplete"}): ${reason}`));
    this.scheduleSave(true);
    this.emit("settings", {});

    return {
      ok: verifiedFlat,
      killed: verifiedFlat,
      verified_flat: verifiedFlat,
      cancelled_orders: cancelledOrders,
      closed_positions: closedPositions,
      remaining_positions: remainingPos.map((p: any) => ({
        symbol: String(p.symbol),
        side: String(p.side || ""),
        positionSide: String(p.positionSide || "BOTH"),
        size: Number(p.size || 0),
      })),
      failures,
      trading_enabled: this.s.trading_enabled,
      halted_reason: this.haltedReason,
    };
  }

  private buildReadingObject(
    symbol: string,
    tf: string,
    barTimeMs: number,
    tsSec: number,
    price: number,
    slBp: number,
    horizonMin: number,
    pUp: number,
    expMoveInD: number | null,
    pRev: number | null,
    agree: boolean | null,
    probsDist: Record<string, number> | undefined,
    isBackfill: boolean,
    bracketDiff = 0
  ): ReadingRecord {
    const activation = clamp(pUp, 0, 1);
    const bits = roundTo(entropyBits(activation), 3);
    const revProb = pRev != null ? clamp(pRev, 0, 1) : roundTo(1 - Math.abs(activation - 0.5) * 2, 3);
    const delta = activation - 0.5;
    const slFrac = slBp / 10000;
    const surface: [number, number, number][] = [
      [price * (1 - slFrac), clamp(0.5 + delta * 0.7, 0, 1), -1],
      [price, roundTo(activation, 4), 0],
      [price * (1 + slFrac), clamp(0.5 + delta * 0.7, 0, 1), 1],
    ];
    return {
      id: this.nextId.reading++,
      symbol,
      tf,
      model: this.s.model_provider,
      t: barTimeMs, // milliseconds! (CaliTerrain & Charts divide by 1000 to match bar.time)
      ts: tsSec,
      price,
      sl_bp: slBp,
      horizon_min: horizonMin,
      activation: roundTo(activation, 4),
      bits,
      side: activation >= 0.5 ? "up" : "down",
      nets: {
        direction: roundTo(activation, 4),
        bracket: roundTo(clamp(0.5 + bracketDiff * 0.25, 0, 1), 4),
      },
      agree,
      surface,
      dist: probsDist ? RETURN_BIN_IDS.map((id, idx) => [idx - 3, probsDist[id] ?? 0, idx]) : null,
      exp_ret_pct: expMoveInD != null ? roundTo((expMoveInD * slBp) / 100, 3) : null,
      p_rev: roundTo(revProb, 3),
      backfill: isBackfill,
      realized_ret_pct: null,
    };
  }

  private upsertReading(reading: ReadingRecord): void {
    const key = `${reading.symbol}|${reading.tf}|${reading.model}`;
    const list = this.readingsMap.get(key) || [];
    const idx = list.findIndex((r) => r.t === reading.t);
    if (idx >= 0) list[idx] = reading;
    else list.push(reading);
    list.sort((a, b) => a.t - b.t);
    if (list.length > 1000) list.splice(0, list.length - 1000);
    this.readingsMap.set(key, list);
  }

  private recordReadingFromDecision(dec: DecisionRecord, isBackfill = false): void {
    const tfSec = this.s.decision_tf_minutes * 60;
    const barSec = Math.floor((dec.ts - 10) / tfSec) * tfSec;
    const st = this.store.state[dec.symbol];
    const bars = st?.closedBars(dec.decision_tf) || [];
    // Align to exact bar open timestamp when available
    const matchedBar = bars.find((b) => Math.floor(b.t / 1000) === barSec) || bars[bars.length - 1];
    const barTimeMs = matchedBar ? matchedBar.t : barSec * 1000;

    const reading = this.buildReadingObject(
      dec.symbol,
      dec.decision_tf,
      barTimeMs,
      dec.ts,
      dec.price,
      dec.sl_bp,
      dec.horizon_min,
      dec.decision_json?.p_up ?? 0.5,
      dec.decision_json?.expected_move_in_d ?? null,
      dec.parsed_json?.mean_reversion?.p ?? null,
      dec.decision_json?.mirror_agree ?? null,
      dec.parsed_json?.return_distribution?.probs,
      isBackfill,
      (dec.decision_json?.ev_long_r ?? 0) - (dec.decision_json?.ev_short_r ?? 0)
    );
    this.upsertReading(reading);
    this.emit("reading", { symbol: dec.symbol });
  }

  private labelPendingDecisions(): void {
    const now = Date.now() / 1000;
    let labelledAny = false;
    for (const d of this.decisions) {
      if (d.label_json || d.error_kind || !d.price || d.price <= 0) continue;
      if (now < d.ts + d.horizon_min * 60) continue;
      const st = this.store.state[d.symbol];
      if (!st) continue;
      const endTs = d.ts + d.horizon_min * 60;
      const all1m = st.closedBars("1");
      // Only 1m bars that CLOSE at or before the horizon end may be used:
      // a bar opening at endTs still contains ~60s of post-horizon prices.
      const bars = all1m.filter((b) => b.t / 1000 >= d.ts && b.t + 60_000 <= endTs * 1000);
      if (!bars.length) continue;
      // Require contiguous coverage from just after the decision to the horizon
      // end; gaps would silently fabricate "neither"/wrong bracket outcomes.
      let coverageOk = bars[0].t / 1000 <= d.ts + 61 && bars[bars.length - 1].t + 60_000 >= endTs * 1000 - 120_000;
      for (let i = 1; coverageOk && i < bars.length; i++) {
        // 1m bars are exactly 60s apart; anything beyond ~90s means a candle is missing
        if (bars[i].t - bars[i - 1].t > 90_000) coverageOk = false;
      }
      if (!coverageOk) continue;

      const entry = d.price;
      const sl = d.sl_bp / 10000;
      const tp = d.tp_bp / 10000;
      let lb: "target_first" | "stop_first" | "neither" = "neither";
      let sb: "target_first" | "stop_first" | "neither" = "neither";
      let big = false;
      for (const b of bars) {
        if (Math.abs(b.h / entry - 1) >= sl || Math.abs(b.l / entry - 1) >= sl) big = true;
        if (lb === "neither") {
          if (b.l <= entry * (1 - sl)) lb = "stop_first";
          else if (b.h >= entry * (1 + tp)) lb = "target_first";
        }
        if (sb === "neither") {
          if (b.h >= entry * (1 + sl)) sb = "stop_first";
          else if (b.l <= entry * (1 - tp)) sb = "target_first";
        }
      }
      const latest1mSec = all1m.length ? all1m[all1m.length - 1].t / 1000 : 0;
      if (latest1mSec < endTs - 120 && (lb === "neither" || sb === "neither")) {
        continue;
      }
      const endPx = bars[bars.length - 1].c;
      const retPct = (endPx / entry - 1) * 100;
      const edges = returnBinEdgesPct(d.sl_bp);
      let bin = 6;
      for (let i = 0; i < edges.length; i++) {
        if (retPct < edges[i]) {
          bin = i;
          break;
        }
      }
      const rr = d.tp_bp / Math.max(1, d.sl_bp);
      const costs = d.decision_json?.meta?.costs || computeCosts(this.s);
      const costOf = (out: string) =>
        (out === "target_first" ? costs.target_bp : out === "stop_first" ? costs.stop_bp : costs.neither_bp) / Math.max(1, d.sl_bp);
      const longR = (lb === "target_first" ? rr : lb === "stop_first" ? -1 : (endPx / entry - 1) / sl) - costOf(lb);
      const shortR = (sb === "target_first" ? rr : sb === "stop_first" ? -1 : (1 - endPx / entry) / sl) - costOf(sb);

      // Mean reversion: did the price end closer to the 1h EMA20 than it started?
      const ema1hPct = Number((d.state_json as any)?.trend_by_timeframe?.["1h"]?.price_vs_ema20_pct);
      let meanReversion: boolean | null = null;
      if (Number.isFinite(ema1hPct)) {
        const emaPx = entry / (1 + ema1hPct / 100);
        if (emaPx > 0) meanReversion = Math.abs(endPx - emaPx) < Math.abs(entry - emaPx);
      }

      d.label_json = {
        long_bracket: lb,
        short_bracket: sb,
        mean_reversion: meanReversion,
        long: { outcome: lb },
        short: { outcome: sb },
        direction: endPx > entry,
        direction_up: endPx > entry ? 1 : 0,
        resolved_ts: Math.round(endTs),
        big_move: big,
        return_bin: bin,
        return_pct: roundTo(retPct, 3),
        long_r: roundTo(longR, 3),
        short_r: roundTo(shortR, 3),
      };

      // Update reading realized return if found using the decision's own timeframe
      const rList = this.readingsMap.get(`${d.symbol}|${d.decision_tf}|${d.model_provider}`);
      if (rList) {
        const tfMin = d.decision_tf === "D" ? 1440 : d.decision_tf === "W" ? 10080 : Number(d.decision_tf) || this.s.decision_tf_minutes;
        const tfSec = tfMin * 60;
        const barMs = Math.floor((d.ts - 10) / tfSec) * tfSec * 1000;
        const rd = rList.find((r) => Math.abs(r.t - barMs) <= tfSec * 1000);
        if (rd) rd.realized_ret_pct = roundTo(retPct, 3);
      }
      labelledAny = true;
    }
    if (labelledAny) {
      this.validationEpoch++;
      this.fitCalibrator();
      this.refreshStrategyEvaluations(true);
      this.scheduleSave();
      this.emit("labels", {});
    }
  }

  private independentWindows(decs: DecisionRecord[]): DecisionRecord[] {
    const sorted = [...decs].filter((d) => !d.probe && !d.error_kind && d.parsed_json && d.label_json).sort((a, b) => a.ts - b.ts);
    const ind: DecisionRecord[] = [];
    const lastEnd = new Map<string, number>();
    for (const d of sorted) {
      const end = lastEnd.get(d.symbol) ?? -1;
      if (d.ts >= end) {
        ind.push(d);
        lastEnd.set(d.symbol, d.ts + d.horizon_min * 60);
      }
    }
    return ind;
  }

  private fitWeightFor(ind: DecisionRecord[], kind: "bracket" | "direction" | "big_move" | "return_distribution"): { bestW: number; brierModel: number | null; brierBase: number | null; skill: number | null; n: number } {
    const brierVec = (vec: number[], k: number) => vec.reduce((s, x, i) => s + (x - (i === k ? 1 : 0)) ** 2, 0);
    const items: { mod: number[]; base: number[]; k: number }[] = [];
    for (const d of ind) {
      if (kind === "bracket") {
        for (const q of ["long_bracket", "short_bracket"] as const) {
          const p = d.parsed_json?.[q]?.probs;
          const b = d.decision_json?.meta?.base_rates?.[q];
          const k = BRACKET_IDS.indexOf(d.label_json?.[q]);
          if (p && b && k >= 0) {
            items.push({ mod: BRACKET_IDS.map((id) => p[id] ?? 0), base: BRACKET_IDS.map((id) => b[id] ?? 0), k });
          }
        }
      } else if (kind === "direction") {
        const p = d.parsed_json?.direction?.p;
        const b = d.decision_json?.meta?.base_rates?.direction_up;
        const y = d.label_json?.direction;
        if (typeof p === "number" && typeof b === "number" && typeof y === "boolean") {
          items.push({ mod: [p, 1 - p], base: [b, 1 - b], k: y ? 0 : 1 });
        }
      } else if (kind === "big_move") {
        const p = d.parsed_json?.big_move?.p;
        const b = d.decision_json?.meta?.base_rates?.big_move;
        const y = d.label_json?.big_move;
        if (typeof p === "number" && typeof b === "number" && typeof y === "boolean") {
          items.push({ mod: [p, 1 - p], base: [b, 1 - b], k: y ? 0 : 1 });
        }
      } else if (kind === "return_distribution") {
        const p = d.parsed_json?.return_distribution?.probs;
        const b = d.decision_json?.meta?.base_rates?.return_distribution;
        const k = d.label_json?.return_bin;
        if (p && b && typeof k === "number" && k >= 0 && k < RETURN_BIN_IDS.length) {
          items.push({ mod: RETURN_BIN_IDS.map((id) => p[id] ?? 0), base: RETURN_BIN_IDS.map((id) => b[id] ?? 0), k });
        }
      }
    }
    if (!items.length) return { bestW: 0.5, brierModel: null, brierBase: null, skill: null, n: 0 };
    let bmSum = 0, bbSum = 0;
    for (const it of items) {
      bmSum += brierVec(it.mod, it.k);
      bbSum += brierVec(it.base, it.k);
    }
    const brierModel = bmSum / items.length;
    const brierBase = bbSum / items.length;
    let bestW = 0.5, bestLoss = Infinity;
    for (let step = 0; step <= 20; step++) {
      const w = step / 20;
      let loss = 0;
      for (const it of items) {
        const blend = it.mod.map((m, i) => w * m + (1 - w) * it.base[i]);
        loss += brierVec(blend, it.k);
      }
      if (loss < bestLoss) {
        bestLoss = loss;
        bestW = w;
      }
    }
    const factor = kind === "bracket" ? 2 : 1;
    const indCount = Math.round(items.length / factor);
    return {
      bestW: roundTo(bestW, 2),
      brierModel: roundTo(brierModel, 4),
      brierBase: roundTo(brierBase, 4),
      skill: brierBase > 0 ? roundTo(1 - brierModel / brierBase, 4) : null,
      n: indCount,
    };
  }

  fitCalibrator(): void {
    const scope = this.decisions.filter((d) => d.model_provider === this.s.model_provider && d.decision_tf === this.s.decision_tf);
    const ind = this.independentWindows(scope);
    const groups = ["bracket", "direction", "big_move", "return_distribution"] as const;
    let anyFitted = false;
    const report: Record<string, any> = {};
    for (const g of groups) {
      const fit = this.fitWeightFor(ind, g);
      const fitted = fit.n >= 30;
      if (fitted) anyFitted = true;
      const w = fitted ? fit.bestW : 0.5;
      const pair = { model: w, base: roundTo(1 - w, 2) };
      (this.calibrator.weights as any)[g] = pair;
      if (g === "bracket") {
        this.calibrator.weights.long_bracket = pair;
        this.calibrator.weights.short_bracket = pair;
      }
      report[g] = {
        independent_windows: fit.n,
        brier_model: fit.brierModel,
        brier_base_rates: fit.brierBase,
        kairos_skill_vs_base: fit.skill,
        best_w: fit.bestW,
        weights: pair,
        fitted,
      };
    }
    this.calibrator.fitted_at = anyFitted ? Date.now() / 1000 : null;
    this.calibrator.report = report;
  }

  private enqueueNewsForForecast(item: any): void {
    if (!this.hasReadyAiProvider()) return;
    if (this.newsForecasts.some((nf) => nf.id === item.id)) return;
    if (!this.newsQueue.some((q) => q.id === item.id)) {
      this.newsQueue.push(item);
    }
    if (!this.newsAnalyzing && this.newsQueue.length >= 2) {
      if (this.newsFlushTimer) {
        clearTimeout(this.newsFlushTimer);
        this.newsFlushTimer = null;
      }
      this.flushNewsQueue().catch(() => {});
    } else if (!this.newsFlushTimer && this.newsQueue.length > 0) {
      this.newsFlushTimer = setTimeout(() => {
        this.newsFlushTimer = null;
        this.flushNewsQueue().catch(() => {});
      }, 5_000);
    }
  }

  getRegimeEdgeAdjustment(regime: string | null | undefined): {
    regime: string;
    n: number;
    mean_r: number | null;
    shrunk_r: number | null;
    hurdle_bump_r: number;
    effective_min_edge_r: number;
  } {
    const key = String(regime || "unknown").toLowerCase();
    const rs: number[] = [];
    for (const d of this.decisions) {
      if (d.probe || d.error_kind || !d.label_json || d.label_json.unlabelable) continue;
      if (String(d.decision_json?.regime || "").toLowerCase() !== key) continue;
      if (this.s.decision_tf && d.decision_tf && d.decision_tf !== this.s.decision_tf) continue;
      const side = (d.decision_json?.ev_long_r ?? -99) >= (d.decision_json?.ev_short_r ?? -99) ? "long" : "short";
      const r = d.label_json[`${side}_r`];
      if (typeof r === "number" && Number.isFinite(r)) rs.push(r);
    }
    const n = rs.length;
    if (n < 20) {
      return {
        regime: key,
        n,
        mean_r: n > 0 ? roundTo(rs.reduce((a, b) => a + b, 0) / n, 3) : null,
        shrunk_r: null,
        hurdle_bump_r: 0,
        effective_min_edge_r: this.s.min_edge_r,
      };
    }
    const meanR = rs.reduce((a, b) => a + b, 0) / n;
    const shrunkR = (n * meanR) / (n + 15);
    const bump = shrunkR < 0 ? roundTo(clamp(-shrunkR * 0.5, 0, 0.25), 3) : 0;
    return {
      regime: key,
      n,
      mean_r: roundTo(meanR, 3),
      shrunk_r: roundTo(shrunkR, 3),
      hurdle_bump_r: bump,
      effective_min_edge_r: roundTo(this.s.min_edge_r + bump, 3),
    };
  }

  getSetupQualityCalibration(): {
    n: number;
    spearman_rho: number | null;
    reliable: boolean | null;
    buckets: Record<"low" | "mid" | "high", { n: number; mean_r: number | null; win_rate: number | null }>;
  } {
    const xs: number[] = [];
    const ys: number[] = [];
    const buckets: Record<"low" | "mid" | "high", number[]> = { low: [], mid: [], high: [] };
    for (const d of this.decisions) {
      if (d.probe || d.error_kind || !d.label_json || d.label_json.unlabelable) continue;
      const sq = d.decision_json?.setup_quality;
      if (typeof sq !== "number" || !Number.isFinite(sq)) continue;
      const side = (d.decision_json?.ev_long_r ?? -99) >= (d.decision_json?.ev_short_r ?? -99) ? "long" : "short";
      const r = d.label_json[`${side}_r`];
      if (typeof r !== "number" || !Number.isFinite(r)) continue;
      xs.push(sq);
      ys.push(r);
      const bKey = sq < 2 ? "low" : sq < 3 ? "mid" : "high";
      buckets[bKey].push(r);
    }
    const stat = (arr: number[]) => ({
      n: arr.length,
      mean_r: arr.length ? roundTo(arr.reduce((a, b) => a + b, 0) / arr.length, 3) : null,
      win_rate: arr.length ? roundTo(arr.filter((v) => v > 0).length / arr.length, 3) : null,
    });
    const rho = xs.length >= 10 ? spearman(xs, ys) : null;
    return {
      n: xs.length,
      spearman_rho: rho != null ? roundTo(rho, 3) : null,
      reliable: xs.length >= 25 && rho != null ? rho >= 0.05 : null,
      buckets: {
        low: stat(buckets.low),
        mid: stat(buckets.mid),
        high: stat(buckets.high),
      },
    };
  }

  async analyzeLatestNews(maxItems = 6): Promise<number> {
    if (!this.hasReadyAiProvider()) return 0;
    const nowSec = Date.now() / 1000;
    for (const [id, retryAt] of this.newsFailedCooldown.entries()) {
      if (retryAt <= nowSec) this.newsFailedCooldown.delete(id);
    }
    const seenIds = new Set(this.newsForecasts.map((nf) => nf.id));
    const candidates = this.store.context.news
      .filter((n) => !seenIds.has(n.id) && !this.newsFailedCooldown.has(n.id))
      .slice(0, maxItems);
    for (const c of candidates) {
      if (!this.newsQueue.some((q) => q.id === c.id)) this.newsQueue.push(c);
    }
    return this.flushNewsQueue();
  }

  private async flushNewsQueue(): Promise<number> {
    const effectiveProvider = this.resolveEffectiveAiProvider();
    if (this.newsAnalyzing || !this.newsQueue.length || !effectiveProvider) return 0;
    if (!this.newsBudget.take()) return 0;
    this.newsAnalyzing = true;
    const batch = this.newsQueue.splice(0, 6);
    this.newsStats.requests++;
    try {
      const results = await this.kairos.analyzeNewsHeadlines(batch, this.s.symbols, effectiveProvider);
      this.newsStats.ok++;
      if (results.length) {
        const existing = new Map(this.newsForecasts.map((f) => [f.id, f]));
        for (const r of results) {
          existing.set(r.id, r);
          this.newsFailedCooldown.delete(r.id);
        }
        this.newsForecasts = Array.from(existing.values())
          .sort((a, b) => (b.published_ts || b.analyzed_ts || 0) - (a.published_ts || a.analyzed_ts || 0))
          .slice(0, 150);
        this.scheduleSave();
        this.emit("news", { count: results.length });
      }
      return results.length;
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      this.newsStats.errors[msg.slice(0, 80)] = (this.newsStats.errors[msg.slice(0, 80)] || 0) + 1;
      const retryAt = Date.now() / 1000 + 900;
      for (const item of batch) {
        if (item?.id != null) this.newsFailedCooldown.set(String(item.id), retryAt);
      }
      if (this.newsFailedCooldown.size > 500) {
        const oldestKey = this.newsFailedCooldown.keys().next().value;
        if (oldestKey !== undefined) this.newsFailedCooldown.delete(oldestKey);
      }
      this.recordDiagnostic("model", "warn", `Headline analysis failed (${batch.length} item(s), cooling down 15m): ${msg.slice(0, 180)}`);
      return 0;
    } finally {
      this.newsAnalyzing = false;
      if (this.newsQueue.length > 0 && this.newsBudget.canTake() && !this.newsFlushTimer) {
        this.newsFlushTimer = setTimeout(() => {
          this.newsFlushTimer = null;
          void this.flushNewsQueue();
        }, 1000);
        this.newsFlushTimer.unref?.();
      }
    }
  }

  decisionView(d: DecisionRecord) {
    const dj = d.decision_json || {};
    return {
      id: d.id,
      ts: d.ts,
      symbol: d.symbol,
      action: d.action,
      reason: dj.reason,
      ev_long_r: dj.ev_long_r,
      ev_short_r: dj.ev_short_r,
      setup_quality: dj.setup_quality,
      data_sufficient: dj.data_sufficient,
      coherence: dj.coherence,
      expected_move_in_d: dj.expected_move_in_d,
      latency_ms: d.latency_ms,
      error_kind: d.error_kind,
      error_msg: d.error_msg,
      issues: d.issues_json,
      parsed: dj.parsed_used || d.parsed_json,
      parsed_raw: d.parsed_json,
      price: d.price,
      sl_bp: d.sl_bp,
      tp_bp: d.tp_bp,
      label: d.label_json,
      probe: d.probe,
      exploration: dj.exploration ?? false,
      strict_action: dj.strict_action,
      ev_long_raw_r: dj.ev_long_raw_r,
      ev_short_raw_r: dj.ev_short_raw_r,
      ev_long_base_r: dj.ev_long_base_r,
      ev_short_base_r: dj.ev_short_base_r,
      p_up: dj.p_up,
      p_up_raw: dj.p_up_raw,
      p_big_move: dj.p_big_move,
      weights: dj.weights,
      qset: d.qset_version,
      events: dj.events || [],
      regime: dj.regime,
      regime_detail: dj.regime_detail ?? null,
      strategy_id: dj.strategy_id ?? null,
      strategy_version: dj.strategy_version ?? null,
      strategy_name: dj.strategy_name ?? null,
      strategy_family: dj.strategy_family ?? null,
      strategy_config_version: dj.strategy_config_version ?? null,
      strategy_selection_status: dj.strategy_selection_status ?? null,
      strategy_directional_preference: dj.strategy_directional_preference ?? null,
      strategy_direction_compatible: dj.strategy_direction_compatible ?? null,
      strategy_direction_reason: dj.strategy_direction_reason ?? null,
      strategy_regime: dj.strategy_regime ?? null,
      strategy_score: dj.strategy_score ?? null,
      strategy_expected_value_r: dj.strategy_expected_value_r ?? null,
      strategy_risk_scale: dj.strategy_risk_scale ?? null,
      strategy_selection_reason: dj.strategy_selection_reason ?? null,
      strategy_reasons: Array.isArray(dj.strategy_reasons) ? dj.strategy_reasons : [],
      strategy_candidates: Array.isArray(dj.strategy_candidates) ? dj.strategy_candidates : [],
      strategy_selection_ts: dj.strategy_selection_ts ?? dj.strategy_evaluated_at ?? null,
      strategy_evaluated_at: dj.strategy_evaluated_at ?? null,
      snapshot_id: dj.snapshot_id ?? null,
      consensus_id: dj.consensus_id ?? null,
      consensus_mode: dj.consensus_mode ?? null,
      consensus_status: dj.consensus_status ?? null,
      consensus_direction: dj.consensus_direction ?? null,
      consensus_authorized: dj.consensus_authorized ?? null,
      consensus_disagreement_score: dj.consensus_disagreement_score ?? null,
      consensus_probability_disagreement: dj.consensus_probability_disagreement ?? null,
      consensus_max_prob_disagreement: dj.consensus_max_prob_disagreement ?? null,
      consensus_ev_disagreement_r: dj.consensus_ev_disagreement_r ?? null,
      consensus_ev_disagreement_long_r: dj.consensus_ev_disagreement_long_r ?? null,
      consensus_ev_disagreement_short_r: dj.consensus_ev_disagreement_short_r ?? null,
      consensus_max_ev_disagreement_r: dj.consensus_max_ev_disagreement_r ?? null,
      consensus_provider_identity_valid: dj.consensus_provider_identity_valid ?? null,
      consensus_provider_identity_errors: Array.isArray(dj.consensus_provider_identity_errors) ? dj.consensus_provider_identity_errors : [],
      consensus_combined_ev_r: dj.consensus_combined_ev_r ?? null,
      consensus_calibrated: dj.consensus_calibrated ?? null,
      consensus_calibration_required_for_live: dj.consensus_calibration_required_for_live ?? null,
      consensus_calibration_versions: dj.consensus_calibration_versions ?? null,
      consensus_reasons: Array.isArray(dj.consensus_reasons) ? dj.consensus_reasons : [],
      provider_forecasts: Array.isArray(dj.provider_forecasts) ? dj.provider_forecasts : [],
      side_source: dj.side_source,
      flow_score: dj.flow_score,
      model_side: dj.model_side,
      symmetrized: dj.symmetrized,
      gate_kinds: dj.gate_kinds,
      horizon_min: d.horizon_min,
      costs: dj.meta?.costs,
      bracket: dj.meta?.bracket,
      p_big_move_base: dj.p_big_move_base,
    };
  }

  readings(symbol: string, limit = 300) {
    const tf = this.s.decision_tf;
    const model = this.s.model_provider;
    const key = `${symbol}|${tf}|${model}`;
    const list = (this.readingsMap.get(key) || []).slice(-limit);
    const last = list[list.length - 1];

    // Compute streak start timestamp ("since")
    let sinceMs = last?.t ?? Date.now();
    if (last) {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].side !== last.side) break;
        sinceMs = list[i].t;
      }
    }

    // Compute reversal markers where side flips
    const markers: { t: number; price: number; kind: "top" | "bottom"; flip_t: number; ok: boolean | null }[] = [];
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1], cur = list[i];
      if (prev.side !== cur.side) {
        markers.push({
          t: cur.t,
          price: cur.price,
          kind: cur.side === "down" ? "top" : "bottom",
          flip_t: cur.t,
          ok: cur.realized_ret_pct != null ? (cur.side === "up" ? cur.realized_ret_pct > 0 : cur.realized_ret_pct < 0) : null,
        });
      }
    }

    // Accuracy on live, non-overlapping labelled decisions for this symbol
    const symDecs = this.decisions
      .filter((d) => !d.probe && !d.error_kind && d.symbol === symbol && d.decision_tf === tf && d.model_provider === model && d.label_json)
      .sort((a, b) => a.ts - b.ts);
    let lastEnd = -1;
    let hits = 0, n = 0;
    for (const d of symDecs) {
      if (d.ts < lastEnd) continue;
      lastEnd = d.ts + d.horizon_min * 60;
      const pUp = d.decision_json?.p_up ?? 0.5;
      const dir = d.label_json?.direction;
      if (typeof dir === "boolean") {
        n++;
        if ((pUp >= 0.5 && dir) || (pUp < 0.5 && !dir)) hits++;
      }
    }

    const flipDir = last ? (last.side === "up" ? ("down" as const) : ("up" as const)) : ("up" as const);
    const flipMagFrac = last && last.sl_bp > 0
      ? (last.sl_bp / 10000) * Math.max(0.5, Math.min(2.0, Math.abs(last.activation - 0.5) * 4))
      : 0;
    const flipPrice = last && last.price > 0
      ? roundTo(flipDir === "down" ? last.price * (1 - flipMagFrac) : last.price * (1 + flipMagFrac), 4)
      : null;
    const flipPct = flipPrice && last?.price ? roundTo((flipPrice / last.price - 1) * 100, 2) : null;
    const stSym = this.store.state[symbol];
    const atrPctCur = stSym ? bracketGeometry(stSym, this.s).atr_pct : null;
    const flipBeyondAtr =
      flipPct != null && atrPctCur && atrPctCur > 0
        ? roundTo(Math.abs(flipPct) / atrPctCur, 1)
        : last
          ? roundTo(Math.max(0.5, Math.min(3.0, Math.abs(last.activation - 0.5) * 6)), 1)
          : null;

    return {
      symbol,
      tf,
      model,
      readings: list,
      summary: last
        ? {
            t: last.t,
            price: last.price,
            activation: last.activation,
            bits: last.bits,
            side: last.side,
            agree: last.agree,
            nets: last.nets,
            hold: Math.abs(last.activation - 0.5) > 0.15 ? "Firm" : Math.abs(last.activation - 0.5) > 0.06 ? "Steady" : "Shaky",
            flip: {
              dir: flipDir,
              price: flipPrice,
              pct: flipPct,
              beyond_atr: flipBeyondAtr,
            },
            since: sinceMs,
            accuracy: { hits, n, rate: n ? roundTo(hits / n, 3) : null },
            horizon_min: last.horizon_min,
            backfill: last.backfill,
          }
        : null,
      markers,
      scenarios: true,
      scenario_levels: 3,
      backfill: this.backfillState.get(symbol) || null,
    };
  }

  startBackfill(symbol: string, bars?: number) {
    const effectiveProvider = this.resolveEffectiveAiProvider();
    if (!effectiveProvider) {
      return { ok: false, error: this.s.modelNotConfiguredMessage() };
    }
    const st = this.store.state[symbol];
    if (!st) return { ok: false, error: "unknown symbol" };
    const existing = this.backfillState.get(symbol);
    if (existing?.running) return { ok: true, symbol, total: existing.total };

    const tf = this.s.decision_tf;
    const key = `${symbol}|${tf}|${this.s.model_provider}`;
    const existingT = new Set((this.readingsMap.get(key) || []).map((r) => r.t));
    const decBars = st.closedBars(tf);
    const count = Math.max(5, Math.min(Number(bars || 24), 60));
    const missingIdxs: number[] = [];
    for (let i = Math.max(30, decBars.length - count); i < decBars.length; i++) {
      if (!existingT.has(decBars[i].t)) missingIdxs.push(i);
    }

    if (!missingIdxs.length) {
      const doneSt = { running: false, done: 0, total: 0, skipped: 0, error: null, waiting: false };
      this.backfillState.set(symbol, doneSt);
      return { ok: true, symbol, total: 0 };
    }

    const bf = { running: true, done: 0, total: missingIdxs.length, skipped: 0, error: null as string | null, waiting: false };
    this.backfillState.set(symbol, bf);
    this.backfillAbort.delete(symbol);
    this.emit("readings_backfill", { symbol });

    const allAtrBars = this.s.atr_tf === tf ? decBars : st.closedBars(this.s.atr_tf);

    (async () => {
      try {
        for (const idx of missingIdxs) {
          if (this.backfillAbort.has(symbol)) break;
          // Use at most 50% of hourly budget for backfills so live bar closes keep headroom
          if (this.budget.used() >= Math.floor(this.budget.perHour * 0.5) || !this.budget.canTake()) {
            bf.waiting = true;
            bf.error = "Paused: half of hourly request budget reached";
            break;
          }
          const slice = decBars.slice(Math.max(0, idx - 120), idx + 1);
          const bar = decBars[idx];
          const atrSlice = this.s.atr_tf === tf ? slice : allAtrBars.filter((b) => b.t <= bar.t).slice(-120);
          const brk = bracketGeometry(
            { closedBars: (qTf: string) => (qTf === this.s.atr_tf ? atrSlice : slice), bids: [], asks: [], ticker: {} } as any,
            this.s
          );
          const slBp = brk.sl_bp;
          const tpBp = brk.tp_bp;
          const horizonMin = brk.horizon_min;
          const blk = tfBlock(slice);
          const base = baseRates(slice, brk.horizon_bars, slBp, tpBp);
          const highs = slice.map((b) => b.h);
          const lows = slice.map((b) => b.l);
          const tfMin = Math.max(1, Number(tf) || 5);
          const bars24h = Math.max(24, Math.min(slice.length, Math.round(1440 / tfMin)));
          const hi24 = highs.length ? Math.max(...highs.slice(-bars24h)) : bar.c;
          const lo24 = lows.length ? Math.min(...lows.slice(-bars24h)) : bar.c;
          const rngPos = hi24 > lo24 ? roundTo((bar.c - lo24) / (hi24 - lo24), 3) : 0.5;
          const histState = {
            instrument: `${symbol} USDT-margined perpetual swap (historical bar backfill)`,
            as_of_utc: new Date(bar.t).toISOString(),
            decision_timeframe: TF_LABEL[tf] || tf,
            last_price: bar.c,
            range_position_24h_0_to_1: rngPos,
            trend_by_timeframe: blk ? { [TF_LABEL[tf] || tf]: blk } : {},
            historical_base_rates: base,
          };
          const qs = buildQuestions(slBp, tpBp, horizonMin);
          try {
            const { raw } = await this.callKairosSystemOne(histState, qs, effectiveProvider);
            const { parsed } = parseSystemOneResponse(raw, qs);
            // Use the same mirror averaging as a live decision, so the two are comparable.
            let used = parsed;
            if (this.s.symmetrize && this.budget.canTake()) {
              try {
                const { raw: mRaw } = await this.callKairosSystemOne(mirrorState(histState as Record<string, any>), qs, effectiveProvider);
                const { parsed: mParsed } = parseSystemOneResponse(mRaw, qs);
                used = symmetrizeParsed(parsed, mParsed);
              } catch {
                // keep the unsymmetrized reading
              }
            }
            const pUp = used.direction?.p ?? 0.5;
            const mids = binMidpointsR(slBp, tpBp);
            const expMove = used.return_distribution?.probs
              ? RETURN_BIN_IDS.reduce((acc, id, i) => acc + (used.return_distribution!.probs![id] ?? 0) * mids[i], 0)
              : null;
            const reading = this.buildReadingObject(
              symbol, tf, bar.t, bar.t / 1000, bar.c, roundTo(slBp, 1), horizonMin, pUp, expMove,
              used.mean_reversion?.p ?? null, null, used.return_distribution?.probs, true
            );
            // Score realized return from subsequent closed bars if enough future bars already exist
            const endIdx = idx + brk.horizon_bars;
            if (endIdx < decBars.length) {
              reading.realized_ret_pct = roundTo((decBars[endIdx].c / bar.c - 1) * 100, 3);
            }
            this.upsertReading(reading);
            bf.done++;
          } catch {
            bf.skipped++;
          }
          this.emit("readings_backfill", { symbol });
        }
      } finally {
        bf.running = false;
        this.emit("readings_backfill", { symbol });
      }
    })();

    return { ok: true, symbol, total: bf.total };
  }

  private scoreDecisionSideR(d: DecisionRecord): { side: "long" | "short"; r: number | null } {
    const evL = d.decision_json?.ev_long_r ?? -99;
    const evS = d.decision_json?.ev_short_r ?? -99;
    const side: "long" | "short" = evL >= evS ? "long" : "short";
    const r = d.label_json?.[`${side}_r`] ?? null;
    return { side, r: typeof r === "number" ? r : null };
  }

  computeMetrics(filters: { symbol?: string | null; sinceTs?: number | null; tf?: string | null; qset?: string | null; runId?: number | null; model?: string | null }) {
    const allDecs = this.decisions.filter((d) => {
      if (filters.symbol && d.symbol !== filters.symbol) return false;
      if (filters.sinceTs && d.ts < filters.sinceTs) return false;
      if (filters.tf && d.decision_tf !== filters.tf) return false;
      if (filters.qset && d.qset_version !== filters.qset) return false;
      if (filters.runId && d.run_id !== filters.runId) return false;
      if (filters.model && d.model_provider !== filters.model) return false;
      return true;
    });
    const decs = allDecs.filter((d) => !d.probe);
    const probes = allDecs.filter((d) => !!d.probe);
    const okDecs = decs.filter((d) => !d.error_kind);
    const errDecs = decs.filter((d) => !!d.error_kind);
    const lab = okDecs.filter((d) => d.label_json != null);
    const pending = okDecs.filter((d) => d.label_json == null);
    const nowSec = Date.now() / 1000;
    const pendingEtas = pending
      .map((d) => Math.max(0, Math.round(d.ts + (d.horizon_min || 120) * 60 - nowSec)))
      .filter((x) => Number.isFinite(x));
    const nextLabelEtaS = pendingEtas.length ? Math.min(...pendingEtas) : null;
    const lats = okDecs.map((d) => d.latency_ms).filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
    const toks = okDecs.map((d) => d.usage_json?.approx_input_tokens).filter((x): x is number => typeof x === "number");

    const errorMap: Record<string, number> = {};
    for (const d of errDecs) errorMap[d.error_kind || "error"] = (errorMap[d.error_kind || "error"] || 0) + 1;
    const policyActions: Record<string, number> = {};
    for (const d of okDecs) policyActions[d.action] = (policyActions[d.action] || 0) + 1;

    // Trades metrics (filtered by run, symbol, time, and linked decision tf/model/qset;
    // falls back to trade-level metadata or RunRecord when decisions age past the 2000-entry cap)
    const decById = new Map<number, DecisionRecord>(this.decisions.map((d) => [d.id, d]));
    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const trades = this.trades.filter((t) => {
      if (filters.runId && t.run_id !== filters.runId) return false;
      if (filters.symbol && t.symbol !== filters.symbol) return false;
      if (filters.sinceTs && t.opened_ts < filters.sinceTs) return false;
      if (filters.tf || filters.model || filters.qset) {
        const d = t.decision_id ? decById.get(t.decision_id) : undefined;
        const r = runById.get(t.run_id);
        const tf = d?.decision_tf ?? t.decision_tf ?? r?.decision_tf ?? null;
        const model = d?.model_provider ?? t.model_provider ?? r?.model_provider ?? null;
        const qset = d?.qset_version ?? t.qset_version ?? null;
        if (filters.tf && tf !== filters.tf) return false;
        if (filters.model && model !== filters.model) return false;
        if (filters.qset && qset !== filters.qset) return false;
      }
      return true;
    });
    const closed = trades.filter((t) => t.status === "closed");
    const closedFins = closed.map((t) => ({ t, f: computeTradeFinancials(t) }));
    const rs = closedFins.map(({ f }) => f.net_r_multiple).filter((x): x is number => typeof x === "number");
    const pnlsNet = closedFins.map(({ f }) => f.net_pnl_usdt);
    const wins = pnlsNet.filter((p) => p > 0);
    const losses = pnlsNet.filter((p) => p < 0);
    const grossPnl = closedFins.reduce((a, { f }) => a + f.gross_pnl_usdt, 0);
    const commissions = closedFins.reduce((a, { f }) => a + f.commissions_usdt, 0);
    const funding = closedFins.reduce((a, { f }) => a + f.funding_usdt, 0);
    const fees = commissions;
    const netPnl = grossPnl - commissions + funding;

    // Max drawdown + chronological equity curve
    let cum = 0, peak = 0, maxDd = 0;
    const sortedClosed = [...closed].sort((a, b) => (a.closed_ts || a.opened_ts || 0) - (b.closed_ts || b.opened_ts || 0));
    const equityCurve = sortedClosed.map((t) => {
      const f = computeTradeFinancials(t);
      const pnl = f.net_pnl_usdt;
      cum += pnl;
      peak = Math.max(peak, cum);
      const dd = peak - cum;
      maxDd = Math.max(maxDd, dd);
      return {
        ts: t.closed_ts || t.opened_ts || 0,
        symbol: t.symbol,
        side: t.side,
        mode: t.mode || "strict",
        strategy_id: t.strategy_id || "trend-momentum-v1",
        pnl: roundTo(pnl, 2),
        cum_pnl: roundTo(cum, 2),
        dd: roundTo(dd, 2),
        r: typeof f.net_r_multiple === "number" ? roundTo(f.net_r_multiple, 2) : null,
        reason: t.close_reason || null,
      };
    });

    const byReason: Record<string, number> = {};
    const byMode: Record<string, { n: number; pnl: number; wins: number; win_rate: number }> = {};
    const bySide: Record<string, { n: number; pnl: number; wins: number }> = {};
    const byStrategy: Record<string, { n: number; pnl: number; gross: number; commissions: number; funding: number; wins: number; win_rate: number; avg_r: number | null }> = {};
    const stratRs = new Map<string, number[]>();
    const attemptsByStatus: Record<string, number> = {};
    for (const t of trades) attemptsByStatus[t.status] = (attemptsByStatus[t.status] || 0) + 1;
    for (const { t, f } of closedFins) {
      const rsn = t.close_reason || "unknown";
      byReason[rsn] = (byReason[rsn] || 0) + 1;
      const m = t.mode || "strict";
      if (!byMode[m]) byMode[m] = { n: 0, pnl: 0, wins: 0, win_rate: 0 };
      byMode[m].n++;
      const tNet = f.net_pnl_usdt;
      byMode[m].pnl = roundTo(byMode[m].pnl + tNet, 2);
      if (tNet > 0) byMode[m].wins++;
      byMode[m].win_rate = roundTo(byMode[m].wins / byMode[m].n, 3);
      if (!bySide[t.side]) bySide[t.side] = { n: 0, pnl: 0, wins: 0 };
      bySide[t.side].n++;
      bySide[t.side].pnl = roundTo(bySide[t.side].pnl + tNet, 2);
      if (tNet > 0) bySide[t.side].wins++;
      const sid = t.strategy_id || "trend-momentum-v1";
      if (!byStrategy[sid]) byStrategy[sid] = { n: 0, pnl: 0, gross: 0, commissions: 0, funding: 0, wins: 0, win_rate: 0, avg_r: null };
      byStrategy[sid].n++;
      byStrategy[sid].pnl = roundTo(byStrategy[sid].pnl + tNet, 2);
      byStrategy[sid].gross = roundTo(byStrategy[sid].gross + f.gross_pnl_usdt, 2);
      byStrategy[sid].commissions = roundTo(byStrategy[sid].commissions + f.commissions_usdt, 2);
      byStrategy[sid].funding = roundTo(byStrategy[sid].funding + f.funding_usdt, 2);
      if (tNet > 0) byStrategy[sid].wins++;
      byStrategy[sid].win_rate = roundTo(byStrategy[sid].wins / byStrategy[sid].n, 3);
      if (f.net_r_multiple != null) {
        const arr = stratRs.get(sid) || [];
        arr.push(f.net_r_multiple);
        stratRs.set(sid, arr);
        byStrategy[sid].avg_r = roundTo(arr.reduce((a, b) => a + b, 0) / arr.length, 3);
      }
    }

    const entrySlips = trades.map((t) => t.entry_slip_bp).filter((x): x is number => typeof x === "number");
    const stopSlips = closed.filter((t) => t.close_reason === "stop").map((t) => t.exit_slip_bp).filter((x): x is number => typeof x === "number");
    const targetSlips = closed.filter((t) => t.close_reason === "target").map((t) => t.exit_slip_bp).filter((x): x is number => typeof x === "number");
    const entryLats = trades.map((t) => t.entry_latency_ms).filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
    const fillRatios = trades.filter((t) => t.requested_qty > 0).map((t) => t.qty / t.requested_qty);

    // Multi-class Brier scoring
    const brier = (vec: number[], k: number) => vec.reduce((s, x, i) => s + (x - (i === k ? 1 : 0)) ** 2, 0);
    const skillFor = (q: "long_bracket" | "short_bracket") => {
      const pairs: [number, number][] = [];
      const tpPreds: number[] = [];
      const tpActuals: number[] = [];
      let argmaxHits = 0;
      const counts = [0, 0, 0];
      for (const d of lab) {
        const probs = d.parsed_json?.[q]?.probs;
        const base = d.decision_json?.meta?.base_rates?.[q];
        const actual = d.label_json?.[q];
        if (!probs || !base || !actual) continue;
        const k = BRACKET_IDS.indexOf(actual);
        if (k < 0) continue;
        counts[k]++;
        const vm = BRACKET_IDS.map((id) => probs[id] ?? 0);
        const vb = BRACKET_IDS.map((id) => base[id] ?? 0);
        pairs.push([brier(vm, k), brier(vb, k)]);
        tpPreds.push(probs.target_first ?? 0);
        tpActuals.push(k === 0 ? 1 : 0);
        const topIdx = vm.indexOf(Math.max(...vm));
        if (topIdx === k) argmaxHits++;
      }
      if (!pairs.length) return { name: q, n: 0 };
      const bm = pairs.reduce((a, [m]) => a + m, 0) / pairs.length;
      const bb = pairs.reduce((a, [, b]) => a + b, 0) / pairs.length;
      const bu = brier([1 / 3, 1 / 3, 1 / 3], 0); // uniform 3-class Brier = 2/3
      const maj = Math.max(...counts) / pairs.length;
      return {
        name: q,
        n: pairs.length,
        brier: roundTo(bm, 4),
        brier_climatology: roundTo(bb, 4),
        brier_uniform: roundTo(bu, 4),
        base_brier: roundTo(bb, 4),
        skill_vs_climatology: bb > 0 ? roundTo(1 - bm / bb, 4) : null,
        accuracy_argmax: roundTo(argmaxHits / pairs.length, 3),
        accuracy_majority_baseline: roundTo(maj, 3),
        auc_target_first: roundTo(binaryAuc(tpPreds, tpActuals) ?? 0.5, 3),
        calibration_target_first: reliabilityBins(tpPreds, tpActuals),
      };
    };

    const scoreBinaryQ = (q: "direction" | "big_move" | "mean_reversion") => {
      const pairs: [number, number][] = [];
      const preds: number[] = [];
      const acts: number[] = [];
      for (const d of lab) {
        const p = d.parsed_json?.[q]?.p;
        const actual = d.label_json?.[q];
        const base = q === "direction" ? d.decision_json?.meta?.base_rates?.direction_up : q === "big_move" ? d.decision_json?.meta?.base_rates?.big_move : 0.5;
        if (typeof p !== "number" || typeof actual !== "boolean") continue;
        const y = actual ? 1 : 0;
        const pb = typeof base === "number" ? base : 0.5;
        pairs.push([(p - y) ** 2, (pb - y) ** 2]);
        preds.push(p);
        acts.push(y);
      }
      if (!pairs.length) return { name: q, n: 0 };
      const bm = pairs.reduce((a, [m]) => a + m, 0) / pairs.length;
      const bb = pairs.reduce((a, [, b]) => a + b, 0) / pairs.length;
      return {
        name: q,
        n: pairs.length,
        brier: roundTo(bm, 4),
        brier_climatology: roundTo(bb, 4),
        skill_vs_climatology: bb > 0 ? roundTo(1 - bm / bb, 4) : null,
        auc: roundTo(binaryAuc(preds, acts) ?? 0.5, 3),
      };
    };

    // Return distribution Ranked Probability Score & PIT quintiles
    const scoreRetDist = () => {
      const pairs: [number, number][] = [];
      const pit = [0, 0, 0, 0, 0];
      let argmaxHits = 0;
      for (const d of lab) {
        const probs = d.parsed_json?.return_distribution?.probs;
        const base = d.decision_json?.meta?.base_rates?.return_distribution;
        const k = d.label_json?.return_bin;
        if (!probs || !base || typeof k !== "number") continue;
        let cdfM = 0, cdfB = 0, rpsM = 0, rpsB = 0, cdfAtK = 0;
        const vm = RETURN_BIN_IDS.map((id) => probs[id] ?? 0);
        if (vm.indexOf(Math.max(...vm)) === k) argmaxHits++;
        for (let i = 0; i < RETURN_BIN_IDS.length; i++) {
          cdfM += probs[RETURN_BIN_IDS[i]] ?? 0;
          cdfB += base[RETURN_BIN_IDS[i]] ?? 0;
          if (i === k) cdfAtK = cdfM - (probs[RETURN_BIN_IDS[i]] ?? 0) * 0.5;
          const o = i >= k ? 1 : 0;
          rpsM += (cdfM - o) ** 2;
          rpsB += (cdfB - o) ** 2;
        }
        pairs.push([rpsM / 6, rpsB / 6]);
        pit[Math.min(4, Math.floor(clamp(cdfAtK, 0, 0.9999) * 5))]++;
      }
      if (!pairs.length) return { name: "return_distribution", n: 0, pit_histogram_quintiles: null };
      const rm = pairs.reduce((a, [m]) => a + m, 0) / pairs.length;
      const rb = pairs.reduce((a, [, b]) => a + b, 0) / pairs.length;
      return {
        name: "return_distribution",
        n: pairs.length,
        rps: roundTo(rm, 4),
        rps_climatology: roundTo(rb, 4),
        rps_uniform: 0.1905, // exact uniform RPS for K=7 bins: 4/21
        skill_vs_climatology: rb > 0 ? roundTo(1 - rm / rb, 4) : null,
        accuracy_argmax: roundTo(argmaxHits / pairs.length, 3),
        accuracy_majority_baseline: 0.2,
        pit_histogram_quintiles: pit,
      };
    };

    // Edge vs predicted EV
    const predEvs: number[] = [];
    const realRs: number[] = [];
    const buckets: Record<string, { sum: number; n: number }> = { "< -0.1R": { sum: 0, n: 0 }, "-0.1..0R": { sum: 0, n: 0 }, "0..0.15R": { sum: 0, n: 0 }, ">= 0.15R": { sum: 0, n: 0 } };
    for (const d of lab) {
      for (const side of ["long", "short"] as const) {
        const ev = d.decision_json?.[`ev_${side}_r`];
        const r = d.label_json?.[`${side}_r`];
        if (typeof ev !== "number" || typeof r !== "number") continue;
        predEvs.push(ev);
        realRs.push(r);
        const bk = ev < -0.1 ? "< -0.1R" : ev < 0 ? "-0.1..0R" : ev < 0.15 ? "0..0.15R" : ">= 0.15R";
        buckets[bk].sum += r;
        buckets[bk].n++;
      }
    }
    const byPredEv = Object.entries(buckets).filter(([, b]) => b.n > 0).map(([ev_bucket, b]) => ({
      ev_bucket,
      n: b.n,
      mean_realised_r: roundTo(b.sum / b.n, 3),
    }));

    const strictSigs = lab.filter((d) => d.decision_json?.strict_action && d.decision_json.strict_action !== "flat");
    const exploreSigs = lab.filter((d) => d.decision_json?.exploration);
    const sigStats = (arr: DecisionRecord[]) => {
      const vals = arr.map((d) => d.label_json?.[`${d.action}_r`]).filter((x): x is number => typeof x === "number");
      const winsN = vals.filter((v) => v > 0).length;
      return {
        n: vals.length,
        mean_r: vals.length ? roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 3) : null,
        win_rate: vals.length ? roundTo(winsN / vals.length, 3) : null,
      };
    };
    const ss = sigStats(strictSigs), xs = sigStats(exploreSigs);

    // Consistency probes
    const repeatProbes = probes.filter((p) => p.probe === "repeat" && p.probe_of && decById.has(p.probe_of));
    const mirrorProbes = probes.filter((p) => p.probe === "mirror" && p.probe_of && decById.has(p.probe_of));
    let repSame = 0;
    const repDiffs: number[] = [];
    for (const p of repeatProbes) {
      const orig = decById.get(p.probe_of!)!;
      let maxDp = 0;
      const pushDiff = (a: unknown, b: unknown) => {
        if (typeof a === "number" && typeof b === "number" && Number.isFinite(a) && Number.isFinite(b)) {
          maxDp = Math.max(maxDp, Math.abs(a - b));
        }
      };
      pushDiff(orig.parsed_json?.direction?.p, p.parsed_json?.direction?.p);
      pushDiff(orig.parsed_json?.big_move?.p, p.parsed_json?.big_move?.p);
      pushDiff(orig.parsed_json?.mean_reversion?.p, p.parsed_json?.mean_reversion?.p);
      for (const q of ["long_bracket", "short_bracket"] as const) {
        const op = orig.parsed_json?.[q]?.probs;
        const pp = p.parsed_json?.[q]?.probs;
        if (op && pp) {
          for (const id of BRACKET_IDS) pushDiff(op[id], pp[id]);
        }
      }
      const oRet = orig.parsed_json?.return_distribution?.probs;
      const pRet = p.parsed_json?.return_distribution?.probs;
      if (oRet && pRet) {
        for (const id of RETURN_BIN_IDS) pushDiff(oRet[id], pRet[id]);
      }
      repDiffs.push(maxDp);
      if (maxDp < 0.01) repSame++;
    }
    const mirErrs: number[] = [];
    let mirFlips = 0;
    for (const p of mirrorProbes) {
      const orig = decById.get(p.probe_of!)!;
      const pL = orig.parsed_json?.long_bracket?.probs?.target_first ?? 0;
      const pSm = p.parsed_json?.short_bracket?.probs?.target_first ?? 0;
      mirErrs.push(Math.abs(pL - pSm));
      const d1 = (orig.parsed_json?.direction?.p ?? 0.5) >= 0.5;
      const d2 = (1 - (p.parsed_json?.direction?.p ?? 0.5)) >= 0.5;
      if (d1 !== d2) mirFlips++;
    }
    const cohs = okDecs.map((d) => d.decision_json?.coherence).filter((x): x is number => typeof x === "number");
    const bothPos = okDecs.filter((d) => (d.decision_json?.ev_long_r ?? -1) > 0 && (d.decision_json?.ev_short_r ?? -1) > 0).length;
    const both50 = okDecs.filter((d) => (d.parsed_json?.long_bracket?.probs?.target_first ?? 0) > 0.5 && (d.parsed_json?.short_bracket?.probs?.target_first ?? 0) > 0.5).length;

    const lbScore = skillFor("long_bracket");
    const sbScore = skillFor("short_bracket");
    const dirScore = scoreBinaryQ("direction");
    const bmScore = scoreBinaryQ("big_move");
    const mrScore = scoreBinaryQ("mean_reversion");
    const indMetrics = this.independentWindows(lab);
    const fitBrk = this.fitWeightFor(indMetrics, "bracket");
    const fitDir = this.fitWeightFor(indMetrics, "direction");
    const fitBig = this.fitWeightFor(indMetrics, "big_move");
    const bestWByQ: Record<string, number> = {
      long_bracket: fitBrk.bestW,
      short_bracket: fitBrk.bestW,
      direction: fitDir.bestW,
      big_move: fitBig.bestW,
    };
    const vsBaseRates: Record<string, any> = {};
    for (const q of [lbScore, sbScore, dirScore, bmScore]) {
      if (q.n > 0) {
        vsBaseRates[q.name] = {
          n: q.n,
          brier_kairos: q.brier,
          brier_base_rates: q.brier_climatology,
          kairos_skill_vs_base: q.skill_vs_climatology,
          best_w: bestWByQ[q.name] ?? 0.5,
        };
      }
    }

    const avgPredEv = closed.map((t) => t.ev_r).filter((x): x is number => typeof x === "number");
    const spEv = spearman(predEvs, realRs);

    // Compact per-symbol breakdown for EVAL table
    const symKeys = Array.from(new Set([...decs.map((d) => d.symbol), ...closed.map((t) => t.symbol)])).sort();
    const perSymbolSummary = symKeys.map((sym) => {
      const sDecs = okDecs.filter((d) => d.symbol === sym);
      const sLab = lab.filter((d) => d.symbol === sym);
      const sClosed = closedFins.filter(({ t }) => t.symbol === sym);
      const sGross = sClosed.reduce((a, { f }) => a + f.gross_pnl_usdt, 0);
      const sComm = sClosed.reduce((a, { f }) => a + f.commissions_usdt, 0);
      const sFund = sClosed.reduce((a, { f }) => a + f.funding_usdt, 0);
      const sNet = sClosed.reduce((a, { f }) => a + f.net_pnl_usdt, 0);
      const sWins = sClosed.filter(({ f }) => f.net_pnl_usdt > 0).length;
      const calcSymSkill = (q: "long_bracket" | "short_bracket") => {
        let bm = 0, bb = 0, cnt = 0;
        for (const d of sLab) {
          const probs = d.parsed_json?.[q]?.probs;
          const base = d.decision_json?.meta?.base_rates?.[q];
          const actual = d.label_json?.[q];
          if (!probs || !base || !actual) continue;
          const k = BRACKET_IDS.indexOf(actual);
          if (k < 0) continue;
          const vm = BRACKET_IDS.map((id) => probs[id] ?? 0);
          const vb = BRACKET_IDS.map((id) => base[id] ?? 0);
          bm += brier(vm, k);
          bb += brier(vb, k);
          cnt++;
        }
        return cnt && bb > 0 ? roundTo(1 - bm / bb, 3) : null;
      };
      return {
        symbol: sym,
        requests: decs.filter((d) => d.symbol === sym).length,
        ok: sDecs.length,
        labelled: sLab.length,
        pending: sDecs.length - sLab.length,
        skill_long: calcSymSkill("long_bracket"),
        skill_short: calcSymSkill("short_bracket"),
        trades: sClosed.length,
        win_rate: sClosed.length ? roundTo(sWins / sClosed.length, 3) : null,
        gross_pnl_usdt: roundTo(sGross, 2),
        commissions_usdt: roundTo(sComm, 2),
        funding_usdt: roundTo(sFund, 2),
        net_pnl_usdt: roundTo(sNet, 2),
      };
    });

    const observations: string[] = [];
    if (lab.length) {
      observations.push(
        `${lab.length} labelled decisions evaluated across ${new Set(lab.map((d) => d.symbol)).size} symbols${pending.length ? ` (${pending.length} pending)` : ""}.`
      );
      if (lbScore.n && lbScore.skill_vs_climatology != null) {
        observations.push(
          `Long bracket skill vs base rates: ${lbScore.skill_vs_climatology >= 0 ? "+" : ""}${lbScore.skill_vs_climatology} (${lbScore.skill_vs_climatology > 0 ? "beats" : "trails"} climatology, n=${lbScore.n}).`
        );
      }
      if (sbScore.n && sbScore.skill_vs_climatology != null) {
        observations.push(
          `Short bracket skill vs base rates: ${sbScore.skill_vs_climatology >= 0 ? "+" : ""}${sbScore.skill_vs_climatology} (${sbScore.skill_vs_climatology > 0 ? "beats" : "trails"} climatology, n=${sbScore.n}).`
        );
      }
      if (predEvs.length >= 10 && spEv != null) {
        observations.push(`EV-to-realised-R rank correlation ρ = ${roundTo(spEv, 3)} across ${predEvs.length} side-decisions.`);
      }
      if (ss.n > 0) {
        observations.push(`Strict signals: ${ss.n} labelled · mean ${roundTo(ss.mean_r ?? 0, 3)}R · win ${Math.round((ss.win_rate ?? 0) * 100)}%.`);
      }
    } else if (pending.length > 0) {
      const etaTxt = nextLabelEtaS != null ? (nextLabelEtaS <= 60 ? "due within 1m" : `next label in ~${Math.ceil(nextLabelEtaS / 60)}m`) : "awaiting horizon";
      observations.push(`${pending.length} completed decision${pending.length === 1 ? "" : "s"} awaiting horizon resolution (${etaTxt}).`);
    } else {
      observations.push("No labelled decisions yet — decisions are scored automatically after their horizon elapses.");
    }
    if (closed.length > 0) {
      observations.push(
        `Trading: ${closed.length} closed trade${closed.length === 1 ? "" : "s"} · net after fees ${netPnl >= 0 ? "+" : ""}${roundTo(netPnl, 2)} USDT (gross ${roundTo(grossPnl, 2)}, fees ${roundTo(fees, 2)}) · win ${Math.round((wins.length / closed.length) * 100)}%.`
      );
    }

    return {
      ops: {
        requests: decs.length,
        ok: okDecs.length,
        error_count: errDecs.length,
        errors: errorMap,
        error_rate: decs.length ? roundTo(errDecs.length / decs.length, 4) : 0,
        latency_ms_p50: percentile(lats, 0.5),
        latency_ms_p90: percentile(lats, 0.9),
        latency_ms_p99: percentile(lats, 0.99),
        responses_with_issues: okDecs.filter((d) => d.issues_json?.length > 0).length,
        input_tokens_mean: toks.length ? Math.round(toks.reduce((a, b) => a + b, 0) / toks.length) : null,
        input_tokens_max: toks.length ? Math.max(...toks) : null,
        retried_requests: decs.filter((d) => (d.attempts || 1) > 1).length,
      },
      policy: {
        actions: policyActions,
      },
      labelled: lab.length,
      pending_labels: pending.length,
      next_label_eta_s: nextLabelEtaS,
      per_symbol: perSymbolSummary,
      trading: {
        closed: closed.length,
        gross_pnl_usdt: roundTo(grossPnl, 2),
        net_pnl_usdt: roundTo(netPnl, 2),
        fees_usdt: roundTo(fees, 2),
        commissions_usdt: roundTo(commissions, 2),
        funding_usdt: roundTo(funding, 2),
        win_rate: closed.length ? roundTo(wins.length / closed.length, 3) : null,
        avg_r: rs.length ? roundTo(rs.reduce((a, b) => a + b, 0) / rs.length, 3) : null,
        avg_predicted_ev_r: avgPredEv.length ? roundTo(avgPredEv.reduce((a, b) => a + b, 0) / avgPredEv.length, 3) : null,
        profit_factor: losses.length ? roundTo(wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0)), 2) : null,
        max_drawdown_usdt: roundTo(maxDd, 2),
        by_mode: byMode,
        by_reason: byReason,
        by_side: bySide,
        by_strategy: byStrategy,
        attempts_by_status: attemptsByStatus,
        equity_curve: equityCurve,
        execution: {
          entry_slip_bp: distStats(entrySlips),
          stop_exit_slip_bp: distStats(stopSlips),
          target_exit_slip_bp: distStats(targetSlips),
          entry_latency_ms: entryLats.length ? { p50: percentile(entryLats, 0.5), p90: percentile(entryLats, 0.9) } : null,
          fill_ratio_mean: fillRatios.length ? roundTo(fillRatios.reduce((a, b) => a + b, 0) / fillRatios.length, 3) : null,
          multi_fill_exits: closed.filter((t) => (t.exit_fills || 1) > 1).length,
          worst_r: rs.length ? roundTo(Math.min(...rs), 2) : null,
        },
      },
      accounting: this.getAccountingLedger(filters.runId ?? null),
      portfolio_risk: this.getPortfolioRiskSnapshot(),
      edge: {
        n: predEvs.length,
        spearman_ev_vs_realised_r: spEv != null ? roundTo(spEv, 3) : null,
        by_predicted_ev: byPredEv,
        strict_signals_n: ss.n,
        strict_signals_mean_r: ss.mean_r,
        strict_signals_win_rate: ss.win_rate,
        exploration_signals_n: xs.n,
        exploration_signals_mean_r: xs.mean_r,
        exploration_signals_win_rate: xs.win_rate,
      },
      model_quality: {
        long_bracket: lbScore,
        short_bracket: sbScore,
        return_distribution: scoreRetDist(),
        direction: dirScore,
        big_move: bmScore,
        mean_reversion: mrScore,
      },
      vs_base_rates: vsBaseRates,
      consistency: {
        repeat_probes: repeatProbes.length,
        repeat_identical_share: repeatProbes.length ? roundTo(repSame / repeatProbes.length, 3) : null,
        repeat_max_abs_prob_diff_mean: repDiffs.length ? roundTo(repDiffs.reduce((a, b) => a + b, 0) / repDiffs.length, 4) : null,
        mirror_probes: mirrorProbes.length,
        mirror_abs_error_mean: mirErrs.length ? roundTo(mirErrs.reduce((a, b) => a + b, 0) / mirErrs.length, 4) : null,
        mirror_lean_flips_sign_share: mirrorProbes.length ? roundTo(mirFlips / mirrorProbes.length, 3) : null,
        coherence_mean: cohs.length ? roundTo(cohs.reduce((a, b) => a + b, 0) / cohs.length, 3) : null,
        both_sides_positive_ev: bothPos,
        both_targets_above_50pct: both50,
      },
      calibration_weights: {
        weights: this.calibrator.weights,
        fitted_at: this.calibrator.fitted_at,
        report: this.calibrator.report,
      },
      observations,
      news: {
        requests: this.newsStats.requests,
        ok: this.newsStats.ok,
        errors: this.newsStats.errors,
        labelled: this.newsForecasts.length,
      },
    };
  }

  invalidateValidationCache(): void {
    this.validationEpoch++;
    this.validationCache.clear();
  }

  computeValidation(filters: { runId?: number | null; model?: string | null; tf?: string | null }) {
    const cacheKey = `${filters.runId ?? ""}|${filters.model ?? ""}|${filters.tf ?? ""}|${this.s.min_edge_r}|${this.s.entry_mode}|${this.s.cost_realism}|${this.s.model_provider}|${this.s.decision_tf}|${this.s.maker_fee_bp}|${this.s.taker_fee_bp}|${this.s.slippage_bp}|${this.s.stop_slip_bp}|${this.s.venue}|${this.s.horizon_bars * this.s.decision_tf_minutes}`;
    const cached = this.validationCache.get(cacheKey);
    if (cached && cached.epoch === this.validationEpoch) {
      return cached.result;
    }
    const decs = this.decisions.filter((d) => {
      if (d.probe || d.error_kind || !d.parsed_json) return false;
      if (filters.runId && d.run_id !== filters.runId) return false;
      if (filters.model && d.model_provider !== filters.model) return false;
      if (filters.tf && d.decision_tf !== filters.tf) return false;
      return true;
    });
    const lab = decs.filter((d) => d.label_json != null);

    // Independent non-overlapping windows per symbol
    const ind: DecisionRecord[] = [];
    const lastEnd = new Map<string, number>();
    for (const d of [...lab].sort((a, b) => a.ts - b.ts)) {
      const end = lastEnd.get(d.symbol) ?? -1;
      if (d.ts >= end) {
        ind.push(d);
        lastEnd.set(d.symbol, d.ts + d.horizon_min * 60);
      }
    }

    const brierVec = (vec: number[], k: number) => vec.reduce((s, x, i) => s + (x - (i === k ? 1 : 0)) ** 2, 0);
    const skillBlock = (arr: DecisionRecord[], kind: "bracket" | "direction" | "big_move" | "return_distribution") => {
      const mb: number[] = [], bb: number[] = [];
      for (const d of arr) {
        if (kind === "bracket") {
          for (const q of ["long_bracket", "short_bracket"] as const) {
            const p = d.parsed_json?.[q]?.probs;
            const b = d.decision_json?.meta?.base_rates?.[q];
            const k = BRACKET_IDS.indexOf(d.label_json?.[q]);
            if (p && b && k >= 0) {
              mb.push(brierVec(BRACKET_IDS.map((id) => p[id] ?? 0), k));
              bb.push(brierVec(BRACKET_IDS.map((id) => b[id] ?? 0), k));
            }
          }
        } else if (kind === "direction") {
          const p = d.parsed_json?.direction?.p;
          const b = d.decision_json?.meta?.base_rates?.direction_up;
          const y = d.label_json?.direction;
          if (typeof p === "number" && typeof b === "number" && typeof y === "boolean") {
            mb.push((p - (y ? 1 : 0)) ** 2);
            bb.push((b - (y ? 1 : 0)) ** 2);
          }
        } else if (kind === "big_move") {
          const p = d.parsed_json?.big_move?.p;
          const b = d.decision_json?.meta?.base_rates?.big_move;
          const y = d.label_json?.big_move;
          if (typeof p === "number" && typeof b === "number" && typeof y === "boolean") {
            mb.push((p - (y ? 1 : 0)) ** 2);
            bb.push((b - (y ? 1 : 0)) ** 2);
          }
        } else if (kind === "return_distribution") {
          const probs = d.parsed_json?.return_distribution?.probs;
          const base = d.decision_json?.meta?.base_rates?.return_distribution;
          const k = d.label_json?.return_bin;
          if (probs && base && typeof k === "number" && k >= 0 && k < RETURN_BIN_IDS.length) {
            let cdfM = 0, cdfB = 0, rpsM = 0, rpsB = 0;
            for (let i = 0; i < RETURN_BIN_IDS.length; i++) {
              cdfM += probs[RETURN_BIN_IDS[i]] ?? 0;
              cdfB += base[RETURN_BIN_IDS[i]] ?? 0;
              const o = i >= k ? 1 : 0;
              rpsM += (cdfM - o) ** 2;
              rpsB += (cdfB - o) ** 2;
            }
            mb.push(rpsM / 6);
            bb.push(rpsB / 6);
          }
        }
      }
      const n = arr.length;
      if (!mb.length) {
        return { independent_windows: n, skill: null, ci90: [null, null] as [number | null, number | null], verdict: "not enough data", brier_model: null, brier_base: null };
      }
      const bm = mb.reduce((a, c) => a + c, 0) / mb.length;
      const bbase = bb.reduce((a, c) => a + c, 0) / bb.length;
      const skill = bbase > 0 ? roundTo(1 - bm / bbase, 4) : null;
      const ci90 = bootstrapSkillCi90(mb, bb);
      let verdict = "not enough data";
      if (n >= 10 && ci90[0] != null && ci90[1] != null) {
        if (ci90[0] > 0) verdict = "skill";
        else if (ci90[1] < 0) verdict = "no skill";
        else verdict = "undecided";
      }
      return { independent_windows: n, skill, ci90, verdict, brier_model: roundTo(bm, 4), brier_base: roundTo(bbase, 4) };
    };

    const overall = {
      bracket: skillBlock(ind, "bracket"),
      direction: skillBlock(ind, "direction"),
      big_move: skillBlock(ind, "big_move"),
      return_distribution: skillBlock(ind, "return_distribution"),
    };

    const perSymbol: Record<string, any> = {};
    const validated: Record<string, { ok: boolean; why: string }> = {};
    for (const sym of new Set(ind.map((d) => d.symbol))) {
      const symInd = ind.filter((d) => d.symbol === sym);
      const blk = skillBlock(symInd, "bracket");
      perSymbol[sym] = {
        bracket: blk,
        direction: skillBlock(symInd, "direction"),
        big_move: skillBlock(symInd, "big_move"),
        return_distribution: skillBlock(symInd, "return_distribution"),
      };
      validated[sym] = blk.independent_windows < 20
        ? { ok: false, why: `only ${blk.independent_windows} independent windows (need 20)` }
        : blk.ci90[0] != null && blk.ci90[0] > 0
          ? { ok: true, why: "90% CI > 0" }
          : { ok: false, why: "90% CI includes 0" };
    }

    const decById = new Map<number, DecisionRecord>(this.decisions.map((d) => [d.id, d]));
    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const filteredTrades = this.trades.filter((t) => {
      if (filters.runId && t.run_id !== filters.runId) return false;
      if (filters.model || filters.tf) {
        const d = t.decision_id ? decById.get(t.decision_id) : undefined;
        const r = runById.get(t.run_id);
        const tf = d?.decision_tf ?? t.decision_tf ?? r?.decision_tf ?? null;
        const model = d?.model_provider ?? t.model_provider ?? r?.model_provider ?? null;
        if (filters.model && model !== filters.model) return false;
        if (filters.tf && tf !== filters.tf) return false;
      }
      return true;
    });
    const closedTrades = filteredTrades.filter((t) => t.status === "closed");

    const buildGroups = (keys: (string | number)[], keyFn: (d: DecisionRecord) => (string | number)[], tradeKeyFn: (t: TradeRecord, d?: DecisionRecord) => (string | number)[]) => {
      const map = new Map<string | number, { decs: DecisionRecord[]; trades: TradeRecord[] }>();
      for (const k of keys) map.set(k, { decs: [], trades: [] });
      for (const d of ind) {
        for (const k of keyFn(d)) {
          if (!map.has(k)) map.set(k, { decs: [], trades: [] });
          map.get(k)!.decs.push(d);
        }
      }
      for (const t of closedTrades) {
        const d = t.decision_id ? decById.get(t.decision_id) : undefined;
        for (const k of tradeKeyFn(t, d)) {
          if (!map.has(k)) map.set(k, { decs: [], trades: [] });
          map.get(k)!.trades.push(t);
        }
      }
      return Array.from(map.entries()).map(([key, grp]) => {
        const sb = skillBlock(grp.decs, "bracket");
        const sideRs = grp.decs.map((d) => this.scoreDecisionSideR(d).r).filter((x): x is number => typeof x === "number");
        const fins = grp.trades.map((t) => computeTradeFinancials(t));
        const tPnls = fins.map((f) => f.net_pnl_usdt);
        const tRs = fins.map((f) => f.net_r_multiple).filter((x): x is number => typeof x === "number");
        const tWins = tPnls.filter((p) => p > 0).length;
        return {
          key,
          independent_windows: grp.decs.length,
          bracket_skill: sb.skill,
          model_side_mean_r: sideRs.length ? roundTo(sideRs.reduce((a, b) => a + b, 0) / sideRs.length, 3) : null,
          trades: grp.trades.length,
          trade_pnl: grp.trades.length ? roundTo(tPnls.reduce((a, b) => a + b, 0), 2) : 0,
          trade_win_rate: grp.trades.length ? roundTo(tWins / grp.trades.length, 3) : null,
          trade_avg_r: tRs.length ? roundTo(tRs.reduce((a, b) => a + b, 0) / tRs.length, 2) : null,
        };
      });
    };

    const byHour = buildGroups(
      Array.from({ length: 24 }, (_, h) => h),
      (d) => [new Date(d.ts * 1000).getUTCHours()],
      (t) => [new Date(t.opened_ts * 1000).getUTCHours()]
    );
    const bySession = buildGroups(
      ["asia", "europe", "us", "late_us"],
      (d) => [sessionOf(new Date(d.ts * 1000).getUTCHours())],
      (t) => [sessionOf(new Date(t.opened_ts * 1000).getUTCHours())]
    );
    const byRegime = buildGroups(
      [],
      (d) => [d.decision_json?.regime || "unknown"],
      (_t, d) => (d?.decision_json?.regime ? [d.decision_json.regime] : [])
    );
    const byEvent = buildGroups(
      [],
      (d) => (d.decision_json?.events?.length ? d.decision_json.events : ["none"]),
      (_t, d) => (d?.decision_json?.events?.length ? d.decision_json.events : [])
    );
    const byStrategy = buildGroups(
      [],
      (d) => [d.decision_json?.strategy_id || "trend-momentum-v1"],
      (t, d) => [t.strategy_id || d?.decision_json?.strategy_id || "trend-momentum-v1"]
    );

    // Drift tracking (one-sided Page-Hinkley cumulative sum + rolling 30-window skill)
    const driftFor = (kind: "bracket" | "direction" | "big_move") => {
      const rolling: (number | null)[] = [];
      const win = Math.min(30, ind.length);
      if (ind.length >= 10) {
        const step = Math.max(1, Math.floor((ind.length - win) / 20));
        for (let i = win; i <= ind.length; i += step) {
          const sk = skillBlock(ind.slice(Math.max(0, i - win), i), kind).skill;
          rolling.push(sk);
        }
      }
      const valid = rolling.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
      const recent = valid.length ? valid[valid.length - 1] : overall[kind].skill;
      const threshold = 0.25;
      const delta = 0.05;
      let ph = 0;
      if (valid.length >= 2) {
        let mean = valid[0];
        let cum = 0;
        let maxPh = 0;
        for (let i = 1; i < valid.length; i++) {
          const x = valid[i];
          mean += (x - mean) / (i + 1);
          cum = Math.max(0, cum + (mean - x - delta));
          if (cum > maxPh) maxPh = cum;
        }
        ph = roundTo(maxPh, 3);
      } else if (recent != null && recent < -delta) {
        ph = roundTo(Math.max(0, -(recent + delta)), 3);
      }
      return { rolling_skill: rolling, recent_skill: recent, ph, threshold, alarm: ph >= threshold && ind.length >= 20 };
    };
    const drB = driftFor("bracket"), drD = driftFor("direction"), drM = driftFor("big_move");
    const alarmQuestions = [
      ...(drB.alarm ? ["bracket"] : []),
      ...(drD.alarm ? ["direction"] : []),
      ...(drM.alarm ? ["big_move"] : []),
    ];

    // Edge vs execution cost
    const fallbackCosts = computeCosts(this.s);
    const edgeSet = (arr: DecisionRecord[]) => {
      const rs: number[] = [];
      const grossRs: number[] = [];
      const bps: number[] = [];
      const costBps: number[] = [];
      for (const d of arr) {
        const { r } = this.scoreDecisionSideR(d);
        if (r == null) continue;
        const costsD = d.decision_json?.meta?.costs || fallbackCosts;
        const costBp = costsD.round_trip_bp ?? fallbackCosts.round_trip_bp;
        const sl = d.sl_bp || 40;
        const grossR = r + costBp / sl;
        rs.push(r);
        grossRs.push(grossR);
        bps.push(grossR * sl);
        costBps.push(costBp);
      }
      if (!rs.length) return { n: 0, gross_edge_bp: null, cost_bp: fallbackCosts.round_trip_bp, net_bp: null, gross_edge_r: null, net_r: null };
      const grossBp = bps.reduce((a, b) => a + b, 0) / bps.length;
      const costBpMean = costBps.reduce((a, b) => a + b, 0) / costBps.length;
      const netR = rs.reduce((a, b) => a + b, 0) / rs.length;
      const grossRMean = grossRs.reduce((a, b) => a + b, 0) / grossRs.length;
      return {
        n: rs.length,
        gross_edge_bp: roundTo(grossBp, 2),
        cost_bp: roundTo(costBpMean, 2),
        net_bp: roundTo(grossBp - costBpMean, 2),
        gross_edge_r: roundTo(grossRMean, 3),
        net_r: roundTo(netR, 3),
      };
    };

    const wfFolds: any[] = [];
    if (ind.length >= 40) {
      const kFolds = 4;
      const chunk = Math.floor(ind.length / (kFolds + 1));
      for (let f = 1; f <= kFolds; f++) {
        const train = ind.slice(0, f * chunk);
        const test = ind.slice(f * chunk, (f + 1) * chunk);
        const foldFit = this.fitWeightFor(train, "bracket");
        const wTrain = train.length >= 10 ? foldFit.bestW : 0.5;
        const mb: number[] = [];
        const bb: number[] = [];
        const pRs: number[] = [];
        const baseRs: number[] = [];
        for (const d of test) {
          const costsD = d.decision_json?.meta?.costs || fallbackCosts;
          let bestBlendEv = -99, bestBlendSide: "long" | "short" = "long";
          let bestBaseEv = -99, bestBaseSide: "long" | "short" = "long";
          for (const q of ["long_bracket", "short_bracket"] as const) {
            const side = q === "long_bracket" ? "long" : "short";
            const p = d.parsed_json?.[q]?.probs;
            const b = d.decision_json?.meta?.base_rates?.[q];
            const k = BRACKET_IDS.indexOf(d.label_json?.[q]);
            if (p && b && k >= 0) {
              const blended = {
                target_first: wTrain * (p.target_first ?? 0) + (1 - wTrain) * (b.target_first ?? 0),
                stop_first: wTrain * (p.stop_first ?? 0) + (1 - wTrain) * (b.stop_first ?? 0),
                neither: wTrain * (p.neither ?? 0) + (1 - wTrain) * (b.neither ?? 0),
              };
              mb.push(brierVec(BRACKET_IDS.map((id) => blended[id as keyof typeof blended] ?? 0), k));
              bb.push(brierVec(BRACKET_IDS.map((id) => b[id] ?? 0), k));
              const evBlend = bracketEv(blended, d.sl_bp || 40, d.tp_bp || 60, costsD);
              const evBase = bracketEv(b, d.sl_bp || 40, d.tp_bp || 60, costsD);
              if (evBlend > bestBlendEv) { bestBlendEv = evBlend; bestBlendSide = side; }
              if (evBase > bestBaseEv) { bestBaseEv = evBase; bestBaseSide = side; }
            }
          }
          if (bestBlendEv >= this.s.min_edge_r) {
            const r = d.label_json?.[`${bestBlendSide}_r`];
            if (typeof r === "number") pRs.push(r);
          }
          if (bestBaseEv >= this.s.min_edge_r) {
            const r = d.label_json?.[`${bestBaseSide}_r`];
            if (typeof r === "number") baseRs.push(r);
          }
        }
        const bmSum = mb.reduce((a, b) => a + b, 0);
        const bbSum = bb.reduce((a, b) => a + b, 0);
        const oosSkill = bbSum > 0 ? roundTo(1 - bmSum / bbSum, 4) : null;
        wfFolds.push({
          fold: f,
          train_windows: train.length,
          test_windows: test.length,
          weight_model: wTrain,
          oos_bracket_skill: oosSkill,
          policy_trades: pRs.length,
          policy_mean_r: pRs.length ? roundTo(pRs.reduce((a, b) => a + b, 0) / pRs.length, 3) : null,
          base_only_trades: baseRs.length,
          base_only_mean_r: baseRs.length ? roundTo(baseRs.reduce((a, b) => a + b, 0) / baseRs.length, 3) : null,
        });
      }
    }

    const entrySlips = filteredTrades.map((t) => t.entry_slip_bp).filter((x): x is number => typeof x === "number");
    const stopSlips = closedTrades.filter((t) => t.close_reason === "stop").map((t) => t.exit_slip_bp).filter((x): x is number => typeof x === "number");
    const feeBps = closedTrades.filter((t) => t.notional > 0).map((t) => (t.fees / t.notional) * 10000);
    const entryLatencies = filteredTrades.map((t) => t.entry_latency_ms).filter((x): x is number => typeof x === "number");
    const makerOrders = filteredTrades.filter((t) => t.entry_mode === "maker");
    const makerResolved = makerOrders.filter((t) => t.status !== "opening");
    const makerFilled = makerResolved.filter((t) => t.status === "open" || t.status === "closed");
    const makerWaits = makerFilled.map((t) => t.entry_wait_ms).filter((x): x is number => typeof x === "number");
    const makerMissedRs = makerOrders
      .filter((t) => t.status === "unfilled" && t.decision_id)
      .map((t) => {
        const d = decById.get(t.decision_id!);
        const r = d?.label_json?.[`${t.side}_r`];
        return typeof r === "number" ? r : null;
      })
      .filter((x): x is number => x !== null);

    const validationResult = {
      decisions: decs.length,
      labelled: lab.length,
      independent_windows: ind.length,
      method: "independent windows: per symbol, a decision counts only if it starts after the previous counted one's horizon ends",
      overall,
      per_symbol: perSymbol,
      validated,
      by_hour_utc: byHour,
      by_session: bySession,
      by_regime: byRegime,
      by_event: byEvent,
      by_strategy: byStrategy,
      drift: {
        alarm: alarmQuestions.length > 0,
        questions: alarmQuestions,
        bracket: drB,
        direction: drD,
        big_move: drM,
      },
      walk_forward: {
        oos_bracket_skill: (() => {
          const valid = wfFolds.map((f) => f.oos_bracket_skill).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
          return valid.length ? roundTo(valid.reduce((a, b) => a + b, 0) / valid.length, 3) : null;
        })(),
        folds: wfFolds,
        note: wfFolds.length ? undefined : "Needs at least 40 independent windows for walk-forward folds",
      },
      edge_vs_cost: {
        model_side_all_bars: edgeSet(lab),
        strict_signals: edgeSet(lab.filter((d) => d.decision_json?.strict_action && d.decision_json.strict_action !== "flat")),
      },
      execution: {
        trades: filteredTrades.length,
        closed: closedTrades.length,
        implementation_shortfall_bp: distStats(entrySlips),
        entry_slip_vs_testnet_bp: distStats(entrySlips),
        stop_exit_slip_bp: distStats(stopSlips),
        fees_bp: distStats(feeBps),
        impact_proxy_bp: null,
        markout_bp_after_entry: {},
        maker: {
          orders: makerOrders.length,
          filled: makerFilled.length,
          fill_rate: makerResolved.length ? roundTo(makerFilled.length / makerResolved.length, 3) : null,
          wait_ms: makerWaits.length ? distStats(makerWaits) : null,
          missed_trades: makerOrders.filter((t) => t.status === "unfilled").length,
          missed_mean_r: makerMissedRs.length ? roundTo(makerMissedRs.reduce((a, b) => a + b, 0) / makerMissedRs.length, 3) : null,
        },
        entry_latency_ms: distStats(entryLatencies),
      },
      filters: { run: filters.runId ?? null, model: filters.model ?? null, tf: filters.tf ?? null },
      live_cost_model: { target_bp: fallbackCosts.target_bp, stop_bp: fallbackCosts.stop_bp, time_bp: fallbackCosts.neither_bp, entry_mode: this.s.entry_mode },
      setup_quality_calibration: this.getSetupQualityCalibration(),
      regime_hurdles: Array.from(
        new Set(lab.map((d) => String(d.decision_json?.regime || "").toLowerCase()).filter(Boolean))
      ).map((reg) => this.getRegimeEdgeAdjustment(reg)),
      calibration: {
        weights: this.calibrator.weights,
        overrides: this.calibrator.overrides,
        report: {
          bracket: {
            independent_windows: overall.bracket.independent_windows,
            brier_model: overall.bracket.brier_model,
            brier_base_rates: overall.bracket.brier_base,
            kairos_skill_vs_base: overall.bracket.skill,
            weights: this.calibrator.weights.bracket,
            fitted: overall.bracket.independent_windows >= 30,
          },
          direction: {
            independent_windows: overall.direction.independent_windows,
            brier_model: overall.direction.brier_model,
            brier_base_rates: overall.direction.brier_base,
            kairos_skill_vs_base: overall.direction.skill,
            weights: this.calibrator.weights.direction,
            fitted: overall.direction.independent_windows >= 30,
          },
          big_move: {
            independent_windows: overall.big_move.independent_windows,
            brier_model: overall.big_move.brier_model,
            brier_base_rates: overall.big_move.brier_base,
            kairos_skill_vs_base: overall.big_move.skill,
            weights: this.calibrator.weights.big_move,
            fitted: overall.big_move.independent_windows >= 30,
          },
        },
      },
      strategies: this.adaptiveStrategy.listStrategies(),
      portfolio_risk: this.getPortfolioRiskSnapshot(),
    };
    if (this.validationCache.size > 24) this.validationCache.clear();
    this.validationCache.set(cacheKey, { epoch: this.validationEpoch, result: validationResult });
    return validationResult;
  }

  getAccountingLedger(runId: number | null = null) {
    const runRec = runId != null ? this.runs.find((r) => r.id === runId) : null;
    const runById = new Map<number, RunRecord>(this.runs.map((r) => [r.id, r]));
    const scopedTrades =
      runId == null ? this.trades.filter((t) => this.isTradeOnVenue(t, this.s.venue, runById)) : this.trades;
    const livePositions = Array.isArray(this.accountState?.positions) ? this.accountState.positions : [];
    return computeAccountingLedger(
      scopedTrades,
      this.riskState?.income_ledger || [],
      livePositions,
      {
        runId,
        runStartedTs: runRec?.started_ts ?? null,
        runEndedTs: runRec?.ended_ts ?? null,
        incomeComplete: this.riskState?.income_complete ?? false,
      }
    );
  }

  getPortfolioRiskSnapshot() {
    const openTrades = this.trades
      .filter((t) => t.status === "open" || t.status === "opening")
      .map((t) => ({
        symbol: t.symbol,
        side: t.side,
        notional: Number(t.notional || (t.requested_qty || 0) * (t.entry_price || t.decision_price || 0)),
        risk_usd: Number(t.risk_usd || 0),
      }));
    const livePositions = Array.isArray(this.accountState?.positions) ? this.accountState.positions : [];
    const rawEq = this.accountState?.wallet?.equity;
    const equity = rawEq != null && Number.isFinite(Number(rawEq)) ? Math.max(0, Number(rawEq)) : 1000;
    return evaluatePortfolioRisk(openTrades, livePositions, this.store, this.s, equity);
  }

  getRegimeSnapshots() {
    const out: Record<string, RegimeDetectionResult> = {};
    for (const sym of this.s.symbols) {
      const st = this.store.state[sym];
      if (!st) continue;
      const spreadBp =
        st.bids.length && st.asks.length && st.bids[0][0] > 0 && st.asks[0][0] > 0
          ? ((st.asks[0][0] - st.bids[0][0]) / ((st.asks[0][0] + st.bids[0][0]) / 2)) * 10000
          : null;
      out[sym] = detectMarketRegime(st, this.s, { spreadBp });
    }
    return out;
  }

  refreshStrategyEvaluations(persist = true) {
    const eq = Number(this.accountState?.wallet?.equity || 0);
    return this.adaptiveStrategy.evaluateStrategies(this.trades, this.decisions, {
      persist,
      equityUsdt: Number.isFinite(eq) && eq > 0 ? eq : null,
    });
  }

  getStrategySelectionSnapshots(): Record<string, StrategySelectionResult> {
    const out: Record<string, StrategySelectionResult> = {};
    for (const [sym, res] of this.lastStrategySelections.entries()) {
      out[sym] = res;
    }
    return out;
  }

  getStrategyHealthSnapshots() {
    return this.refreshStrategyEvaluations(false).map((ev) => ({
      strategy_id: ev.strategy.strategy_id,
      version: ev.strategy.version,
      name: ev.strategy.name,
      lifecycle_state: ev.strategy.lifecycle_state,
      suspended_reason: ev.strategy.suspended_reason,
      health: ev.health,
      edge_expiration: ev.edge_expiration,
      performance_summary: ev.strategy.performance_summary,
      updated_at: ev.strategy.updated_at,
    }));
  }

  getStrategyPerformanceSnapshots() {
    const closed = this.trades.filter((t) => t.status === "closed");
    const records = this.adaptiveStrategy.listStrategies();
    const byStrategy: Record<string, any> = {};
    for (const rec of records) {
      const stratTrades = closed.filter((t) => typeof t.strategy_id === "string" && t.strategy_id === rec.strategy_id);
      let wins = 0;
      let netPnl = 0;
      let grossPnl = 0;
      let commissions = 0;
      let funding = 0;
      const rVals: number[] = [];
      for (const t of stratTrades) {
        const fin = computeTradeFinancials(t);
        netPnl += fin.net_pnl_usdt;
        grossPnl += fin.gross_pnl_usdt;
        commissions += fin.commissions_usdt;
        funding += fin.funding_usdt;
        if (fin.net_pnl_usdt > 0) wins++;
        if (fin.net_r_multiple != null && Number.isFinite(fin.net_r_multiple)) rVals.push(fin.net_r_multiple);
      }
      byStrategy[rec.strategy_id] = {
        strategy_id: rec.strategy_id,
        version: rec.version,
        name: rec.name,
        lifecycle_state: rec.lifecycle_state,
        closed_trades: stratTrades.length,
        win_rate: stratTrades.length > 0 ? roundTo(wins / stratTrades.length, 3) : null,
        expectancy_r: rVals.length > 0 ? roundTo(rVals.reduce((a, b) => a + b, 0) / rVals.length, 3) : null,
        gross_pnl_usdt: stratTrades.length > 0 ? roundTo(grossPnl, 2) : null,
        commissions_usdt: stratTrades.length > 0 ? roundTo(commissions, 2) : null,
        funding_usdt: stratTrades.length > 0 ? roundTo(funding, 2) : null,
        net_pnl_usdt: stratTrades.length > 0 ? roundTo(netPnl, 2) : null,
        performance_summary: rec.performance_summary,
      };
    }
    const unattributedClosed = closed.filter((t) => !t.strategy_id || !String(t.strategy_id).trim()).length;
    return {
      strategies: Object.values(byStrategy),
      unattributed_closed_trades: unattributedClosed,
      total_closed_trades: closed.length,
    };
  }

  setAdaptiveStrategyMode(mode: "auto" | "pinned", pinnedStrategyId?: string | null) {
    if (mode !== "auto" && mode !== "pinned") {
      throw new Error('mode must be "auto" or "pinned"');
    }
    const cleanMode = mode;
    const strategies = this.adaptiveStrategy.listStrategies();
    const cleanPin = (pinnedStrategyId || "").trim();
    if (cleanMode === "pinned") {
      if (!cleanPin) throw new Error("pinned_strategy_id is required when mode is pinned");
      const found = strategies.find((r) => r.strategy_id === cleanPin);
      if (!found) throw new Error(`Unknown strategy_id: ${cleanPin}`);
    }
    this.s.adaptive_strategy_mode = cleanMode;
    this.s.pinned_strategy_id = cleanPin;
    saveEnv({
      CTB_ADAPTIVE_STRATEGY_MODE: cleanMode,
      CTB_PINNED_STRATEGY_ID: cleanPin,
    });
    this.validationEpoch++;
    this.revalidateActiveSignals(`adaptive_strategy_mode:${cleanMode}`);
    this.emit("event", this.recordEvent("info", "strategy", `Adaptive strategy mode: ${cleanMode}${cleanPin ? ` (${cleanPin})` : ""}`));
    this.emit("settings", { adaptive_strategy_mode: cleanMode, pinned_strategy_id: cleanPin });
    return {
      adaptive_strategy_mode: cleanMode,
      pinned_strategy_id: cleanPin,
      strategies: this.adaptiveStrategy.listStrategies(),
    };
  }

  runsList() {
    const out = this.runs.map((r) => {
      const m = this.computeMetrics({ runId: r.id });
      const openTrades = this.trades.filter((t) => t.run_id === r.id && (t.status === "open" || t.status === "opening" || t.order_state === "uncertain")).length;
      return {
        ...r,
        current: r.ended_ts == null,
        open_trades: openTrades,
        decisions: m.ops.requests,
        errors: m.ops.error_count,
        labelled: m.labelled,
        latency_p50_ms: m.ops.latency_ms_p50,
        closed: m.trading.closed,
        gross_pnl: m.trading.gross_pnl_usdt,
        commissions: m.trading.commissions_usdt,
        funding: m.trading.funding_usdt,
        net_pnl: m.trading.net_pnl_usdt,
        fees: m.trading.fees_usdt,
        win_rate: m.trading.win_rate,
        avg_r: m.trading.avg_r,
        profit_factor: m.trading.profit_factor,
        max_dd: m.trading.max_drawdown_usdt,
        entry_slip_bp: m.trading.execution?.entry_slip_bp?.mean ?? null,
        stop_slip_bp: m.trading.execution?.stop_exit_slip_bp?.mean ?? null,
        by_side: m.trading.by_side,
        attempts: m.trading.attempts_by_status,
        strict_n: m.edge.strict_signals_n,
        strict_r: m.edge.strict_signals_mean_r,
        explore_n: m.edge.exploration_signals_n,
        explore_r: m.edge.exploration_signals_mean_r,
        skill_long: m.model_quality.long_bracket?.skill_vs_climatology ?? null,
        skill_short: m.model_quality.short_bracket?.skill_vs_climatology ?? null,
      };
    });
    const om = this.computeMetrics({});
    const overall = {
      id: null,
      name: "Overall",
      started_ts: out[0]?.started_ts ?? this.started_at,
      ended_ts: null,
      open_trades: this.trades.filter((t) => t.status === "open" || t.status === "opening").length,
      decisions: om.ops.requests,
      errors: om.ops.error_count,
      labelled: om.labelled,
      latency_p50_ms: om.ops.latency_ms_p50,
      closed: om.trading.closed,
      gross_pnl: om.trading.gross_pnl_usdt,
      commissions: om.trading.commissions_usdt,
      funding: om.trading.funding_usdt,
      net_pnl: om.trading.net_pnl_usdt,
      fees: om.trading.fees_usdt,
      win_rate: om.trading.win_rate,
      avg_r: om.trading.avg_r,
      profit_factor: om.trading.profit_factor,
      max_dd: om.trading.max_drawdown_usdt,
      entry_slip_bp: om.trading.execution?.entry_slip_bp?.mean ?? null,
      stop_slip_bp: om.trading.execution?.stop_exit_slip_bp?.mean ?? null,
      strict_n: om.edge.strict_signals_n,
      strict_r: om.edge.strict_signals_mean_r,
      explore_n: om.edge.exploration_signals_n,
      explore_r: om.edge.exploration_signals_mean_r,
      skill_long: om.model_quality.long_bracket?.skill_vs_climatology ?? null,
      skill_short: om.model_quality.short_bracket?.skill_vs_climatology ?? null,
    };
    return { runs: out, overall };
  }

  renderReport(
    modelOrFilters?: string | null | { symbol?: string | null; sinceTs?: number | null; tf?: string | null; qset?: string | null; runId?: number | null; model?: string | null },
    runId?: number | null
  ): string {
    const filters =
      modelOrFilters && typeof modelOrFilters === "object"
        ? modelOrFilters
        : { model: modelOrFilters ?? null, runId: runId ?? null };
    const m = this.computeMetrics(filters);
    const mq = m.model_quality;
    const rows = [mq.long_bracket, mq.short_bracket, mq.return_distribution, mq.direction, mq.big_move, mq.mean_reversion].filter((r: any) => r && r.n > 0);
    const filterParts = [
      filters.symbol ? `symbol=${filters.symbol}` : null,
      filters.tf ? `tf=${filters.tf}m` : null,
      filters.runId ? `run=#${filters.runId}` : null,
      filters.qset ? `qset=${filters.qset}` : null,
      filters.model ? `model=${filters.model}` : null,
    ].filter(Boolean);

    return [
      `# AI Harness Evaluation Report`,
      ``,
      `- **Venue**: ${this.s.venue_spec.label}`,
      `- **Model**: ${filters.model ? (filters.model === this.s.model_provider ? `${this.s.model_spec.label} (${this.s.getModelId()})` : filters.model) : `All models (active: ${this.s.model_spec.label} / ${this.s.getModelId()})`}`,
      `- **Timeframe**: ${filters.tf ? (filters.tf === this.s.decision_tf ? `${filters.tf}m (horizon ${this.s.horizon_bars * this.s.decision_tf_minutes}m)` : `${filters.tf}m`) : `All timeframes (active: ${this.s.decision_tf}m, horizon ${this.s.horizon_bars * this.s.decision_tf_minutes}m)`}`,
      ...(filterParts.length ? [`- **Filters**: ${filterParts.join(" · ")}`] : []),
      `- **Decisions**: ${m.ops.requests} (${m.ops.ok} ok, ${m.labelled} labelled, ${m.pending_labels} pending)`,
      `- **Edge**: ρ(EV, R) = ${m.edge.spearman_ev_vs_realised_r ?? "—"} · Strict ${m.edge.strict_signals_n} (${m.edge.strict_signals_mean_r ?? "—"}R) · Explore ${m.edge.exploration_signals_n} (${m.edge.exploration_signals_mean_r ?? "—"}R)`,
      `- **Closed Trades**: ${m.trading.closed} | Net PnL: ${m.trading.net_pnl_usdt} USDT | Win Rate: ${m.trading.win_rate != null ? `${Math.round(m.trading.win_rate * 100)}%` : "—"}`,
      ...(rows.length
        ? [
            ``,
            `## Question Scores`,
            `| Question | n | Score | Climatology | Skill |`,
            `| --- | ---: | ---: | ---: | ---: |`,
            ...rows.map((r: any) => {
              const sc = "rps" in r ? r.rps : r.brier;
              const cl = "rps_climatology" in r ? r.rps_climatology : r.brier_climatology;
              return `| ${r.name} | ${r.n} | ${sc ?? "—"} | ${cl ?? "—"} | ${r.skill_vs_climatology ?? "—"} |`;
            }),
          ]
        : []),
      ``,
      `## Findings`,
      ...m.observations.map((o) => `- ${o}`),
    ].join("\n");
  }
}
