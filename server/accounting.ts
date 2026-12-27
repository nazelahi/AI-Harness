import type { PersistedIncomeRecord } from "./persistence.ts";

export interface PartialCloseRecord {
  ts: number;
  qty: number;
  exit_price: number | null;
  gross_pnl_usdt: number;
  commission_usdt: number;
  source: "reconcile" | "manual" | "exchange";
  order_id?: string | null;
}

export interface TradeAccountingLike {
  id: number;
  run_id: number;
  symbol: string;
  side: "long" | "short";
  status: string;
  order_state?: string | null;
  mode?: string;
  opened_ts: number;
  closed_ts: number | null;
  qty: number;
  requested_qty?: number;
  notional: number;
  risk_usd: number;
  initial_risk_usd?: number | null;
  entry_price: number | null;
  exit_price: number | null;
  fees: number | null;
  entry_fee?: number | null;
  ws_entry_fee?: number | null;
  pnl_usdt: number | null;
  realized_pnl: number | null;
  r_multiple: number | null;
  r_mult: number | null;
  gross_pnl_usdt?: number | null;
  commissions_usdt?: number | null;
  funding_usdt?: number | null;
  net_pnl_usdt?: number | null;
  partial_realized_pnl_usdt?: number | null;
  partial_commissions_usdt?: number | null;
  partial_closes?: PartialCloseRecord[] | null;
  strategy_id?: string | null;
  reconciled?: boolean;
}

export interface TradeFinancialBreakdown {
  gross_pnl_usdt: number;
  commissions_usdt: number;
  funding_usdt: number;
  net_pnl_usdt: number;
  partial_realized_pnl_usdt: number;
  partial_commissions_usdt: number;
  net_r_multiple: number | null;
}

export interface SymbolAccountingSummary {
  symbol: string;
  trades: number;
  wins: number;
  gross_pnl_usdt: number;
  commissions_usdt: number;
  funding_usdt: number;
  net_pnl_usdt: number;
  open_unrealized_pnl_usdt: number;
}

export interface AccountingLedgerSummary {
  scope: "all" | "run";
  run_id: number | null;
  closed_trades: number;
  open_trades: number;
  bot_gross_realized_pnl_usdt: number;
  bot_commissions_usdt: number;
  bot_funding_usdt: number;
  bot_net_realized_pnl_usdt: number;
  bot_partial_realized_pnl_usdt: number;
  exchange_realized_pnl_usdt: number;
  exchange_commissions_usdt: number;
  exchange_funding_usdt: number;
  exchange_net_realized_pnl_usdt: number;
  manual_net_realized_pnl_usdt: number;
  open_unrealized_pnl_usdt: number;
  total_bot_pnl_with_unrealized_usdt: number;
  unreconciled_trades_count: number;
  reconciliation_gap_usdt: number;
  income_complete: boolean;
  income_records_count: number;
  by_symbol: SymbolAccountingSummary[];
}

export function roundUsd(v: number, digits = 4): number {
  if (!Number.isFinite(v)) return 0;
  const scale = Math.pow(10, digits);
  return Math.round(v * scale) / scale;
}

export function normalizeIncomeType(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toUpperCase();
}

/**
 * Attribute FUNDING_FEE rows from the persisted exchange income ledger to individual
 * bot trades by symbol + holding interval [opened_ts - 5s, closed_ts ?? nowSec + 5s].
 * If multiple bot trades on the same symbol are open simultaneously during a funding
 * timestamp, splits proportionally by trade notional so funding is never double-counted.
 */
export function attributeFundingFeesToTrades(
  trades: TradeAccountingLike[],
  incomeLedger: PersistedIncomeRecord[],
  nowSec = Date.now() / 1000
): Map<number, number> {
  const result = new Map<number, number>();
  if (!Array.isArray(trades) || !Array.isArray(incomeLedger) || incomeLedger.length === 0) {
    return result;
  }

  const tradesBySymbol = new Map<string, TradeAccountingLike[]>();
  for (const t of trades) {
    if (!t || !t.symbol || !Number.isFinite(t.opened_ts)) continue;
    if (t.status === "cancelled" || t.status === "failed") continue;
    const sym = String(t.symbol).toUpperCase();
    const arr = tradesBySymbol.get(sym) || [];
    arr.push(t);
    tradesBySymbol.set(sym, arr);
  }

  for (const row of incomeLedger) {
    if (!row || row.manual) continue;
    if (normalizeIncomeType(row.income_type) !== "FUNDING_FEE") continue;
    const amount = Number(row.income);
    if (!Number.isFinite(amount) || amount === 0) continue;
    const sym = String(row.symbol || "").toUpperCase();
    if (!sym) continue;
    const candidates = tradesBySymbol.get(sym);
    if (!candidates || candidates.length === 0) continue;

    const timeSec = Number(row.time) > 1e12 ? Number(row.time) / 1000 : Number(row.time);
    if (!Number.isFinite(timeSec)) continue;

    const matching = candidates.filter((t) => {
      const start = Number(t.opened_ts) - 5;
      const end = t.closed_ts != null ? Number(t.closed_ts) + 5 : nowSec + 5;
      return timeSec >= start && timeSec <= end;
    });
    if (matching.length === 0) continue;

    const notionalAtFunding = (t: TradeAccountingLike): number => {
      const base = Math.max(0, Number(t.notional) || 0);
      const refPx = Number(t.entry_price || 0);
      if (refPx <= 0 || !Array.isArray(t.partial_closes) || t.partial_closes.length === 0) {
        return base;
      }
      const laterClosedQty = t.partial_closes.reduce(
        (acc, p) => (Number(p?.ts) > timeSec ? acc + Math.max(0, Number(p?.qty) || 0) : acc),
        0
      );
      return base + laterClosedQty * refPx;
    };

    const weights = matching.map((t) => notionalAtFunding(t));
    const totalNotional = weights.reduce((acc, w) => acc + w, 0);
    for (let i = 0; i < matching.length; i++) {
      const t = matching[i];
      const weight = totalNotional > 0 ? weights[i] / totalNotional : 1 / matching.length;
      const prev = result.get(t.id) ?? 0;
      result.set(t.id, prev + amount * weight);
    }
  }

  for (const [id, val] of result.entries()) {
    result.set(id, roundUsd(val, 6));
  }
  return result;
}

/**
 * Recompute explicit financial breakdown fields for a trade:
 * - gross_pnl_usdt: closed PnL + cumulative partial close gross PnL
 * - commissions_usdt: positive fee magnitude (>= 0) across entry, partials, and close
 * - funding_usdt: signed funding fee impact (+ received, - paid)
 * - net_pnl_usdt: gross_pnl_usdt - commissions_usdt + funding_usdt
 * - net_r_multiple: net_pnl_usdt / risk_usd (when closed and risk_usd > 0)
 */
export function computeTradeFinancials(
  trade: TradeAccountingLike,
  attributedFundingUsdt?: number | null
): TradeFinancialBreakdown {
  const partialGross =
    trade.partial_realized_pnl_usdt != null && Number.isFinite(Number(trade.partial_realized_pnl_usdt))
      ? Number(trade.partial_realized_pnl_usdt)
      : Array.isArray(trade.partial_closes)
        ? trade.partial_closes.reduce((acc, p) => acc + (Number(p?.gross_pnl_usdt) || 0), 0)
        : 0;
  const partialFees =
    trade.partial_commissions_usdt != null && Number.isFinite(Number(trade.partial_commissions_usdt))
      ? Math.max(0, Number(trade.partial_commissions_usdt))
      : Array.isArray(trade.partial_closes)
        ? trade.partial_closes.reduce((acc, p) => acc + Math.max(0, Number(p?.commission_usdt) || 0), 0)
        : 0;

  let grossClosed = 0;
  if (trade.gross_pnl_usdt != null && Number.isFinite(Number(trade.gross_pnl_usdt))) {
    grossClosed = Number(trade.gross_pnl_usdt);
  } else if (trade.realized_pnl != null && Number.isFinite(Number(trade.realized_pnl))) {
    grossClosed = Number(trade.realized_pnl) + partialGross;
  } else if (trade.pnl_usdt != null && Number.isFinite(Number(trade.pnl_usdt))) {
    grossClosed = Number(trade.pnl_usdt) + partialGross;
  } else {
    grossClosed = partialGross;
  }

  const baseFees = Math.max(0, Number(trade.fees ?? trade.entry_fee ?? 0) || 0);
  const commissions =
    trade.commissions_usdt != null && Number.isFinite(Number(trade.commissions_usdt))
      ? Math.max(0, Number(trade.commissions_usdt))
      : baseFees + partialFees;

  const funding =
    attributedFundingUsdt != null && Number.isFinite(attributedFundingUsdt)
      ? attributedFundingUsdt
      : Number(trade.funding_usdt ?? 0) || 0;

  const net = grossClosed - commissions + funding;
  const riskDenom = Number(trade.initial_risk_usd || trade.risk_usd || 0);
  const isClosed = trade.status === "closed";
  const netR = isClosed && riskDenom > 0 ? net / riskDenom : null;

  return {
    gross_pnl_usdt: roundUsd(grossClosed, 4),
    commissions_usdt: roundUsd(commissions, 4),
    funding_usdt: roundUsd(funding, 4),
    net_pnl_usdt: roundUsd(net, 4),
    partial_realized_pnl_usdt: roundUsd(partialGross, 4),
    partial_commissions_usdt: roundUsd(partialFees, 4),
    net_r_multiple: netR != null ? Math.round(netR * 1000) / 1000 : null,
  };
}

/**
 * Apply canonical accounting fields back onto a trade object in-place and return it.
 * Sets explicit `gross_pnl_usdt`, `commissions_usdt`, `funding_usdt`, `net_pnl_usdt`,
 * and net `r_multiple` (including commissions & funding) while keeping legacy `pnl_usdt`
 * compatible with exchange closed-PnL convention.
 */
export function syncTradeFinancialFields<T extends TradeAccountingLike>(
  trade: T,
  attributedFundingUsdt?: number | null
): T {
  if (trade.status === "closed" && trade.reconciled === false && trade.pnl_usdt == null) {
    if (attributedFundingUsdt != null && Number.isFinite(attributedFundingUsdt)) {
      trade.funding_usdt = roundUsd(attributedFundingUsdt, 4);
    }
    trade.r_multiple = null;
    trade.r_mult = null;
    return trade;
  }
  const f = computeTradeFinancials(trade, attributedFundingUsdt);
  trade.gross_pnl_usdt = f.gross_pnl_usdt;
  trade.commissions_usdt = f.commissions_usdt;
  trade.funding_usdt = f.funding_usdt;
  trade.net_pnl_usdt = f.net_pnl_usdt;
  trade.partial_realized_pnl_usdt = f.partial_realized_pnl_usdt;
  trade.partial_commissions_usdt = f.partial_commissions_usdt;
  if (trade.status === "closed") {
    if (trade.pnl_usdt == null) trade.pnl_usdt = f.gross_pnl_usdt;
    trade.realized_pnl = f.gross_pnl_usdt;
    if (f.net_r_multiple != null) {
      trade.r_multiple = f.net_r_multiple;
      trade.r_mult = f.net_r_multiple;
    }
  }
  return trade;
}

/**
 * Book realized PnL and fees from a partial position size reduction on an open trade.
 * Rescales remaining open `notional` and `risk_usd` proportionally to remaining quantity,
 * while retaining full realized PnL & fee attribution on the trade record.
 */
export function recordPartialClose(
  trade: TradeAccountingLike,
  opts: {
    closedQty: number;
    remainingQty: number;
    exitPrice: number | null;
    grossPnlUsdt: number;
    commissionUsdt: number;
    ts?: number;
    source?: "reconcile" | "manual" | "exchange";
    orderId?: string | null;
  }
): PartialCloseRecord {
  const closedQty = Math.max(0, Number(opts.closedQty) || 0);
  const remainingQty = Math.max(0, Number(opts.remainingQty) || 0);
  const prevQty = Math.max(closedQty + remainingQty, Number(trade.qty) || 0);
  const remainFraction = prevQty > 0 ? Math.max(0, Math.min(1, remainingQty / prevQty)) : 0;

  const entry: PartialCloseRecord = {
    ts: opts.ts ?? Date.now() / 1000,
    qty: Math.round(closedQty * 1e6) / 1e6,
    exit_price: opts.exitPrice != null && Number.isFinite(opts.exitPrice) ? opts.exitPrice : null,
    gross_pnl_usdt: roundUsd(opts.grossPnlUsdt, 4),
    commission_usdt: roundUsd(Math.max(0, opts.commissionUsdt), 4),
    source: opts.source ?? "reconcile",
    order_id: opts.orderId ?? null,
  };

  if (!Array.isArray(trade.partial_closes)) trade.partial_closes = [];
  trade.partial_closes.push(entry);

  trade.partial_realized_pnl_usdt = roundUsd(
    (Number(trade.partial_realized_pnl_usdt ?? 0) || 0) + entry.gross_pnl_usdt,
    4
  );
  trade.partial_commissions_usdt = roundUsd(
    (Number(trade.partial_commissions_usdt ?? 0) || 0) + entry.commission_usdt,
    4
  );
  trade.gross_pnl_usdt = trade.partial_realized_pnl_usdt;
  trade.commissions_usdt = roundUsd(
    Math.max(0, Number(trade.fees ?? trade.entry_fee ?? 0) || 0) + trade.partial_commissions_usdt,
    4
  );
  trade.net_pnl_usdt = roundUsd(
    trade.gross_pnl_usdt - trade.commissions_usdt + (Number(trade.funding_usdt ?? 0) || 0),
    4
  );

  if (trade.initial_risk_usd == null && Number.isFinite(trade.risk_usd) && trade.risk_usd > 0) {
    trade.initial_risk_usd = roundUsd(trade.risk_usd, 4);
  }
  trade.qty = remainingQty;
  if (Number.isFinite(trade.notional) && trade.notional > 0) {
    trade.notional = roundUsd(trade.notional * remainFraction, 4);
  }
  if (Number.isFinite(trade.risk_usd) && trade.risk_usd > 0) {
    trade.risk_usd = roundUsd(trade.risk_usd * remainFraction, 4);
  }

  return entry;
}

/**
 * Compute full reconciled realized/unrealized accounting summary across trades,
 * exchange income ledger, and live positions.
 */
export function computeAccountingLedger(
  allTrades: TradeAccountingLike[],
  incomeLedger: PersistedIncomeRecord[],
  livePositions: Array<{ symbol: string; unrealised_pnl?: number | null }>,
  opts: {
    runId?: number | null;
    runStartedTs?: number | null;
    runEndedTs?: number | null;
    incomeComplete?: boolean;
    nowSec?: number;
  } = {}
): AccountingLedgerSummary {
  const nowSec = opts.nowSec ?? Date.now() / 1000;
  const runId = opts.runId ?? null;
  const scope: "all" | "run" = runId != null ? "run" : "all";
  const trades =
    runId != null ? allTrades.filter((t) => t.run_id === runId) : allTrades.slice();

  const fundingByTrade = attributeFundingFeesToTrades(trades, incomeLedger, nowSec);

  let closedTrades = 0;
  let openTrades = 0;
  let botGross = 0;
  let botComm = 0;
  let botFunding = 0;
  let botNet = 0;
  let botPartial = 0;
  let openPartials = 0;
  let openComm = 0;
  let openFunding = 0;
  let unreconciledCount = 0;

  const symMap = new Map<string, SymbolAccountingSummary>();
  const getSym = (symbol: string): SymbolAccountingSummary => {
    const k = String(symbol || "").toUpperCase();
    let cur = symMap.get(k);
    if (!cur) {
      cur = {
        symbol: k,
        trades: 0,
        wins: 0,
        gross_pnl_usdt: 0,
        commissions_usdt: 0,
        funding_usdt: 0,
        net_pnl_usdt: 0,
        open_unrealized_pnl_usdt: 0,
      };
      symMap.set(k, cur);
    }
    return cur;
  };

  for (const t of trades) {
    if (t.status === "cancelled" || t.status === "failed") continue;
    const funding = fundingByTrade.has(t.id) ? fundingByTrade.get(t.id)! : Number(t.funding_usdt ?? 0) || 0;
    const fin = computeTradeFinancials(t, funding);
    const symRow = getSym(t.symbol);

    if (t.status === "closed") {
      closedTrades++;
      if (!t.reconciled) unreconciledCount++;
      botGross += fin.gross_pnl_usdt;
      botComm += fin.commissions_usdt;
      botFunding += fin.funding_usdt;
      botNet += fin.net_pnl_usdt;
      botPartial += fin.partial_realized_pnl_usdt;

      symRow.trades++;
      if (fin.net_pnl_usdt > 0) symRow.wins++;
      symRow.gross_pnl_usdt = roundUsd(symRow.gross_pnl_usdt + fin.gross_pnl_usdt, 4);
      symRow.commissions_usdt = roundUsd(symRow.commissions_usdt + fin.commissions_usdt, 4);
      symRow.funding_usdt = roundUsd(symRow.funding_usdt + fin.funding_usdt, 4);
      symRow.net_pnl_usdt = roundUsd(symRow.net_pnl_usdt + fin.net_pnl_usdt, 4);
    } else if (t.status === "open" || t.status === "opening" || t.order_state === "uncertain") {
      openTrades++;
      // Open trades can already have accumulated partial closes, entry commissions, and accrued funding
      botPartial += fin.partial_realized_pnl_usdt;
      botFunding += fin.funding_usdt;
      openPartials += fin.partial_realized_pnl_usdt;
      openComm += fin.commissions_usdt;
      openFunding += fin.funding_usdt;
    }
  }

  let openUnrealized = 0;
  for (const p of livePositions || []) {
    const upnl = Number(p.unrealised_pnl ?? 0) || 0;
    openUnrealized += upnl;
    const symRow = getSym(p.symbol);
    symRow.open_unrealized_pnl_usdt = roundUsd(symRow.open_unrealized_pnl_usdt + upnl, 4);
  }

  let derivedRunStartSec: number | null = null;
  if (scope === "run" && opts.runStartedTs == null) {
    for (const t of trades) {
      const ts = Number(t.opened_ts);
      if (Number.isFinite(ts) && ts > 0) {
        if (derivedRunStartSec === null || ts < derivedRunStartSec) derivedRunStartSec = ts;
      }
    }
  }
  const minTimeSec =
    opts.runStartedTs != null
      ? opts.runStartedTs - 5
      : derivedRunStartSec != null
        ? derivedRunStartSec - 5
        : -Infinity;
  const maxTimeSec = opts.runEndedTs != null ? opts.runEndedTs + 5 : Infinity;
  let exGross = 0;
  let exComm = 0;
  let exFunding = 0;
  let manualNet = 0;
  let ledgerCount = 0;
  let tradingLedgerCount = 0;

  for (const row of incomeLedger || []) {
    const rawTime = Number(row.time);
    if (!Number.isFinite(rawTime)) continue;
    const timeSec = rawTime > 1e12 ? rawTime / 1000 : rawTime;
    if (Number.isFinite(minTimeSec) && timeSec < minTimeSec) continue;
    if (Number.isFinite(maxTimeSec) && timeSec > maxTimeSec) continue;
    ledgerCount++;
    const type = normalizeIncomeType(row.income_type);
    const val = Number(row.income) || 0;
    if (type === "REALIZED_PNL") {
      exGross += val;
      tradingLedgerCount++;
    } else if (type === "COMMISSION" || type === "COMMISSION_REBATE") {
      // Binance income signs: fees are negative, rebates/reversals are positive.
      exComm -= val;
      tradingLedgerCount++;
    } else if (type === "FUNDING_FEE") {
      exFunding += val;
      tradingLedgerCount++;
    }
    if (row.manual && (type === "REALIZED_PNL" || type === "COMMISSION" || type === "COMMISSION_REBATE" || type === "FUNDING_FEE")) {
      manualNet += val;
    }
  }

  const exNet = exGross - exComm + exFunding;
  const accountedOpenDelta = openPartials - openComm + openFunding;
  const accountedExNet = tradingLedgerCount > 0 ? exNet : botNet + accountedOpenDelta + manualNet;
  const reconciliationGap = tradingLedgerCount > 0 ? exNet - (botNet + accountedOpenDelta + manualNet) : 0;

  const bySymbol = [...symMap.values()].sort(
    (a, b) => Math.abs(b.net_pnl_usdt) - Math.abs(a.net_pnl_usdt)
  );

  return {
    scope,
    run_id: runId,
    closed_trades: closedTrades,
    open_trades: openTrades,
    bot_gross_realized_pnl_usdt: roundUsd(botGross, 4),
    bot_commissions_usdt: roundUsd(botComm, 4),
    bot_funding_usdt: roundUsd(botFunding, 4),
    bot_net_realized_pnl_usdt: roundUsd(botNet, 4),
    bot_partial_realized_pnl_usdt: roundUsd(botPartial, 4),
    exchange_realized_pnl_usdt: roundUsd(exGross, 4),
    exchange_commissions_usdt: roundUsd(exComm, 4),
    exchange_funding_usdt: roundUsd(exFunding, 4),
    exchange_net_realized_pnl_usdt: roundUsd(accountedExNet, 4),
    manual_net_realized_pnl_usdt: roundUsd(manualNet, 4),
    open_unrealized_pnl_usdt: roundUsd(openUnrealized, 4),
    total_bot_pnl_with_unrealized_usdt: roundUsd(botNet + accountedOpenDelta + openUnrealized, 4),
    unreconciled_trades_count: unreconciledCount,
    reconciliation_gap_usdt: roundUsd(reconciliationGap, 4),
    income_complete: opts.incomeComplete ?? false,
    income_records_count: ledgerCount,
    by_symbol: bySymbol,
  };
}
