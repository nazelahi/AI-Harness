import type http from "node:http";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import { WebSocket, WebSocketServer } from "ws";
import {
  AuthLockoutError,
  AuthManager,
  RateLimiter,
  clientIpOf,
  csrfProtectionMiddleware,
  isLocalDirectRequest,
  isOriginAllowedForRequest,
  securityHeadersMiddleware,
} from "./auth.ts";
import { BinanceError, BinancePrivateClient, BinanceValidationError } from "./binancePrivate.ts";
import { MAX_SYMBOLS, universeCandidates, validateSymbols } from "./binancePublic.ts";
import { Settings, STRATEGY_CHOICES, TF_PROFILES, VENUES, keyHint, normalizeProviderId, saveEnv } from "./config.ts";
import { Engine } from "./engine.ts";
import { defaultVault, redactSecrets } from "./secrets.ts";
import { TIMEFRAMES, barAsDict } from "./store.ts";
import { computeCosts } from "./quant.ts";
import { computeTradeFinancials } from "./accounting.ts";
import { getDbHealth, readNeuralCoreHistoryDb, readRiskIncidentsDb } from "./db.ts";
import type { StrategyLifecycleState } from "./strategyRegistry.ts";
import { buildSegmentedValidationReport } from "./validation.ts";
import { appleIntelligenceGenerate, appleIntelligenceStatus } from "./appleIntelligence.ts";

const PUSH_MS = 100;
const SYMBOL_RE = /^[A-Z0-9]{4,24}$/;

export interface CreateAppOptions {
  auth?: AuthManager;
  serveFrontend?: boolean;
  distDir?: string;
}

export function createApp(engine: Engine, opts: CreateAppOptions = {}) {
  const auth = opts.auth || new AuthManager();
  const app = express();

  const authLimiter = new RateLimiter(60_000, 12);
  const controlLimiter = new RateLimiter(60_000, 40);
  const emergencyLimiter = new RateLimiter(60_000, 20);
  const modelLimiter = new RateLimiter(60_000, 20);
  let configMutationInFlight = false;
  let symbolsMutationInFlight = false;

  app.disable("x-powered-by");
  app.use(securityHeadersMiddleware);
  app.use(express.json({ limit: "1mb" }));
  app.use(csrfProtectionMiddleware);

  const requireRateLimit = (limiter: RateLimiter, group: string) => (req: Request, res: Response, next: NextFunction) => {
    const key = `${group}:${clientIpOf(req)}`;
    const chk = limiter.check(key);
    if (!chk.allowed) {
      res.setHeader("Retry-After", String(chk.retryAfterSec));
      engine.recordDiagnostic("security", "warn", `Rate limit exceeded on ${group} from ${clientIpOf(req)}`);
      return res.status(429).json({ error: `Rate limit exceeded; retry in ${chk.retryAfterSec}s` });
    }
    next();
  };

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    if (auth.isAuthenticatedRequest(req)) return next();
    return res.status(401).json({
      error: "Authentication required for remote access",
      auth_required: true,
      mode: auth.getMode(),
      passcode_kind: auth.getPasscodeKind(),
      require_passphrase: (process.env.CALIBRAIN_REQUIRE_PASSPHRASE || "").trim() === "1",
    });
  };

  const auditSecurity = (req: Request, severity: "info" | "warn" | "critical", msg: string, symbol: string | null = null) => {
    const ip = clientIpOf(req);
    engine.recordDiagnostic("security", severity, `[${ip}] ${msg}`, symbol);
  };

  // ------------------------------------------------------------------ public health & auth routes
  app.get("/api/health", (_req, res) => {
    const dbHealth = getDbHealth();
    const ready = dbHealth.available && !engine.reconciliationPending;
    res.json({
      ok: true,
      ready,
      app: "ai-harness",
      pid: process.pid,
      uptime_s: Math.max(0, Math.round(Date.now() / 1000 - engine.started_at)),
      db_available: dbHealth.available,
      halted: Boolean(engine.haltedReason),
      reconciliation_pending: Boolean(engine.reconciliationPending),
    });
  });

  app.get("/api/auth/status", (req, res) => {
    res.json(auth.getStatus(req));
  });

  app.post("/api/auth/claim", requireRateLimit(authLimiter, "auth_claim"), async (req, res) => {
    try {
      const passcode = String(req.body?.passcode || "");
      const session = await auth.claimAsync(passcode);
      auditSecurity(req, "warn", "Operator passcode claimed via bootstrap route");
      return res.json({ ok: true, ...session, mode: auth.getMode(), passcode_kind: auth.getPasscodeKind() });
    } catch (err: any) {
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/auth/login", requireRateLimit(authLimiter, "auth_login"), async (req, res) => {
    try {
      const passcode = String(req.body?.passcode || "");
      const session = await auth.loginAsync(passcode, clientIpOf(req));
      auditSecurity(req, "info", "Operator authenticated via login");
      return res.json({ ok: true, ...session, mode: auth.getMode(), passcode_kind: auth.getPasscodeKind() });
    } catch (err: any) {
      if (err instanceof AuthLockoutError) {
        res.setHeader("Retry-After", String(err.retryAfterSec));
        auditSecurity(req, "warn", `Operator login locked out for ${err.retryAfterSec}s`);
        return res.status(429).json({ error: err.message, retry_after_sec: err.retryAfterSec });
      }
      auditSecurity(req, "warn", "Failed operator login attempt");
      return res.status(401).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    const tok = auth.extractBearer(req);
    const revoked = tok ? auth.revokeToken(tok) : false;
    if (revoked) auditSecurity(req, "info", "Operator signed out");
    return res.json({ ok: true });
  });

  // Protect all remaining /api/* endpoints for remote access
  app.use("/api", requireAuth);

  app.get("/api/apple-intelligence/status", (_req, res) => {
    if (engine.s.gemini_only_mode) {
      return res.json({
        available: false,
        enabled: false,
        platform: process.platform,
        provider_mode: "SINGLE_PROVIDER",
        active_provider: "gemini",
        reason: "Apple Intelligence is disabled in Gemini-only SINGLE_PROVIDER mode",
      });
    }
    return res.json(appleIntelligenceStatus());
  });

  app.post("/api/apple-intelligence/generate", requireRateLimit(modelLimiter, "apple_generate"), async (req, res) => {
    if (engine.s.gemini_only_mode) {
      return res.status(403).json({
        ok: false,
        text: null,
        error: "Apple Intelligence is disabled in Gemini-only SINGLE_PROVIDER mode",
      });
    }
    const prompt = String(req.body?.prompt || "").trim();
    if (!prompt) return res.status(400).json({ error: "prompt is required" });
    if (prompt.length > 32_000) return res.status(400).json({ error: "prompt exceeds 32,000 character limit" });
    try {
      const timeoutMs = Math.max(5000, engine.s.kairos_timeout_s * 1000);
      const result = await appleIntelligenceGenerate(prompt, timeoutMs);
      if (!result.ok) {
        return res.status(502).json({
          ok: false,
          text: null,
          error: redactSecrets(String(result.error || "Apple Intelligence generation failed")),
        });
      }
      return res.json(result);
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        text: null,
        error: redactSecrets(String(err?.message || err)),
      });
    }
  });

  app.post("/api/auth/change", requireRateLimit(authLimiter, "auth_change"), async (req, res) => {
    try {
      const currentPasscode = req.body?.current_passcode != null ? String(req.body.current_passcode) : null;
      const newPasscode = String(req.body?.new_passcode || "");
      const session = await auth.changePasscodeAsync(currentPasscode, newPasscode, isLocalDirectRequest(req), clientIpOf(req));
      const oldTok = auth.extractBearer(req);
      if (oldTok) auth.revokeToken(oldTok);
      auditSecurity(req, "warn", `Operator passcode updated (${auth.getPasscodeKind()})`);
      return res.json({ ok: true, ...session, mode: auth.getMode(), passcode_kind: auth.getPasscodeKind() });
    } catch (err: any) {
      if (err instanceof AuthLockoutError) {
        res.setHeader("Retry-After", String(err.retryAfterSec));
        return res.status(429).json({ error: err.message, retry_after_sec: err.retryAfterSec });
      }
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  // ------------------------------------------------------------------ diagnostics & overview
  app.get("/api/diagnostics", (_req, res) => {
    const store = engine.store;
    const freshness: Record<string, any> = {};
    for (const sym of engine.s.symbols) {
      const st = store.state[sym];
      if (st) {
        freshness[sym] = {
          ...st.freshnessSummary(),
          gaps: st.missing_candle_gaps,
        };
      }
    }
    res.json({
      diagnostics: engine.diagnostics.slice(0, 200),
      persistence: engine.persistence.diagnostics,
      private_stream: engine.privateStreamHealth,
      sync_error: engine.syncError,
      halted_reason: engine.haltedReason,
      reconciliation_pending: engine.reconciliationPending,
      freshness,
    });
  });

  app.get("/api/overview", (_req, res) => {
    const s = engine.s;
    const st = engine.store;
    const labelledTotal = engine.decisions.filter((d) => d.label_json != null).length;
    const freshness: Record<string, any> = {};
    for (const sym of s.symbols) {
      const symState = st.state[sym];
      if (symState) {
        freshness[sym] = {
          ...symState.freshnessSummary(),
          gaps: symState.missing_candle_gaps,
        };
      }
    }
    res.json({
      settings: s.publicView(),
      run: engine.run,
      uptime_s: Date.now() / 1000 - engine.started_at,
      data: {
        ws_connected: st.ws_connected,
        ws_messages: st.ws_messages,
        ws_last_msg_age_s: st.ws_last_msg ? Date.now() / 1000 - st.ws_last_msg : null,
        errors: st.data_errors.slice(-15),
        fear_greed: st.context.fear_greed,
        macro: st.context.macro,
        freshness,
      },
      kairos: {
        provider: engine.kairos.provider,
        label: engine.kairos.spec.label,
        model_id: engine.kairos.model,
        configured: engine.hasReadyAiProvider(),
        primary_configured: engine.kairos.configured,
        effective_provider: engine.resolveEffectiveAiProvider(),
        requests_last_hour: engine.budget.used(),
        budget_per_hour: engine.budget.perHour,
        news_requests_last_hour: engine.newsBudget.used(),
        last_error: engine.last_decision_error,
        probe_rate: engine.probe_rate,
        inflight: Array.from(engine.inflight).sort(),
      },
      account: engine.accountState,
      accounting: engine.getAccountingLedger(engine.run?.id ?? null),
      portfolio_risk: engine.getPortfolioRiskSnapshot(),
      regimes: engine.getRegimeSnapshots(),
      adaptive_strategy: {
        mode: s.adaptive_strategy_mode,
        pinned_strategy_id: s.pinned_strategy_id,
        strategies: engine.adaptiveStrategy.listStrategies(),
      },
      executor_error: engine.syncError || (engine.accountState ? null : `no Binance ${s.venue} keys configured`),
      halted_reason: engine.haltedReason,
      reconciliation_pending: engine.reconciliationPending,
      diagnostics: engine.diagnostics.slice(0, 30),
      persistence: engine.persistence.diagnostics,
      labelled_total: labelledTotal,
    });
  });

  // ------------------------------------------------------------------ market & monitor
  app.get("/api/market/:symbol", (req, res) => {
    const sym = String(req.params.symbol || "").toUpperCase();
    if (!SYMBOL_RE.test(sym) || !Object.hasOwn(engine.store.state, sym)) {
      return res.status(404).json({ error: "unknown symbol" });
    }
    const st = engine.store.state[sym];
    if (!st) return res.status(404).json({ error: "unknown symbol" });
    let tf = String(req.query.tf || engine.s.decision_tf);
    if (!(TIMEFRAMES as readonly string[]).includes(tf)) tf = engine.s.decision_tf;

    const bars = (st.bars[tf] || []).slice(-300).map(barAsDict);
    if (!engine.latest_state[sym]) engine.updatePreview(sym);
    const preview = engine.latest_state[sym] || null;
    const news = engine.store.context.news
      .filter((n) => (n.symbols || []).includes(sym) || n.market_wide)
      .slice(0, 20);

    return res.json({
      symbol: sym,
      tf,
      bars,
      ticker: st.ticker,
      testnet_ticker: st.testnet_ticker,
      freshness: st.freshnessSummary(),
      gaps: st.missing_candle_gaps,
      book: {
        bids: st.bids.slice(0, 15),
        asks: st.asks.slice(0, 15),
        age_s: st.book_ts ? Date.now() / 1000 - st.book_ts : null,
      },
      flow: {
        "5m": st.flowWindow(5),
        "15m": st.flowWindow(15),
        "60m": st.flowWindow(60),
      },
      liquidations: {
        "15m": st.liqWindow(15),
        "60m": st.liqWindow(60),
        recent: st.liquidations.slice(-20),
      },
      oi_history: st.oi_history.slice(-96),
      ls_ratio: st.ls_ratio.slice(-48),
      funding_history: st.funding_history.slice(-21),
      instrument: st.instrument,
      state_preview: preview,
      news,
    });
  });

  app.get("/api/monitor", (_req, res) => {
    const s = engine.s;
    const latestBySym = new Map<string, any>();
    for (const d of engine.decisions) {
      if (!d.probe && !latestBySym.has(d.symbol)) {
        latestBySym.set(d.symbol, d);
      }
    }
    const rows: any[] = [];
    const tape: any[] = [];
    const now = Date.now() / 1000;
    const regimeSnaps = engine.getRegimeSnapshots();

    for (const sym of s.symbols) {
      const st = engine.store.get(sym);
      const t = st.ticker;
      const last = t.lastPrice ?? null;
      const tn = st.testnet_ticker?.lastPrice ?? null;
      const d = latestBySym.get(sym);
      const fresh = st.freshnessSummary(now);
      const totalGaps = Object.values(st.missing_candle_gaps).reduce((a, b) => a + b, 0);
      const regimeSnap = regimeSnaps[sym];
      const stratSel = regimeSnap ? engine.adaptiveStrategy.selectForContext(regimeSnap, s) : null;
      rows.push({
        symbol: sym,
        last,
        mark: t.markPrice ?? null,
        index: t.indexPrice ?? null,
        bid: t.bid1Price ?? null,
        ask: t.ask1Price ?? null,
        pct24h: t.price24hPcnt != null ? 100 * Number(t.price24hPcnt) : null,
        high24h: t.highPrice24h ?? null,
        low24h: t.lowPrice24h ?? null,
        turnover24h: t.turnover24h != null ? Number(t.turnover24h) : null,
        oi_value: t.openInterestValue != null ? Number(t.openInterestValue) : null,
        funding: t.fundingRate != null ? Number(t.fundingRate) : null,
        next_funding_ms: t.nextFundingTime != null ? Number(t.nextFundingTime) : null,
        testnet_last: tn,
        divergence_bp: (() => {
          const tnNum = Number(tn);
          const lastNum = Number(last);
          return tn != null && last != null && Number.isFinite(tnNum) && Number.isFinite(lastNum) && lastNum > 0
            ? Math.round(10000 * (tnNum / lastNum - 1) * 10) / 10
            : null;
        })(),
        spark: st.closes("15").slice(-96),
        age_s: st.last_update ? Math.round((now - st.last_update) * 10) / 10 : null,
        ticker_age_s: fresh.ticker_age_s,
        derivs_fresh: fresh.derivs_fresh,
        derivs_age_s: fresh.derivs_age_s,
        gaps: totalGaps,
        regime: regimeSnap?.regime ?? null,
        regime_confidence: regimeSnap?.confidence ?? null,
        strategy_id: stratSel?.strategy_id ?? null,
        strategy_name: stratSel?.strategy_name ?? null,
        decision: d
          ? {
              ts: d.ts,
              action: d.action,
              error: d.error_kind,
              ev_long: d.decision_json?.ev_long_r ?? null,
              ev_short: d.decision_json?.ev_short_r ?? null,
              strategy_id: d.decision_json?.strategy_id ?? null,
              regime: d.decision_json?.regime ?? null,
            }
          : null,
      });

      for (const [tsMs, side, notional] of st.liquidations.slice(-40)) {
        tape.push({
          ts: tsMs / 1000,
          symbol: sym,
          kind: "LIQ",
          side: side === "Buy" ? "LONG" : "SHORT",
          notional,
        });
      }
      for (const [tsMs, side, qty, px, notional] of st.large_trades.slice(-40)) {
        tape.push({
          ts: tsMs / 1000,
          symbol: sym,
          kind: "BLOCK",
          side: side === "Buy" ? "BUY" : "SELL",
          notional,
          price: px,
          qty,
        });
      }
    }

    tape.sort((a, b) => b.ts - a.ts);
    const ctx = engine.store.context;
    res.json({
      rows,
      tape: tape.slice(0, 80),
      universe: ctx.universe,
      universe_ts: ctx.universe_ts,
      news: ctx.news.slice(0, 40),
      macro: ctx.macro,
      macro_ts: ctx.macro_ts,
      fear_greed: ctx.fear_greed,
      fear_greed_ts: ctx.fear_greed_ts,
      news_ts: ctx.news_ts,
      server_ts: now,
    });
  });

  app.get("/api/perf", (_req, res) => {
    const out: Record<string, [number, number][]> = {};
    for (const sym of engine.s.symbols) {
      const bars = engine.store.get(sym).closedBars("5").slice(-288);
      if (bars.length) {
        const byT = new Map<number, number>();
        for (const b of bars) {
          const tSec = Math.floor(b.t / 1000);
          if (Number.isFinite(tSec) && Number.isFinite(b.c)) byT.set(tSec, b.c);
        }
        const sorted = Array.from(byT.entries()).sort((a, b) => a[0] - b[0]);
        if (sorted.length) out[sym] = sorted;
      }
    }
    const vals = Object.values(out);
    if (!vals.length) return res.json({});
    const start = Math.max(...vals.map((v) => v[0][0]));
    const result: Record<string, [number, number][]> = {};
    for (const [sym, pts] of Object.entries(out)) {
      const filtered = pts.filter((p) => p[0] >= start);
      if (!filtered.length) continue;
      const base = filtered[0][1];
      if (!base) continue;
      result[sym] = filtered.map(([t, c]) => [t, Math.round(100 * (c / base - 1) * 10000) / 10000]);
    }
    return res.json(result);
  });

  app.get("/api/market-map", (req, res) => {
    const rawN = Number(req.query.n ?? 200);
    const n = Number.isFinite(rawN) ? Math.max(0, Math.min(Math.trunc(rawN), 2000)) : 200;
    const ctx = engine.store.context;
    const uni = ctx.universe_map.length ? ctx.universe_map : ctx.universe;
    res.json({ universe: n ? uni.slice(0, n) : uni, total: uni.length, ts: ctx.universe_ts });
  });

  // ------------------------------------------------------------------ decisions, trades, runs, eval
  app.get("/api/decisions", (req, res) => {
    const sym = req.query.symbol ? String(req.query.symbol).toUpperCase() : null;
    const rawLim = Number(req.query.limit || 100);
    const limit = Number.isFinite(rawLim) ? Math.max(1, Math.min(Math.trunc(rawLim), 1000)) : 100;
    const list = engine.decisions
      .filter((d) => !d.probe && (!sym || d.symbol === sym))
      .slice(0, limit)
      .map((d) => engine.decisionView(d));
    res.json(list);
  });

  app.get("/api/decision/:id", (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "invalid decision id" });
    const d = engine.decisions.find((x) => x.id === id);
    if (!d) return res.status(404).json({ error: "not found" });
    const probes = engine.decisions.filter((x) => x.probe_of === id);
    res.json({ ...d, probes });
  });

  const parseOptionalRunId = (raw: unknown): { ok: true; value: number | null } | { ok: false } => {
    if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
    const n = Number(raw);
    if (!Number.isInteger(n) || n <= 0) return { ok: false };
    return { ok: true, value: n };
  };

  app.get("/api/trades", (req, res) => {
    const parsedRun = parseOptionalRunId(req.query.run);
    if (!parsedRun.ok) return res.status(400).json({ error: "invalid run id" });
    const runId = parsedRun.value;
    const list = engine.trades.filter((t) => !runId || t.run_id === runId).slice(0, 1000);
    res.json(list);
  });

  app.get("/api/runs", (_req, res) => {
    res.json(engine.runsList());
  });

  app.post("/api/runs/start", requireRateLimit(controlLimiter, "runs_start"), (req, res) => {
    const open = engine.trades.some((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain");
    if (open) {
      return res.status(409).json({ error: "close or resolve open/uncertain bot trades first (KILL, or wait for their exits) so each run's P&L stays its own" });
    }
    if (engine.emergencyFailures.some((f) => !f.resolved)) {
      return res.status(409).json({ error: "resolve pending emergency protection/exit failures first before starting a new run" });
    }
    const name = String(req.body?.name || "").trim().slice(0, 80) || `Run ${engine.runs.length + 1}`;
    const notes = req.body?.notes ? String(req.body.notes).trim().slice(0, 500) : null;
    const run = engine.createRun(name, notes);
    auditSecurity(req, "info", `Started new run "${run.name}" (#${run.id})`);
    engine.emit("event", engine.recordEvent("warn", "run", `started ${run.name}`));
    engine.emit("settings", {});
    return res.json(run);
  });

  app.get("/api/news", (_req, res) => {
    res.json({ headlines: engine.store.context.news.slice(0, 60), forecasts: engine.newsForecasts });
  });

  app.post("/api/news/analyze", requireRateLimit(modelLimiter, "news_analyze"), async (_req, res) => {
    if (!engine.hasReadyAiProvider()) return res.status(400).json({ error: engine.s.modelNotConfiguredMessage() });
    try {
      const analyzed = await engine.analyzeLatestNews(6);
      return res.json({ ok: true, analyzed, headlines: engine.store.context.news.slice(0, 60), forecasts: engine.newsForecasts });
    } catch (err: any) {
      return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.get("/api/events", (_req, res) => {
    res.json(engine.events.slice(0, 200));
  });

  app.get("/api/metrics", (req, res) => {
    const parsedRun = parseOptionalRunId(req.query.run);
    if (!parsedRun.ok) return res.status(400).json({ error: "invalid run id" });
    const rawHours = req.query.hours;
    let sinceTs: number | null = null;
    if (rawHours !== undefined && rawHours !== "") {
      const hours = Number(rawHours);
      if (!Number.isFinite(hours) || hours <= 0) {
        return res.status(400).json({ error: "hours must be a positive number" });
      }
      sinceTs = Date.now() / 1000 - hours * 3600;
    }
    res.json(
      engine.computeMetrics({
        symbol: req.query.symbol ? String(req.query.symbol).toUpperCase() : null,
        sinceTs,
        tf: req.query.tf ? String(req.query.tf) : null,
        qset: req.query.qset ? String(req.query.qset) : null,
        runId: parsedRun.value,
        model: req.query.model ? String(req.query.model) : null,
      })
    );
  });

  app.get("/api/validation", (req, res) => {
    const parsedRun = parseOptionalRunId(req.query.run);
    if (!parsedRun.ok) return res.status(400).json({ error: "invalid run id" });
    res.json(
      engine.computeValidation({
        runId: parsedRun.value,
        model: req.query.model ? String(req.query.model) : null,
        tf: req.query.tf ? String(req.query.tf) : null,
      })
    );
  });

  app.get("/api/readings", (req, res) => {
    const sym = String(req.query.symbol || "").toUpperCase();
    if (!sym || !SYMBOL_RE.test(sym)) return res.status(400).json({ error: "valid symbol is required" });
    const rawLim = Number(req.query.limit || 300);
    const limit = Number.isFinite(rawLim) ? Math.max(10, Math.min(Math.trunc(rawLim), 1000)) : 300;
    return res.json(engine.readings(sym, limit));
  });

  app.post("/api/readings/backfill", requireRateLimit(modelLimiter, "backfill"), (req, res) => {
    const sym = String(req.body?.symbol || "").toUpperCase();
    if (!SYMBOL_RE.test(sym)) return res.status(400).json({ error: "valid symbol is required" });
    const out = engine.startBackfill(sym, req.body?.bars);
    res.status(out.ok ? 200 : 400).json(out);
  });

  app.get("/api/report", (req, res) => {
    const parsedRun = parseOptionalRunId(req.query.run);
    if (!parsedRun.ok) return res.status(400).json({ error: "invalid run id" });
    const rawHours = req.query.hours;
    let sinceTs: number | null = null;
    if (rawHours !== undefined && rawHours !== "") {
      const hours = Number(rawHours);
      if (!Number.isFinite(hours) || hours <= 0) {
        return res.status(400).json({ error: "hours must be a positive number" });
      }
      sinceTs = Date.now() / 1000 - hours * 3600;
    }
    const md = engine.renderReport({
      symbol: req.query.symbol ? String(req.query.symbol).toUpperCase() : null,
      sinceTs,
      tf: req.query.tf ? String(req.query.tf) : null,
      qset: req.query.qset ? String(req.query.qset) : null,
      runId: parsedRun.value,
      model: req.query.model ? String(req.query.model) : null,
    });
    res.type("text/markdown").send(md);
  });

  // ------------------------------------------------------------------ controls, strategy, config, keys, universe
  app.post("/api/trading", requireRateLimit(controlLimiter, "trading"), (req, res) => {
    if (typeof req.body?.enabled !== "boolean") {
      return res.status(400).json({ error: "enabled (boolean) is required" });
    }
    const enabled = req.body.enabled;
    if (enabled && !engine.privateClient) {
      return res.status(400).json({ error: `no Binance ${engine.s.venue} keys configured` });
    }
    if (enabled && engine.reconciliationPending) {
      return res.status(409).json({ error: "Startup exchange reconciliation is still pending; verify positions before enabling automation" });
    }
    if (enabled && engine.s.venue === "binance") {
      const phrase = String(req.body?.confirmation_phrase || "").trim().toUpperCase();
      const confirmed = Boolean(req.body?.confirm_live) && phrase === "ENABLE LIVE FUTURES";
      if (!confirmed) {
        return res.status(400).json({
          error: "Enabling LIVE Binance Futures requires explicit confirmation (confirm_live=true and confirmation_phrase='ENABLE LIVE FUTURES')",
          live_confirmation_required: true,
        });
      }
    }
    if (enabled && engine.haltedReason) {
      if (!req.body?.clear_halt) {
        return res.status(409).json({ error: `halted: ${engine.haltedReason}. Send clear_halt=true to resume.` });
      }
      if (engine.emergencyFailures.some((f) => !f.resolved)) {
        return res.status(409).json({ error: "Cannot clear halt while unresolved emergency close/protection failures exist; resolve them first" });
      }
      engine.haltedReason = null;
      engine.riskState.halt_origin = null;
      engine.scheduleSave(true);
      auditSecurity(req, "warn", "Trading halt cleared and automation resumed");
    }
    engine.s.trading_enabled = enabled;
    auditSecurity(req, enabled ? "warn" : "info", `${engine.s.venue} automation ${enabled ? "ENABLED" : "PAUSED"}`);
    engine.emit("event", engine.recordEvent("warn", "trading_toggled", `${engine.s.venue} trading ${enabled ? "ENABLED" : "disabled"} from dashboard`));
    engine.emit("settings", {});
    return res.json({ trading_enabled: engine.s.trading_enabled, halted_reason: engine.haltedReason });
  });

  app.post("/api/close", requireRateLimit(emergencyLimiter, "close"), async (req, res) => {
    if (!engine.privateClient) return res.status(400).json({ error: `no Binance ${engine.s.venue} keys configured` });
    const symbol = String(req.body?.symbol || "").trim().toUpperCase();
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "valid symbol is required" });

    const rawSide = req.body?.side;
    let side: "long" | "short" | undefined;
    if (rawSide !== undefined && rawSide !== null && String(rawSide).trim() !== "") {
      const s = String(rawSide).trim().toLowerCase();
      if (s !== "long" && s !== "short") {
        return res.status(400).json({ error: "side must be 'long' or 'short'" });
      }
      side = s;
    }

    const rawPosSide = req.body?.position_side ?? req.body?.positionSide;
    let positionSide: "BOTH" | "LONG" | "SHORT" | undefined;
    if (rawPosSide !== undefined && rawPosSide !== null && String(rawPosSide).trim() !== "") {
      const ps = String(rawPosSide).trim().toUpperCase();
      if (ps !== "BOTH" && ps !== "LONG" && ps !== "SHORT") {
        return res.status(400).json({ error: "position_side must be BOTH, LONG, or SHORT" });
      }
      positionSide = ps;
    }

    if (
      (side === "long" && positionSide === "SHORT") ||
      (side === "short" && positionSide === "LONG")
    ) {
      return res.status(400).json({ error: "side conflicts with position_side" });
    }

    if (engine.s.venue === "binance" && !isLocalDirectRequest(req) && !req.body?.confirm_live) {
      return res.status(400).json({
        error: "Remote live position closure requires confirm_live=true",
        live_confirmation_required: true,
      });
    }
    try {
      const ok = await engine.closePosition(symbol, "manual", { side, positionSide });
      auditSecurity(
        req,
        ok ? "warn" : "critical",
        `Manual close requested for ${symbol}${side ? ` (${side})` : ""} (closed=${ok})`,
        symbol
      );
      const matchingFailure = !ok
        ? engine.emergencyFailures.find(
            (f) => !f.resolved && f.symbol === symbol && (!side || !f.side || f.side === side)
          )?.error ||
          engine.trades.find(
            (t) =>
              t.symbol === symbol &&
              (t.status === "open" || t.status === "opening") &&
              (!side || t.side === side) &&
              t.close_error
          )?.close_error ||
          null
        : null;
      return res.json({
        closed: ok,
        symbol,
        side: side ?? null,
        position_side: positionSide ?? null,
        ...(matchingFailure ? { error: redactSecrets(matchingFailure) } : {}),
      });
    } catch (err: any) {
      if (err instanceof BinanceValidationError) {
        return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
      }
      return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/kill", requireRateLimit(emergencyLimiter, "kill"), async (req, res) => {
    if (engine.s.venue === "binance" && !isLocalDirectRequest(req) && !req.body?.confirm_live) {
      return res.status(400).json({
        error: "Remote live KILL switch requires confirm_live=true",
        live_confirmation_required: true,
      });
    }
    try {
      const result = await engine.killAll("dashboard kill switch");
      auditSecurity(
        req,
        result.verified_flat ? "warn" : "critical",
        `Emergency kill switch activated on ${engine.s.venue} (verified_flat=${result.verified_flat}, remaining=${result.remaining_positions.length})`
      );
      return res.json({
        ok: result.ok,
        killed: result.killed,
        verified_flat: result.verified_flat,
        cancelled_orders: result.cancelled_orders,
        closed_positions: result.closed_positions,
        remaining_positions: result.remaining_positions,
        failures: result.failures,
        trading_enabled: result.trading_enabled,
        halted_reason: result.halted_reason,
      });
    } catch (err: any) {
      auditSecurity(req, "critical", `Emergency kill switch threw unexpectedly on ${engine.s.venue}`);
      return res.status(502).json({ ok: false, error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/decide", requireRateLimit(modelLimiter, "decide"), async (req, res) => {
    const sym = String(req.body?.symbol || "").trim().toUpperCase();
    if (!SYMBOL_RE.test(sym) || !engine.store.state[sym]) return res.status(404).json({ error: "unknown symbol" });
    if (!engine.hasReadyAiProvider()) return res.status(400).json({ error: engine.s.modelNotConfiguredMessage() });
    try {
      const row = await engine.decide(sym, Boolean(req.body?.probe), { manual: true });
      return res.json(row ? engine.decisionView(row) : { skipped: true });
    } catch (err: any) {
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/decision-tf", requireRateLimit(controlLimiter, "decision_tf"), (req, res) => {
    const tf = String(req.body?.tf || "");
    if (!Object.hasOwn(TF_PROFILES, tf)) {
      return res.status(400).json({ error: `timeframe must be one of ${Object.keys(TF_PROFILES).join(", ")} (minutes)` });
    }
    const need = engine.s.requiredRph(tf, engine.probe_rate);
    const raiseBudget = Boolean(req.body?.raise_budget) && need > engine.s.kairos_max_requests_per_hour;
    const ceiling = engine.s.model_spec.maxRph;
    if (raiseBudget && ceiling != null && need > ceiling) {
      return res.status(409).json({
        error: `${TF_PROFILES[tf].label} with ${engine.s.symbols.length} symbols needs ~${need} model requests/hour, but ${engine.s.model_spec.label} allows about ${ceiling}/hour. Use a longer timeframe or a paid API key, then set CTB_KAIROS_MAX_RPH yourself.`,
        need,
        ceiling,
      });
    }
    const prevTf = {
      decision_tf: engine.s.decision_tf,
      horizon_bars: engine.s.horizon_bars,
      atr_tf: engine.s.atr_tf,
      rph: engine.s.kairos_max_requests_per_hour,
      budget: engine.budget.perHour,
    };
    const updates = engine.s.applyTfProfile(tf);
    if (raiseBudget) {
      updates.CTB_KAIROS_MAX_RPH = String(need);
    }
    try {
      saveEnv(updates);
    } catch (err: any) {
      engine.s.decision_tf = prevTf.decision_tf;
      engine.s.horizon_bars = prevTf.horizon_bars;
      engine.s.atr_tf = prevTf.atr_tf;
      engine.s.kairos_max_requests_per_hour = prevTf.rph;
      engine.budget.perHour = prevTf.budget;
      return res.status(500).json({ error: redactSecrets(String(err?.message || err)) });
    }
    engine.feed.decisionTf = tf;
    if (raiseBudget) {
      engine.s.kairos_max_requests_per_hour = need;
      engine.budget.perHour = need;
    }
    engine.fitCalibrator();
    const p = TF_PROFILES[tf];
    auditSecurity(req, "info", `Decision timeframe switched to ${p.label}`);
    engine.emit("event", engine.recordEvent("warn", "decision_tf", `trading timeframe switched to ${p.label}`));
    engine.emit("settings", { decision_tf: tf });
    return res.json(engine.s.publicView());
  });

  app.post("/api/settings", requireRateLimit(controlLimiter, "settings"), (req, res) => {
    const s = engine.s;
    const body = req.body || {};
    const allowed = [
      "min_edge_r",
      "min_setup_quality",
      "risk_per_trade_pct",
      "allow_short",
      "max_positions",
      "max_same_side",
      "max_open_risk_pct",
      "max_notional_usdt",
      "max_symbol_exposure_usdt",
      "max_leverage",
      "daily_loss_limit_pct",
      "max_drawdown_pct",
      "max_consec_losses",
      "signal_max_age_s",
      "max_signal_drift_bp",
      "exploration_mode",
      "explore_min_lean_r",
      "explore_risk_pct",
    ];
    try {
      const cfgSubset: Record<string, any> = {};
      for (const k of allowed) {
        if (k in body && k !== "exploration_mode") cfgSubset[k] = body[k];
      }
      const parsed = s.parseConfig(cfgSubset);
      let nextExploration: boolean | undefined;
      if ("exploration_mode" in body) {
        const rawExp = body.exploration_mode;
        if (typeof rawExp === "boolean") {
          nextExploration = rawExp;
        } else if (typeof rawExp === "number" && (rawExp === 0 || rawExp === 1)) {
          nextExploration = rawExp === 1;
        } else if (typeof rawExp === "string") {
          const low = rawExp.trim().toLowerCase();
          if (["1", "true", "yes", "on"].includes(low)) nextExploration = true;
          else if (["0", "false", "no", "off"].includes(low)) nextExploration = false;
          else throw new Error("exploration_mode must be true/false");
        } else {
          throw new Error("exploration_mode must be true/false");
        }
      }
      let nextProbeRate: number | undefined;
      if ("probe_rate" in body) {
        const pr = Number(body.probe_rate);
        if (!Number.isFinite(pr) || pr < 0 || pr > 0.5) {
          throw new Error("probe_rate must be a number between 0 and 0.5");
        }
        nextProbeRate = pr;
      }
      saveEnv({
        ...s.configEnv(parsed),
        ...(nextExploration !== undefined ? { CTB_EXPLORATION: nextExploration ? "1" : "0" } : {}),
        ...(nextProbeRate !== undefined ? { CTB_PROBE_RATE: String(nextProbeRate) } : {}),
      });
      for (const [k, v] of Object.entries(parsed)) (s as any)[k] = v;
      if (nextExploration !== undefined) s.exploration_mode = nextExploration;
      if (nextProbeRate !== undefined) {
        engine.probe_rate = nextProbeRate;
        s.probe_rate = nextProbeRate;
      }
      auditSecurity(req, "info", `Settings updated (${Object.keys(body).filter((k) => allowed.includes(k) || k === "probe_rate").join(", ")})`);
      engine.emit("event", engine.recordEvent("info", "settings", "settings updated"));
      engine.emit("settings", {});
      return res.json(s.publicView());
    } catch (err: any) {
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.get("/api/strategy", (_req, res) => {
    const s = engine.s;
    const costModel = computeCosts(s);
    const openTrades = engine.trades.filter((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain").length;
    const measuredStopN = engine.trades.filter((t) => t.status === "closed" && (t.close_reason === "stop" || t.close_reason === "stop_loss")).length;
    res.json({
      strategy: s.strategyView(),
      choices: STRATEGY_CHOICES,
      open_trades: openTrades,
      bounds: {
        decision_tf: s.decision_tf,
        horizon_bars: s.horizon_bars,
        min_sl_bp: s.min_sl_bp,
        min_sl_bp_vol: s.min_sl_bp_vol,
        max_sl_bp: s.max_sl_bp,
        sl_atr: s.sl_atr,
        tp_atr: s.tp_atr,
      },
      costs: {
        entry_mode: s.entry_mode,
        target_exit_mode: s.target_exit_mode,
        market_type: s.market_type,
        entry_bp: costModel.entry_bp,
        target_bp: costModel.target_bp,
        stop_bp: costModel.stop_bp,
        time_bp: costModel.neither_bp,
        round_trip_bp: costModel.round_trip_bp,
        funding_bp: costModel.funding_bp,
        maker_fee_bp: s.maker_fee_bp,
        taker_fee_bp: s.taker_fee_bp,
        slippage_bp: s.slippage_bp,
        target_slip_bp: s.target_slip_bp,
        stop_slip_bp: s.stop_slip_bp,
        time_exit_slip_bp: s.time_exit_slip_bp,
        spread_crossing_bp: s.spread_crossing_bp,
        futures_funding_rate_bp: s.futures_funding_rate_bp,
        breakdown: costModel.breakdown,
        source: {
          stop_slip: measuredStopN >= 3 ? "measured" : "default",
          measured_stops: measuredStopN,
        },
      },
    });
  });

  app.post("/api/strategy", requireRateLimit(controlLimiter, "strategy"), async (req, res) => {
    try {
      const out = await engine.setStrategy(req.body || {});
      if (!out.unchanged) {
        auditSecurity(req, "warn", `Strategy changed (${Object.keys(out.changed).join(", ")})`);
      }
      return res.json(out);
    } catch (err: any) {
      return res.status(409).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.get("/api/config", (_req, res) => {
    const s = engine.s;
    const openTrades = engine.trades.filter((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain").length;
    const unresolvedEmergencies = engine.emergencyFailures.filter((f) => !f.resolved).length;
    res.json({
      ...s.configView(),
      context: {
        bracket_mode: s.bracket_mode,
        entry_mode: s.entry_mode,
        open_trades: openTrades,
        unresolved_emergencies: unresolvedEmergencies,
      },
    });
  });

  app.post("/api/config", requireRateLimit(controlLimiter, "config"), async (req, res) => {
    if (configMutationInFlight) {
      return res.status(409).json({ error: "another configuration update is already in progress" });
    }
    configMutationInFlight = true;
    const s = engine.s;
    try {
      const body = req.body || {};
      const confirmLive = body.confirm_live;
      const { confirm_live: _confirmLive, confirmation_phrase: _confirmationPhrase, ...configBody } = body;
      const ch = s.parseConfig(configBody);
      if (!Object.keys(ch).length) return res.json({ ...s.configView(), unchanged: true });
      let nextClient: BinancePrivateClient | null = null;
      if ("venue" in ch) {
        const target = ch.venue as "binance" | "binance-testnet";
        if (engine.trades.some((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain")) {
          return res.status(409).json({ error: `the bot has open or uncertain trades on ${s.venue}; resolve them before switching venue` });
        }
        if (engine.emergencyFailures.some((f) => !f.resolved)) {
          return res.status(409).json({ error: `resolve pending emergency failures on ${s.venue} before switching venue` });
        }
        if (engine.inflight.size > 0) {
          return res.status(409).json({ error: `a decision is currently in flight on ${s.venue}; wait for it to finish before switching venue` });
        }
        const [k, sec] = s.binance_keys[target];
        if (!k || !sec) {
          return res.status(409).json({ error: `no Binance ${target} keys saved yet; add them in KEYS first` });
        }
        if (target === "binance" && !isLocalDirectRequest(req) && !confirmLive) {
          return res.status(400).json({
            error: "Switching remotely to LIVE Binance Futures requires confirm_live=true",
            live_confirmation_required: true,
          });
        }
        // Verify the target venue client before mutating live config, env, or risk state.
        nextClient = new BinancePrivateClient(k, sec, VENUES[target], {
          onDiagnostic: (source, msg, level = "error") => {
            engine.recordDiagnostic("exchange", level === "error" ? "error" : level === "warn" ? "warn" : "info", `${source}: ${msg}`);
          },
        });
        await nextClient.getWalletBalance();
      }
      const prevVenue = s.venue;
      saveEnv(s.configEnv(ch));
      for (const [k, v] of Object.entries(ch)) (s as any)[k] = v;
      engine.invalidateValidationCache?.();
      if ("kairos_max_requests_per_hour" in ch) engine.budget.perHour = ch.kairos_max_requests_per_hour;
      if ("kairos_news_max_per_hour" in ch) engine.newsBudget.perHour = ch.kairos_news_max_per_hour;
      if ("venue" in ch) {
        s.trading_enabled = false;
        engine.switchVenueRiskState(prevVenue, s.venue);
        engine.feed.setVenueRest(s.venue_spec.public_rest);
        for (const st of Object.values(engine.store.state)) {
          st.testnet_ticker = {};
        }
        engine.stopPrivateStream();
        engine.privateClient = nextClient;
        try {
          await engine.syncAccount();
        } catch (syncErr: any) {
          engine.recordDiagnostic("reconciliation", "warn", `syncAccount after venue switch failed: ${redactSecrets(String(syncErr?.message || syncErr))}`);
        }
        if (engine.privateClient) engine.startPrivateStream();
        void Promise.all(s.symbols.map((sym) => engine.feed.pollDerivs(sym).catch((err: any) => { engine.recordDiagnostic("market_data", "warn", "pollDerivs failed for " + sym + ": " + String(err?.message || err)); })));
        engine.createRun(`Run ${engine.runs.length + 1} · ${s.venue_spec.label}`, `Switched venue to ${s.venue_spec.label}`);
        auditSecurity(req, "warn", `Switched execution venue to ${s.venue_spec.label}`);
        engine.emit("event", engine.recordEvent("warn", "venue", `switched venue to ${s.venue_spec.label}`));
        engine.emit("settings", { venue: s.venue });
        return res.json({ ...s.configView(), venue_switched: true, restarting: false });
      }
      auditSecurity(req, "info", `Config updated (${Object.keys(ch).join(", ")})`);
      engine.emit("event", engine.recordEvent("info", "settings", `settings updated from CONFIG`));
      engine.emit("settings", {});
      return res.json(s.configView());
    } catch (err: any) {
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    } finally {
      configMutationInFlight = false;
    }
  });

  app.get("/api/keys", (_req, res) => {
    const s = engine.s;
    const binanceVenues: Record<string, any> = {};
    for (const [v, vs] of Object.entries(VENUES)) {
      const pair = s.binance_keys[v as "binance" | "binance-testnet"];
      binanceVenues[v] = {
        label: vs.label,
        keys_url: vs.keys_url,
        active: v === s.venue,
        api_key: keyHint(pair[0]),
        api_secret: keyHint(pair[1]),
      };
    }
    const openTrades = engine.trades.filter((t) => t.status === "open" || t.status === "opening" || t.order_state === "uncertain").length;
    const unresolvedEmergencies = engine.emergencyFailures.filter((f) => !f.resolved).length;
    const activeInfo = {
      api_key: keyHint(s.binance_api_key),
      api_secret: keyHint(s.binance_api_secret),
      connected: Boolean(engine.privateClient && !engine.syncError),
      error: engine.syncError,
      venue: s.venue,
      equity: engine.accountState?.wallet?.equity ?? null,
      available: engine.accountState?.wallet?.available ?? null,
    };
    let inVaultGemini = false;
    try {
      inVaultGemini = Boolean(defaultVault.getAll()["GEMINI_API_KEY"]);
    } catch {
      inVaultGemini = false;
    }
    const envGemini = (process.env.GEMINI_API_KEY || "").trim();
    const geminiManagedByEnv = !inVaultGemini && Boolean(envGemini) && envGemini !== "MY_GEMINI_API_KEY";
    const appleSt = appleIntelligenceStatus();
    res.json({
      storage: "vault",
      vault_error: s.vaultError,
      open_trades: openTrades,
      unresolved_emergencies: unresolvedEmergencies,
      gemini: {
        ...keyHint(s.getModelApiKey("gemini")),
        model_id: s.getModelId("gemini"),
        requests_last_hour: engine.budget.used(),
        budget_per_hour: engine.budget.perHour,
        managed_by_env: geminiManagedByEnv,
      },
      apple: {
        ...appleSt,
        configured: appleSt.available,
        model_id: s.getModelId("apple"),
      },
      active_model: s.model_provider,
      binance: activeInfo,
      binance_venues: binanceVenues,
      // Legacy aliases preserved for backward compatibility (masked only, zero secrets)
      bybit: activeInfo,
      bybit_venues: binanceVenues,
    });
  });

  app.post(["/api/keys/binance", "/api/keys/bybit"], requireRateLimit(controlLimiter, "keys_binance"), async (req, res) => {
    const key = String(req.body?.api_key || "").trim();
    const secret = String(req.body?.api_secret || "").trim();
    const venue = String(req.body?.venue || engine.s.venue).trim().toLowerCase() as "binance" | "binance-testnet";
    if (!Object.hasOwn(VENUES, venue)) return res.status(400).json({ error: "invalid venue" });
    if (!key || !secret) return res.status(400).json({ error: "both API key and secret are required" });
    if (key.length < 8 || secret.length < 8 || key.length > 256 || secret.length > 256 || /\s/.test(key) || /\s/.test(secret)) {
      return res.status(400).json({ error: "invalid API key or secret format" });
    }
    try {
      const out = await engine.setBinanceKeys(key, secret, venue);
      auditSecurity(req, "warn", `Saved Binance ${venue} API credentials (key hint ${keyHint(key).hint})`);
      return res.json(out);
    } catch (err: any) {
      auditSecurity(req, "warn", `Rejected Binance ${venue} API key update`);
      if (err instanceof BinanceError) {
        if (err.code === -2015 || String(err.message).includes("-2015")) {
          const opposite = venue === "binance" ? "Binance Testnet (testnet.binancefuture.com)" : "Binance Live (binance.com)";
          return res.status(400).json({
            error: redactSecrets(
              `Binance Error -2015 (Invalid API-key, IP, or permissions). Please check: (1) Venue match: if your keys were created on ${opposite}, paste them under ${venue === "binance" ? "Testnet" : "Live Futures"}. (2) Permissions: check "Enable Futures" in Binance API Management. (3) IP access: set to "Unrestricted" in Binance API settings. (4) Ensure entire Key & Secret were copied without spaces.`
            ),
          });
        }
        return res.status(400).json({ error: redactSecrets(`Binance rejected the keys: ${err.code} ${err.message}`) });
      }
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/keys/gemini", requireRateLimit(controlLimiter, "keys_gemini"), async (req, res) => {
    const key = String(req.body?.api_key || "").trim();
    if (!key || key.length < 10 || key.length > 256 || /\s/.test(key)) {
      return res.status(400).json({ error: "valid Gemini API key is required" });
    }
    try {
      const out = await engine.setGeminiKey(key);
      auditSecurity(req, "warn", "Saved and verified Gemini API credential");
      return res.json(out);
    } catch (err: any) {
      auditSecurity(req, "warn", "Failed Gemini API key validation");
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/keys/gemini/test", requireRateLimit(modelLimiter, "gemini_test"), async (_req, res) => {
    try {
      return res.json(await engine.testModel("gemini"));
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/keys/apple/test", requireRateLimit(modelLimiter, "apple_test"), async (_req, res) => {
    try {
      return res.json(await engine.testModel("apple"));
    } catch (err: any) {
      return res.status(502).json({ ok: false, error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/model", requireRateLimit(controlLimiter, "model"), async (req, res) => {
    try {
      const provider = String(req.body?.provider || "").trim().toLowerCase();
      const out = await engine.setModel(provider);
      auditSecurity(req, "info", `Switched model provider to ${provider}`);
      return res.json(out);
    } catch (err: any) {
      return res.status(409).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.get("/api/universe", async (_req, res) => {
    try {
      const s = engine.s;
      const cands = await universeCandidates(engine.store.context.universe_all, s.symbols, s.max_notional_usdt, s.venue_spec.public_rest);
      const perSym = s.requiredRph(undefined, engine.probe_rate) / Math.max(1, s.symbols.length);
      return res.json({
        selected: s.symbols,
        candidates: cands,
        max_symbols: MAX_SYMBOLS,
        budget_per_hour: s.kairos_max_requests_per_hour,
        rph_per_symbol: Math.round(perSym * 100) / 100,
        decision_tf: s.decision_tf,
        thin_depth_usd: s.max_notional_usdt,
        max_entry_slip_bp: s.max_entry_slip_bp,
      });
    } catch (err: any) {
      return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/symbols", requireRateLimit(controlLimiter, "symbols"), async (req, res) => {
    if (symbolsMutationInFlight) {
      return res.status(409).json({ error: "another symbol universe update is already in progress" });
    }
    symbolsMutationInFlight = true;
    try {
      const s = engine.s;
      if (!Array.isArray(req.body?.symbols)) {
        return res.status(400).json({ error: "symbols array is required" });
      }
      const syms: string[] = Array.from(
        new Set(req.body.symbols.map((x: any) => String(x).trim().toUpperCase()).filter(Boolean))
      );
      if (!syms.length) return res.status(400).json({ error: "at least one symbol is required" });
      if (syms.length > MAX_SYMBOLS) return res.status(400).json({ error: `at most ${MAX_SYMBOLS} symbols allowed` });
      const badFormat = syms.find((sym) => !SYMBOL_RE.test(sym));
      if (badFormat) return res.status(400).json({ error: `invalid symbol format: ${badFormat}` });

      let errs: string[];
      try {
        errs = await validateSymbols(syms, s.venue_spec.public_rest);
      } catch (err: any) {
        return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
      }
      if (errs.length) return res.status(400).json({ error: errs.join("; ") });
      const dropped = s.symbols.filter((x) => !syms.includes(x));
      const openSym = dropped.find((sym) =>
        engine.trades.some((t) => t.symbol === sym && (t.status === "open" || t.status === "opening" || t.order_state === "uncertain"))
      );
      if (openSym) {
        return res.status(409).json({ error: `${openSym} has an open or uncertain bot trade; resolve it before removing it from the universe` });
      }
      const emergencySym = dropped.find((sym) => engine.emergencyFailures.some((f) => !f.resolved && f.symbol === sym));
      if (emergencySym) {
        return res.status(409).json({ error: `${emergencySym} has an unresolved emergency failure; resolve it before removing it from the universe` });
      }
      const inflightSym = dropped.find((sym) => engine.inflight.has(sym));
      if (inflightSym) {
        return res.status(409).json({ error: `${inflightSym} has a decision in flight; wait for it to finish before removing it from the universe` });
      }
      const perDec = s.symmetrize ? 2 : 1;
      const need = Math.round(syms.length * (60 / s.decision_tf_minutes) * (perDec + 3 * engine.probe_rate));
      const updates: Record<string, string> = { CTB_SYMBOLS: syms.join(",") };
      let raiseBudgetTo: number | null = null;
      if (need > s.kairos_max_requests_per_hour) {
        if (!req.body?.raise_budget) {
          return res.status(409).json({
            error: `${syms.length} symbols on ${s.decision_tf_minutes}m bars need ~${need} model requests/hour; cap is ${s.kairos_max_requests_per_hour}.`,
            need,
          });
        }
        const ceiling = s.model_spec.maxRph;
        if (ceiling != null && need > ceiling) {
          return res.status(409).json({
            error: `${syms.length} symbols on ${s.decision_tf_minutes}m bars need ~${need} model requests/hour, but ${s.model_spec.label} allows about ${ceiling}/hour. Choose a longer timeframe, fewer symbols, or a paid API key and set CTB_KAIROS_MAX_RPH yourself.`,
            need,
            ceiling,
          });
        }
        raiseBudgetTo = need;
        updates.CTB_KAIROS_MAX_RPH = String(need);
      }
      try {
        saveEnv(updates);
      } catch (err: any) {
        return res.status(500).json({ error: redactSecrets(String(err?.message || err)) });
      }
      if (raiseBudgetTo != null) {
        s.kairos_max_requests_per_hour = raiseBudgetTo;
        engine.budget.perHour = raiseBudgetTo;
      }
      const added = syms.filter((x) => !s.symbols.includes(x));
      for (const sym of dropped) {
        delete engine.store.state[sym];
        delete engine.latest_state[sym];
      }
      s.symbols = syms;
      engine.store.symbols = [...syms];
      for (const sym of syms) engine.store.get(sym);
      if (added.length > 0 || dropped.length > 0) {
        // Keep the existing stream live while warming up newly added symbols so open positions keep real-time ticks.
        if (added.length > 0) {
          try {
            await engine.feed.warmup();
          } catch (err: any) {
            engine.recordDiagnostic("market_data", "warn", `Warmup error after symbol update: ${String(err?.message || err)}`);
          }
        }
        engine.feed.stop();
        engine.feed.start();
      }
      auditSecurity(req, "info", `Universe updated to ${syms.join(", ")}`);
      engine.emit("event", engine.recordEvent("warn", "symbols", `universe updated to ${syms.join(", ")}`));
      engine.emit("settings", { symbols: syms });
      return res.json({ ok: true, symbols: syms, need_rph: need, restarting: false });
    } catch (err: any) {
      if (!res.headersSent) {
        return res.status(500).json({ error: redactSecrets(String(err?.message || err)) });
      }
      return undefined;
    } finally {
      symbolsMutationInFlight = false;
    }
  });

  app.get("/api/risk-incidents", (_req, res) => {
    res.json({
      incidents: readRiskIncidentsDb(100),
      active_in_memory: engine.riskIncidents.slice(0, 50),
    });
  });

  app.get("/api/strategies", (_req, res) => {
    const regimes = engine.getRegimeSnapshots();
    const liveSelections = engine.getStrategySelectionSnapshots();
    const records = engine.adaptiveStrategy.listStrategies();
    const selectionBySymbol: Record<string, any> = {};
    for (const [sym, reg] of Object.entries(regimes)) {
      selectionBySymbol[sym] =
        liveSelections[sym] ||
        (engine.s.strategy_selection_enabled
          ? engine.strategySelector.select({
              symbol: sym,
              marketType: engine.s.market_type || "futures",
              timeframe: engine.s.decision_tf,
              regime: reg,
              marketState: null,
              executionMode: engine.s.venue === "binance-testnet" ? "testnet" : "live",
              allowDegradedEntries: engine.s.allow_degraded_strategy_entries,
              records,
              pinnedStrategyId: engine.s.adaptive_strategy_mode === "pinned" ? engine.s.pinned_strategy_id : null,
              operationalBlockReason: engine.haltedReason || (engine.reconciliationPending ? "reconciliation pending" : null),
            })
          : engine.adaptiveStrategy.selectForContext(reg, engine.s));
    }
    res.json({
      mode: engine.s.adaptive_strategy_mode,
      strategy_selection_enabled: engine.s.strategy_selection_enabled,
      pinned_strategy_id: engine.s.pinned_strategy_id,
      strategies: records,
      selection_by_symbol: selectionBySymbol,
      evaluations: engine.refreshStrategyEvaluations(false),
    });
  });

  app.get("/api/strategies/performance", (_req, res) => {
    return res.json(engine.getStrategiesPerformanceReport());
  });

  app.get("/api/strategies/:id", (req, res) => {
    const strategyId = String(req.params.id || "").trim();
    const rec = engine.adaptiveStrategy.listStrategies().find((r) => r.strategy_id === strategyId);
    if (!rec) return res.status(404).json({ error: `strategy ${strategyId} not found` });
    const evalEntry = engine.refreshStrategyEvaluations(false).find((e) => e.strategy.strategy_id === strategyId) || null;
    const perf = engine.getStrategyPerformanceSnapshots().strategies.find((p: any) => p.strategy_id === strategyId) || null;
    return res.json({
      strategy: rec,
      health: evalEntry?.health ?? null,
      edge_expiration: evalEntry?.edge_expiration ?? null,
      performance: perf,
    });
  });

  app.get("/api/strategy-selection", (req, res) => {
    const rawSym = req.query.symbol ? String(req.query.symbol).trim().toUpperCase() : null;
    if (rawSym && !SYMBOL_RE.test(rawSym)) return res.status(400).json({ error: "invalid symbol" });
    const selections = engine.getStrategySelectionSnapshots();
    const regimes = engine.getRegimeSnapshots();
    const selectedSymbol = rawSym || engine.s.symbols[0] || null;
    return res.json({
      strategy_selection_enabled: engine.s.strategy_selection_enabled,
      mode: engine.s.adaptive_strategy_mode,
      pinned_strategy_id: engine.s.pinned_strategy_id,
      selection: selectedSymbol ? (selections[selectedSymbol] ?? null) : null,
      selections_by_symbol: rawSym ? (selections[rawSym] ? { [rawSym]: selections[rawSym] } : {}) : selections,
      regimes: rawSym ? (regimes[rawSym] ? { [rawSym]: regimes[rawSym] } : {}) : regimes,
    });
  });

  app.get("/api/strategy-health", (_req, res) => {
    return res.json({
      evaluated_at: Date.now(),
      strategies: engine.getStrategyHealthSnapshots(),
    });
  });

  app.get("/api/strategy-performance", (_req, res) => {
    return res.json(engine.getStrategyPerformanceSnapshots());
  });

  // ------------------------------------------------------------------ Phase 4 Signal Contract, Calibration & Attribution APIs
  app.get("/api/signals", (req, res) => {
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 100;
    const symbol = typeof req.query.symbol === "string" && req.query.symbol.trim()
      ? req.query.symbol.trim().toUpperCase()
      : undefined;
    if (symbol && !SYMBOL_RE.test(symbol)) {
      return res.status(400).json({ error: "valid symbol is required" });
    }
    const lifecycleState = typeof req.query.lifecycleState === "string" && req.query.lifecycleState.trim()
      ? req.query.lifecycleState.trim().toUpperCase()
      : undefined;
    const strategyId = typeof req.query.strategyId === "string" && req.query.strategyId.trim()
      ? req.query.strategyId.trim()
      : undefined;
    const signals = engine.getSignals({ symbol, lifecycleState, strategyId, limit });
    return res.json({ count: signals.length, signals });
  });

  app.get("/api/signals/quality", (_req, res) => {
    return res.json(engine.getSignalQualityReport());
  });

  app.get("/api/signals/calibration", (_req, res) => {
    return res.json(engine.getSignalCalibrationReport());
  });

  app.get("/api/signals/performance", (_req, res) => {
    return res.json(engine.getSignalPerformanceReport());
  });

  app.get("/api/signals/rejections", (req, res) => {
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 100;
    return res.json(engine.getSignalRejectionsReport(limit));
  });

  app.get("/api/signals/attribution", (req, res) => {
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 100;
    return res.json(engine.getSignalAttributionReport(limit));
  });

  app.get("/api/signals/:signalId", (req, res) => {
    const signalId = String(req.params.signalId || "").trim();
    if (!signalId || signalId.length > 160) {
      return res.status(400).json({ error: "valid signalId is required" });
    }
    const signal = engine.getSignalById(signalId);
    if (!signal) {
      return res.status(404).json({ error: "Signal not found" });
    }
    return res.json(signal);
  });

  app.get("/api/consensus", (req, res) => {
    const rawLimit = Number(req.query.limit ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 50;
    const rawSym = typeof req.query.symbol === "string" && req.query.symbol.trim()
      ? req.query.symbol.trim().toUpperCase()
      : undefined;
    if (rawSym && !SYMBOL_RE.test(rawSym)) return res.status(400).json({ error: "valid symbol is required" });
    return res.json(engine.getConsensusSummary(rawSym, limit));
  });

  app.get("/api/consensus/:symbol", (req, res) => {
    const symbol = String(req.params.symbol || "").trim().toUpperCase();
    if (!symbol || !SYMBOL_RE.test(symbol)) return res.status(400).json({ error: "valid symbol is required" });
    const summary = engine.getConsensusSummary(symbol, 20);
    return res.json({
      symbol,
      operatingMode: summary.operatingMode,
      singleProviderFallbackEnabled: summary.singleProviderFallbackEnabled,
      providers: summary.providers,
      health: summary.health,
      reliability: summary.reliability,
      latest: summary.latestBySymbol[symbol] ?? null,
      recentRecords: summary.recentRecords,
    });
  });

  // ------------------------------------------------------------------ universal AI providers (Phase 3.1)
  app.get("/api/providers", (_req, res) => {
    res.json(engine.getProvidersSnapshot());
  });

  app.get("/api/providers/capabilities", (_req, res) => {
    res.json(engine.getProviderCapabilities());
  });

  app.get("/api/providers/health", (_req, res) => {
    res.json(engine.getProvidersHealthSnapshot());
  });

  app.get("/api/providers/health/history", (req, res) => {
    let providerId: string | null = null;
    if (req.query.providerId !== undefined && String(req.query.providerId).trim() !== "") {
      const clean = normalizeProviderId(String(req.query.providerId));
      if (!clean) {
        return res.status(400).json({ error: `Invalid providerId: ${String(req.query.providerId)}` });
      }
      providerId = clean;
    }
    const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(500, Math.trunc(rawLimit))) : 100;
    return res.json({
      providerId,
      history: engine.getProviderHealthHistory({ providerId, limit }),
    });
  });

  app.get("/api/providers/calibration", (req, res) => {
    let cutoffTs: number | undefined;
    if (req.query.cutoffTs !== undefined && String(req.query.cutoffTs).trim() !== "") {
      const parsed = Number(req.query.cutoffTs);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return res.status(400).json({ error: "cutoffTs must be a positive finite timestamp" });
      }
      cutoffTs = parsed;
    }
    return res.json(engine.getProviderCalibrationSummary(cutoffTs));
  });

  app.post("/api/providers/config", requireRateLimit(controlLimiter, "provider_config"), async (req, res) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      return res.status(400).json({ error: "JSON object body is required" });
    }
    try {
      const snap = await engine.updateProviderConfiguration(req.body);
      const changedKeys = Object.keys(req.body).filter(
        (k) => !k.includes("key") && !k.includes("token") && !k.includes("secret")
      );
      auditSecurity(
        req,
        "warn",
        `Provider configuration updated (${changedKeys.join(", ") || "credentials"})`
      );
      return res.json(snap);
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      const isConflict = /open bot trades|emergency failures/i.test(msg);
      return res.status(isConflict ? 409 : 400).json({ error: msg });
    }
  });

  app.post("/api/providers/:providerId/test", requireRateLimit(modelLimiter, "provider_test"), async (req, res) => {
    const providerId = normalizeProviderId(String(req.params.providerId || ""));
    if (!providerId) {
      return res.status(400).json({ error: `Invalid providerId: ${String(req.params.providerId || "")}` });
    }
    if (engine.s.gemini_only_mode && providerId !== "gemini") {
      return res.status(403).json({
        ok: false,
        error: `Provider "${providerId}" is disabled in Gemini-only SINGLE_PROVIDER mode`,
      });
    }
    try {
      const out = await engine.testProviderConnection(providerId);
      auditSecurity(req, "info", `Tested connectivity for provider ${providerId} (ok=${out.ok}, state=${out.health.state})`);
      return res.json(out);
    } catch (err: any) {
      return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/providers/:providerId/test-inference", requireRateLimit(modelLimiter, "provider_test_inference"), async (req, res) => {
    const providerId = normalizeProviderId(String(req.params.providerId || ""));
    if (!providerId) {
      return res.status(400).json({ error: `Invalid providerId: ${String(req.params.providerId || "")}` });
    }
    if (engine.s.gemini_only_mode && providerId !== "gemini") {
      return res.status(403).json({
        ok: false,
        error: `Provider "${providerId}" is disabled in Gemini-only SINGLE_PROVIDER mode`,
      });
    }
    try {
      const out = await engine.testProviderInference(providerId);
      auditSecurity(
        req,
        out.ok ? "info" : "warn",
        `Ran isolated test inference for provider ${providerId} (ok=${out.ok}, state=${out.state}, schemaValid=${out.schemaValid})`
      );
      return res.json(out);
    } catch (err: any) {
      return res.status(502).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/strategies/evaluate", requireRateLimit(controlLimiter, "strategies_eval"), (_req, res) => {
    const evaluations = engine.refreshStrategyEvaluations(true);
    engine.emit("settings", {});
    res.json({
      ok: true,
      strategies: engine.adaptiveStrategy.listStrategies(),
      evaluations,
    });
  });

  app.post("/api/strategies/mode", requireRateLimit(controlLimiter, "strategies_mode"), (req, res) => {
    try {
      const rawMode = String(req.body?.mode ?? "").trim().toLowerCase();
      if (rawMode !== "auto" && rawMode !== "pinned") {
        return res.status(400).json({ error: 'mode must be "auto" or "pinned"' });
      }
      const mode = rawMode as "auto" | "pinned";
      const pinnedId = req.body?.pinned_strategy_id != null ? String(req.body.pinned_strategy_id) : undefined;
      const out = engine.setAdaptiveStrategyMode(mode, pinnedId);
      auditSecurity(req, "info", `Adaptive strategy mode set to ${out.adaptive_strategy_mode} (${out.pinned_strategy_id || "auto"})`);
      return res.json({ ok: true, ...out });
    } catch (err: any) {
      return res.status(400).json({ error: redactSecrets(String(err?.message || err)) });
    }
  });

  app.post("/api/strategies/:id/promote", requireRateLimit(controlLimiter, "strategies_promote"), (req, res) => {
    const strategyId = String(req.params.id || "").trim();
    const rawTarget = String(req.body?.target || "").trim().toUpperCase();
    const allowedTargets: StrategyLifecycleState[] = [
      "EXPERIMENTAL",
      "PAPER_VALIDATED",
      "TESTNET_VALIDATED",
      "APPROVED",
      "ACTIVE",
      "DEGRADED",
      "SUSPENDED",
      "RETIRED",
    ];
    if (!allowedTargets.includes(rawTarget as StrategyLifecycleState)) {
      return res.status(400).json({ error: `target must be one of ${allowedTargets.join(", ")}` });
    }
    let oosExpectancyR: number | undefined;
    if (req.body?.expectancy_r != null && req.body?.expectancy_r !== "") {
      const parsed = Number(req.body.expectancy_r);
      if (!Number.isFinite(parsed)) return res.status(400).json({ error: "expectancy_r must be a finite number" });
      oosExpectancyR = parsed;
    }
    let oosSamples: number | undefined;
    if (req.body?.sample_size != null && req.body?.sample_size !== "") {
      const parsed = Number(req.body.sample_size);
      if (!Number.isFinite(parsed) || parsed < 0) return res.status(400).json({ error: "sample_size must be a non-negative finite number" });
      oosSamples = Math.trunc(parsed);
    }
    const result = engine.adaptiveStrategy.promoteStrategy(strategyId, rawTarget as StrategyLifecycleState, {
      paperValidated: req.body?.paper_validated === true || req.body?.paperValidated === true,
      testnetValidated: req.body?.testnet_validated === true || req.body?.testnetValidated === true,
      operatorApproved: req.body?.operator_approved === true || req.body?.operatorApproved === true,
      notes: req.body?.notes ? String(req.body.notes).slice(0, 300) : "Dashboard lifecycle update",
      oosExpectancyR,
      oosSamples,
    });
    if (!result.ok) {
      return res.status(400).json({ error: result.reason });
    }
    auditSecurity(req, "warn", `Strategy ${strategyId} -> ${rawTarget}`);
    engine.emit("event", engine.recordEvent("warn", "strategy", `Strategy ${strategyId} transitioned to ${rawTarget}`));
    engine.emit("settings", {});
    return res.json({
      ok: true,
      reason: result.reason,
      strategy: result.record,
      strategies: engine.adaptiveStrategy.listStrategies(),
    });
  });

  app.get("/api/accounting", (req, res) => {
    const scopeAll = String(req.query.scope || "") === "all";
    const parsedRun = parseOptionalRunId(req.query.run);
    if (!scopeAll && !parsedRun.ok) return res.status(400).json({ error: "invalid run id" });
    const explicitRunId = parsedRun.ok ? parsedRun.value : null;
    const runId = scopeAll ? null : (explicitRunId ?? (engine.run?.id ?? null));
    const ledger = engine.getAccountingLedger(runId);
    const partialCloses = engine.trades
      .filter((t) => (!runId || t.run_id === runId) && Array.isArray(t.partial_closes) && t.partial_closes.length > 0)
      .flatMap((t) =>
        (t.partial_closes || []).map((pc) => ({
          trade_id: t.id,
          symbol: t.symbol,
          side: t.side,
          ...pc,
        }))
      )
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 100);
    const recentIncome = (engine.riskState?.income_ledger || [])
      .slice()
      .sort((a, b) => Number(b.time) - Number(a.time))
      .slice(0, 120);
    res.json({
      ledger,
      partial_closes: partialCloses,
      income_ledger: recentIncome,
    });
  });

  app.get("/api/portfolio-risk", (_req, res) => {
    res.json(engine.getPortfolioRiskSnapshot());
  });

  app.get("/api/regime", (_req, res) => {
    res.json({
      tf: engine.s.decision_tf,
      regimes: engine.getRegimeSnapshots(),
    });
  });

  app.get("/api/system-intelligence", (_req, res) => {
    const s = engine.s;
    const costModel = computeCosts(s);
    const tradeByDecisionId = new Map<number, (typeof engine.trades)[number]>();
    for (const tr of engine.trades) {
      if (tr.decision_id != null && tr.status === "closed" && !tradeByDecisionId.has(tr.decision_id)) {
        tradeByDecisionId.set(tr.decision_id, tr);
      }
    }
    const obs = engine.decisions
      .filter((d) => !d.probe && d.label_json && d.decision_json?.p_up != null)
      .map((d) => {
        const linkedTrade = tradeByDecisionId.get(d.id);
        const fin = linkedTrade ? computeTradeFinancials(linkedTrade) : null;
        return {
          id: d.id,
          ts: d.ts,
          endTs: d.ts + (d.horizon_min || 30) * 60,
          symbol: d.symbol,
          timeframe: d.decision_tf,
          regime: d.decision_json?.regime,
          strategyId: d.decision_json?.strategy_id || linkedTrade?.strategy_id || "trend-momentum-v1",
          provider: d.model_provider,
          side: d.action,
          predictedPUp: Number(d.decision_json.p_up),
          actualUp: (d.label_json?.direction ? 1 : 0) as 0 | 1,
          basePUp: 0.5,
          netR: fin?.net_r_multiple ?? null,
          executed: Boolean(linkedTrade),
        };
      });
    const strategies = engine.adaptiveStrategy.listStrategies();
    const valReport = buildSegmentedValidationReport(obs, { nTrials: Math.max(1, strategies.length), minSamples: 10 });
    const latestDecs = engine.decisions.slice(0, 50);
    const integrityCounts: Record<string, number> = { VALID: 0, CAUTION: 0, RESTRICTED: 0, INVALID: 0 };
    for (const d of latestDecs) {
      const st = d.decision_json?.integrity_state;
      if (st && st in integrityCounts) integrityCounts[st]++;
    }
    const fallbackTrades = engine.trades.filter((t) => t.fallback_occurred).length;
    const breachTrades = engine.trades.filter((t) => t.risk_breach).length;
    res.json({
      signal: {
        recent_counts: integrityCounts,
        total_recent: latestDecs.length,
        require_all_seven_questions: s.require_all_seven_questions,
        exploration_live_authorized: s.exploration_live_authorized,
      },
      execution: {
        entry_mode: s.entry_mode,
        target_exit_mode: s.target_exit_mode,
        market_type: s.market_type,
        maker_allow_market_fallback: s.maker_allow_market_fallback,
        maker_max_book_age_s: s.maker_max_book_age_s,
        risk_budget_tolerance_pct: s.risk_budget_tolerance_pct,
        fallback_trades: fallbackTrades,
        risk_breach_trades: breachTrades,
        costs: costModel,
      },
      accounting: engine.getAccountingLedger(engine.run?.id ?? null),
      portfolio_risk: engine.getPortfolioRiskSnapshot(),
      regimes: engine.getRegimeSnapshots(),
      validation: valReport,
      health: {
        halted_reason: engine.haltedReason,
        reconciliation_pending: engine.reconciliationPending,
        adaptive_mode: s.adaptive_strategy_mode,
        pinned_strategy_id: s.pinned_strategy_id,
        strategies,
        recent_incidents: readRiskIncidentsDb(20),
      },
    });
  });

  app.get("/api/neural-core/snapshot", (req, res) => {
    const rawSym = req.query.symbol ? String(req.query.symbol).trim().toUpperCase() : null;
    if (rawSym && !SYMBOL_RE.test(rawSym)) return res.status(400).json({ error: "invalid symbol" });
    res.json(engine.getNeuralCoreSnapshot(rawSym || null));
  });

  app.get("/api/neural-core/history", (req, res) => {
    const rawSym = req.query.symbol ? String(req.query.symbol).trim().toUpperCase() : null;
    if (rawSym && !SYMBOL_RE.test(rawSym)) return res.status(400).json({ error: "invalid symbol" });
    const sym = rawSym || null;
    const rawLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(Math.trunc(rawLimit), 500)) : 100;
    const stageRaw = req.query.stage ? String(req.query.stage).trim().toUpperCase() : "";
    const statusRaw = req.query.status ? String(req.query.status).trim().toLowerCase() : "";
    const decisionIdRaw = req.query.decisionId ? String(req.query.decisionId).trim().slice(0, 160) : "";
    const beforeTsRaw = req.query.beforeTs != null && req.query.beforeTs !== "" ? Number(req.query.beforeTs) : null;
    const beforeSeqRaw = req.query.beforeSeq != null && req.query.beforeSeq !== "" ? Number(req.query.beforeSeq) : null;
    const hasCursor =
      beforeTsRaw != null && Number.isFinite(beforeTsRaw) && beforeSeqRaw != null && Number.isFinite(beforeSeqRaw);
    const page = readNeuralCoreHistoryDb({
      symbol: sym,
      stage: stageRaw || null,
      status: statusRaw || null,
      decisionId: decisionIdRaw || null,
      beforeTs: hasCursor ? beforeTsRaw : null,
      beforeSeq: hasCursor ? beforeSeqRaw : null,
      limit,
    });
    res.json({
      serverTs: Date.now(),
      symbol: sym,
      events: page.events,
      hasMore: page.hasMore,
      nextCursor: page.nextCursor,
      total: page.total,
      available: page.available,
    });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "unknown API route" });
  });

  if (opts.serveFrontend) {
    const distDir = opts.distDir || path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  return { app, auth };
}

export function attachWebSocket(server: http.Server, engine: Engine, auth: AuthManager) {
  const MAX_BUFFERED_BYTES = 1_048_576; // 1 MiB backpressure ceiling
  const wss = new WebSocketServer({
    server,
    path: "/ws",
    maxPayload: 64 * 1024,
    handleProtocols: (protocols) => {
      if (protocols.has("calibrain")) return "calibrain";
      // Never echo bearer-token subprotocols back in the HTTP 101 response header.
      for (const p of protocols) {
        if (!p.startsWith("cbauth.")) return p;
      }
      return false;
    },
  });

  const safeSend = (ws: WebSocket, payload: string, dropWhenBackpressured = false) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (dropWhenBackpressured && ws.bufferedAmount > MAX_BUFFERED_BYTES) return;
    try {
      ws.send(payload);
    } catch {
      // socket may have closed between readyState check and send
    }
  };

  // Shared tick snapshot computed once per PUSH_MS interval; only serialize symbols whose values changed.
  let cachedTickRows = new Map<string, { row: Record<string, any>; sig: string; key: string }>();
  const refreshSharedTicks = () => {
    const next = new Map<string, { row: Record<string, any>; sig: string; key: string }>();
    for (const sym of engine.s.symbols) {
      const st = engine.store.get(sym);
      const t = st.ticker;
      const tn = st.testnet_ticker;
      const pct24h = t.price24hPcnt != null ? 100 * Number(t.price24hPcnt) : null;
      const key = `${t.lastPrice ?? ""}|${t.markPrice ?? ""}|${t.bid1Price ?? ""}|${t.ask1Price ?? ""}|${tn?.lastPrice ?? ""}|${pct24h ?? ""}`;
      const prev = cachedTickRows.get(sym);
      if (prev && prev.key === key) {
        next.set(sym, prev);
        continue;
      }
      const row = {
        last: t.lastPrice ?? null,
        mark: t.markPrice ?? null,
        bid: t.bid1Price ?? null,
        ask: t.ask1Price ?? null,
        testnet_last: tn?.lastPrice ?? null,
        pct24h,
      };
      next.set(sym, { row, sig: key, key });
    }
    cachedTickRows = next;
  };
  const sharedTickTimer = setInterval(() => {
    if (wss.clients.size === 0) return;
    refreshSharedTicks();
  }, PUSH_MS);
  sharedTickTimer.unref?.();

  // Reap half-open dead sockets so timers and subscriber entries never leak.
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      const alive = (ws as any).__cbAlive;
      if (alive === false) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        continue;
      }
      (ws as any).__cbAlive = false;
      try {
        if (typeof ws.ping === "function" && ws.readyState === WebSocket.OPEN) ws.ping();
      } catch {
        // ignore
      }
    }
  }, 30_000);
  heartbeatTimer.unref?.();

  wss.on("close", () => {
    clearInterval(sharedTickTimer);
    clearInterval(heartbeatTimer);
  });

  wss.on("connection", (ws: WebSocket, req) => {
    let cleanupSocket: (() => void) | null = null;
    ws.on("error", (err) => {
      engine.recordDiagnostic("security", "warn", `WebSocket client error: ${String(err?.message || err).slice(0, 180)}`);
      cleanupSocket?.();
      try {
        ws.terminate();
      } catch {
        // ignore terminate errors
      }
    });

    const originHeader = Array.isArray(req.headers.origin) ? req.headers.origin[0] : req.headers.origin;
    if (originHeader) {
      const originCheck = isOriginAllowedForRequest(originHeader, req);
      if (!originCheck.ok) {
        engine.recordDiagnostic("security", "warn", `Rejected cross-origin /ws connection (${originCheck.reason})`);
        ws.close(4403, "Forbidden origin");
        return;
      }
    }
    if (!auth.isAuthenticatedRequest(req)) {
      engine.recordDiagnostic("security", "warn", `Rejected unauthenticated /ws connection`);
      ws.close(4401, "Unauthorized");
      return;
    }

    (ws as any).__cbAlive = true;
    ws.on("pong", () => {
      (ws as any).__cbAlive = true;
    });

    const clientId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const watch = { symbol: engine.s.symbols[0] || "BTCUSDT", tf: engine.s.decision_tf || "5" };
    engine.feed.setClientWatch(clientId, watch.symbol, watch.tf);
    const lastSent = new Map<string, string>();
    if (cachedTickRows.size === 0) refreshSharedTicks();

    const sub = (payload: string) => {
      safeSend(ws, payload, true);
    };
    engine.subscribers.add(sub);

    ws.on("message", (raw) => {
      (ws as any).__cbAlive = true;
      try {
        const m = JSON.parse(raw.toString());
        if (m?.op === "watch") {
          if (m.symbol && engine.s.symbols.includes(m.symbol)) watch.symbol = m.symbol;
          if (m.tf && (TIMEFRAMES as readonly string[]).includes(m.tf)) watch.tf = m.tf;
          engine.feed.setClientWatch(clientId, watch.symbol, watch.tf);
        }
      } catch {
        // ignore invalid client frames
      }
    });

    const timer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) return;
      const ticks: Record<string, any> = {};
      for (const sym of engine.s.symbols) {
        const cached = cachedTickRows.get(sym);
        if (!cached) continue;
        if (lastSent.get(sym) !== cached.sig) {
          lastSent.set(sym, cached.sig);
          ticks[sym] = cached.row;
        }
      }

      if (!engine.s.symbols.includes(watch.symbol)) {
        watch.symbol = engine.s.symbols[0] || "BTCUSDT";
        lastSent.delete("_book");
        lastSent.delete("_bar");
      }
      const st = engine.store.get(watch.symbol);
      const bidsTop = st.bids[0];
      const asksTop = st.asks[0];
      const bookKey = `${watch.symbol}|${st.book_ts ?? 0}|${st.bids.length}|${st.asks.length}|${bidsTop?.[0] ?? ""}:${bidsTop?.[1] ?? ""}|${asksTop?.[0] ?? ""}:${asksTop?.[1] ?? ""}`;
      const bars = st.bars[watch.tf] || [];
      const rawBar = bars.length ? bars[bars.length - 1] : null;
      const barKey = rawBar ? `${watch.symbol}|${watch.tf}|${rawBar.t}|${rawBar.o}|${rawBar.h}|${rawBar.l}|${rawBar.c}|${rawBar.v}` : "";

      const out: Record<string, any> = {};
      if (Object.keys(ticks).length) out.ticks = ticks;
      if (lastSent.get("_book") !== bookKey) {
        const bookData = { symbol: watch.symbol, bids: st.bids.slice(0, 15), asks: st.asks.slice(0, 15) };
        lastSent.set("_book", bookKey);
        out.book = bookData;
      }
      if (rawBar && lastSent.get("_bar") !== barKey) {
        const lastBar = barAsDict(rawBar);
        lastSent.set("_bar", barKey);
        out.bar = { symbol: watch.symbol, tf: watch.tf, ...lastBar };
      }
      if (Object.keys(out).length) {
        out.ts = Date.now() / 1000;
        safeSend(ws, JSON.stringify({ kind: "market", data: out }), true);
      }
    }, PUSH_MS);

    let cleanedUp = false;
    cleanupSocket = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(timer);
      engine.feed.clearClientWatch(clientId);
      engine.subscribers.delete(sub);
    };

    ws.on("close", () => {
      cleanupSocket?.();
    });
  });

  return wss;
}
