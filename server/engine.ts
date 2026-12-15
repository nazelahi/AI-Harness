import {
  BinancePrivateClient,
  BinancePrivateStream,
  formatStep,
  generateClientOrderId,
  parseInstrumentFilters,
  type InstrumentFilters,
  type PrivateStreamHealth,
} from "./binancePrivate.ts";
import { BinancePublicFeed } from "./binancePublic.ts";
import { MODELS, STRATEGY_CHOICES, STRATEGY_ENV_MAP, Settings, binanceKeyEnvNames, saveEnv, type VenueName } from "./config.ts";
import { ContextFeed } from "./contextFeed.ts";
import { StatePersistence, type PersistedEngineState } from "./persistence.ts";
import { redactSecrets } from "./secrets.ts";
import {
  ModelClient,
  RateBudget,
  mirrorState,
  parseSystemOneResponse,
  symmetrizeParsed,
  type ParsedAnswer,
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
  normalizeProbs,
  returnBinEdgesPct,
  sessionOf,
  tfBlock,
} from "./quant.ts";
import { MarketStore, type Bar } from "./store.ts";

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
  entry_wait_ms: number | null;
  entry_latency_ms: number | null;
  order_id?: string | null;
  client_order_id?: string | null;
  sl_order_id?: string | null;
  tp_order_id?: string | null;
  be_moved?: boolean;
  horizon_min?: number;
  horizon_ts?: number;
  exchange_sl_price?: number | null;
  reconciled?: boolean;
  protection_verified?: boolean;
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
    wallet: { equity: number; available: number; unrealized_pnl: number };
    daily_pnl: number;
    realism_adj_today: number;
    cost_realism: boolean;
    positions: any[];
    external_positions?: any[];
    open_orders: number;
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
  externalPositions: any[] = [];
  privateStream: BinancePrivateStream | null = null;
  privateStreamConnected = false;
  privateStreamHealth: PrivateStreamHealth | null = null;
  persistence: StatePersistence;
  diagnostics: DiagnosticRecord[] = [];

  private nextId = { run: 1, dec: 1, trade: 1, event: 1, reading: 1, diag: 1 };
  private timers: ReturnType<typeof setInterval>[] = [];
  private makerTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private lastDecidedBarT = new Map<string, number>();
  private backfillAbort = new Set<string>();
  private closingSymbols = new Set<string>();
  private newsQueue: any[] = [];
  private newsAnalyzing = false;
  private newsFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private execChain: Promise<void> = Promise.resolve();
  private validationEpoch = 1;
  private validationCache = new Map<string, { epoch: number; result: any }>();
  private managingTrades = false;
  private beInFlight = new Set<number>();
  private kairosActive = 0;
  private kairosWaiters: Array<() => void> = [];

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
    this.persistence = new StatePersistence(opts.persistenceDir);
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
    if (!restored) {
      this.run = this.createRun("Run 1", "Initial session");
      this.recordEvent("info", "startup", `Harness started on ${settings.venue_spec.label} (${settings.model_spec.label}, ${settings.decision_tf}m)`);
    } else {
      this.fitCalibrator();
      if (this.persistence.diagnostics.recovered_from_backup) {
        this.recordDiagnostic("persistence", "warn", `Recovered state from backup after load error: ${this.persistence.diagnostics.last_load_error}`);
      }
      this.recordEvent(
        "info",
        "restore",
        `Restored ${this.decisions.length} decisions, ${this.trades.length} trades, ${this.runs.length} runs from disk`
      );
    }

    this.feed.onBarClose.push((sym, tf, bar) => {
      if (tf === this.s.decision_tf) {
        this.updatePreview(sym);
        if (this.kairos.configured && this.budget.canTake()) {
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

  haltTrading(reason: string, category: DiagnosticRecord["category"] = "halt", symbol: string | null = null): void {
    const clean = redactSecrets(reason);
    this.haltedReason = clean;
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
      trades: this.trades.slice(0, 1000),
      events: this.events.slice(0, 400),
      news_forecasts: this.newsForecasts.slice(0, 150),
      readings: Array.from(this.readingsMap.entries()).map(([k, list]) => [k, list.slice(-1000)]),
      calibrator: this.calibrator,
    };
  }

  private restorePersistedState(): boolean {
    const snap = this.persistence.load();
    if (!snap) return false;
    try {
      if (snap.next_id) this.nextId = { ...this.nextId, ...snap.next_id };
      if (Array.isArray(snap.runs) && snap.runs.length) this.runs = snap.runs;
      if (Array.isArray(snap.decisions)) this.decisions = snap.decisions;
      if (Array.isArray(snap.trades)) this.trades = snap.trades;
      if (Array.isArray(snap.events)) this.events = snap.events;
      if (Array.isArray(snap.news_forecasts)) this.newsForecasts = snap.news_forecasts;
      if (Array.isArray(snap.readings)) {
        this.readingsMap = new Map(snap.readings);
      }
      if (snap.calibrator?.weights) {
        this.calibrator = {
          ...this.calibrator,
          ...snap.calibrator,
          weights: { ...this.calibrator.weights, ...snap.calibrator.weights },
        };
      }
      const todayKey = new Date().toISOString().slice(0, 10);
      if (snap.day_key === todayKey && snap.halted_reason) {
        this.haltedReason = snap.halted_reason;
      }
      if (!this.runs.length) return false;
      const liveRun = this.runs.find((r) => r.id === snap.current_run_id) || this.runs.find((r) => r.ended_ts == null) || this.runs[this.runs.length - 1];
      this.run = liveRun;
      // Never treat restored open/opening trades as verified until reconciled against exchange
      const pendingOpen = this.trades.filter((t) => t.status === "open" || t.status === "opening");
      if (pendingOpen.length > 0) {
        for (const t of pendingOpen) {
          t.reconciled = false;
        }
        this.reconciliationPending = true;
        this.s.trading_enabled = false;
        if (!this.haltedReason) {
          this.haltedReason = "Startup reconciliation pending: verifying persisted open positions against Binance";
        }
        this.recordDiagnostic("reconciliation", "warn", `Restored ${pendingOpen.length} open/opening trade(s); awaiting exchange reconciliation`);
      }
      // Ensure monotonic IDs
      this.nextId.run = Math.max(this.nextId.run, ...this.runs.map((r) => (r.id || 0) + 1));
      this.nextId.dec = Math.max(this.nextId.dec, ...this.decisions.map((d) => (d.id || 0) + 1));
      this.nextId.trade = Math.max(this.nextId.trade, ...this.trades.map((t) => (t.id || 0) + 1));
      this.nextId.event = Math.max(this.nextId.event, ...this.events.map((e) => (e.id || 0) + 1));
      return true;
    } catch {
      return false;
    }
  }

  private scheduleSave(immediate = false) {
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
        }
      },
      onDiagnostic: (source, msg, level = "warn") => {
        this.recordDiagnostic("ws", level === "error" ? "error" : level === "warn" ? "warn" : "info", `${source}: ${msg}`);
      },
      onWallet: (rows) => {
        const acct = rows[0];
        if (!acct || !this.accountState) return;
        const usdt = (acct.coin || []).find((c: any) => c.coin === "USDT") || {};
        this.accountState.wallet = {
          equity: Number(acct.totalEquity || usdt.equity || this.accountState.wallet.equity),
          available: Number(acct.totalAvailableBalance || usdt.availableToWithdraw || this.accountState.wallet.available),
          unrealized_pnl: Number(acct.totalPerpUPL ?? usdt.unrealisedPnl ?? this.accountState.wallet.unrealized_pnl),
        };
        this.accountState.last_sync = Date.now() / 1000;
        this.emit("account", this.accountState);
      },
      onExecution: (rows) => {
        let shouldSync = false;
        for (const ex of rows) {
          const sym = String(ex.symbol || "");
          const oid = String(ex.orderId || "");
          const cid = String(ex.clientOrderId || "");
          const cumQty = Number(ex.execQty || 0);
          const avgPx = Number(ex.execPrice || 0);
          const fee = Math.abs(Number(ex.execFee || 0));
          const closedSize = Number(ex.closedSize || 0);
          const tr = this.trades.find(
            (t) =>
              t.symbol === sym &&
              t.status === "opening" &&
              ((t.order_id && t.order_id === oid) || (t.client_order_id && t.client_order_id === cid) || !t.order_id)
          );
          if (tr && cumQty > 0) {
            tr.status = "open";
            tr.reconciled = true;
            if (avgPx > 0) tr.entry_price = avgPx;
            tr.qty = cumQty;
            tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
            tr.fees = roundTo((tr.fees || 0) + fee, 4);
            tr.entry_fee = tr.fees;
            tr.entry_wait_ms = Math.round((Date.now() / 1000 - tr.opened_ts) * 1000);
            if (tr.entry_price && tr.decision_price) {
              tr.entry_slip_bp = roundTo(((tr.side === "long" ? tr.entry_price - tr.decision_price : tr.decision_price - tr.entry_price) / tr.decision_price) * 10000, 2);
            }
            this.recordDiagnostic("order", "info", `Order ${oid} ${ex.status}: filled ${cumQty} ${sym} @ ${tr.entry_price}`, sym);
            this.emit("trade", tr);
            this.scheduleSave();
            shouldSync = true;
          } else if (closedSize > 0) {
            shouldSync = true;
          }
        }
        if (shouldSync) this.syncAccount().catch(() => {});
      },
      onOrder: (rows) => {
        for (const o of rows) {
          const st = String(o.orderStatus || "");
          if (st === "Filled" || st === "PartiallyFilled" || st === "Cancelled" || st === "Rejected" || st === "Expired") {
            const tr = this.trades.find(
              (t) =>
                ((t.order_id && t.order_id === String(o.orderId || "")) ||
                  (t.client_order_id && t.client_order_id === String(o.clientOrderId || ""))) &&
                t.status === "opening"
            );
            const cumQty = Number(o.cumExecQty || 0);
            if (tr && (st === "Cancelled" || st === "Rejected" || st === "Expired") && cumQty === 0) {
              tr.status = "unfilled";
              tr.closed_ts = Date.now() / 1000;
              tr.close_reason = st.toLowerCase();
              tr.qty = 0;
              tr.fees = 0;
              this.recordDiagnostic("order", st === "Rejected" ? "error" : "warn", `Order ${o.orderId} ${st}: ${o.rejectReason || tr.symbol}`, tr.symbol);
              this.emit("trade", tr);
              this.scheduleSave();
            } else if (tr && cumQty > 0 && (st === "Cancelled" || st === "Expired")) {
              // Partially filled before cancel/expiry -> treat filled portion as open position and ensure protective orders
              tr.status = "open";
              tr.qty = cumQty;
              if (Number(o.avgPrice) > 0) tr.entry_price = Number(o.avgPrice);
              tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
              this.recordDiagnostic("order", "warn", `Order ${o.orderId} ${st} with partial fill ${cumQty}; syncing protection`, tr.symbol);
              this.emit("trade", tr);
              this.syncAccount().catch(() => {});
            }
          }
        }
      },
      onPosition: (rows) => {
        if (!this.accountState) return;
        let syncNeeded = false;
        for (const p of rows) {
          const sym = String(p.symbol || "");
          const size = Number(p.size || 0);
          if (size <= 0 && this.trades.some((t) => t.symbol === sym && t.status === "open")) {
            syncNeeded = true;
          } else if (size > 0 && !this.trades.some((t) => t.symbol === sym && (t.status === "open" || t.status === "opening"))) {
            syncNeeded = true;
          }
        }
        if (syncNeeded) this.syncAccount().catch(() => {});
      },
    });
    this.privateStream = stream;
    void stream.start();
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
      if (this.kairos.configured && this.store.context.news.length) {
        this.analyzeLatestNews(5).catch(() => {});
      }
    }).catch(() => {});

    if (this.privateClient) {
      await this.syncAccount().catch(() => {});
      this.startPrivateStream();
    }

    this.timers.push(
      setInterval(() => {
        for (const sym of this.s.symbols) this.updatePreview(sym);
      }, 15_000)
    );

    this.timers.push(
      setInterval(() => {
        this.labelPendingDecisions();
        if (this.privateClient) this.syncAccount().catch(() => {});
      }, 15_000)
    );

    this.timers.push(
      setInterval(() => {
        this.manageOpenTrades().catch(() => {});
      }, 2_000)
    );
  }

  stop(): void {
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

  async reconcileWithExchange(
    wallet: { total: number; available: number; equity: number; unrealized_pnl: number; currency?: string },
    positions: any[],
    openOrders: any[],
    closedRows: any[]
  ): Promise<{ reconciledAny: boolean; discrepancies: string[] }> {
    const posBySym = new Map<string, any>(positions.map((p: any) => [p.symbol, p]));
    const openOrdersById = new Map<string, any>(openOrders.map((o: any) => [String(o.order_id || o.orderId || ""), o]));
    const now = Date.now() / 1000;
    const discrepancies: string[] = [];
    let reconciledAny = false;

    for (const t of this.trades) {
      if (t.status !== "open" && t.status !== "opening") continue;
      const livePos = posBySym.get(t.symbol);

      if (t.status === "opening") {
        if (livePos && livePos.size > 0) {
          if (livePos.side !== t.side) {
            const msg = `${t.symbol} side mismatch: local=${t.side}, exchange=${livePos.side}`;
            discrepancies.push(msg);
            this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
            continue;
          }
          t.status = "open";
          t.qty = livePos.size;
          if (livePos.entry_price > 0) t.entry_price = livePos.entry_price;
          t.notional = t.qty * (t.entry_price || t.decision_price);
          t.risk_usd = t.sl_price && t.entry_price ? roundTo(t.qty * Math.abs(t.entry_price - t.sl_price), 4) : t.risk_usd;
          t.reconciled = true;
          reconciledAny = true;
          this.recordDiagnostic("reconciliation", "info", `Opening trade #${t.id} ${t.symbol} confirmed open (${t.qty} @ ${t.entry_price})`, t.symbol);
        } else {
          const matchingOrd = (t.order_id && openOrdersById.get(String(t.order_id))) ||
            openOrders.find((o: any) => o.symbol === t.symbol && t.client_order_id && o.client_order_id === t.client_order_id);
          if (matchingOrd) {
            continue; // Still resting on exchange
          }
          if (now - t.opened_ts > Math.max(8, this.s.maker_wait_s + 5)) {
            const closedMatch = closedRows.find((r: any) => r.symbol === t.symbol && r.updated_ms >= t.opened_ts * 1000 - 15_000);
            if (closedMatch) {
              t.status = "closed";
              t.closed_ts = closedMatch.updated_ms / 1000;
              t.exit_price = closedMatch.exit_price || t.decision_price;
              // Keep the entry fee recorded at open; the exchange row only carries the exit leg.
              t.fees = roundTo((t.entry_fee ?? t.fees ?? 0) + (closedMatch.close_fee || 0), 4);
              t.exit_fills = closedMatch.fill_count || 1;
              t.pnl_usdt = roundTo(closedMatch.closed_pnl, 4);
              t.realized_pnl = t.pnl_usdt;
              t.r_multiple = t.risk_usd > 0 ? roundTo((t.pnl_usdt - t.fees) / t.risk_usd, 3) : null;
              t.r_mult = t.r_multiple;
              t.close_reason = "exchange";
            } else {
              t.status = "unfilled";
              t.closed_ts = now;
              t.close_reason = "exchange_not_found";
              t.qty = 0;
              t.fees = 0;
            }
            t.reconciled = true;
            reconciledAny = true;
            this.recordDiagnostic("reconciliation", "warn", `Stale opening trade #${t.id} ${t.symbol} resolved as ${t.status} (${t.close_reason})`, t.symbol);
          }
          continue;
        }
      }

      if (!livePos || livePos.size <= 0) {
        // Position no longer open on Binance: reconcile from realized closed trades — NEVER reopen
        const byOrder = (r: any) => Boolean(r.order_id) && (r.order_id === t.sl_order_id || r.order_id === t.tp_order_id);
        const row =
          closedRows.find(byOrder) ||
          closedRows.find((r: any) => r.symbol === t.symbol && r.updated_ms >= t.opened_ts * 1000 - 15_000);
        const lastPx = Number(this.store.state[t.symbol]?.ticker?.lastPrice || t.entry_price || t.decision_price);
        t.status = "closed";
        t.closed_ts = row?.updated_ms ? row.updated_ms / 1000 : now;
        t.exit_price = row?.exit_price || lastPx;
        t.fees = row ? roundTo((t.entry_fee ?? t.fees ?? 0) + (row.close_fee || 0), 4) : t.fees;
        t.exit_fills = row?.fill_count || 1;
        t.pnl_usdt = row ? roundTo(row.closed_pnl, 4) : t.pnl_usdt ?? 0;
        t.realized_pnl = t.pnl_usdt;
        t.r_multiple = t.risk_usd > 0 ? roundTo((t.pnl_usdt - t.fees) / t.risk_usd, 3) : null;
        t.r_mult = t.r_multiple;
        if (row && row.order_id && t.tp_order_id && row.order_id === t.tp_order_id) {
          t.close_reason = "target";
        } else if (row && row.order_id && t.sl_order_id && row.order_id === t.sl_order_id) {
          t.close_reason = "stop";
        } else if (t.tp_price && t.exit_price && Math.abs(t.exit_price - t.tp_price) / t.tp_price < 0.002) {
          t.close_reason = "target";
        } else if (t.sl_price && t.exit_price && Math.abs(t.exit_price - t.sl_price) / t.sl_price < 0.002) {
          t.close_reason = "stop";
        } else {
          t.close_reason = "exchange";
        }
        t.reconciled = true;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `Position ${t.symbol} closed on exchange (${t.close_reason}, PnL ${t.pnl_usdt} USDT)`, t.symbol);
        this.emit("event", this.recordEvent("trade", "trade_close", `Position closed (${t.close_reason}) PnL ${t.pnl_usdt} USDT`, t.symbol));
        continue;
      }

      // Live position exists: compare side, qty, entry price, and protective orders
      if (t.side !== livePos.side) {
        const msg = `${t.symbol} side mismatch: local=${t.side}, exchange=${livePos.side}`;
        discrepancies.push(msg);
        this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
        continue;
      }

      if (t.qty > 0 && Math.abs(livePos.size - t.qty) / t.qty > 0.02) {
        this.recordDiagnostic(
          "reconciliation",
          "warn",
          `${t.symbol} size adjusted from ${t.qty} to live exchange qty ${livePos.size}`,
          t.symbol
        );
        t.qty = livePos.size;
        t.entry_price = livePos.entry_price || t.entry_price;
        t.notional = t.qty * (t.entry_price || t.decision_price);
        t.risk_usd = t.sl_price && t.entry_price ? roundTo(t.qty * Math.abs(t.entry_price - t.sl_price), 4) : t.risk_usd;
        reconciledAny = true;
      }

      // Sync external SL/TP edits
      if (livePos.stop_loss != null && t.exchange_sl_price != null && Math.abs(livePos.stop_loss - t.exchange_sl_price) / Math.max(1e-9, t.exchange_sl_price) > 0.0005) {
        t.exchange_sl_price = livePos.stop_loss;
        if (this.s.exit_mode !== "managed") t.sl_price = livePos.stop_loss;
        t.sl_order_id = livePos.sl_order_id || t.sl_order_id;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `${t.symbol} external SL update synced @ ${livePos.stop_loss}`, t.symbol);
      }
      if (livePos.take_profit != null && t.tp_price != null && Math.abs(livePos.take_profit - t.tp_price) / Math.max(1e-9, t.tp_price) > 0.0005) {
        t.tp_price = livePos.take_profit;
        t.tp_order_id = livePos.tp_order_id || t.tp_order_id;
        reconciledAny = true;
        this.recordDiagnostic("reconciliation", "info", `${t.symbol} external TP update synced @ ${livePos.take_profit}`, t.symbol);
      }

      // Verify or repair missing protective SL/TP orders on exchange
      const missingSl = (t.exchange_sl_price || t.sl_price) && !livePos.stop_loss;
      const missingTp = t.tp_price && !livePos.take_profit;
      if ((missingSl || missingTp) && this.privateClient && !this.closingSymbols.has(t.symbol)) {
        const filters = this.getInstrumentFilters(t.symbol);
        try {
          const repaired = await this.privateClient.placeProtectiveOrders({
            symbol: t.symbol,
            positionSide: t.side,
            stopLoss: missingSl ? (t.exchange_sl_price || t.sl_price) : null,
            takeProfit: missingTp ? t.tp_price : null,
            workingType: this.s.tpsl_trigger,
            filters,
            clientPrefix: `cb_rep${t.id}`,
          });
          if (!repaired.verified) {
            const msg = `${t.symbol} missing protective ${missingSl ? "SL" : "TP"} and repair verification failed`;
            t.protection_verified = false;
            discrepancies.push(msg);
            this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
          } else {
            if (repaired.slOrder?.order_id) t.sl_order_id = repaired.slOrder.order_id;
            if (repaired.tpOrder?.order_id) t.tp_order_id = repaired.tpOrder.order_id;
            t.protection_verified = true;
            reconciledAny = true;
            this.recordDiagnostic("reconciliation", "warn", `Repaired missing protective order(s) on ${t.symbol}`, t.symbol);
          }
        } catch (err: any) {
          const msg = `${t.symbol} missing protection repair failed: ${String(err?.message || err)}`;
          t.protection_verified = false;
          discrepancies.push(msg);
          this.recordDiagnostic("reconciliation", "critical", msg, t.symbol);
        }
      } else {
        t.protection_verified = Boolean(livePos.stop_loss || this.s.exit_mode === "managed");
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

    // Detect orphaned exchange positions not tracked by any open/opening local trade
    this.externalPositions = [];
    for (const pos of positions) {
      const tracked = this.trades.some((t) => t.symbol === pos.symbol && (t.status === "open" || t.status === "opening"));
      if (tracked) continue;
      const msg = `Exchange position on ${pos.symbol} (${pos.side} ${pos.size} @ ${pos.entry_price}) is not managed by the bot`;
      this.externalPositions.push({
        symbol: pos.symbol,
        side: pos.side,
        size: pos.size,
        entry: pos.entry_price,
        mark: pos.mark_price,
        upnl: pos.unrealised_pnl,
      });
      const hasStop = Boolean(pos.stop_loss);
      if (!hasStop || this.reconciliationPending) {
        // No stop of its own, or no local record at startup: halt until it is explained.
        const critical = `Orphaned exchange position on ${pos.symbol} (${pos.side} ${pos.size} @ ${pos.entry_price})`;
        discrepancies.push(critical);
        this.recordDiagnostic("reconciliation", "critical", msg, pos.symbol);
      } else {
        // Opened by hand and protected by its own stop: show it, never trade or manage it, keep running.
        this.recordDiagnostic("reconciliation", "warn", `${msg}; it has its own stop and will not be traded or managed`, pos.symbol);
      }
    }

    if (discrepancies.length > 0) {
      this.haltTrading(`Reconciliation mismatch: ${discrepancies[0]}`, "reconciliation");
    } else if (this.reconciliationPending) {
      this.reconciliationPending = false;
      if (this.haltedReason?.startsWith("Startup reconciliation pending")) {
        this.haltedReason = null;
      }
      this.recordDiagnostic("reconciliation", "info", "Startup position reconciliation completed cleanly");
      this.emit("settings", {});
    }

    return { reconciledAny, discrepancies };
  }

  async syncAccount(): Promise<void> {
    if (!this.privateClient) {
      this.accountState = null;
      this.syncError = `no Binance ${this.s.venue} keys configured`;
      return;
    }
    try {
      const [wallet, positions, openOrders, closedRows] = await Promise.all([
        this.privateClient.getWalletBalance(),
        this.privateClient.getPositions(true),
        this.privateClient.getOpenOrders().catch(() => []),
        this.privateClient.getClosedPnl(undefined, 50).catch(() => []),
      ]);

      const { reconciledAny } = await this.reconcileWithExchange(wallet, positions, openOrders, closedRows);
      if (reconciledAny) {
        this.validationEpoch++;
        this.emit("trade", { reconciled: true });
      }

      const dayStart = Math.floor(Date.now() / 86400_000) * 86400;
      const dailyPnl = this.trades
        .filter((t) => t.closed_ts && t.closed_ts >= dayStart && t.pnl_usdt != null)
        .reduce((a, t) => a + (t.pnl_usdt || 0) - (t.fees || 0), 0);

      // Daily loss limit halt
      if (wallet.equity > 0 && dailyPnl <= -(wallet.equity * this.s.daily_loss_limit_pct) / 100 && !this.haltedReason) {
        this.haltTrading(`Daily loss limit (−${this.s.daily_loss_limit_pct}%) reached (${roundTo(dailyPnl, 2)} USDT)`, "halt");
      }

      this.accountState = {
        wallet: {
          equity: wallet.equity,
          available: wallet.available,
          unrealized_pnl: wallet.unrealized_pnl ?? 0,
        },
        daily_pnl: roundTo(dailyPnl, 2),
        realism_adj_today: 0,
        cost_realism: this.s.cost_realism,
        positions: positions.map((p: any) => ({
          symbol: p.symbol,
          side: p.side,
          size: p.size,
          upnl: roundTo(p.unrealised_pnl, 2),
          entry: p.entry_price,
          mark: p.mark_price,
          sl: p.stop_loss,
          tp: p.take_profit,
          sl_order_id: p.sl_order_id || null,
          tp_order_id: p.tp_order_id || null,
        })),
        external_positions: this.externalPositions,
        open_orders: openOrders.length,
        last_sync: Date.now() / 1000,
        private_stream: this.privateStreamConnected,
        private_stream_health: this.privateStreamHealth,
        reconciliation_pending: this.reconciliationPending,
        trading_enabled: this.s.trading_enabled,
        halted_reason: this.haltedReason,
      };
      this.syncError = null;
      this.emit("account", this.accountState);
      if (reconciledAny) this.scheduleSave();
    } catch (err: any) {
      this.syncError = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("exchange", "error", `Account sync failed: ${this.syncError}`);
    }
  }

  async setBinanceKeys(key: string, secret: string, venue: VenueName) {
    const spec = (await import("./config.ts")).VENUES[venue];
    const client = this.makePrivateClient(key, secret, spec);
    const wallet = await client.getWalletBalance();
    this.s.binance_keys[venue] = [key, secret];
    // Names come from config.ts, which is also what Settings reads on restart.
    const names = binanceKeyEnvNames(venue);
    const kEnv = names.key;
    const sEnv = names.secret;
    saveEnv({ [kEnv]: key, [sEnv]: secret });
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
    this.emit("event", this.recordEvent("info", "keys", `Custom Gemini API key saved & verified (${test.model}, ${test.latency_ms}ms)`));
    this.emit("settings", {});
    return { ok: true, latency_ms: test.latency_ms, model: test.model };
  }

  async setModel(provider: string) {
    if (!(provider in MODELS)) throw new Error(`unknown model ${provider}`);
    const openTrades = this.trades.some((t) => t.status === "open" || t.status === "opening");
    if (openTrades) throw new Error("close open bot trades before switching model");
    this.s.model_provider = provider;
    saveEnv({ CTB_MODEL_PROVIDER: provider });
    this.createRun(`Run ${this.nextId.run} (${MODELS[provider].label})`, `Switched model to ${MODELS[provider].label}`);
    this.emit("event", this.recordEvent("warn", "model", `Model switched to ${MODELS[provider].label}`));
    this.emit("settings", {});
    return { ok: true, provider, run: this.run };
  }

  async setStrategy(updates: Record<string, any>) {
    const openTrades = this.trades.some((t) => t.status === "open" || t.status === "opening");
    if (openTrades) throw new Error("close open bot trades before changing strategy");
    const envOut: Record<string, string> = {};
    const changed: Record<string, any> = {};
    const stratKeys = this.s.strategyView();
    for (const [k, raw] of Object.entries(updates)) {
      if (!(k in stratKeys)) continue;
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
      } else {
        val = String(raw).trim().toLowerCase();
        const choices = STRATEGY_CHOICES[k];
        if (choices && !choices.includes(val)) {
          throw new Error(`${k} must be one of ${choices.join(", ")}`);
        }
      }
      if (JSON.stringify(val) !== JSON.stringify(cur)) {
        (this.s as any)[k] = val;
        changed[k] = val;
        const envKey = STRATEGY_ENV_MAP[k];
        if (envKey) {
          envOut[envKey] = typeof val === "boolean" ? (val ? "1" : "0") : Array.isArray(val) ? val.join(",") : String(val);
        }
      }
    }
    if (Object.keys(changed).length) {
      saveEnv(envOut);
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
    if (!this.kairos.configured) return null;

    if (!options.manual && !forceProbe && options.barTimeMs != null) {
      if (this.lastDecidedBarT.get(symbol) === options.barTimeMs) {
        return null;
      }
      this.lastDecidedBarT.set(symbol, options.barTimeMs);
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
      const budgetRatio = this.budget.perHour > 0 ? this.budget.used() / this.budget.perHour : 0;

      if (this.s.prefilter_quiet_bars && (noEvent || regimeBlocked || wideSpread)) {
        return null;
      }
      if (budgetRatio >= 0.85 && noEvent) {
        return null;
      }
    }

    this.inflight.add(symbol);
    this.emit("settings", {});

    try {
      const questions = buildQuestions(meta.sl_bp, meta.tp_bp, meta.horizon_min);
      const reqBytes = Buffer.byteLength(JSON.stringify({ state, questions }), "utf8");

      if (!this.budget.take()) {
        throw new Error(`hourly model budget (${this.budget.perHour}/h) reached`);
      }

      const t0 = Date.now();
      const { raw, latencyMs, attempts: primaryAttempts } = await this.callKairosSystemOne(state, questions);
      const { parsed: origParsed, issues } = parseSystemOneResponse(raw, questions);

      const preEvL = origParsed.long_bracket?.probs ? bracketEv(origParsed.long_bracket.probs, meta.sl_bp, meta.tp_bp, meta.costs) : -99;
      const preEvS = origParsed.short_bracket?.probs ? bracketEv(origParsed.short_bracket.probs, meta.sl_bp, meta.tp_bp, meta.costs) : -99;
      const nearActionable = Math.max(preEvL, preEvS) >= this.s.min_edge_r - 0.25;
      const budgetHealthy = this.budget.perHour > 0 ? this.budget.used() / this.budget.perHour < 0.75 : true;

      let usedParsed = origParsed;
      let symmetrized = false;
      let mirrorAgree: boolean | null = null;
      let mirParsedForProbe: Record<string, ParsedAnswer> | null = null;
      let totalAttempts = primaryAttempts;
      if (this.s.symmetrize && (forceProbe || options.manual || nearActionable || budgetHealthy) && this.budget.take()) {
        try {
          const mState = mirrorState(state);
          const { raw: mRaw, attempts: mirAttempts } = await this.callKairosSystemOne(mState, questions);
          totalAttempts += mirAttempts;
          const { parsed: mParsed } = parseSystemOneResponse(mRaw, questions);
          mirParsedForProbe = mParsed;
          usedParsed = symmetrizeParsed(origParsed, mParsed);
          symmetrized = true;
          const origUp = (origParsed.direction?.p ?? 0.5) >= 0.5;
          const mirDown = (1 - (mParsed.direction?.p ?? 0.5)) >= 0.5;
          mirrorAgree = origUp === mirDown;
        } catch {
          // fallback to unsymmetrized
        }
      }

      const costs = meta.costs;
      const lbRaw = origParsed.long_bracket?.probs;
      const sbRaw = origParsed.short_bracket?.probs;
      const lbUsed = usedParsed.long_bracket?.probs;
      const sbUsed = usedParsed.short_bracket?.probs;
      const base = meta.base_rates;

      const evLongRaw = lbRaw ? bracketEv(lbRaw, meta.sl_bp, meta.tp_bp, costs) : null;
      const evShortRaw = sbRaw ? bracketEv(sbRaw, meta.sl_bp, meta.tp_bp, costs) : null;
      const evLongBase = base?.long_bracket ? bracketEv(base.long_bracket, meta.sl_bp, meta.tp_bp, costs) : null;
      const evShortBase = base?.short_bracket ? bracketEv(base.short_bracket, meta.sl_bp, meta.tp_bp, costs) : null;

      // Apply calibration weights (zeroing weight on drift alarm if drift_action === "base")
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

      const lbCal = blendBracket(lbUsed, base?.long_bracket);
      const sbCal = blendBracket(sbUsed, base?.short_bracket);
      const evLong = lbCal ? bracketEv(lbCal, meta.sl_bp, meta.tp_bp, costs) : evLongRaw;
      const evShort = sbCal ? bracketEv(sbCal, meta.sl_bp, meta.tp_bp, costs) : evShortRaw;

      const setupQ = usedParsed.setup_quality?.score ?? 0;
      const pUpRaw = origParsed.direction?.p ?? 0.5;
      const pUpUsed = usedParsed.direction?.p ?? 0.5;
      const pUp = base?.direction_up != null ? wDir * pUpUsed + (1 - wDir) * base.direction_up : pUpUsed;
      const pBigRaw = usedParsed.big_move?.p ?? null;
      const pBigBase = base?.big_move ?? null;
      const pBig = pBigRaw != null && pBigBase != null ? wBig * pBigRaw + (1 - wBig) * pBigBase : pBigRaw;

      let expMoveInD: number | null = null;
      if (usedParsed.return_distribution?.probs) {
        const mids = binMidpointsR(meta.sl_bp, meta.tp_bp);
        expMoveInD = RETURN_BIN_IDS.reduce((acc, id, idx) => acc + (usedParsed.return_distribution!.probs![id] ?? 0) * mids[idx], 0);
      }

      // Direction selection
      const modelPreferred: "long" | "short" = (evLong ?? -99) >= (evShort ?? -99) ? "long" : "short";
      const flowPreferred: "long" | "short" | null = meta.flow_score > 0.02 ? "long" : meta.flow_score < -0.02 ? "short" : null;
      let candidateSide: "long" | "short" = modelPreferred;
      const reasons: string[] = [];

      if (this.s.direction_source === "flow") {
        if (!flowPreferred) reasons.push("neutral order flow");
        else candidateSide = flowPreferred;
      } else if (this.s.direction_source === "agree") {
        if (!flowPreferred || flowPreferred !== modelPreferred) {
          reasons.push(`model (${modelPreferred}) & flow (${flowPreferred || "neutral"}) disagree`);
        }
      }

      const bestEv = candidateSide === "long" ? evLong : evShort;
      let action: "long" | "short" | "flat" = "flat";
      let strictAction: "long" | "short" | "flat" = "flat";
      let exploration = false;

      if (this.s.drift_action === "pause" && drift.alarm) {
        reasons.push("paused on drift alarm");
      }
      if (this.s.trade_trigger === "events" && (!meta.events?.length || meta.events[0] === "none")) {
        reasons.push("no market event");
      }
      if (this.s.allowed_regimes.length && !this.s.allowed_regimes.includes(String(meta.regime).toLowerCase())) {
        reasons.push(`regime ${meta.regime} filtered`);
      }
      if (this.s.require_big_move && pBig != null && pBigBase != null && pBig < pBigBase) {
        reasons.push(`P(big move) ${(pBig * 100).toFixed(0)}% < base ${(pBigBase * 100).toFixed(0)}%`);
      }
      if (this.s.require_validated) {
        const valRes = this.isSymbolValidated(symbol);
        if (!valRes.ok) reasons.push(`unvalidated (${valRes.why})`);
      }
      if (state.order_book?.available && state.order_book?.spread_bp != null && state.order_book.spread_bp > this.s.max_spread_bp) {
        reasons.push(`spread ${state.order_book.spread_bp}bp > max ${this.s.max_spread_bp}bp`);
      }
      if (this.s.min_depth_mult > 0 && state.order_book?.available) {
        const equity = this.accountState?.wallet?.equity || 1000;
        const slFrac = meta.sl_bp / 10000;
        const estNotional = Math.min(this.s.max_notional_usdt, ((equity * this.s.risk_per_trade_pct) / 100) / Math.max(0.0005, slFrac));
        if (meta.depth10_usd < estNotional * this.s.min_depth_mult) {
          reasons.push(`depth $${meta.depth10_usd} < ${this.s.min_depth_mult}× size`);
        }
      }

      if (bestEv == null || bestEv < this.s.min_edge_r) {
        reasons.push(`EV ${bestEv?.toFixed(2) ?? "—"}R < min ${this.s.min_edge_r}R`);
      }
      if (setupQ < this.s.min_setup_quality) {
        reasons.push(`setup ${setupQ.toFixed(2)} < ${this.s.min_setup_quality}`);
      }
      if (candidateSide === "short" && !this.s.allow_short) {
        reasons.push("shorts disabled");
      }
      if (candidateSide === "long" && pUp < 0.5 + this.s.min_direction_margin) {
        reasons.push(`P(up) ${(pUp * 100).toFixed(1)}% < ${(50 + this.s.min_direction_margin * 100).toFixed(1)}%`);
      }
      if (candidateSide === "short" && 1 - pUp < 0.5 + this.s.min_direction_margin) {
        reasons.push(`P(down) ${((1 - pUp) * 100).toFixed(1)}% < ${(50 + this.s.min_direction_margin * 100).toFixed(1)}%`);
      }

      if (reasons.length === 0) {
        strictAction = candidateSide;
        action = candidateSide;
        reasons.push(`EV +${bestEv!.toFixed(2)}R, setup ${setupQ.toFixed(2)}/4`);
      } else if (this.s.exploration_mode && evLong != null && evShort != null && Math.abs(evLong - evShort) >= this.s.explore_min_lean_r) {
        if (candidateSide === "long" || this.s.allow_short) {
          action = candidateSide;
          exploration = true;
          reasons.push(`exploration lean ${Math.abs(evLong - evShort).toFixed(2)}R`);
        }
      }

      // Compute mathematical coherence score
      let coherence = 1.0;
      if (lbUsed && sbUsed && lbUsed.target_first > 0.5 && sbUsed.target_first > 0.5) coherence -= 0.25;
      if (evLongRaw != null && evShortRaw != null && evLongRaw > 0 && evShortRaw > 0) coherence -= 0.15;
      coherence = Math.max(0, roundTo(coherence, 2));

      const rec: DecisionRecord = {
        id: this.nextId.dec++,
        run_id: this.run.id,
        ts: Date.now() / 1000,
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
        usage_json: { approx_input_tokens: Math.round(reqBytes / 3.6) },
        model_meta_json: { provider: this.s.model_provider, model_id: this.kairos.model, symmetrized },
        decision_json: {
          reason: reasons.join(" · "),
          ev_long_r: evLong != null ? roundTo(evLong, 3) : null,
          ev_short_r: evShort != null ? roundTo(evShort, 3) : null,
          ev_long_raw_r: evLongRaw != null ? roundTo(evLongRaw, 3) : null,
          ev_short_raw_r: evShortRaw != null ? roundTo(evShortRaw, 3) : null,
          ev_long_base_r: evLongBase != null ? roundTo(evLongBase, 3) : null,
          ev_short_base_r: evShortBase != null ? roundTo(evShortBase, 3) : null,
          setup_quality: setupQ,
          data_sufficient: true,
          coherence,
          expected_move_in_d: expMoveInD != null ? roundTo(expMoveInD, 3) : null,
          parsed_used: usedParsed,
          exploration,
          strict_action: strictAction,
          p_up: roundTo(pUp, 4),
          p_up_raw: roundTo(pUpRaw, 4),
          p_big_move: pBig != null ? roundTo(pBig, 4) : null,
          p_big_move_base: pBigBase,
          weights: this.calibrator.weights,
          events: meta.events,
          regime: meta.regime,
          side_source: this.s.direction_source,
          flow_score: meta.flow_score,
          model_side: modelPreferred,
          symmetrized,
          mirror_agree: mirrorAgree,
          meta,
        },
        state_json: state,
        label_json: null,
        probe: null,
        probe_of: null,
        qset_version: "perp-v2",
      };

      this.decisions.unshift(rec);
      if (this.decisions.length > 2000) this.decisions.pop();
      this.validationEpoch++;
      this.last_decision_error = null;
      this.recordReadingFromDecision(rec, false);
      this.scheduleSave();
      this.emit("decision", this.decisionView(rec));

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
    } else if (this.budget.take()) {
      try {
        const mState = mirrorState(state);
        const { raw, latencyMs } = await this.callKairosSystemOne(mState, questions);
        const { parsed } = parseSystemOneResponse(raw, questions);
        pushProbe("mirror", parsed, latencyMs);
      } catch {
        // ignore probe failure
      }
    }

    if (this.budget.take()) {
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
  ): Promise<{ raw: any; latencyMs: number; attempts: number }> {
    const limit = Math.max(1, this.s.kairos_concurrency || 2);
    if (this.kairosActive >= limit) {
      await new Promise<void>((resolve) => this.kairosWaiters.push(resolve));
    }
    this.kairosActive++;
    try {
      const res = await this.kairos.systemOne(state, questions, undefined, {
        onAttempt: () => {
          this.budget.take();
        },
      });
      return { raw: res.raw, latencyMs: res.latencyMs, attempts: res.attempts ?? 1 };
    } finally {
      this.kairosActive = Math.max(0, this.kairosActive - 1);
      const next = this.kairosWaiters.shift();
      if (next) next();
    }
  }

  private async getVenueBbo(symbol: string, refreshIfTestnet = false): Promise<{ bid1: number; ask1: number }> {
    const st = this.store.state[symbol];
    if (this.s.venue === "binance-testnet") {
      if (refreshIfTestnet) {
        await this.feed.pollVenueTicker(symbol).catch(() => {});
      }
      const tnBid = Number(st?.testnet_ticker?.bid1Price || 0);
      const tnAsk = Number(st?.testnet_ticker?.ask1Price || 0);
      if (tnBid > 0 && tnAsk > 0) return { bid1: tnBid, ask1: tnAsk };
    }
    return {
      bid1: st?.bids?.[0]?.[0] || Number(st?.ticker?.bid1Price || st?.testnet_ticker?.bid1Price || 0),
      ask1: st?.asks?.[0]?.[0] || Number(st?.ticker?.ask1Price || st?.testnet_ticker?.ask1Price || 0),
    };
  }

  private async maybeMoveBreakEven(tr: TradeRecord, refPrice: number): Promise<boolean> {
    if (!this.privateClient || this.s.be_trigger_r <= 0 || tr.be_moved || !tr.entry_price || !tr.sl_price) return false;
    if (tr.status !== "open" || this.closingSymbols.has(tr.symbol) || this.beInFlight.has(tr.id)) return false;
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

  private async executeSignal(dec: DecisionRecord): Promise<void> {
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
    if (!this.privateClient || dec.action === "flat" || this.haltedReason || this.reconciliationPending) return;
    const st = this.store.state[dec.symbol];
    let provisionalTr: TradeRecord | null = null;
    const removeProvisionalIfUntouched = () => {
      if (provisionalTr && provisionalTr.status === "opening" && provisionalTr.qty === 0) {
        const idx = this.trades.indexOf(provisionalTr);
        if (idx >= 0) this.trades.splice(idx, 1);
      }
    };
    try {
      const [wallet, positions, openOrders] = await Promise.all([
        this.privateClient.getWalletBalance(),
        this.privateClient.getPositions(false),
        this.privateClient.getOpenOrders(dec.symbol).catch(() => []),
      ]);
      if (positions.some((p: any) => p.symbol === dec.symbol)) return;
      if (openOrders.some((o: any) => o.symbol === dec.symbol && !o.reduce_only && !o.close_position)) return;
      if (this.trades.some((t) => t.symbol === dec.symbol && (t.status === "open" || t.status === "opening"))) return;
      if (positions.length >= this.s.max_positions) return;
      const sameSide = positions.filter((p: any) => p.side === dec.action).length;
      if (sameSide >= this.s.max_same_side) return;

      if (this.s.venue === "binance-testnet") {
        await this.feed.pollVenueTicker(dec.symbol).catch(() => {});
      }

      // Liquidity & venue safety gates
      const tn = st?.testnet_ticker;
      const mainPx = Number(st?.ticker?.lastPrice || dec.price);
      if (tn?.bid1Price && tn?.ask1Price) {
        const mid = (Number(tn.bid1Price) + Number(tn.ask1Price)) / 2;
        if (mid > 0) {
          const spr = ((Number(tn.ask1Price) - Number(tn.bid1Price)) / mid) * 10000;
          if (spr > this.s.max_testnet_spread_bp) {
            this.recordDiagnostic("order", "warn", `Skipped ${dec.symbol}: venue spread ${spr.toFixed(1)}bp > ${this.s.max_testnet_spread_bp}bp`, dec.symbol);
            this.emit("event", this.recordEvent("warn", "gate_skip", `Skipped ${dec.symbol}: venue spread ${spr.toFixed(1)}bp > ${this.s.max_testnet_spread_bp}bp`, dec.symbol));
            return;
          }
        }
      }
      if (tn?.lastPrice && mainPx > 0) {
        const divBp = Math.abs((Number(tn.lastPrice) / mainPx - 1) * 10000);
        if (divBp > this.s.max_venue_divergence_bp) {
          this.recordDiagnostic("order", "warn", `Skipped ${dec.symbol}: venue divergence ${divBp.toFixed(1)}bp > ${this.s.max_venue_divergence_bp}bp`, dec.symbol);
          this.emit("event", this.recordEvent("warn", "gate_skip", `Skipped ${dec.symbol}: venue divergence ${divBp.toFixed(1)}bp > ${this.s.max_venue_divergence_bp}bp`, dec.symbol));
          return;
        }
      }

      // Position sizing (+ optional dynamic risk scaling & drawdown throttle)
      let riskPct = dec.decision_json.exploration ? this.s.explore_risk_pct : this.s.risk_per_trade_pct;
      if (this.s.dynamic_sizing && !dec.decision_json.exploration) {
        const chosenEv = dec.action === "long" ? (dec.decision_json.ev_long_r ?? 0.15) : (dec.decision_json.ev_short_r ?? 0.15);
        const evScale = clamp(chosenEv / Math.max(0.05, this.s.min_edge_r), 0.75, 1.35);
        const corrScale = sameSide > 0 ? 1 / (1 + sameSide * 0.25) : 1;
        riskPct *= evScale * corrScale;

        // Drawdown throttle: halve risk when current run drawdown exceeds dd_throttle_pct
        if (this.s.dd_throttle_pct > 0 && wallet.equity > 0) {
          let cum = 0, peak = 0, curDd = 0;
          const runClosed = this.trades
            .filter((t) => t.run_id === dec.run_id && t.status === "closed")
            .sort((a, b) => (a.closed_ts || 0) - (b.closed_ts || 0));
          for (const t of runClosed) {
            cum += t.pnl_usdt || 0;
            peak = Math.max(peak, cum);
            curDd = peak - cum;
          }
          const peakEq = Math.max(wallet.equity, wallet.equity + curDd);
          const ddPct = (curDd / Math.max(1, peakEq)) * 100;
          if (ddPct >= this.s.dd_throttle_pct) {
            riskPct *= 0.5;
            this.emit("event", this.recordEvent("warn", "dd_throttle", `${dec.symbol}: drawdown ${ddPct.toFixed(1)}% >= ${this.s.dd_throttle_pct}%, risk halved`, dec.symbol));
          }
        }
      }

      const openRiskUsd = this.trades
        .filter((t) => t.status === "open" || t.status === "opening")
        .reduce((a, t) => a + (t.risk_usd || 0), 0);
      const riskUsd = (wallet.equity * riskPct) / 100;
      if (wallet.equity > 0 && openRiskUsd + riskUsd > (wallet.equity * this.s.max_open_risk_pct) / 100) {
        this.emit("event", this.recordEvent("warn", "gate_skip", `Skipped ${dec.symbol}: open risk cap (${this.s.max_open_risk_pct}%) reached`, dec.symbol));
        return;
      }

      const filters = this.getInstrumentFilters(dec.symbol);
      const slFrac = dec.sl_bp / 10000;
      const tpFrac = dec.tp_bp / 10000;
      const maxNotional = Math.min(this.s.max_notional_usdt, wallet.equity * this.s.max_leverage);
      let notional = Math.min(maxNotional, riskUsd / Math.max(0.0005, slFrac));
      if (notional < filters.minNotional) {
        if (filters.minNotional <= maxNotional && openRiskUsd + filters.minNotional * slFrac <= (wallet.equity * this.s.max_open_risk_pct) / 100) {
          notional = filters.minNotional;
        } else {
          this.recordDiagnostic("order", "warn", `Skipped ${dec.symbol}: computed notional ${notional.toFixed(2)} < minNotional ${filters.minNotional}`, dec.symbol);
          this.emit("event", this.recordEvent("warn", "gate_skip", `Skipped ${dec.symbol}: below minNotional (${filters.minNotional} USDT)`, dec.symbol));
          return;
        }
      }

      const bbo = await this.getVenueBbo(dec.symbol, false);
      const useMaker = this.s.entry_mode === "maker" && bbo.bid1 > 0 && bbo.ask1 > 0;
      const stepStr = useMaker ? filters.qtyStep : filters.marketQtyStep;
      const minQ = useMaker ? filters.minQty : filters.marketMinQty;
      const maxQ = useMaker ? filters.maxQty : filters.marketMaxQty;
      const rawQty = Math.min(maxQ, Math.max(minQ, notional / dec.price));
      const qtyStr = formatStep(rawQty, stepStr, "floor");
      const qty = Number(qtyStr);
      if (!Number.isFinite(qty) || qty < minQ) {
        this.recordDiagnostic("order", "warn", `Skipped ${dec.symbol}: rounded qty ${qtyStr} < minQty ${minQ}`, dec.symbol);
        return;
      }

      const slPrice = roundStep(dec.action === "long" ? dec.price * (1 - slFrac) : dec.price * (1 + slFrac), filters.tickSize, "nearest");
      const tpPrice = roundStep(dec.action === "long" ? dec.price * (1 + tpFrac) : dec.price * (1 - tpFrac), filters.tickSize, "nearest");
      const isManaged = this.s.exit_mode === "managed";
      const backstopFrac = slFrac * Math.max(1, this.s.backstop_mult);
      const exchangeSlPrice = isManaged
        ? roundStep(dec.action === "long" ? dec.price * (1 - backstopFrac) : dec.price * (1 + backstopFrac), filters.tickSize, "nearest")
        : slPrice;

      await this.privateClient.setLeverage(dec.symbol, this.s.max_leverage);

      const limitPrice = useMaker
        ? roundStep(dec.action === "long" ? bbo.bid1 : bbo.ask1, filters.tickSize, "nearest")
        : undefined;
      const clientOrderId = generateClientOrderId(`cb_e${dec.id}`);
      const evR = dec.action === "long" ? dec.decision_json.ev_long_r : dec.decision_json.ev_short_r;
      const openTs = Date.now() / 1000;

      // Register provisional opening trade BEFORE placeOrder so concurrent WS fills never trigger false orphan halts
      provisionalTr = {
        id: this.nextId.trade++,
        run_id: dec.run_id,
        decision_id: dec.id,
        symbol: dec.symbol,
        side: dec.action,
        mode: dec.decision_json.exploration ? "exploration" : "strict",
        status: "opening",
        entry_mode: this.s.entry_mode,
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
        ev_r: evR ?? null,
        sl_price: slPrice,
        tp_price: tpPrice,
        exchange_sl_price: exchangeSlPrice,
        horizon_min: dec.horizon_min,
        horizon_ts: openTs + dec.horizon_min * 60,
        fees: 0,
        pnl_usdt: null,
        realized_pnl: null,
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

      const orderRes = await this.privateClient.placeOrder(
        {
          symbol: dec.symbol,
          side: dec.action === "long" ? "Buy" : "Sell",
          qty: qtyStr,
          orderType: useMaker ? "Limit" : "Market",
          ...(useMaker ? { price: String(limitPrice), timeInForce: "PostOnly" as const } : {}),
          refPrice: dec.price,
          clientOrderId,
        },
        filters
      );
      provisionalTr.order_id = orderRes.order_id || provisionalTr.order_id || null;

      if (orderRes.status === "Rejected" || ((orderRes.status === "Cancelled" || orderRes.status === "Expired") && orderRes.executed_qty <= 0)) {
        removeProvisionalIfUntouched();
        this.recordDiagnostic("order", "warn", `Entry ${orderRes.status} for ${dec.symbol} (${clientOrderId})`, dec.symbol);
        this.emit("event", this.recordEvent("warn", "order_rejected", `Entry ${dec.symbol} ${orderRes.status}`, dec.symbol));
        return;
      }

      const hasImmediateFill = orderRes.executed_qty > 0;
      const isResting = useMaker && (orderRes.status === "New" || orderRes.status === "PartiallyFilled");

      if (!isResting && !hasImmediateFill) {
        // Check live position in case exchange filled asynchronously
        const liveAfter = (await this.privateClient.getPositions(false)).find((p: any) => p.symbol === dec.symbol);
        if (!liveAfter || liveAfter.size <= 0) {
          removeProvisionalIfUntouched();
          this.recordDiagnostic("order", "warn", `Order ${orderRes.order_id} (${dec.symbol}) left status=${orderRes.status} with 0 fill`, dec.symbol);
          return;
        }
      }

      let slOrderId: string | null = null;
      let tpOrderId: string | null = null;
      let protectionVerified = false;

      if (!isResting || hasImmediateFill) {
        // Position exists now (full fill, partial fill, or market fill): place and VERIFY exchange SL/TP immediately
        try {
          const prot = await this.privateClient.placeProtectiveOrders({
            symbol: dec.symbol,
            positionSide: dec.action,
            stopLoss: exchangeSlPrice,
            takeProfit: tpPrice,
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
          const msg = `Protective SL/TP failed on ${dec.symbol} (${String(protErr?.message || protErr)}); closing exposed position`;
          this.recordDiagnostic("order", "critical", msg, dec.symbol);
          this.emit("event", this.recordEvent("error", "protection_fail", msg, dec.symbol));
          if (!isResting) {
            const emg = await this.privateClient.closePositionMarket(dec.symbol, filters).catch((e) => ({ closed: false, error: e }));
            if ((emg as any).closed) {
              const idx = this.trades.indexOf(provisionalTr);
              if (idx >= 0) this.trades.splice(idx, 1);
            } else {
              provisionalTr.status = "open";
              provisionalTr.qty = orderRes.executed_qty > 0 ? orderRes.executed_qty : qty;
              provisionalTr.protection_verified = false;
              this.haltTrading(`Unprotected open position on ${dec.symbol} after SL/TP failure and emergency close failed`, "halt", dec.symbol);
            }
            return;
          }
        }
      }

      const nowSec = Date.now() / 1000;
      const wsFilledQty = provisionalTr.status === "open" && provisionalTr.qty > 0 ? provisionalTr.qty : 0;
      const execQty = orderRes.executed_qty > 0 ? orderRes.executed_qty : wsFilledQty > 0 ? wsFilledQty : qty;
      const fillRef = (orderRes.avg_price > 0 ? orderRes.avg_price : wsFilledQty > 0 && provisionalTr.entry_price ? provisionalTr.entry_price : limitPrice) ?? dec.price;
      const tr = provisionalTr;
      tr.status = isResting && wsFilledQty === 0 ? "opening" : "open";
      tr.opened_ts = nowSec;
      tr.entry_price = fillRef;
      tr.qty = execQty;
      tr.notional = execQty * fillRef;
      tr.risk_usd = roundTo(execQty * Math.abs(fillRef - slPrice), 4);
      tr.horizon_ts = nowSec + dec.horizon_min * 60;
      if (hasImmediateFill) {
        tr.fees = roundTo(orderRes.executed_qty * fillRef * ((useMaker ? this.s.maker_fee_bp : this.s.taker_fee_bp) / 10000), 4);
      } else if (!isResting && tr.fees === 0) {
        tr.fees = roundTo(execQty * fillRef * (this.s.taker_fee_bp / 10000), 4);
      }
      tr.entry_fee = tr.fees;
      tr.entry_slip_bp = roundTo(((dec.action === "long" ? fillRef - dec.price : dec.price - fillRef) / dec.price) * 10000, 2);
      tr.sl_order_id = slOrderId;
      tr.tp_order_id = tpOrderId;
      tr.reconciled = !isResting;
      tr.protection_verified = protectionVerified;

      this.scheduleSave(true);
      this.emit("trade", tr);
      this.recordDiagnostic(
        "order",
        "info",
        `${isResting ? "Placed maker" : "Opened"} ${dec.action.toUpperCase()} ${dec.symbol} qty=${execQty} @ ${fillRef} (prot=${protectionVerified})`,
        dec.symbol
      );
      this.emit("event", this.recordEvent("trade", "trade_open", `${isResting ? "Placed maker" : "Opened"} ${dec.action.toUpperCase()} ${dec.symbol} (${execQty}) @ ${fillRef}`, dec.symbol));

      if (isResting) {
        this.watchMakerFill(tr);
      }

      await this.syncAccount();
    } catch (err: any) {
      removeProvisionalIfUntouched();
      const msg = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("order", "error", `${dec.symbol} order failed: ${msg}`, dec.symbol);
      this.emit("event", this.recordEvent("error", "order_error", `${dec.symbol}: ${msg}`, dec.symbol));
    }
  }

  /**
   * Wait for a resting maker entry. Poll every second so a fill gets its protective
   * SL/TP long before the maker_wait_s timeout, instead of staying unprotected.
   */
  private watchMakerFill(tr: TradeRecord): void {
    const deadline = Date.now() + Math.max(3, this.s.maker_wait_s) * 1000;
    const finish = () => {
      const timer = this.makerTimers.get(tr.id);
      if (timer) clearTimeout(timer);
      this.makerTimers.delete(tr.id);
      this.reconcileMakerEntry(tr).catch((err) => {
        this.recordDiagnostic("order", "error", `Maker reconciliation error for ${tr.symbol}: ${String(err?.message || err)}`, tr.symbol);
      });
    };
    const tick = async () => {
      if (tr.status !== "opening" || !this.privateClient) return;
      let filled = false;
      try {
        const positions = await this.privateClient.getPositions(false);
        filled = positions.some((p: any) => p.symbol === tr.symbol && p.size > 0);
      } catch {
        // network hiccup: try again on the next tick
      }
      if (filled || Date.now() >= deadline) {
        finish();
        return;
      }
      this.makerTimers.set(tr.id, setTimeout(tick, 1000));
    };
    this.makerTimers.set(tr.id, setTimeout(tick, 1000));
  }

  private async reconcileMakerEntry(tr: TradeRecord) {
    if (!this.privateClient || tr.status !== "opening") return;
    const filters = this.getInstrumentFilters(tr.symbol);
    try {
      if (tr.order_id) {
        await this.privateClient.cancelOrder(tr.symbol, tr.order_id).catch(() => null);
      } else {
        await this.privateClient.cancelAll(tr.symbol).catch(() => null);
      }
      const positions = await this.privateClient.getPositions(true);
      const livePos = positions.find((p: any) => p.symbol === tr.symbol);
      if (livePos && livePos.size > 0) {
        tr.status = "open";
        tr.qty = livePos.size;
        tr.entry_price = livePos.entry_price || tr.entry_price;
        tr.notional = tr.qty * (tr.entry_price || tr.decision_price);
        tr.risk_usd = tr.sl_price && tr.entry_price ? roundTo(tr.qty * Math.abs(tr.entry_price - tr.sl_price), 4) : tr.risk_usd;
        if (!tr.fees) {
          tr.fees = roundTo(tr.notional * (this.s.maker_fee_bp / 10000), 4);
        }
        tr.entry_fee = tr.fees;
        tr.entry_wait_ms = this.s.maker_wait_s * 1000;
        tr.reconciled = true;
        if (!livePos.stop_loss || !livePos.take_profit) {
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
            this.haltTrading(`Maker fill on ${tr.symbol} lacks verified exchange SL/TP`, "order", tr.symbol);
          }
        } else {
          tr.protection_verified = true;
        }
        this.emit("trade", tr);
        this.scheduleSave();
      } else if (this.s.maker_fallback_taker && tr.ev_r != null && tr.ev_r >= this.s.min_edge_r) {
        const { bid1, ask1 } = await this.getVenueBbo(tr.symbol, true);
        const mid = bid1 && ask1 ? (bid1 + ask1) / 2 : 0;
        const spreadBp = mid > 0 ? ((ask1 - bid1) / mid) * 10000 : 999;
        if (spreadBp <= this.s.max_spread_bp && bid1 && ask1) {
          const cap = this.s.max_entry_slip_bp / 10000;
          const capPx = roundStep(tr.side === "long" ? ask1 * (1 + cap) : bid1 * (1 - cap), filters.tickSize, "nearest");
          const fbRes = await this.privateClient.placeOrder(
            {
              symbol: tr.symbol,
              side: tr.side === "long" ? "Buy" : "Sell",
              qty: String(tr.requested_qty),
              orderType: "Limit",
              price: String(capPx),
              timeInForce: "IOC",
              refPrice: capPx,
              clientOrderId: generateClientOrderId(`cb_fb${tr.decision_id || tr.id}`),
            },
            filters
          );
          const afterPos = (await this.privateClient.getPositions(true)).find((p: any) => p.symbol === tr.symbol);
          if (afterPos && afterPos.size > 0) {
            tr.status = "open";
            tr.entry_mode = "taker_fallback";
            tr.order_id = fbRes.order_id || tr.order_id;
            tr.qty = afterPos.size;
            const fillPx = Number(afterPos.entry_price || fbRes.avg_price || capPx);
            tr.entry_price = fillPx;
            tr.notional = tr.qty * fillPx;
            tr.risk_usd = tr.sl_price ? roundTo(tr.qty * Math.abs(fillPx - tr.sl_price), 4) : tr.risk_usd;
            tr.fees = roundTo(tr.notional * (this.s.taker_fee_bp / 10000), 4);
            tr.entry_wait_ms = this.s.maker_wait_s * 1000;
            tr.entry_slip_bp = roundTo(((tr.side === "long" ? fillPx - tr.decision_price : tr.decision_price - fillPx) / tr.decision_price) * 10000, 2);
            tr.entry_fee = tr.fees;
            tr.reconciled = true;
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
              const emg = await this.privateClient
                .closePositionMarket(tr.symbol, filters, undefined, tr.side)
                .catch(() => ({ closed: false, remainingSize: tr.qty }));
              if (emg.closed) {
                tr.status = "closed";
                tr.closed_ts = Date.now() / 1000;
                tr.close_reason = "unverified_protection";
                tr.reconciled = true;
                this.validationEpoch++;
                this.emit("trade", tr);
                this.emit("event", this.recordEvent("error", "order_error", `IOC fallback ${tr.symbol} closed immediately: SL/TP verification failed`, tr.symbol));
                this.scheduleSave();
                await this.syncAccount();
                return;
              }
              this.haltTrading(`IOC fallback fill on ${tr.symbol} could not verify SL/TP`, "order", tr.symbol);
            }
            this.validationEpoch++;
            this.emit("trade", tr);
            this.emit("event", this.recordEvent("trade", "maker_fallback", `Maker timeout → IOC filled ${tr.symbol} (${tr.qty}) @ ${fillPx}`, tr.symbol));
            this.scheduleSave();
            await this.syncAccount();
            return;
          }
        }
        tr.status = "unfilled";
        tr.closed_ts = Date.now() / 1000;
        tr.close_reason = "maker_timeout";
        tr.entry_wait_ms = this.s.maker_wait_s * 1000;
        tr.qty = 0;
        tr.fees = 0;
        tr.reconciled = true;
        this.emit("trade", tr);
        this.scheduleSave();
      } else {
        tr.status = "unfilled";
        tr.closed_ts = Date.now() / 1000;
        tr.close_reason = "maker_timeout";
        tr.entry_wait_ms = this.s.maker_wait_s * 1000;
        tr.qty = 0;
        tr.fees = 0;
        tr.reconciled = true;
        this.emit("trade", tr);
        this.scheduleSave();
      }
      await this.syncAccount();
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("order", "error", `Maker entry reconciliation failed for ${tr.symbol}: ${msg}`, tr.symbol);
      tr.reconciled = false;
      await this.syncAccount().catch(() => {});
    }
  }

  private async manageOpenTrades(): Promise<void> {
    if (!this.privateClient || this.managingTrades) return;
    this.managingTrades = true;
    try {
      const now = Date.now() / 1000;
      for (const tr of this.trades) {
        if (tr.status !== "open") continue;
        if (this.closingSymbols.has(tr.symbol)) continue;
        const st = this.store.state[tr.symbol];
        if (!st) continue;
        const trigPx =
          this.s.tpsl_trigger === "MarkPrice"
            ? Number(st.ticker?.markPrice || st.ticker?.lastPrice || 0)
            : Number(st.ticker?.lastPrice || 0);
        if (!trigPx || trigPx <= 0) continue;

        // Immediate break-even check on live ticker via unified guarded helper
        await this.maybeMoveBreakEven(tr, trigPx);

        // 1. Horizon expiration exit
        if (tr.horizon_ts && now >= tr.horizon_ts) {
          await this.managedClose(tr, "time_exit");
          continue;
        }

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
    if (!this.privateClient || this.closingSymbols.has(tr.symbol)) return false;
    this.closingSymbols.add(tr.symbol);
    try {
      const positions = await this.privateClient.getPositions(false);
      const pos = positions.find((p: any) => p.symbol === tr.symbol && p.side === tr.side) || positions.find((p: any) => p.symbol === tr.symbol);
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
          const updated = (await this.privateClient.getPositions(false)).find((p: any) => p.symbol === tr.symbol && p.side === pos.side);
          remQty = updated?.size || 0;
          if (remQty <= 0) break;
        }
      }

      if (remQty > 0) {
        const clsRes = await this.privateClient.closePositionMarket(tr.symbol, filters, generateClientOrderId(`cb_mk${tr.id}`), pos.side);
        if (clsRes.order?.order_id) exitOrderIds.push(clsRes.order.order_id);
        fills++;
        remQty = clsRes.remainingSize;
      }

      if (remQty > 0) {
        tr.qty = remQty;
        this.recordDiagnostic("order", "critical", `Managed exit left remaining qty=${remQty} on ${tr.symbol}`, tr.symbol);
        this.haltTrading(`Incomplete position exit on ${tr.symbol}: remaining qty ${remQty}`, "order", tr.symbol);
        return false;
      }

      // Cancel leftover protective orders scoped to this side
      const remOrders = await this.privateClient.getOpenOrders(tr.symbol).catch(() => []);
      for (const o of remOrders) {
        const sameSide =
          pos.positionSide !== "BOTH"
            ? o.positionSide === pos.positionSide
            : o.side === closeSide || o.close_position || o.reduce_only;
        if (sameSide) {
          await this.privateClient.cancelOrder(tr.symbol, o.order_id).catch(() => null);
        }
      }
      const closedRows = await this.privateClient.getClosedPnl(tr.symbol, 20).catch(() => []);
      // Match the exit by order id first; time is only a fallback (two trades on one symbol overlap in time).
      const row =
        closedRows.find((r: any) => exitOrderIds.includes(String(r.order_id))) ||
        closedRows.find((r: any) => r.updated_ms >= tr.opened_ts * 1000 - 15_000);

      const exitPx = row?.exit_price || Number(this.store.state[tr.symbol]?.ticker?.lastPrice || pos.mark_price);
      const refExit = reason === "stop" && tr.sl_price ? tr.sl_price : pos.mark_price || exitPx;
      tr.status = "closed";
      tr.closed_ts = Date.now() / 1000;
      tr.close_reason = reason;
      tr.exit_price = exitPx;
      tr.exit_fills = fills || row?.fill_count || 1;
      tr.reconciled = true;
      if (refExit > 0) {
        tr.exit_slip_bp = roundTo(((tr.side === "long" ? refExit - exitPx : exitPx - refExit) / refExit) * 10000, 2);
      }
      tr.pnl_usdt = row ? roundTo(row.closed_pnl, 4) : roundTo(pos.unrealised_pnl, 4);
      tr.realized_pnl = tr.pnl_usdt;
      tr.fees = row
        ? roundTo((tr.entry_fee ?? 0) + (row.close_fee || 0), 4)
        : roundTo((tr.entry_fee ?? tr.fees) + tr.qty * exitPx * (this.s.taker_fee_bp / 10000), 4);
      tr.r_multiple = tr.risk_usd > 0 ? roundTo((tr.pnl_usdt - tr.fees) / tr.risk_usd, 3) : null;
      tr.r_mult = tr.r_multiple;

      this.validationEpoch++;
      this.emit("trade", tr);
      this.emit("event", this.recordEvent("trade", "trade_close", `Managed exit ${tr.symbol} (${reason}, ${tr.exit_fills} fill${tr.exit_fills > 1 ? "s" : ""}) PnL ${tr.pnl_usdt} USDT`, tr.symbol));
      this.scheduleSave(true);
      await this.syncAccount();
      return true;
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      this.recordDiagnostic("order", "error", `Managed exit failed on ${tr.symbol}: ${msg}`, tr.symbol);
      this.emit("event", this.recordEvent("error", "managed_exit_err", `${tr.symbol}: ${msg}`, tr.symbol));
      return false;
    } finally {
      this.closingSymbols.delete(tr.symbol);
    }
  }

  async closePosition(symbol: string, reason = "manual"): Promise<boolean> {
    if (!this.privateClient) return false;
    const upper = symbol.toUpperCase();
    const filters = this.getInstrumentFilters(upper);
    const res = await this.privateClient.closePositionMarket(upper, filters, generateClientOrderId("cb_man"));
    if (!res.prevPosition) {
      await this.syncAccount();
      return false;
    }
    if (!res.closed && res.remainingSize > 0) {
      this.recordDiagnostic("order", "critical", `Manual close of ${upper} incomplete: remaining size ${res.remainingSize}`, upper);
      for (const t of this.trades) {
        if (t.symbol === upper && (t.status === "open" || t.status === "opening")) {
          t.qty = res.remainingSize;
        }
      }
      this.scheduleSave(true);
      await this.syncAccount();
      return false;
    }

    const pos = res.prevPosition;
    const closedRows = await this.privateClient.getClosedPnl(upper, 20).catch(() => []);
    const row = closedRows.find((r: any) => r.order_id === res.order?.order_id) || closedRows[0];
    const exitPx = res.order?.avg_price && res.order.avg_price > 0 ? res.order.avg_price : row?.exit_price || pos.mark_price;
    for (const t of this.trades) {
      if (t.symbol === upper && (t.status === "open" || t.status === "opening")) {
        t.status = "closed";
        t.closed_ts = Date.now() / 1000;
        t.close_reason = reason;
        t.exit_price = exitPx;
        t.pnl_usdt = row ? roundTo(row.closed_pnl, 4) : roundTo(pos.unrealised_pnl, 4);
        t.realized_pnl = t.pnl_usdt;
        t.fees = row
          ? roundTo((t.entry_fee ?? 0) + (row.close_fee || 0), 4)
          : roundTo((t.entry_fee ?? t.fees) + t.qty * exitPx * (this.s.taker_fee_bp / 10000), 4);
        t.r_multiple = t.risk_usd > 0 ? roundTo((t.pnl_usdt - t.fees) / t.risk_usd, 3) : null;
        t.r_mult = t.r_multiple;
        t.exit_fills = row?.fill_count || 1;
        t.reconciled = true;
      }
    }
    this.validationEpoch++;
    this.emit("trade", { symbol: upper, reason });
    this.emit("event", this.recordEvent("trade", "trade_close", `Closed ${upper} (${reason})`, upper));
    this.scheduleSave(true);
    await this.syncAccount();
    return true;
  }

  async killAll(reason = "dashboard kill switch"): Promise<void> {
    this.s.trading_enabled = false;
    const failures: string[] = [];
    if (this.privateClient) {
      try {
        await this.privateClient.cancelAll();
      } catch (err: any) {
        failures.push(`cancelAll: ${String(err?.message || err)}`);
      }
      try {
        const positions = await this.privateClient.getPositions(false);
        for (const p of positions) {
          const ok = await this.closePosition(p.symbol, reason);
          if (!ok) failures.push(`${p.symbol} close failed or partial`);
        }
        const remainingPos = await this.privateClient.getPositions(false);
        if (remainingPos.length > 0) {
          failures.push(`${remainingPos.length} position(s) still open after kill switch`);
        }
      } catch (err: any) {
        failures.push(`positions: ${String(err?.message || err)}`);
      }
    }
    if (failures.length > 0) {
      this.haltTrading(`Kill switch incomplete: ${failures.join("; ")}`, "halt");
    } else {
      this.recordDiagnostic("halt", "warn", `Kill switch executed cleanly: ${reason}`);
    }
    this.emit("event", this.recordEvent("warn", "kill", `Kill switch triggered: ${reason}`));
    this.scheduleSave(true);
    this.emit("settings", {});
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
      const bars = all1m.filter((b) => b.t / 1000 >= d.ts && b.t / 1000 <= endTs);
      if (!bars.length) continue;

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
        big_move: big,
        return_bin: bin,
        return_pct: roundTo(retPct, 3),
        long_r: roundTo(longR, 3),
        short_r: roundTo(shortR, 3),
      };

      // Update reading realized return if found
      const rList = this.readingsMap.get(`${d.symbol}|${d.decision_tf}|${d.model_provider}`);
      if (rList) {
        const tfSec = this.s.decision_tf_minutes * 60;
        const barMs = Math.floor((d.ts - 10) / tfSec) * tfSec * 1000;
        const rd = rList.find((r) => Math.abs(r.t - barMs) <= tfSec * 1000);
        if (rd) rd.realized_ret_pct = roundTo(retPct, 3);
      }
      labelledAny = true;
    }
    if (labelledAny) {
      this.validationEpoch++;
      this.fitCalibrator();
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
    if (!this.kairos.configured) return;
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

  async analyzeLatestNews(maxItems = 6): Promise<number> {
    if (!this.kairos.configured) return 0;
    const seenIds = new Set(this.newsForecasts.map((nf) => nf.id));
    const candidates = this.store.context.news.filter((n) => !seenIds.has(n.id)).slice(0, maxItems);
    for (const c of candidates) {
      if (!this.newsQueue.some((q) => q.id === c.id)) this.newsQueue.push(c);
    }
    return this.flushNewsQueue();
  }

  private async flushNewsQueue(): Promise<number> {
    if (this.newsAnalyzing || !this.newsQueue.length || !this.kairos.configured) return 0;
    if (!this.newsBudget.take()) return 0;
    this.newsAnalyzing = true;
    const batch = this.newsQueue.splice(0, 6);
    this.newsStats.requests++;
    try {
      const results = await this.kairos.analyzeNewsHeadlines(batch, this.s.symbols);
      this.newsStats.ok++;
      if (results.length) {
        const existing = new Map(this.newsForecasts.map((f) => [f.id, f]));
        for (const r of results) existing.set(r.id, r);
        this.newsForecasts = Array.from(existing.values())
          .sort((a, b) => (b.published_ts || b.analyzed_ts || 0) - (a.published_ts || a.analyzed_ts || 0))
          .slice(0, 150);
        this.scheduleSave();
        this.emit("news", { count: results.length });
      }
      return results.length;
    } catch (err: any) {
      const msg = String(err?.message || err);
      this.newsStats.errors[msg.slice(0, 80)] = (this.newsStats.errors[msg.slice(0, 80)] || 0) + 1;
      return 0;
    } finally {
      this.newsAnalyzing = false;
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
    if (!this.kairos.configured) {
      return { ok: false, error: `${this.s.model_spec.keyEnv} is not set` };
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
            { closedBars: (qTf: string) => (qTf === this.s.atr_tf ? atrSlice : slice) } as any,
            this.s
          );
          const slBp = brk.sl_bp;
          const tpBp = brk.tp_bp;
          const horizonMin = brk.horizon_min;
          const blk = tfBlock(slice);
          const base = baseRates(slice, brk.horizon_bars, slBp, tpBp);
          const highs = slice.map((b) => b.h);
          const lows = slice.map((b) => b.l);
          const hi24 = highs.length ? Math.max(...highs.slice(-24)) : bar.c;
          const lo24 = lows.length ? Math.min(...lows.slice(-24)) : bar.c;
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
            const { raw } = await this.callKairosSystemOne(histState, qs);
            const { parsed } = parseSystemOneResponse(raw, qs);
            // Use the same mirror averaging as a live decision, so the two are comparable.
            let used = parsed;
            if (this.s.symmetrize && this.budget.take()) {
              try {
                const { raw: mRaw } = await this.callKairosSystemOne(mirrorState(histState as Record<string, any>), qs);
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
        bf.waiting = false;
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

    // Trades metrics
    const trades = this.trades.filter(
      (t) =>
        (!filters.runId || t.run_id === filters.runId) &&
        (!filters.symbol || t.symbol === filters.symbol) &&
        (!filters.sinceTs || t.opened_ts >= filters.sinceTs)
    );
    const closed = trades.filter((t) => t.status === "closed");
    const pnls = closed.map((t) => t.pnl_usdt || 0);
    const rs = closed.map((t) => t.r_multiple).filter((x): x is number => typeof x === "number");
    const pnlsNet = closed.map((t) => (t.pnl_usdt || 0) - (t.fees || 0));
    const wins = pnlsNet.filter((p) => p > 0);
    const losses = pnlsNet.filter((p) => p < 0);
    const grossPnl = pnls.reduce((a, b) => a + b, 0);
    const fees = closed.reduce((a, t) => a + (t.fees || 0), 0);
    const netPnl = grossPnl - fees;

    // Max drawdown + chronological equity curve
    let cum = 0, peak = 0, maxDd = 0;
    const sortedClosed = [...closed].sort((a, b) => (a.closed_ts || a.opened_ts || 0) - (b.closed_ts || b.opened_ts || 0));
    const equityCurve = sortedClosed.map((t) => {
      const pnl = (t.pnl_usdt || 0) - (t.fees || 0);
      cum += pnl;
      peak = Math.max(peak, cum);
      const dd = peak - cum;
      maxDd = Math.max(maxDd, dd);
      return {
        ts: t.closed_ts || t.opened_ts || 0,
        symbol: t.symbol,
        side: t.side,
        mode: t.mode || "strict",
        pnl: roundTo(pnl, 2),
        cum_pnl: roundTo(cum, 2),
        dd: roundTo(dd, 2),
        r: typeof t.r_multiple === "number" ? roundTo(t.r_multiple, 2) : null,
        reason: t.close_reason || null,
      };
    });

    const byReason: Record<string, number> = {};
    const byMode: Record<string, { n: number; pnl: number; wins: number; win_rate: number }> = {};
    const bySide: Record<string, { n: number; pnl: number; wins: number }> = {};
    const attemptsByStatus: Record<string, number> = {};
    for (const t of trades) attemptsByStatus[t.status] = (attemptsByStatus[t.status] || 0) + 1;
    for (const t of closed) {
      const rsn = t.close_reason || "unknown";
      byReason[rsn] = (byReason[rsn] || 0) + 1;
      const m = t.mode || "strict";
      if (!byMode[m]) byMode[m] = { n: 0, pnl: 0, wins: 0, win_rate: 0 };
      byMode[m].n++;
      const tNet = (t.pnl_usdt || 0) - (t.fees || 0);
      byMode[m].pnl = roundTo(byMode[m].pnl + tNet, 2);
      if (tNet > 0) byMode[m].wins++;
      byMode[m].win_rate = roundTo(byMode[m].wins / byMode[m].n, 3);
      if (!bySide[t.side]) bySide[t.side] = { n: 0, pnl: 0, wins: 0 };
      bySide[t.side].n++;
      bySide[t.side].pnl = roundTo(bySide[t.side].pnl + tNet, 2);
      if (tNet > 0) bySide[t.side].wins++;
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
        rps_uniform: 0.3333,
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
    const decById = new Map<number, DecisionRecord>(this.decisions.map((d) => [d.id, d]));
    const repeatProbes = probes.filter((p) => p.probe === "repeat" && p.probe_of && decById.has(p.probe_of));
    const mirrorProbes = probes.filter((p) => p.probe === "mirror" && p.probe_of && decById.has(p.probe_of));
    let repSame = 0;
    const repDiffs: number[] = [];
    for (const p of repeatProbes) {
      const orig = decById.get(p.probe_of!)!;
      const dp = Math.abs((orig.parsed_json?.direction?.p ?? 0.5) - (p.parsed_json?.direction?.p ?? 0.5));
      repDiffs.push(dp);
      if (dp < 0.01) repSame++;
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
      const sClosed = closed.filter((t) => t.symbol === sym);
      const sGross = sClosed.reduce((a, t) => a + (t.pnl_usdt || 0), 0);
      const sFees = sClosed.reduce((a, t) => a + (t.fees || 0), 0);
      const sWins = sClosed.filter((t) => (t.pnl_usdt || 0) > 0).length;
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
        net_pnl_usdt: roundTo(sGross - sFees, 2),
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
        win_rate: closed.length ? roundTo(wins.length / closed.length, 3) : null,
        avg_r: rs.length ? roundTo(rs.reduce((a, b) => a + b, 0) / rs.length, 3) : null,
        avg_predicted_ev_r: avgPredEv.length ? roundTo(avgPredEv.reduce((a, b) => a + b, 0) / avgPredEv.length, 3) : null,
        profit_factor: losses.length ? roundTo(wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0)), 2) : null,
        max_drawdown_usdt: roundTo(maxDd, 2),
        by_mode: byMode,
        by_reason: byReason,
        by_side: bySide,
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

  computeValidation(filters: { runId?: number | null; model?: string | null; tf?: string | null }) {
    const cacheKey = `${filters.runId ?? ""}|${filters.model ?? ""}|${filters.tf ?? ""}|${this.s.min_edge_r}|${this.s.entry_mode}|${this.s.cost_realism}|${this.s.model_provider}|${this.s.decision_tf}`;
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
    const filteredTrades = this.trades.filter((t) => {
      if (filters.runId && t.run_id !== filters.runId) return false;
      if (filters.model || filters.tf) {
        const d = t.decision_id ? decById.get(t.decision_id) : undefined;
        if (!d) return false;
        if (filters.model && d.model_provider !== filters.model) return false;
        if (filters.tf && d.decision_tf !== filters.tf) return false;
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
        const tPnls = grp.trades.map((t) => t.pnl_usdt || 0);
        const tRs = grp.trades.map((t) => t.r_multiple).filter((x): x is number => typeof x === "number");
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

    // Drift tracking (Page-Hinkley + rolling 30-window skill)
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
      const recent = rolling.length ? rolling[rolling.length - 1] : overall[kind].skill;
      const threshold = 0.25;
      const ph = recent != null && recent < 0 ? roundTo(Math.abs(recent) * 0.5, 3) : 0;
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
    const makerFilled = makerOrders.filter((t) => t.status === "open" || t.status === "closed");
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
      drift: {
        alarm: alarmQuestions.length > 0,
        questions: alarmQuestions,
        bracket: drB,
        direction: drD,
        big_move: drM,
      },
      walk_forward: {
        oos_bracket_skill: wfFolds.length ? roundTo(wfFolds.reduce((a, f) => a + (f.oos_bracket_skill || 0), 0) / wfFolds.length, 3) : null,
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
          fill_rate: makerOrders.length ? roundTo(makerFilled.length / makerOrders.length, 3) : null,
          wait_ms: makerWaits.length ? distStats(makerWaits) : null,
          missed_trades: makerOrders.filter((t) => t.status === "unfilled").length,
          missed_mean_r: makerMissedRs.length ? roundTo(makerMissedRs.reduce((a, b) => a + b, 0) / makerMissedRs.length, 3) : null,
        },
        entry_latency_ms: distStats(entryLatencies),
      },
      filters: { run: filters.runId ?? null, model: filters.model ?? this.s.model_provider, tf: filters.tf ?? this.s.decision_tf },
      live_cost_model: { target_bp: fallbackCosts.target_bp, stop_bp: fallbackCosts.stop_bp, time_bp: fallbackCosts.neither_bp, entry_mode: this.s.entry_mode },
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
    };
    if (this.validationCache.size > 24) this.validationCache.clear();
    this.validationCache.set(cacheKey, { epoch: this.validationEpoch, result: validationResult });
    return validationResult;
  }

  runsList() {
    const out = this.runs.map((r) => {
      const m = this.computeMetrics({ runId: r.id });
      const openTrades = this.trades.filter((t) => t.run_id === r.id && (t.status === "open" || t.status === "opening")).length;
      return {
        ...r,
        current: r.ended_ts == null,
        open_trades: openTrades,
        decisions: m.ops.requests,
        errors: m.ops.error_count,
        labelled: m.labelled,
        latency_p50_ms: m.ops.latency_ms_p50,
        closed: m.trading.closed,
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
      `# Calibrain Evaluation Report`,
      ``,
      `- **Venue**: ${this.s.venue_spec.label}`,
      `- **Model**: ${filters.model || this.s.model_spec.label} (${this.s.getModelId()})`,
      `- **Timeframe**: ${filters.tf || this.s.decision_tf}m (horizon ${this.s.horizon_bars * this.s.decision_tf_minutes}m)`,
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
