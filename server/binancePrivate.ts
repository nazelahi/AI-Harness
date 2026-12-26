import crypto from "node:crypto";
import WebSocket from "ws";
import { redactSecrets } from "./secrets.ts";

/**
 * Close a socket without an uncaught 'error' event. A socket that is still
 * connecting emits 'error' when it is terminated, so keep a no-op listener.
 */
function hardClose(ws: WebSocket) {
  try {
    ws.removeAllListeners();
    ws.on("error", () => {});
    ws.terminate?.();
  } catch {
    // ignore
  }
  try {
    ws.close();
  } catch {
    // ignore
  }
}

export class BinanceError extends Error {
  code: number;
  httpStatus?: number;
  retryable: boolean;
  retryAfterMs?: number;
  path?: string;
  uncertain: boolean;
  lookupError?: string;

  constructor(
    code: number,
    message: string,
    opts: { httpStatus?: number; retryable?: boolean; retryAfterMs?: number; path?: string; uncertain?: boolean; lookupError?: string } = {}
  ) {
    super(`Binance Error ${code}: ${redactSecrets(message)}`);
    this.name = "BinanceError";
    this.code = code;
    this.httpStatus = opts.httpStatus;
    this.retryable = Boolean(opts.retryable);
    this.retryAfterMs = opts.retryAfterMs;
    this.path = opts.path;
    this.uncertain = Boolean(opts.uncertain);
    this.lookupError = opts.lookupError;
  }
}

export function isBinanceOrderNotFoundError(err: unknown): boolean {
  if (!(err instanceof BinanceError)) return false;
  if (err.code === -2013) return true;
  const msg = String(err.message || "");
  return /order does not exist|unknown order/i.test(msg);
}

export class BinanceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BinanceValidationError";
  }
}

export interface InstrumentFilters {
  qtyStep: string;
  minQty: number;
  maxQty: number;
  marketQtyStep: string;
  marketMinQty: number;
  marketMaxQty: number;
  tickSize: string;
  minPrice: number;
  maxPrice: number;
  minNotional: number;
  qtyPrecision: number;
  pricePrecision: number;
}

export interface OrderRequest {
  symbol: string;
  side: "Buy" | "Sell";
  orderType: "Limit" | "Market" | "StopMarket" | "TakeProfitMarket";
  qty?: number | string;
  price?: number | string;
  stopPrice?: number | string;
  timeInForce?: "GTC" | "IOC" | "FOK" | "GTX" | "PostOnly" | string;
  reduceOnly?: boolean;
  closePosition?: boolean;
  workingType?: string;
  clientOrderId?: string;
  positionSide?: "BOTH" | "LONG" | "SHORT";
  refPrice?: number;
}

export interface NormalizedOrder {
  order_id: string;
  orderId: string;
  client_order_id: string;
  symbol: string;
  side: "Buy" | "Sell";
  order_type: "Limit" | "Market" | "StopMarket" | "TakeProfitMarket" | string;
  raw_type: string;
  qty: number;
  executed_qty: number;
  price: number;
  avg_price: number;
  stop_price: number | null;
  reduce_only: boolean;
  close_position: boolean;
  time_in_force: string;
  working_type: string;
  status: string;
  raw_status: string;
  positionSide?: "BOTH" | "LONG" | "SHORT";
  update_time: number;
  /** True for conditional orders living on the Algo Order API (/fapi/v1/algoOrder). */
  is_algo?: boolean;
}

export interface NormalizedPosition {
  symbol: string;
  side: "long" | "short";
  apiSide: "Buy" | "Sell";
  positionSide: "BOTH" | "LONG" | "SHORT";
  size: number;
  notional: number;
  entry_price: number;
  mark_price: number;
  leverage: number;
  unrealised_pnl: number;
  liquidation_price: number;
  stop_loss: number | null;
  take_profit: number | null;
  sl_order_id: string | null;
  tp_order_id: string | null;
  sl_qty?: number | null;
  sl_close_position?: boolean;
  sl_reduce_only?: boolean;
  tp_qty?: number | null;
  tp_close_position?: boolean;
  tp_reduce_only?: boolean;
  sl_orders_count?: number;
  tp_orders_count?: number;
}

export interface ClosedPnlRow {
  symbol: string;
  order_id: string;
  exit_price: number;
  exec_qty: number;
  closed_pnl: number;
  open_fee: number;
  close_fee: number;
  fill_count: number;
  created_at: number;
  updated_ms: number;
  positionSide?: "BOTH" | "LONG" | "SHORT";
  side?: "Buy" | "Sell";
  fee_incomplete?: boolean;
  non_usdt_fee_assets?: string[];
}

export interface NormalizedIncomeRow {
  id: string;
  tran_id: string;
  symbol: string;
  income_type: string;
  income: number;
  asset: string;
  time: number;
  info: string;
  trade_id: string;
}

export interface IncomeHistoryResult {
  rows: NormalizedIncomeRow[];
  complete: boolean;
  truncated: boolean;
  warning: string | null;
}

export interface LeverageBracketTier {
  bracket: number;
  initialLeverage: number;
  notionalCap: number;
  notionalFloor: number;
  maintMarginRatio: number;
}

export function stepDecimals(step: string | number | undefined): number {
  if (step == null) return 0;
  const n = Number(step);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const s = typeof step === "number" ? n.toString() : String(step).trim();
  if (/e-/i.test(s)) {
    const [, exp] = s.toLowerCase().split("e-");
    return Math.min(12, Math.max(0, Number(exp) || 0));
  }
  const dot = s.indexOf(".");
  if (dot < 0) return 0;
  return s.slice(dot + 1).replace(/0+$/, "").length;
}

export function formatStep(val: number, stepStr: string | number | undefined, mode: "floor" | "ceil" | "nearest" = "floor"): string {
  if (!Number.isFinite(val) || val < 0) {
    throw new BinanceValidationError(`Invalid numeric value for precision formatting: ${val}`);
  }
  const step = Number(stepStr);
  if (!Number.isFinite(step) || step <= 0) {
    return Number(val.toPrecision(8)).toString();
  }
  const decimals = stepDecimals(stepStr);
  const scale = 10 ** decimals;
  const stepInt = Math.max(1, Math.round(step * scale));
  const rawUnits = (val * scale) / stepInt;
  const units =
    mode === "floor"
      ? Math.floor(rawUnits + 1e-9)
      : mode === "ceil"
        ? Math.ceil(rawUnits - 1e-9)
        : Math.round(rawUnits);
  const result = (units * stepInt) / scale;
  return result.toFixed(decimals);
}

export function roundStepNum(val: number, stepStr: string | number | undefined, mode: "floor" | "ceil" | "nearest" = "floor"): number {
  return Number(formatStep(val, stepStr, mode));
}

export function parseInstrumentFilters(inst: any): InstrumentFilters {
  const filters: any[] = Array.isArray(inst?.filters) ? inst.filters : [];
  const byType = new Map<string, any>();
  for (const f of filters) {
    if (f?.filterType) byType.set(String(f.filterType), f);
  }
  const lot = byType.get("LOT_SIZE") || {};
  const mLot = byType.get("MARKET_LOT_SIZE") || {};
  const px = byType.get("PRICE_FILTER") || {};
  const minNotionalFilter = byType.get("MIN_NOTIONAL") || byType.get("NOTIONAL") || {};

  const qtyStep = String(lot.stepSize || inst?.lotSizeFilter?.qtyStep || "0.001");
  const minQty = Number(lot.minQty || inst?.lotSizeFilter?.minOrderQty || 0.001);
  const maxQty = Number(lot.maxQty || inst?.lotSizeFilter?.maxOrderQty || 1e9);

  const marketQtyStep = String(mLot.stepSize && Number(mLot.stepSize) > 0 ? mLot.stepSize : qtyStep);
  const marketMinQty = Number(mLot.minQty && Number(mLot.minQty) > 0 ? mLot.minQty : minQty);
  const marketMaxQty = Number(mLot.maxQty && Number(mLot.maxQty) > 0 ? mLot.maxQty : maxQty);

  const tickSize = String(px.tickSize || inst?.priceFilter?.tickSize || "0.01");
  const minPrice = Number(px.minPrice || 0);
  const maxPrice = Number(px.maxPrice && Number(px.maxPrice) > 0 ? px.maxPrice : 1e9);
  const minNotional = Number(minNotionalFilter.notional ?? minNotionalFilter.minNotional ?? 5);

  return {
    qtyStep,
    minQty: Number.isFinite(minQty) && minQty > 0 ? minQty : 0.001,
    maxQty: Number.isFinite(maxQty) && maxQty > 0 ? maxQty : 1e9,
    marketQtyStep,
    marketMinQty: Number.isFinite(marketMinQty) && marketMinQty > 0 ? marketMinQty : minQty,
    marketMaxQty: Number.isFinite(marketMaxQty) && marketMaxQty > 0 ? marketMaxQty : maxQty,
    tickSize,
    minPrice: Number.isFinite(minPrice) ? minPrice : 0,
    maxPrice: Number.isFinite(maxPrice) && maxPrice > 0 ? maxPrice : 1e9,
    minNotional: Number.isFinite(minNotional) && minNotional > 0 ? minNotional : 5,
    qtyPrecision: Number.isInteger(inst?.quantityPrecision) ? inst.quantityPrecision : stepDecimals(qtyStep),
    pricePrecision: Number.isInteger(inst?.pricePrecision) ? inst.pricePrecision : stepDecimals(tickSize),
  };
}

export function mapWorkingType(trigger?: string): "MARK_PRICE" | "CONTRACT_PRICE" {
  const t = String(trigger || "").trim().toUpperCase();
  if (t === "MARKPRICE" || t === "MARK_PRICE") return "MARK_PRICE";
  return "CONTRACT_PRICE";
}

export function normalizeBinanceOrderStatus(rawStatus: string): string {
  const s = String(rawStatus || "").toUpperCase();
  if (s === "NEW") return "New";
  if (s === "PARTIALLY_FILLED") return "PartiallyFilled";
  if (s === "FILLED") return "Filled";
  if (s === "CANCELED" || s === "CANCELLED") return "Cancelled";
  if (s === "REJECTED") return "Rejected";
  if (s === "EXPIRED" || s === "EXPIRED_IN_MATCH") return "Expired";
  return rawStatus || "Unknown";
}

export function mapOrderTypeToDisplay(rawType: string): string {
  const t = String(rawType || "").toUpperCase();
  if (t === "LIMIT") return "Limit";
  if (t === "MARKET") return "Market";
  if (t === "STOP_MARKET") return "StopMarket";
  if (t === "TAKE_PROFIT_MARKET") return "TakeProfitMarket";
  if (t === "STOP") return "Stop";
  if (t === "TAKE_PROFIT") return "TakeProfit";
  if (t === "TRAILING_STOP_MARKET") return "TrailingStopMarket";
  return rawType;
}

/** Conditional order types Binance requires on the Algo Order API (since 2025-12-09). */
export const ALGO_ORDER_TYPE_MAP: Record<string, string> = {
  StopMarket: "STOP_MARKET",
  TakeProfitMarket: "TAKE_PROFIT_MARKET",
  Stop: "STOP",
  TakeProfit: "TAKE_PROFIT",
  TrailingStopMarket: "TRAILING_STOP_MARKET",
};

export function isAlgoOrderType(orderType: string): boolean {
  return orderType in ALGO_ORDER_TYPE_MAP || ["STOP_MARKET", "TAKE_PROFIT_MARKET", "STOP", "TAKE_PROFIT", "TRAILING_STOP_MARKET"].includes(String(orderType || "").toUpperCase());
}

/** Map an Algo Order API status to the NormalizedOrder status vocabulary. */
export function normalizeAlgoOrderStatus(rawStatus: string): string {
  const s = String(rawStatus || "").toUpperCase();
  if (s === "NEW" || s === "TRIGGERING") return "New";
  if (s === "TRIGGERED") return "Triggered";
  if (s === "FINISHED") return "Filled";
  if (s === "CANCELED" || s === "CANCELLED") return "Cancelled";
  if (s === "EXPIRED") return "Expired";
  if (s === "REJECTED") return "Rejected";
  return rawStatus || "Unknown";
}

/** Normalize a /fapi/v1/algoOrder or /fapi/v1/openAlgoOrders row. */
function boolFlag(v: any): boolean {
  if (typeof v === "string") return v.trim().toLowerCase() === "true";
  return Boolean(v);
}

export function normalizeBinanceAlgoOrder(raw: any): NormalizedOrder {
  const algoId = raw?.algoId ?? raw?.algo_id;
  const orderType = String(raw?.orderType || raw?.order_type || raw?.type || "").toUpperCase();
  const clientAlgoId = String(raw?.clientAlgoId || raw?.client_algo_id || "");
  const sideRaw = String(raw?.side || "").toUpperCase();
  const trigger = Number(raw?.triggerPrice ?? raw?.stopPrice ?? raw?.trigger_price ?? 0);
  const status = normalizeAlgoOrderStatus(String(raw?.algoStatus || raw?.status || "NEW"));
  return {
    order_id: algoId != null ? `algo:${algoId}` : `algo:${clientAlgoId}`,
    orderId: algoId != null ? String(algoId) : "",
    client_order_id: clientAlgoId,
    symbol: String(raw?.symbol || "").toUpperCase(),
    side: sideRaw === "BUY" ? "Buy" : "Sell",
    order_type: mapOrderTypeToDisplay(orderType),
    raw_type: orderType,
    qty: Number(raw?.quantity ?? raw?.origQty ?? 0),
    executed_qty: Number(raw?.actualQty ?? raw?.executedQty ?? 0),
    price: Number(raw?.price ?? 0),
    avg_price: Number(raw?.actualPrice ?? raw?.avgPrice ?? 0),
    stop_price: Number.isFinite(trigger) && trigger > 0 ? trigger : null,
    reduce_only: boolFlag(raw?.reduceOnly),
    close_position: boolFlag(raw?.closePosition),
    time_in_force: String(raw?.timeInForce || ""),
    working_type: String(raw?.workingType || ""),
    status,
    raw_status: String(raw?.algoStatus || raw?.status || ""),
    positionSide: (raw?.positionSide === "LONG" || raw?.positionSide === "SHORT" ? raw.positionSide : "BOTH") as "BOTH" | "LONG" | "SHORT",
    update_time: Number(raw?.updateTime ?? raw?.createTime ?? Date.now()),
    is_algo: true,
  };
}

export function generateClientOrderId(prefix = "cb"): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "cb";
  const rand = crypto.randomBytes(6).toString("hex");
  const ts = Date.now().toString(36);
  return `${cleanPrefix}_${ts}_${rand}`.slice(0, 36);
}

export function buildBinanceOrderParams(
  order: OrderRequest,
  filters?: InstrumentFilters,
  dualSide = false
): {
  params: Record<string, string>;
  clientOrderId: string;
  formattedQty: string;
  formattedPrice?: string;
  formattedStopPrice?: string;
} {
  const symbol = String(order.symbol || "").trim().toUpperCase();
  if (!symbol) throw new BinanceValidationError("Order symbol is required");
  if (order.side !== "Buy" && order.side !== "Sell") {
    throw new BinanceValidationError(`Invalid order side: ${order.side}`);
  }

  const binanceSide = order.side === "Buy" ? "BUY" : "SELL";
  const typeMap: Record<OrderRequest["orderType"], string> = {
    Market: "MARKET",
    Limit: "LIMIT",
    StopMarket: "STOP_MARKET",
    TakeProfitMarket: "TAKE_PROFIT_MARKET",
  };
  const binanceType = typeMap[order.orderType];
  if (!binanceType) throw new BinanceValidationError(`Unsupported orderType: ${order.orderType}`);

  const f = filters || parseInstrumentFilters({});
  const clientOrderId = (order.clientOrderId || generateClientOrderId("cb")).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
  const isClosePos = Boolean(order.closePosition) && (binanceType === "STOP_MARKET" || binanceType === "TAKE_PROFIT_MARKET");

  const params: Record<string, string> = {
    symbol,
    side: binanceSide,
    type: binanceType,
    newClientOrderId: clientOrderId,
  };

  if (dualSide && order.positionSide && order.positionSide !== "BOTH") {
    params.positionSide = order.positionSide;
  }

  let formattedQty = "0";
  if (!isClosePos) {
    const rawQty = Number(order.qty);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      throw new BinanceValidationError(`Order quantity must be > 0 (got ${order.qty})`);
    }
    const useMarketLot = binanceType === "MARKET";
    const step = useMarketLot ? f.marketQtyStep : f.qtyStep;
    const minQ = useMarketLot ? f.marketMinQty : f.minQty;
    const maxQ = useMarketLot ? f.marketMaxQty : f.maxQty;
    formattedQty = formatStep(rawQty, step, "floor");
    const qNum = Number(formattedQty);
    if (!Number.isFinite(qNum) || qNum < minQ) {
      throw new BinanceValidationError(
        `${symbol} quantity ${formattedQty} is below minQty ${minQ} (step ${step})`
      );
    }
    if (qNum > maxQ) {
      throw new BinanceValidationError(`${symbol} quantity ${formattedQty} exceeds maxQty ${maxQ}`);
    }
    params.quantity = formattedQty;
  } else {
    // Binance Futures closePosition=true requires omitting quantity & reduceOnly
    params.closePosition = "true";
  }

  // In One-Way mode Binance accepts reduceOnly; in Hedge Mode positionSide handles reduction
  if (order.reduceOnly && !isClosePos && !dualSide) {
    params.reduceOnly = "true";
  }

  let formattedPrice: string | undefined;
  if (binanceType === "LIMIT") {
    const rawPx = Number(order.price);
    if (!Number.isFinite(rawPx) || rawPx <= 0) {
      throw new BinanceValidationError(`${symbol} LIMIT order requires valid price > 0`);
    }
    formattedPrice = formatStep(rawPx, f.tickSize, "nearest");
    const pNum = Number(formattedPrice);
    if (f.minPrice > 0 && pNum < f.minPrice) {
      throw new BinanceValidationError(`${symbol} price ${formattedPrice} < minPrice ${f.minPrice}`);
    }
    if (f.maxPrice > 0 && pNum > f.maxPrice) {
      throw new BinanceValidationError(`${symbol} price ${formattedPrice} > maxPrice ${f.maxPrice}`);
    }
    params.price = formattedPrice;
    const tifRaw = String(order.timeInForce || "GTC").trim();
    const tif = tifRaw.toLowerCase() === "postonly" ? "GTX" : tifRaw.toUpperCase();
    if (!["GTC", "IOC", "FOK", "GTX"].includes(tif)) {
      throw new BinanceValidationError(`Unsupported timeInForce: ${order.timeInForce}`);
    }
    params.timeInForce = tif;
  }

  let formattedStopPrice: string | undefined;
  if (binanceType === "STOP_MARKET" || binanceType === "TAKE_PROFIT_MARKET") {
    const rawStop = Number(order.stopPrice);
    if (!Number.isFinite(rawStop) || rawStop <= 0) {
      throw new BinanceValidationError(`${symbol} ${binanceType} requires valid stopPrice > 0`);
    }
    formattedStopPrice = formatStep(rawStop, f.tickSize, "nearest");
    const sNum = Number(formattedStopPrice);
    if (f.minPrice > 0 && sNum < f.minPrice) {
      throw new BinanceValidationError(`${symbol} stopPrice ${formattedStopPrice} < minPrice ${f.minPrice}`);
    }
    if (f.maxPrice > 0 && sNum > f.maxPrice) {
      throw new BinanceValidationError(`${symbol} stopPrice ${formattedStopPrice} > maxPrice ${f.maxPrice}`);
    }
    params.stopPrice = formattedStopPrice;
    params.workingType = mapWorkingType(order.workingType);
    params.priceProtect = "TRUE";
  }

  if (!order.reduceOnly && !isClosePos && (binanceType === "MARKET" || binanceType === "LIMIT")) {
    const pxCheck = formattedPrice ? Number(formattedPrice) : Number(order.refPrice || 0);
    const qNum = Number(formattedQty);
    if (pxCheck > 0 && qNum * pxCheck < f.minNotional) {
      throw new BinanceValidationError(
        `${symbol} notional ${(qNum * pxCheck).toFixed(2)} USDT is below minNotional ${f.minNotional} USDT`
      );
    }
  }

  if (binanceType === "MARKET" || binanceType === "LIMIT") {
    params.newOrderRespType = "RESULT";
  }

  return { params, clientOrderId, formattedQty, formattedPrice, formattedStopPrice };
}

export function normalizeBinanceOrder(o: any): NormalizedOrder {
  const rawType = String(o.type || o.origType || "");
  const rawStatus = String(o.status || "");
  return {
    order_id: String(o.orderId ?? o.order_id ?? ""),
    orderId: String(o.orderId ?? o.order_id ?? ""),
    client_order_id: String(o.clientOrderId ?? o.origClientOrderId ?? ""),
    symbol: String(o.symbol || ""),
    side: o.side === "BUY" || o.side === "Buy" ? "Buy" : "Sell",
    order_type: mapOrderTypeToDisplay(rawType),
    raw_type: rawType,
    qty: Number(o.origQty ?? o.qty ?? 0),
    executed_qty: Number(o.executedQty ?? o.cumExecQty ?? 0),
    price: Number(o.price ?? 0),
    avg_price: Number(o.avgPrice ?? 0),
    stop_price: o.stopPrice != null && Number(o.stopPrice) > 0 ? Number(o.stopPrice) : null,
    reduce_only: boolFlag(o.reduceOnly),
    close_position: boolFlag(o.closePosition),
    time_in_force: String(o.timeInForce || ""),
    working_type: String(o.workingType || ""),
    status: normalizeBinanceOrderStatus(rawStatus),
    raw_status: rawStatus,
    positionSide: (o.positionSide === "LONG" || o.positionSide === "SHORT" ? o.positionSide : "BOTH") as "BOTH" | "LONG" | "SHORT",
    update_time: Number(o.updateTime ?? o.time ?? Date.now()),
  };
}

export function normalizeBinanceIncomeRow(raw: any): NormalizedIncomeRow {
  const symbol = String(raw?.symbol || "").toUpperCase();
  const incomeType = String(raw?.incomeType || raw?.income_type || "UNKNOWN").toUpperCase();
  const income = Number(raw?.income ?? 0);
  const asset = String(raw?.asset || "USDT").toUpperCase();
  const time = Number(raw?.time || 0);
  const tranId = raw?.tranId != null ? String(raw.tranId).trim() : raw?.tran_id != null ? String(raw.tran_id).trim() : "";
  const tradeId = raw?.tradeId != null ? String(raw.tradeId).trim() : raw?.trade_id != null ? String(raw.trade_id).trim() : "";
  const info = String(raw?.info || "").trim();
  const id = tranId
    ? `tran:${tranId}`
    : `inc:${time}:${incomeType}:${symbol}:${asset}:${income}:${tradeId}:${info}`;
  return {
    id,
    tran_id: tranId,
    symbol,
    income_type: incomeType,
    income: Number.isFinite(income) ? income : 0,
    asset,
    time: Number.isFinite(time) ? time : 0,
    info,
    trade_id: tradeId,
  };
}

export function normalizePositionRisk(raw: any[], openOrders: NormalizedOrder[] = []): NormalizedPosition[] {
  const slListMap = new Map<string, NormalizedOrder[]>();
  const tpListMap = new Map<string, NormalizedOrder[]>();
  for (const ord of openOrders) {
    const posSide = ord.positionSide && ord.positionSide !== "BOTH" ? ord.positionSide : "BOTH";
    const keyed = `${ord.symbol}:${posSide}`;
    if (ord.raw_type === "STOP_MARKET" || ord.raw_type === "STOP" || ord.order_type === "StopMarket") {
      slListMap.set(keyed, [...(slListMap.get(keyed) || []), ord]);
      slListMap.set(ord.symbol, [...(slListMap.get(ord.symbol) || []), ord]);
    } else if (ord.raw_type === "TAKE_PROFIT_MARKET" || ord.raw_type === "TAKE_PROFIT" || ord.order_type === "TakeProfitMarket") {
      tpListMap.set(keyed, [...(tpListMap.get(keyed) || []), ord]);
      tpListMap.set(ord.symbol, [...(tpListMap.get(ord.symbol) || []), ord]);
    }
  }

  return (raw || [])
    .filter((p: any) => Math.abs(Number(p.positionAmt || 0)) > 0)
    .map((p: any) => {
      const amt = Number(p.positionAmt || 0);
      const side: "long" | "short" = amt > 0 ? "long" : "short";
      const positionSide = (p.positionSide === "LONG" || p.positionSide === "SHORT" ? p.positionSide : "BOTH") as "BOTH" | "LONG" | "SHORT";
      const entry = Number(p.entryPrice || 0);
      const mark = Number(p.markPrice || entry || 0);
      const size = Math.abs(amt);
      const expectedExitSide: "Buy" | "Sell" = side === "long" ? "Sell" : "Buy";
      const key = `${p.symbol}:${positionSide}`;
      const matchSideOrder = (o: NormalizedOrder) => {
        if (positionSide !== "BOTH") {
          if (o.positionSide && o.positionSide !== "BOTH") return o.positionSide === positionSide;
          return o.side === expectedExitSide;
        }
        return (!o.positionSide || o.positionSide === "BOTH") && o.side === expectedExitSide;
      };
      const slOrders = (slListMap.get(key) || (positionSide === "BOTH" ? slListMap.get(p.symbol) : []) || []).filter(matchSideOrder);
      const tpOrders = (tpListMap.get(key) || (positionSide === "BOTH" ? tpListMap.get(p.symbol) : []) || []).filter(matchSideOrder);
      const pickBest = (list: NormalizedOrder[]) =>
        list.find((o) => o.close_position) ||
        list.find((o) => Math.abs((o.qty || 0) - size) <= Math.max(1e-9, size * 0.005)) ||
        list[0];
      const slOrd = pickBest(slOrders);
      const tpOrd = pickBest(tpOrders);
      return {
        symbol: String(p.symbol),
        side,
        apiSide: amt > 0 ? "Buy" : "Sell",
        positionSide,
        size,
        notional: Math.abs(Number(p.notional || size * mark)),
        entry_price: entry,
        mark_price: mark,
        leverage: Number(p.leverage || 1),
        unrealised_pnl: Number(p.unRealizedProfit || 0),
        liquidation_price: Number(p.liquidationPrice || 0),
        stop_loss: slOrd?.stop_price ?? null,
        take_profit: tpOrd?.stop_price ?? null,
        sl_order_id: slOrd?.order_id ?? null,
        tp_order_id: tpOrd?.order_id ?? null,
        sl_qty: slOrd ? slOrd.qty : null,
        sl_close_position: slOrd ? Boolean(slOrd.close_position) : false,
        sl_reduce_only: slOrd ? Boolean(slOrd.reduce_only) : false,
        tp_qty: tpOrd ? tpOrd.qty : null,
        tp_close_position: tpOrd ? Boolean(tpOrd.close_position) : false,
        tp_reduce_only: tpOrd ? Boolean(tpOrd.reduce_only) : false,
        sl_orders_count: slOrders.length,
        tp_orders_count: tpOrders.length,
      };
    });
}

export function aggregateClosedPnl(
  userTrades: any[],
  opts?: { includeOrderIds?: Iterable<string>; assetPrices?: Record<string, number> }
): ClosedPnlRow[] {
  const includeSet = opts?.includeOrderIds ? new Set(Array.from(opts.includeOrderIds, (id) => String(id))) : null;
  const assetPrices = opts?.assetPrices || null;
  const byOrder = new Map<
    string,
    {
      symbol: string;
      order_id: string;
      qty: number;
      quote: number;
      pnl: number;
      fee: number;
      fills: number;
      firstTime: number;
      lastTime: number;
      positionSide?: "BOTH" | "LONG" | "SHORT";
      side?: "Buy" | "Sell";
      nonUsdtFeeAssets: Set<string>;
    }
  >();

  for (const t of userTrades || []) {
    const realized = Number(t.realizedPnl || 0);
    const fee = Math.abs(Number(t.commission || 0));
    const qty = Number(t.qty || 0);
    const px = Number(t.price || 0);
    const ts = Number(t.time || 0);
    const oid = String(t.orderId || "");
    if (!oid) continue;
    // Skip pure opening fills (realizedPnl === 0) unless already grouped with a closing fill
    // or explicitly identified as a closing/reduce-only fill (e.g., exact breakeven stop exit).
    const isExplicitClose =
      t.reduceOnly === true ||
      t.closePosition === true ||
      Boolean(includeSet && includeSet.has(oid));
    if (realized === 0 && !byOrder.has(oid) && !isExplicitClose) continue;

    const psRaw = String(t.positionSide || "").toUpperCase();
    const posSide = (psRaw === "LONG" || psRaw === "SHORT" ? psRaw : psRaw === "BOTH" ? "BOTH" : undefined) as
      | "BOTH"
      | "LONG"
      | "SHORT"
      | undefined;
    const rawSide = String(t.side || "").toUpperCase();
    const ordSide = rawSide === "BUY" ? "Buy" : rawSide === "SELL" ? "Sell" : undefined;

    const cur = byOrder.get(oid) || {
      symbol: String(t.symbol || ""),
      order_id: oid,
      qty: 0,
      quote: 0,
      pnl: 0,
      fee: 0,
      fills: 0,
      firstTime: ts,
      lastTime: ts,
      positionSide: posSide,
      side: ordSide,
      nonUsdtFeeAssets: new Set<string>(),
    };
    cur.qty += qty;
    cur.quote += qty * px;
    cur.pnl += realized;
    const commAsset = String(t.commissionAsset || "USDT").toUpperCase();
    if (commAsset === "USDT") {
      cur.fee += fee;
    } else if (fee > 0) {
      const convPx = Number(assetPrices?.[commAsset] ?? 0);
      if (Number.isFinite(convPx) && convPx > 0) {
        cur.fee += fee * convPx;
      } else {
        cur.nonUsdtFeeAssets.add(commAsset);
      }
    }
    cur.fills += 1;
    cur.firstTime = Math.min(cur.firstTime, ts);
    cur.lastTime = Math.max(cur.lastTime, ts);
    if (!cur.positionSide && posSide) cur.positionSide = posSide;
    if (!cur.side && ordSide) cur.side = ordSide;
    byOrder.set(oid, cur);
  }

  return Array.from(byOrder.values())
    .map((g) => ({
      symbol: g.symbol,
      order_id: g.order_id,
      exit_price: g.qty > 0 ? g.quote / g.qty : 0,
      exec_qty: g.qty,
      closed_pnl: g.pnl,
      open_fee: 0,
      close_fee: g.fee,
      fill_count: g.fills,
      created_at: g.firstTime,
      updated_ms: g.lastTime,
      ...(g.positionSide ? { positionSide: g.positionSide } : {}),
      ...(g.side ? { side: g.side } : {}),
      ...(g.nonUsdtFeeAssets.size > 0
        ? { fee_incomplete: true, non_usdt_fee_assets: Array.from(g.nonUsdtFeeAssets).sort() }
        : {}),
    }))
    .sort((a, b) => b.updated_ms - a.updated_ms);
}

export class BinancePrivateClient {
  private timeOffsetMs = 0;
  private dualSidePosition: boolean | null = null;
  private bracketCache = new Map<string, { fetchedAt: number; tiers: LeverageBracketTier[] }>();
  private filtersCache = new Map<string, { filters: InstrumentFilters | null; ts: number }>();
  private usedWeight1m: number | null = null;
  private orderCount10s: number | null = null;
  private orderCount1m: number | null = null;
  private rateLimitUntilMs = 0;
  private ipBannedUntilMs = 0;
  private lastWeightWarnAtMs = 0;
  private apiKey: string;
  private apiSecret: string;
  private venueSpec: { private_rest: string; name?: string };
  private fetchImpl: typeof fetch;
  private onDiagnostic?: (source: string, message: string, level?: "info" | "warn" | "error") => void;

  constructor(
    apiKey: string,
    apiSecret: string,
    venueSpec: { private_rest: string; name?: string },
    opts: {
      fetchImpl?: typeof fetch;
      onDiagnostic?: (source: string, message: string, level?: "info" | "warn" | "error") => void;
    } = {}
  ) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.venueSpec = venueSpec;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.onDiagnostic = opts.onDiagnostic;
  }

  private sign(queryStr: string): string {
    return crypto.createHmac("sha256", this.apiSecret).update(queryStr).digest("hex");
  }

  getRateLimitState(): {
    usedWeight1m: number | null;
    orderCount10s: number | null;
    orderCount1m: number | null;
    rateLimitUntilMs: number;
    ipBannedUntilMs: number;
  } {
    return {
      usedWeight1m: this.usedWeight1m,
      orderCount10s: this.orderCount10s,
      orderCount1m: this.orderCount1m,
      rateLimitUntilMs: this.rateLimitUntilMs,
      ipBannedUntilMs: this.ipBannedUntilMs,
    };
  }

  private parseRetryAfterMs(headers: Headers | undefined, fallbackMs: number): number {
    const raw = headers?.get?.("retry-after");
    if (!raw) return fallbackMs;
    const secs = Number(raw.trim());
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.min(secs * 1000, 60 * 60 * 1000);
    }
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      return Math.max(0, Math.min(dateMs - Date.now(), 60 * 60 * 1000));
    }
    return fallbackMs;
  }

  private recordRateLimitHeaders(headers: Headers | undefined): void {
    if (!headers || typeof headers.get !== "function") return;
    const readInt = (name: string): number | null => {
      const v = headers.get(name);
      if (!v) return null;
      const n = Number(v.trim());
      return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
    };
    const w1m = readInt("x-mbx-used-weight-1m");
    const oc10s = readInt("x-mbx-order-count-10s");
    const oc1m = readInt("x-mbx-order-count-1m");
    if (w1m != null) {
      this.usedWeight1m = w1m;
      if (w1m >= 2000 && Date.now() - this.lastWeightWarnAtMs > 30_000) {
        this.lastWeightWarnAtMs = Date.now();
        this.onDiagnostic?.("binance_rate_limit", `High Binance 1m request weight: ${w1m}`, "warn");
      }
    }
    if (oc10s != null) this.orderCount10s = oc10s;
    if (oc1m != null) this.orderCount1m = oc1m;
  }

  async syncServerTime(): Promise<number> {
    try {
      const res = await this.fetchImpl(`${this.venueSpec.private_rest}/fapi/v1/time`, {
        signal: AbortSignal.timeout(8_000),
      });
      const data: any = await res.json();
      if (res.ok && Number.isFinite(Number(data?.serverTime))) {
        this.timeOffsetMs = Number(data.serverTime) - Date.now();
      }
    } catch {
      // ignore clock sync errors
    }
    return this.timeOffsetMs;
  }

  private async request(method: string, path: string, params: Record<string, any> = {}, allowTimeRetry = true): Promise<any> {
    const now = Date.now();
    if (now < this.ipBannedUntilMs) {
      const waitMs = this.ipBannedUntilMs - now;
      throw new BinanceError(418, `IP temporarily banned by Binance; retry in ${Math.ceil(waitMs / 1000)}s`, {
        httpStatus: 418,
        retryable: false,
        retryAfterMs: waitMs,
        path,
      });
    }
    if (now < this.rateLimitUntilMs) {
      const waitMs = this.rateLimitUntilMs - now;
      throw new BinanceError(429, `Rate limited by Binance; retry in ${Math.ceil(waitMs / 1000)}s`, {
        httpStatus: 429,
        retryable: true,
        retryAfterMs: waitMs,
        path,
      });
    }
    const ts = now + this.timeOffsetMs;
    const queryObj: Record<string, any> = { recvWindow: 5000, ...params, timestamp: ts };
    const queryStr = Object.entries(queryObj)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
    const signature = this.sign(queryStr);
    const fullQuery = `${queryStr}&signature=${signature}`;
    const url = `${this.venueSpec.private_rest}${path}${method === "GET" || method === "DELETE" ? `?${fullQuery}` : ""}`;

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: {
          "X-MBX-APIKEY": this.apiKey,
          ...(method === "POST" || method === "PUT" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
        },
        ...(method === "POST" || method === "PUT" ? { body: fullQuery } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err: any) {
      const msg = String(err?.message || err);
      const isTimeout = err?.name === "TimeoutError" || /abort|timeout|ECONNRESET|ETIMEDOUT|network/i.test(msg);
      throw new BinanceError(isTimeout ? -1007 : -1, msg, { retryable: isTimeout, path });
    }

    this.recordRateLimitHeaders(res.headers);

    let data: any = null;
    try {
      data = await res.json();
    } catch {
      data = { msg: `Non-JSON HTTP ${res.status}` };
    }

    if (!res.ok) {
      const code = Number(data?.code || res.status || -1);
      const msg = String(data?.msg || JSON.stringify(data));
      if (code === -1021 && allowTimeRetry) {
        await this.syncServerTime();
        return this.request(method, path, params, false);
      }
      if (res.status === 418) {
        const retryAfterMs = this.parseRetryAfterMs(res.headers, 2 * 60_000);
        this.ipBannedUntilMs = Date.now() + retryAfterMs;
        this.onDiagnostic?.(
          "binance_rate_limit",
          `Binance IP ban (HTTP 418) detected; pausing private requests for ${Math.ceil(retryAfterMs / 1000)}s`,
          "error"
        );
        throw new BinanceError(code, msg, { httpStatus: 418, retryable: false, retryAfterMs, path });
      }
      let retryAfterMs: number | undefined;
      if (res.status === 429 || code === -1003) {
        retryAfterMs = this.parseRetryAfterMs(res.headers, 5_000);
        this.rateLimitUntilMs = Math.max(this.rateLimitUntilMs, Date.now() + retryAfterMs);
        this.onDiagnostic?.(
          "binance_rate_limit",
          `Binance rate limit hit (${res.status}/${code}); backoff ${Math.ceil(retryAfterMs / 1000)}s`,
          "warn"
        );
      }
      const retryable = res.status >= 500 || res.status === 429 || code === -1001 || code === -1003 || code === -1007;
      throw new BinanceError(code, msg, { httpStatus: res.status, retryable, retryAfterMs, path });
    }
    return data;
  }

  private dualSideFetchedAt = 0;

  async getDualSidePosition(forceRefresh = false): Promise<boolean> {
    if (this.dualSidePosition !== null && !forceRefresh && Date.now() - this.dualSideFetchedAt < 30_000) {
      return this.dualSidePosition;
    }
    try {
      const res = await this.request("GET", "/fapi/v1/positionSide/dual");
      this.dualSidePosition = Boolean(res?.dualSidePosition);
      this.dualSideFetchedAt = Date.now();
      return this.dualSidePosition;
    } catch (err: any) {
      // A normal read may use a recently cached value. A forced refresh (used
      // by safety gates) must FAIL CLOSED: a stale cache is not proof of mode.
      if (!forceRefresh && this.dualSidePosition !== null) return this.dualSidePosition;
      throw new BinanceError(-1, `position mode lookup failed: ${redactSecrets(String(err?.message || err))}`, {
        httpStatus: err instanceof BinanceError ? err.httpStatus : undefined,
        retryAfterMs: err instanceof BinanceError ? err.retryAfterMs : undefined,
        path: "/fapi/v1/positionSide/dual",
        retryable: err instanceof BinanceError ? err.retryable : true,
      });
    }
  }

  async getWalletBalance(): Promise<{
    total: number;
    available: number;
    equity: number;
    unrealized_pnl: number;
    initial_margin?: number;
    maint_margin?: number;
    max_withdraw?: number;
    currency: string;
  }> {
    const acc = await this.request("GET", "/fapi/v2/account");
    const walletBal = Number(acc.totalWalletBalance ?? 0);
    const marginBal = Number(acc.totalMarginBalance ?? walletBal);
    const available = Number(acc.availableBalance ?? 0);
    const unrealized = Number(acc.totalUnrealizedProfit ?? 0);
    const initialMargin = acc.totalInitialMargin != null ? Number(acc.totalInitialMargin) : undefined;
    const maintMargin = acc.totalMaintMargin != null ? Number(acc.totalMaintMargin) : undefined;
    const maxWithdraw = acc.maxWithdrawAmount != null ? Number(acc.maxWithdrawAmount) : undefined;
    return {
      total: walletBal,
      available,
      equity: marginBal || walletBal + unrealized,
      unrealized_pnl: unrealized,
      ...(initialMargin != null && Number.isFinite(initialMargin) ? { initial_margin: initialMargin } : {}),
      ...(maintMargin != null && Number.isFinite(maintMargin) ? { maint_margin: maintMargin } : {}),
      ...(maxWithdraw != null && Number.isFinite(maxWithdraw) ? { max_withdraw: maxWithdraw } : {}),
      currency: "USDT",
    };
  }

  async getPositions(includeOrders = true, preloadedOpenOrders?: NormalizedOrder[]): Promise<NormalizedPosition[]> {
    const [positions, openOrders] = await Promise.all([
      this.request("GET", "/fapi/v2/positionRisk"),
      // Open-order failure must propagate: returning [] here would make every
      // position look unprotected and could trigger duplicate SL/TP placement.
      preloadedOpenOrders
        ? Promise.resolve(preloadedOpenOrders)
        : includeOrders
          ? this.getOpenOrders()
          : Promise.resolve([]),
    ]);
    return normalizePositionRisk(positions || [], openOrders);
  }

  async getOpenOrders(symbol?: string): Promise<NormalizedOrder[]> {
    const params = symbol ? { symbol: symbol.toUpperCase() } : {};
    // Conditional/protective orders live on the Algo Order API since 2025-12-09.
    // BOTH lists must succeed — a partial merge would hide protective orders and
    // could trigger duplicate SL/TP placement. Any failure throws (UNKNOWN state).
    const [orders, algoOrders] = await Promise.all([
      this.request("GET", "/fapi/v1/openOrders", params),
      this.request("GET", "/fapi/v1/openAlgoOrders", params).catch((err: any) => {
        // Testnets/environments without the algo surface: treat as empty ONLY on
        // explicit "endpoint not found" style errors; otherwise propagate.
        const msg = String(err?.message || "");
        if (/404|not found|unknown endpoint/i.test(msg)) return [];
        throw err;
      }),
    ]);
    return [...(orders || []).map(normalizeBinanceOrder), ...(algoOrders || []).map(normalizeBinanceAlgoOrder)];
  }

  async getOrder(symbol: string, query: { orderId?: string; clientOrderId?: string }): Promise<NormalizedOrder | null> {
    const params: Record<string, string> = { symbol: symbol.toUpperCase() };
    if (query.orderId) params.orderId = String(query.orderId);
    if (query.clientOrderId) params.origClientOrderId = String(query.clientOrderId);
    try {
      const res = await this.request("GET", "/fapi/v1/order", params);
      return normalizeBinanceOrder(res);
    } catch (err: any) {
      if (isBinanceOrderNotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async getClosedPnl(
    symbol?: string,
    limit = 100,
    opts?: { includeOrderIds?: Iterable<string>; assetPrices?: Record<string, number> }
  ): Promise<ClosedPnlRow[]> {
    const params: Record<string, any> = { limit: Math.min(1000, Math.max(10, limit)) };
    if (symbol) params.symbol = symbol.toUpperCase();
    const res = await this.request("GET", "/fapi/v1/userTrades", params);
    return aggregateClosedPnl(res || [], opts);
  }

  async getIncomeHistory(opts: {
    symbol?: string;
    incomeType?: string;
    startTime?: number;
    endTime?: number;
    limit?: number;
    maxPages?: number;
  } = {}): Promise<IncomeHistoryResult> {
    const limit = Math.min(1000, Math.max(1, Math.trunc(opts.limit ?? 1000)));
    const maxPages = Math.min(20, Math.max(1, Math.trunc(opts.maxPages ?? 5)));
    const dedup = new Map<string, NormalizedIncomeRow>();
    let cursorStart = opts.startTime;
    let complete = true;
    let truncated = false;
    let warning: string | null = null;

    for (let page = 0; page < maxPages; page++) {
      const params: Record<string, any> = { limit };
      if (opts.symbol) params.symbol = opts.symbol.toUpperCase();
      if (opts.incomeType) params.incomeType = opts.incomeType;
      if (cursorStart != null) params.startTime = Math.trunc(cursorStart);
      if (opts.endTime != null) params.endTime = Math.trunc(opts.endTime);

      let batchRaw: any[];
      try {
        const res = await this.request("GET", "/fapi/v1/income", params);
        if (!Array.isArray(res)) {
          return {
            rows: Array.from(dedup.values()).sort((a, b) => a.time - b.time),
            complete: false,
            truncated: false,
            warning: "Unexpected non-array response from Binance /fapi/v1/income",
          };
        }
        batchRaw = res;
      } catch (err: any) {
        if (page === 0) throw err;
        complete = false;
        truncated = true;
        warning = `Income pagination interrupted on page ${page + 1}: ${redactSecrets(String(err?.message || err))}`;
        break;
      }

      const normalized = batchRaw.map(normalizeBinanceIncomeRow);
      let maxTime = cursorStart ?? 0;
      let addedThisPage = 0;
      for (const row of normalized) {
        if (!dedup.has(row.id)) {
          dedup.set(row.id, row);
          addedThisPage++;
        }
        if (row.time > maxTime) maxTime = row.time;
      }

      if (normalized.length < limit) {
        break;
      }
      if (page === maxPages - 1) {
        complete = false;
        truncated = true;
        warning = `Income history reached page limit (${maxPages * limit} records); historical totals may be incomplete`;
        break;
      }
      if (maxTime <= (cursorStart ?? 0)) {
        if (addedThisPage === 0) {
          complete = false;
          truncated = true;
          warning = "Income history cursor stalled without progress; treating history as incomplete";
          break;
        }
        cursorStart = (cursorStart ?? 0) + 1;
      } else {
        cursorStart = maxTime;
      }
    }

    return {
      rows: Array.from(dedup.values()).sort((a, b) => a.time - b.time),
      complete,
      truncated,
      warning,
    };
  }

  async getSymbolLeverageBracket(
    symbol: string,
    notionalUsdt = 0
  ): Promise<{ maxLeverage: number; notionalCap: number; maintMarginRatio: number } | null> {
    const upper = symbol.toUpperCase();
    const cached = this.bracketCache.get(upper);
    let tiers: LeverageBracketTier[] | undefined =
      cached && Date.now() - cached.fetchedAt < 60_000 ? cached.tiers : undefined;
    if (!tiers) {
      const res = await this.request("GET", "/fapi/v1/leverageBracket", { symbol: upper });
      const entry = Array.isArray(res) ? res.find((x: any) => String(x?.symbol || "").toUpperCase() === upper) || res[0] : res;
      const rawBrackets = Array.isArray(entry?.brackets) ? entry.brackets : [];
      const parsedTiers: LeverageBracketTier[] = rawBrackets
        .map((b: any) => ({
          bracket: Number(b.bracket || 1),
          initialLeverage: Number(b.initialLeverage || 0),
          notionalCap: Number(b.notionalCap || Infinity),
          notionalFloor: Number(b.notionalFloor || 0),
          maintMarginRatio: Number(b.maintMarginRatio || 0),
        }))
        .filter((t: LeverageBracketTier) => t.initialLeverage > 0)
        .sort((a: LeverageBracketTier, b: LeverageBracketTier) => a.notionalFloor - b.notionalFloor);
      tiers = parsedTiers;
      this.bracketCache.set(upper, { fetchedAt: Date.now(), tiers: parsedTiers });
    }
    if (!tiers || !tiers.length) return null;
    const target = Math.max(0, Number(notionalUsdt) || 0);
    const matched =
      tiers.find((t) => target >= t.notionalFloor && target <= t.notionalCap) ||
      tiers[0];
    return {
      maxLeverage: matched.initialLeverage,
      notionalCap: matched.notionalCap,
      maintMarginRatio: matched.maintMarginRatio,
    };
  }

  async setLeverage(symbol: string, leverage: number): Promise<any> {
    const lev = Math.max(1, Math.min(125, Math.trunc(Number(leverage))));
    if (!Number.isFinite(lev) || lev < 1) {
      throw new BinanceValidationError(`Invalid leverage ${leverage}`);
    }
    try {
      return await this.request("POST", "/fapi/v1/leverage", { symbol: symbol.toUpperCase(), leverage: lev });
    } catch (err: any) {
      // -4028 can mean invalid leverage or unchanged; only treat as unchanged when Binance says "not modified"
      if (err instanceof BinanceError && err.code === -4028 && /not modified/i.test(String(err.message || ""))) {
        return { leverage: lev, symbol, unchanged: true };
      }
      this.onDiagnostic?.("binance_leverage", `${symbol} leverage ${lev}x failed: ${err?.message || err}`, "error");
      throw err;
    }
  }

  async placeOrder(order: OrderRequest, filters?: InstrumentFilters, allowDualRetry = true): Promise<NormalizedOrder> {
    const dualSide = await this.getDualSidePosition();
    let positionSide = order.positionSide;
    if (dualSide && (!positionSide || positionSide === "BOTH")) {
      const isClosing = Boolean(order.reduceOnly || order.closePosition);
      positionSide = isClosing
        ? order.side === "Buy" ? "SHORT" : "LONG"
        : order.side === "Buy" ? "LONG" : "SHORT";
    } else if (!dualSide) {
      positionSide = "BOTH";
    }

    // Conditional orders (STOP_MARKET / TAKE_PROFIT_MARKET / STOP / TAKE_PROFIT /
    // TRAILING_STOP_MARKET) are rejected by /fapi/v1/order with -4120 and must go
    // through the Algo Order API.
    const algoType = ALGO_ORDER_TYPE_MAP[String(order.orderType || "")];
    if (algoType) {
      return this.placeAlgoOrder({ ...order, positionSide }, algoType, filters, dualSide);
    }

    const { params, clientOrderId } = buildBinanceOrderParams({ ...order, positionSide }, filters, dualSide);

    const lookupExisting = async (origErr: BinanceError): Promise<NormalizedOrder | null> => {
      try {
        return await this.getOrder(params.symbol, { clientOrderId });
      } catch (lookupErr: any) {
        const lookupMsg = redactSecrets(String(lookupErr?.message || lookupErr));
        this.onDiagnostic?.(
          "binance_order_uncertain",
          `Order lookup unavailable for ${params.symbol} (${clientOrderId}): ${lookupMsg}; refusing blind retry`,
          "error"
        );
        throw new BinanceError(origErr.code, `${origErr.message} (order lookup unavailable: ${lookupMsg})`, {
          httpStatus: origErr.httpStatus,
          retryable: false,
          path: origErr.path,
          uncertain: true,
          lookupError: lookupMsg,
        });
      }
    };

    try {
      const res = await this.request("POST", "/fapi/v1/order", params);
      return normalizeBinanceOrder(res);
    } catch (err: any) {
      if (err instanceof BinanceError && err.code === -4061 && allowDualRetry) {
        this.dualSideFetchedAt = 0;
        await this.getDualSidePosition(true);
        return this.placeOrder(order, filters, false);
      }

      // Duplicate clientOrderId (-4116): look up authoritative order state instead of retrying
      if (err instanceof BinanceError && err.code === -4116) {
        this.onDiagnostic?.("binance_order_dup", `Duplicate clientOrderId ${params.symbol} (${clientOrderId}); reconciling via getOrder`, "warn");
        const existing = await lookupExisting(err);
        if (existing) {
          return existing;
        }
        throw new BinanceError(-4116, `Duplicate clientOrderId ${clientOrderId} returned not found on lookup`, {
          httpStatus: err.httpStatus,
          retryable: false,
          path: err.path,
          uncertain: true,
        });
      }

      // Rate limited (HTTP 429): do not immediately fire getOrder into our own active cooldown.
      if (err instanceof BinanceError && err.httpStatus === 429) {
        this.onDiagnostic?.("binance_order_uncertain", `Rate limited on ${params.symbol} (${clientOrderId}); reconcile after cooldown before retry`, "warn");
        throw new BinanceError(err.code, `${err.message} (rate limited; reconcile before retry)`, {
          httpStatus: 429,
          retryable: false,
          retryAfterMs: err.retryAfterMs,
          path: err.path,
          uncertain: true,
        });
      }

      // Idempotent recovery: if request timed out or returned 5xx, check exchange by clientOrderId BEFORE retrying.
      // Never interpret an unavailable order lookup as proof the order does not exist.
      if (err instanceof BinanceError && err.retryable) {
        this.onDiagnostic?.("binance_order_uncertain", `Uncertain order ${params.symbol} (${clientOrderId}), reconciling before retry`, "warn");
        const existing = await lookupExisting(err);
        if (existing) {
          return existing;
        }
        // Confirmed not found (-2013) -> safe to retry once with identical clientOrderId
        try {
          const retryRes = await this.request("POST", "/fapi/v1/order", params);
          return normalizeBinanceOrder(retryRes);
        } catch (retryErr: any) {
          if (retryErr instanceof BinanceError && (retryErr.retryable || retryErr.code === -4116)) {
            const afterRetry = await lookupExisting(retryErr);
            if (afterRetry) return afterRetry;
            throw new BinanceError(retryErr.code, `${retryErr.message} (uncertain after retry)`, {
              httpStatus: retryErr.httpStatus,
              retryable: false,
              path: retryErr.path,
              uncertain: true,
            });
          }
          throw retryErr;
        }
      }
      this.onDiagnostic?.("binance_order_error", `${params.symbol} ${params.side} ${params.type} failed: ${err?.message || err}`, "error");
      throw err;
    }
  }

  /** Fetch exchangeInfo filters for a symbol when the caller didn't supply them. */
  async resolveInstrumentFilters(symbol: string): Promise<InstrumentFilters | undefined> {
    const key = symbol.toUpperCase();
    const cached = this.filtersCache.get(key);
    if (cached && (cached.filters != null || Date.now() - cached.ts < 60_000)) {
      return cached.filters || undefined;
    }
    try {
      const info = await this.request("GET", "/fapi/v1/exchangeInfo");
      const inst = (info?.symbols || []).find((s: any) => String(s?.symbol).toUpperCase() === key);
      const parsed = inst ? parseInstrumentFilters(inst) : null;
      this.filtersCache.set(key, { filters: parsed, ts: Date.now() });
      return parsed || undefined;
    } catch (err: any) {
      this.onDiagnostic?.("binance_filters", `exchangeInfo lookup failed for ${key}: ${err?.message || err}`, "warn");
      return undefined;
    }
  }

  /**
   * Place a conditional (algo) order via POST /fapi/v1/algoOrder.
   * Note: the endpoint expects `triggerPrice` (not `stopPrice`) and
   * `clientAlgoId` (not `newClientOrderId`); response id field is `algoId`.
   */
  private async placeAlgoOrder(
    order: OrderRequest,
    algoType: string,
    filters?: InstrumentFilters,
    dualSide = false,
    allowDualRetry = true
  ): Promise<NormalizedOrder> {
    const symbol = String(order.symbol || "").trim().toUpperCase();
    const clientAlgoId = (order.clientOrderId || generateClientOrderId("cb_alg")).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36);
    const f = filters || (await this.resolveInstrumentFilters(symbol));
    const isClosePos = Boolean(order.closePosition) && (algoType === "STOP_MARKET" || algoType === "TAKE_PROFIT_MARKET");
    const params: Record<string, any> = {
      symbol,
      side: order.side === "Buy" ? "BUY" : "SELL",
      algoType: "CONDITIONAL",
      // The Algo Order API names the conditional type field `type`
      // (values: STOP_MARKET / TAKE_PROFIT_MARKET / STOP / TAKE_PROFIT / TRAILING_STOP_MARKET).
      type: algoType,
      clientAlgoId,
    };
    if (dualSide && order.positionSide && order.positionSide !== "BOTH") {
      params.positionSide = order.positionSide;
    }
    if (order.stopPrice != null && Number(order.stopPrice) > 0) {
      const rawTrig = Number(order.stopPrice);
      const trigStr = f ? formatStep(rawTrig, f.tickSize, "nearest") : String(rawTrig);
      const tNum = Number(trigStr);
      if (f && f.minPrice > 0 && tNum < f.minPrice) {
        throw new BinanceValidationError(`${symbol} triggerPrice ${trigStr} < minPrice ${f.minPrice}`);
      }
      if (f && f.maxPrice > 0 && tNum > f.maxPrice) {
        throw new BinanceValidationError(`${symbol} triggerPrice ${trigStr} > maxPrice ${f.maxPrice}`);
      }
      params.triggerPrice = trigStr;
    } else if (algoType !== "TRAILING_STOP_MARKET") {
      throw new BinanceValidationError(`Algo order ${algoType} on ${symbol} requires stopPrice/triggerPrice`);
    }
    if (order.price != null && Number(order.price) > 0) {
      const rawPx = Number(order.price);
      const pxStr = f ? formatStep(rawPx, f.tickSize, "nearest") : String(rawPx);
      const pNum = Number(pxStr);
      if (f && f.minPrice > 0 && pNum < f.minPrice) {
        throw new BinanceValidationError(`${symbol} price ${pxStr} < minPrice ${f.minPrice}`);
      }
      if (f && f.maxPrice > 0 && pNum > f.maxPrice) {
        throw new BinanceValidationError(`${symbol} price ${pxStr} > maxPrice ${f.maxPrice}`);
      }
      params.price = pxStr;
    }
    // Algo API only accepts MARK_PRICE / CONTRACT_PRICE working types.
    params.workingType = mapWorkingType(order.workingType);
    if (algoType === "STOP_MARKET" || algoType === "TAKE_PROFIT_MARKET") {
      params.priceProtect = "TRUE";
    }
    if (isClosePos) params.closePosition = "true";
    if (order.reduceOnly && !isClosePos && !dualSide) params.reduceOnly = "true";
    if (!isClosePos && order.qty != null) {
      const rawQty = Number(order.qty);
      if (!Number.isFinite(rawQty) || rawQty <= 0) {
        throw new BinanceValidationError(`${symbol} invalid quantity ${String(order.qty)} (must be > 0)`);
      }
      const qtyStr = f ? formatStep(rawQty, f.qtyStep, "floor") : String(rawQty);
      const qNum = Number(qtyStr);
      if (!Number.isFinite(qNum) || qNum <= 0) {
        throw new BinanceValidationError(`${symbol} quantity ${qtyStr} rounds to 0 (step ${f?.qtyStep ?? "none"})`);
      }
      if (f && qNum < f.minQty) {
        throw new BinanceValidationError(`${symbol} quantity ${qtyStr} is below minQty ${f.minQty} (step ${f.qtyStep})`);
      }
      if (f && qNum > f.maxQty) {
        throw new BinanceValidationError(`${symbol} quantity ${qtyStr} exceeds maxQty ${f.maxQty}`);
      }
      params.quantity = qtyStr;
    }

    try {
      const res = await this.request("POST", "/fapi/v1/algoOrder", params);
      const normalized = normalizeBinanceAlgoOrder(res);
      // Keep client id visible for idempotent reconciliation
      if (!normalized.client_order_id) normalized.client_order_id = clientAlgoId;
      return normalized;
    } catch (err: any) {
      if (err instanceof BinanceError && err.code === -4061 && allowDualRetry) {
        this.dualSideFetchedAt = 0;
        const freshDual = await this.getDualSidePosition(true);
        let refreshedPositionSide = order.positionSide;
        if (freshDual && (!refreshedPositionSide || refreshedPositionSide === "BOTH")) {
          const isClosing = Boolean(order.reduceOnly || order.closePosition);
          refreshedPositionSide = isClosing
            ? order.side === "Buy" ? "SHORT" : "LONG"
            : order.side === "Buy" ? "LONG" : "SHORT";
        } else if (!freshDual) {
          refreshedPositionSide = "BOTH";
        }
        return this.placeAlgoOrder(
          { ...order, positionSide: refreshedPositionSide },
          algoType,
          filters,
          freshDual,
          false
        );
      }
      this.onDiagnostic?.("binance_algo_order_error", `${symbol} ${params.side} ${algoType} failed: ${err?.message || err}`, "error");
      // Only perform open-order reconciliation on ambiguous/retryable failures.
      // Definite rejections (-4130, -2021, -1111, etc.) must pass through directly
      // without risking conversion to uncertain: true if the extra lookup fails.
      if (!(err instanceof BinanceError) || !(err.retryable || err.code === -4116 || err.code === -1007)) {
        throw err;
      }
      if (err.httpStatus === 429) {
        throw new BinanceError(err.code, `${err.message} (rate limited; reconcile before retry)`, {
          httpStatus: 429,
          retryable: false,
          retryAfterMs: err.retryAfterMs,
          path: err.path || "/fapi/v1/algoOrder",
          uncertain: true,
        });
      }
      let lookupFailed: any = null;
      try {
        const open = await this.getOpenOrders(symbol);
        const existing = open.find(
          (o) => o.client_order_id === clientAlgoId || o.order_id === `algo:${clientAlgoId}`
        );
        if (existing) return existing;
      } catch (lookupErr: any) {
        lookupFailed = lookupErr;
      }
      const detail = lookupFailed
        ? ` (open-order verification unavailable: ${redactSecrets(String(lookupFailed?.message || lookupFailed))})`
        : " (algo order state unconfirmed)";
      throw new BinanceError(err.code, `${err.message}${detail}`, {
        httpStatus: err.httpStatus,
        retryable: false,
        retryAfterMs: err.retryAfterMs,
        path: err.path || "/fapi/v1/algoOrder",
        uncertain: true,
      });
    }
  }

  async cancelOrder(symbol: string, orderId: string): Promise<NormalizedOrder | null> {
    const idStr = String(orderId);
    if (idStr.startsWith("algo:")) {
      const raw = idStr.slice(5);
      // normalizeBinanceAlgoOrder emits `algo:<algoId>` when the numeric id is
      // known, otherwise `algo:<clientAlgoId>` — route to the right parameter.
      const cancelParams: Record<string, any> = { symbol: symbol.toUpperCase() };
      if (/^\d+$/.test(raw)) cancelParams.algoId = raw;
      else cancelParams.clientAlgoId = raw;
      try {
        const res = await this.request("DELETE", "/fapi/v1/algoOrder", cancelParams);
        const normalizedPayload = {
          ...res,
          ...(res?.algoId != null ? {} : { algoId: /^\d+$/.test(raw) ? raw : undefined, clientAlgoId: /^\d+$/.test(raw) ? undefined : raw, symbol: symbol.toUpperCase() }),
          ...(res?.algoStatus || res?.status ? {} : { status: "CANCELED" }),
        };
        return normalizeBinanceAlgoOrder(normalizedPayload);
      } catch (err: any) {
        // -2011 unknown order -> treat like regular cancel miss
        if (err instanceof BinanceError && err.code === -2011) return null;
        throw err;
      }
    }
    try {
      const res = await this.request("DELETE", "/fapi/v1/order", { symbol: symbol.toUpperCase(), orderId: idStr });
      return normalizeBinanceOrder(res);
    } catch (err: any) {
      if (err instanceof BinanceError && err.code === -2011) {
        // Unknown order sent (may already be filled or cancelled) — query to inspect final state
        return await this.getOrder(symbol, { orderId }).catch(() => null);
      }
      throw err;
    }
  }

  async cancelAll(symbol?: string): Promise<{ cancelledSymbols: string[] }> {
    const cancelAlgoFor = async (sym: string) => {
      try {
        await this.request("DELETE", "/fapi/v1/algoOpenOrders", { symbol: sym });
      } catch (err: any) {
        const msg = String(err?.message || "");
        if (!/404|not found|unknown endpoint/i.test(msg)) throw err;
      }
    };
    if (symbol) {
      const sym = symbol.toUpperCase();
      await this.request("DELETE", "/fapi/v1/allOpenOrders", { symbol: sym });
      await cancelAlgoFor(sym);
      return { cancelledSymbols: [sym] };
    }
    const open = await this.getOpenOrders();
    const syms = Array.from(new Set(open.map((o) => o.symbol)));
    const cancelledSymbols: string[] = [];
    const errors: string[] = [];
    for (const s of syms) {
      try {
        await this.request("DELETE", "/fapi/v1/allOpenOrders", { symbol: s });
        await cancelAlgoFor(s);
        cancelledSymbols.push(s);
      } catch (err: any) {
        errors.push(`${s}: ${err?.message || err}`);
      }
    }
    if (errors.length) {
      throw new BinanceError(-1, `cancelAll partial failure: ${errors.join("; ")}`, { path: "/fapi/v1/allOpenOrders" });
    }
    return { cancelledSymbols };
  }

  async placeProtectiveOrders(opts: {
    symbol: string;
    positionSide: "long" | "short";
    stopLoss?: number | string | null;
    takeProfit?: number | string | null;
    workingType?: string;
    filters?: InstrumentFilters;
    clientPrefix?: string;
  }): Promise<{ slOrder: NormalizedOrder | null; tpOrder: NormalizedOrder | null; verified: boolean }> {
    const symbol = opts.symbol.toUpperCase();
    const exitSide: "Buy" | "Sell" = opts.positionSide === "long" ? "Sell" : "Buy";
    const hedgePosSide: "LONG" | "SHORT" = opts.positionSide === "long" ? "LONG" : "SHORT";
    const prefix = opts.clientPrefix || "cb_prot";
    const workingType = opts.workingType || "LastPrice";

    let slOrder: NormalizedOrder | null = null;
    let tpOrder: NormalizedOrder | null = null;
    const conditionalTypes = ["STOP_MARKET", "TAKE_PROFIT_MARKET", "STOP", "TAKE_PROFIT", "TRAILING_STOP_MARKET"];

    // Binance -4130 blocks a second closePosition stop/take-profit order in the
    // same direction. Only pre-existing conflicting orders are eligible here;
    // orders placed earlier in this call are excluded.
    const isConflictingClosePosition = (o: NormalizedOrder, tpKind: boolean) => {
      const rawType = String(o.raw_type || "").toUpperCase();
      if (!conditionalTypes.includes(rawType) || !o.close_position) return false;
      const sameKind = tpKind
        ? rawType === "TAKE_PROFIT_MARKET" || rawType === "TAKE_PROFIT"
        : rawType === "STOP_MARKET" || rawType === "STOP" || rawType === "TRAILING_STOP_MARKET";
      if (!sameKind) return false;
      if (o.side !== exitSide) return false;
      if (o.positionSide && o.positionSide !== "BOTH" && o.positionSide !== hedgePosSide) return false;
      const placedIds = [slOrder?.order_id, tpOrder?.order_id].filter(Boolean) as string[];
      const placedClientIds = [slOrder?.client_order_id, tpOrder?.client_order_id].filter(Boolean) as string[];
      if (placedIds.includes(o.order_id)) return false;
      if (o.client_order_id && placedClientIds.includes(o.client_order_id)) return false;
      return true;
    };

    const restoreConflicts = async (cancelled: NormalizedOrder[]) => {
      for (const old of cancelled) {
        const rawType = String(old.raw_type || "").toUpperCase();
        if (!old.stop_price || old.stop_price <= 0) continue;
        if (!["STOP_MARKET", "TAKE_PROFIT_MARKET", "STOP", "TAKE_PROFIT"].includes(rawType)) continue;
        await this.placeOrder(
          {
            symbol,
            side: exitSide,
            orderType: rawType === "TAKE_PROFIT_MARKET" || rawType === "TAKE_PROFIT" ? "TakeProfitMarket" : "StopMarket",
            stopPrice: old.stop_price,
            closePosition: true,
            workingType: old.working_type || workingType,
            positionSide: hedgePosSide,
            clientOrderId: generateClientOrderId(`${prefix}_rst`),
          },
          opts.filters
        ).catch(() => null);
      }
    };

    const placeWithConflictRecovery = async (order: OrderRequest): Promise<NormalizedOrder> => {
      try {
        return await this.placeOrder(order, opts.filters);
      } catch (err: any) {
        if (!(err instanceof BinanceError) || err.code !== -4130) throw err;
        const open = await this.getOpenOrders(symbol).catch(() => [] as NormalizedOrder[]);
        const tpKind = order.orderType === "TakeProfitMarket";
        const conflicts = open.filter((o) => isConflictingClosePosition(o, tpKind));
        if (!conflicts.length) throw err;
        const cancelled: NormalizedOrder[] = [];
        for (const o of conflicts) {
          const done = await this.cancelOrder(symbol, o.order_id).catch(() => null);
          if (done) cancelled.push(o);
        }
        if (!cancelled.length) throw err;
        this.onDiagnostic?.(
          "binance_protective_conflict",
          `${symbol} ${order.orderType} hit -4130; cancelled ${cancelled.length} existing closePosition order(s) and retrying`,
          "warn"
        );
        try {
          return await this.placeOrder(order, opts.filters);
        } catch (retryErr: any) {
          await restoreConflicts(cancelled);
          throw retryErr;
        }
      }
    };

    if (opts.stopLoss != null && Number(opts.stopLoss) > 0) {
      slOrder = await placeWithConflictRecovery({
        symbol,
        side: exitSide,
        orderType: "StopMarket",
        stopPrice: opts.stopLoss,
        closePosition: true,
        workingType,
        positionSide: hedgePosSide,
        clientOrderId: generateClientOrderId(`${prefix}_sl`),
      });
    }

    if (opts.takeProfit != null && Number(opts.takeProfit) > 0) {
      tpOrder = await placeWithConflictRecovery({
        symbol,
        side: exitSide,
        orderType: "TakeProfitMarket",
        stopPrice: opts.takeProfit,
        closePosition: true,
        workingType,
        positionSide: hedgePosSide,
        clientOrderId: generateClientOrderId(`${prefix}_tp`),
      });
    }

    // Verify newly placed protective orders actually exist in openOrders (scoped to positionSide in Hedge Mode)
    const dualSide = await this.getDualSidePosition().catch(() => false);
    const open = await this.getOpenOrders(symbol);
    const matchesOrder = (o: NormalizedOrder, target: NormalizedOrder) => {
      const idMatch = o.order_id === target.order_id || (Boolean(target.client_order_id) && o.client_order_id === target.client_order_id);
      if (!idMatch) return false;
      if (!dualSide || !o.positionSide || o.positionSide === "BOTH") return true;
      return o.positionSide === hedgePosSide;
    };
    const hasSl = !slOrder || open.some((o) => matchesOrder(o, slOrder!));
    const hasTp = !tpOrder || open.some((o) => matchesOrder(o, tpOrder!));
    return { slOrder, tpOrder, verified: hasSl && hasTp };
  }

  async setTradingStop(params: {
    symbol: string;
    positionSide?: "long" | "short";
    stopLoss?: string | number;
    takeProfit?: string | number;
    slTriggerBy?: string;
    tpTriggerBy?: string;
    filters?: InstrumentFilters;
  }): Promise<{ slOrder: NormalizedOrder | null; tpOrder: NormalizedOrder | null; verified: boolean }> {
    const symbol = params.symbol.toUpperCase();
    const positions = await this.getPositions(true);
    const matching = positions.filter(
      (p) => p.symbol === symbol && (!params.positionSide || p.side === params.positionSide)
    );
    if (!params.positionSide && matching.length > 1) {
      throw new BinanceValidationError(`Ambiguous setTradingStop on ${symbol}: multiple position sides open; specify positionSide`);
    }
    const pos = matching[0];
    if (!pos || pos.size <= 0) {
      throw new BinanceError(-2026, `Cannot set SL/TP: no open position on ${symbol}`, { path: "/fapi/v1/order" });
    }

    const open = await this.getOpenOrders(symbol);
    const wantSl = params.stopLoss != null && Number(params.stopLoss) > 0;
    const wantTp = params.takeProfit != null && Number(params.takeProfit) > 0;
    if (!wantSl && !wantTp) {
      throw new BinanceValidationError("setTradingStop requires stopLoss and/or takeProfit");
    }

    const closeApiSide: "Buy" | "Sell" = pos.side === "long" ? "Sell" : "Buy";
    const toCancel = open.filter((o) => {
      const sameSide =
        pos.positionSide !== "BOTH"
          ? o.positionSide && o.positionSide !== "BOTH"
            ? o.positionSide === pos.positionSide
            : o.side === closeApiSide
          : !o.positionSide || o.positionSide === "BOTH"
            ? o.side === closeApiSide
            : false;
      if (!sameSide) return false;
      const isSl = o.raw_type === "STOP_MARKET" || o.raw_type === "STOP" || o.raw_type === "TRAILING_STOP_MARKET";
      const isTp = o.raw_type === "TAKE_PROFIT_MARKET" || o.raw_type === "TAKE_PROFIT";
      return (wantSl && isSl) || (wantTp && isTp);
    });

    const placeOpts = {
      symbol,
      positionSide: pos.side,
      stopLoss: wantSl ? params.stopLoss : null,
      takeProfit: wantTp ? params.takeProfit : null,
      workingType: params.slTriggerBy || params.tpTriggerBy || "LastPrice",
      filters: params.filters,
      clientPrefix: "cb_mod",
    };

    const restorePriorStops = async (cancelled: NormalizedOrder[]) => {
      const oldSl = cancelled.find((o) => (o.raw_type === "STOP_MARKET" || o.raw_type === "STOP") && o.stop_price);
      const oldTp = cancelled.find((o) => (o.raw_type === "TAKE_PROFIT_MARKET" || o.raw_type === "TAKE_PROFIT") && o.stop_price);
      if (!oldSl && !oldTp) return;
      await this.placeProtectiveOrders({
        symbol,
        positionSide: pos.side,
        stopLoss: oldSl?.stop_price ?? null,
        takeProfit: oldTp?.stop_price ?? null,
        workingType: oldSl?.working_type || oldTp?.working_type || "LastPrice",
        filters: params.filters,
        clientPrefix: "cb_rst",
      }).catch(() => null);
    };

    let res: { slOrder: NormalizedOrder | null; tpOrder: NormalizedOrder | null; verified: boolean };
    let cancelledEarly: NormalizedOrder[] = [];
    try {
      res = await this.placeProtectiveOrders(placeOpts);
    } catch (err: any) {
      // Binance -4130 forbids a second concurrent closePosition trigger in the same direction
      if (err instanceof BinanceError && err.code === -4130 && toCancel.length > 0) {
        for (const o of toCancel) {
          const cancelled = await this.cancelOrder(symbol, o.order_id).catch(() => null);
          if (cancelled) cancelledEarly.push(o);
        }
        try {
          res = await this.placeProtectiveOrders(placeOpts);
        } catch (replaceErr) {
          await restorePriorStops(cancelledEarly);
          throw replaceErr;
        }
      } else {
        throw err;
      }
    }

    if (!res.verified) {
      if (cancelledEarly.length > 0) {
        await restorePriorStops(cancelledEarly);
      }
      throw new BinanceError(-1, `Protective order placement could not be verified in openOrders for ${symbol}`, {
        path: "/fapi/v1/openOrders",
      });
    }

    // Cancel prior protective orders only after replacement orders are verified on exchange
    if (cancelledEarly.length === 0 && toCancel.length > 0) {
      for (const o of toCancel) {
        if (o.order_id !== res.slOrder?.order_id && o.order_id !== res.tpOrder?.order_id) {
          await this.cancelOrder(symbol, o.order_id).catch((err) => {
            this.onDiagnostic?.("binance_cleanup", `Stale protective order cancel failed (${symbol} ${o.order_id}): ${err?.message || err}`, "warn");
          });
        }
      }
    }
    return res;
  }

  async closePositionMarket(
    symbol: string,
    filters?: InstrumentFilters,
    clientOrderId?: string,
    sideOrOpts?:
      | "long"
      | "short"
      | {
          preferredSide?: "long" | "short";
          positionSide?: "BOTH" | "LONG" | "SHORT";
          preserveStopsIfPartial?: boolean;
        }
  ): Promise<{ closed: boolean; order: NormalizedOrder | null; remainingSize: number; prevPosition: NormalizedPosition | null }> {
    const upper = symbol.toUpperCase();
    const opts = typeof sideOrOpts === "string" ? { preferredSide: sideOrOpts } : sideOrOpts || {};
    const targetPosSide = opts.positionSide;
    const targetSide =
      opts.preferredSide || (targetPosSide === "LONG" ? "long" : targetPosSide === "SHORT" ? "short" : undefined);

    const positions = await this.getPositions(false);
    const matching = positions.filter((p) => {
      if (p.symbol !== upper) return false;
      if (targetSide && p.side !== targetSide) return false;
      if (targetPosSide && targetPosSide !== "BOTH" && p.positionSide && p.positionSide !== "BOTH") {
        return p.positionSide === targetPosSide;
      }
      return true;
    });
    if (!targetSide && (!targetPosSide || targetPosSide === "BOTH") && matching.length > 1) {
      throw new BinanceValidationError(
        `Ambiguous close on ${upper}: both LONG and SHORT positions are open; specify side/positionSide`
      );
    }

    const pos = matching[0] || null;
    if (!pos || pos.size <= 0) {
      return { closed: false, order: null, remainingSize: 0, prevPosition: null };
    }

    const closeSide: "Buy" | "Sell" = pos.side === "long" ? "Sell" : "Buy";
    const order = await this.placeOrder(
      {
        symbol: upper,
        side: closeSide,
        orderType: "Market",
        qty: pos.size,
        reduceOnly: true,
        positionSide: pos.positionSide,
        clientOrderId: clientOrderId || generateClientOrderId("cb_cls"),
      },
      filters
    );

    const after = await this.getPositions(false);
    const remPos = after.find((p) => {
      if (p.symbol !== upper || p.side !== pos.side) return false;
      if (pos.positionSide && pos.positionSide !== "BOTH" && p.positionSide && p.positionSide !== "BOTH") {
        return p.positionSide === pos.positionSide;
      }
      return true;
    });
    const rem = remPos?.size ?? 0;

    // Cancel leftover protective/closing orders only for THIS position side, and preserve stops on partial close when requested
    if (rem <= 0 || opts.preserveStopsIfPartial === false) {
      let remainingOpen: NormalizedOrder[] = [];
      try {
        remainingOpen = await this.getOpenOrders(upper);
      } catch (err: any) {
        // Order state unknown — do NOT pretend there is nothing to cancel.
        this.onDiagnostic?.("binance_cleanup", `Post-close open-order fetch failed for ${upper}: ${err?.message || err}; leftover orders unverified`, "error");
      }
      for (const o of remainingOpen) {
        const sameSide =
          pos.positionSide !== "BOTH"
            ? o.positionSide === pos.positionSide
            : o.side === closeSide || o.close_position || o.reduce_only;
        if (sameSide) {
          await this.cancelOrder(upper, o.order_id).catch((err) => {
            this.onDiagnostic?.("binance_cleanup", `Post-close cancel(${upper} ${o.order_id}) failed: ${err?.message || err}`, "warn");
          });
        }
      }
    }

    return {
      closed: rem <= 0 && order.status !== "Rejected",
      order,
      remainingSize: rem,
      prevPosition: pos,
    };
  }
}

export interface PrivateStreamHealth {
  connected: boolean;
  listenKeyActive: boolean;
  lastMsgTs: number | null;
  lastRenewTs: number | null;
  reconnectAttempts: number;
  lastError: string | null;
}

export class BinancePrivateStream {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setInterval> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private listenKey = "";
  private stopped = false;
  private generation = 0;
  private reconnectAttempts = 0;
  private lastMsgTs: number | null = null;
  private lastRenewTs: number | null = null;
  private lastError: string | null = null;
  private connected = false;
  private apiKey: string;
  private venueSpec: { private_rest: string; private_ws: string };
  private cb: {
    onStatus: (connected: boolean, err?: string, health?: PrivateStreamHealth) => void;
    onWallet: (rows: any[]) => void;
    onExecution: (rows: any[]) => void;
    onOrder?: (rows: any[]) => void;
    onPosition?: (rows: any[]) => void;
    onDiagnostic?: (source: string, msg: string, level?: "info" | "warn" | "error") => void;
  };
  private fetchImpl: typeof fetch;
  private wsFactory: (url: string) => WebSocket;
  private renewIntervalMs: number;
  private pingIntervalMs: number;
  private staleTimeoutMs: number;
  private baseBackoffMs: number;
  private maxBackoffMs: number;
  private wsPositionsMap = new Map<string, number>();
  private positionsSeeded = false;
  private staleAfterReconnect = false;

  constructor(
    apiKey: string,
    _apiSecret: string,
    venueSpec: { private_rest: string; private_ws: string },
    cb: {
      onStatus: (connected: boolean, err?: string, health?: PrivateStreamHealth) => void;
      onWallet: (rows: any[]) => void;
      onExecution: (rows: any[]) => void;
      onOrder?: (rows: any[]) => void;
      onPosition?: (rows: any[]) => void;
      onDiagnostic?: (source: string, msg: string, level?: "info" | "warn" | "error") => void;
    },
    opts: {
      fetchImpl?: typeof fetch;
      wsFactory?: (url: string) => WebSocket;
      renewIntervalMs?: number;
      pingIntervalMs?: number;
      staleTimeoutMs?: number;
      baseBackoffMs?: number;
      maxBackoffMs?: number;
    } = {}
  ) {
    this.apiKey = apiKey;
    this.venueSpec = venueSpec;
    this.cb = cb;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.wsFactory = opts.wsFactory || ((url: string) => new WebSocket(url));
    this.renewIntervalMs = opts.renewIntervalMs ?? 25 * 60_000; // renew every 25m (Binance expires at 60m)
    this.pingIntervalMs = opts.pingIntervalMs ?? 30_000;
    this.staleTimeoutMs = opts.staleTimeoutMs ?? 90_000;
    this.baseBackoffMs = opts.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = opts.maxBackoffMs ?? 30_000;
  }

  getHealth(): PrivateStreamHealth {
    return {
      connected: this.connected,
      listenKeyActive: Boolean(this.listenKey),
      lastMsgTs: this.lastMsgTs,
      lastRenewTs: this.lastRenewTs,
      reconnectAttempts: this.reconnectAttempts,
      lastError: this.lastError,
    };
  }

  seedPositions(positions: Array<{ symbol: string; positionSide?: string; size?: number; unrealised_pnl?: number }>): void {
    this.wsPositionsMap.clear();
    for (const p of positions) {
      const size = Number(p.size || 0);
      if (size <= 0) continue;
      const pKey = `${String(p.symbol || "").toUpperCase()}:${p.positionSide || "BOTH"}`;
      this.wsPositionsMap.set(pKey, Number(p.unrealised_pnl || 0));
    }
    this.positionsSeeded = true;
    this.staleAfterReconnect = false;
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private cleanupSocket() {
    if (this.ws) {
      const old = this.ws;
      this.ws = null;
      hardClose(old);
    }
  }

  async renewListenKey(): Promise<boolean> {
    if (this.stopped || !this.listenKey) return false;
    try {
      const res = await this.fetchImpl(`${this.venueSpec.private_rest}/fapi/v1/listenKey`, {
        method: "PUT",
        headers: { "X-MBX-APIKEY": this.apiKey },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        let msg = `listenKey renewal HTTP ${res.status}`;
        try {
          const d: any = await res.json();
          if (d?.msg) msg = `${d.code ?? res.status} ${d.msg}`;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      this.lastRenewTs = Date.now() / 1000;
      return true;
    } catch (err: any) {
      const msg = redactSecrets(String(err?.message || err));
      this.lastError = msg;
      this.cb.onDiagnostic?.("private_ws_renew", `Listen-key renewal failed: ${msg}`, "error");
      this.triggerReconnect(`Listen-key renewal failed: ${msg}`);
      return false;
    }
  }

  private scheduleReconnect(reason?: string) {
    if (this.stopped) return;
    if (this.reconnectTimer) return;
    const exp = Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** this.reconnectAttempts);
    const jitter = Math.floor(Math.random() * Math.min(500, Math.max(50, exp * 0.2)));
    const delay = exp + jitter;
    this.reconnectAttempts++;
    const gen = this.generation;
    if (reason) {
      this.lastError = reason;
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && this.generation === gen) {
        void this.connectOnce(gen);
      }
    }, delay);
  }

  private triggerReconnect(reason: string) {
    if (this.stopped) return;
    this.connected = false;
    this.cleanupSocket();
    if (this.renewTimer) {
      clearInterval(this.renewTimer);
      this.renewTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.cb.onStatus(false, reason, this.getHealth());
    this.scheduleReconnect(reason);
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.generation++;
    this.reconnectAttempts = 0;
    this.clearTimers();
    this.cleanupSocket();
    await this.connectOnce(this.generation);
  }

  private async connectOnce(gen: number): Promise<void> {
    if (this.stopped || gen !== this.generation) return;
    try {
      const res = await this.fetchImpl(`${this.venueSpec.private_rest}/fapi/v1/listenKey`, {
        method: "POST",
        headers: { "X-MBX-APIKEY": this.apiKey },
        signal: AbortSignal.timeout(10_000),
      });
      const data: any = await res.json().catch(() => ({}));
      if (!res.ok || !data?.listenKey) {
        const msg = redactSecrets(String(data?.msg || `HTTP ${res.status} obtaining listenKey`));
        throw new Error(msg);
      }
      if (this.stopped || gen !== this.generation) {
        void this.fetchImpl(`${this.venueSpec.private_rest}/fapi/v1/listenKey`, {
          method: "DELETE",
          headers: { "X-MBX-APIKEY": this.apiKey },
          signal: AbortSignal.timeout(5_000),
        }).catch(() => {});
        return;
      }

      const isReconnect = this.lastRenewTs != null && this.lastRenewTs > 0;
      this.listenKey = String(data.listenKey);
      if (isReconnect) {
        if (this.positionsSeeded || this.wsPositionsMap.size > 0) {
          this.staleAfterReconnect = true;
        }
        this.wsPositionsMap.clear();
        this.positionsSeeded = false;
      }
      this.lastRenewTs = Date.now() / 1000;
      const wsUrl = `${this.venueSpec.private_ws}/${this.listenKey}`;
      const ws = this.wsFactory(wsUrl);
      this.ws = ws;

      ws.on("open", () => {
        if (this.stopped || gen !== this.generation) {
          try { ws.close(); } catch {}
          return;
        }
        this.connected = true;
        this.reconnectAttempts = 0;
        this.lastError = null;
        this.lastMsgTs = Date.now() / 1000;
        this.cb.onStatus(true, undefined, this.getHealth());

        this.renewTimer = setInterval(() => {
          if (!this.stopped && gen === this.generation) {
            void this.renewListenKey();
          }
        }, this.renewIntervalMs);

        this.pingTimer = setInterval(() => {
          if (this.stopped || gen !== this.generation) return;
          const nowSec = Date.now() / 1000;
          if (this.lastMsgTs && nowSec - this.lastMsgTs > this.staleTimeoutMs / 1000) {
            this.cb.onDiagnostic?.("private_ws_stale", "Private stream heartbeat timed out; reconnecting", "warn");
            this.triggerReconnect("Private stream heartbeat timeout");
            return;
          }
          try {
            if (typeof ws.ping === "function" && ws.readyState === WebSocket.OPEN) {
              ws.ping();
            }
          } catch {
            // ignore ping error; close handler handles reconnect
          }
        }, this.pingIntervalMs);
      });

      ws.on("pong", () => {
        if (gen === this.generation) this.lastMsgTs = Date.now() / 1000;
      });

      ws.on("message", (buf: WebSocket.RawData) => {
        if (this.stopped || gen !== this.generation) return;
        this.lastMsgTs = Date.now() / 1000;
        try {
          const msg = JSON.parse(buf.toString());
          if (msg.e === "listenKeyExpired") {
            this.listenKey = "";
            this.cb.onDiagnostic?.("private_ws_expired", "Binance listenKey expired; renewing and reconnecting", "warn");
            this.triggerReconnect("Listen-key expired");
            return;
          }

          if (msg.e === "ACCOUNT_UPDATE") {
            const balances: any[] = msg.a?.B || [];
            const usdt = balances.find((b) => String(b.a || "").toUpperCase() === "USDT");
            const posList: any[] = msg.a?.P || [];
            for (const p of posList) {
              const pKey = `${String(p.s || "").toUpperCase()}:${p.ps || "BOTH"}`;
              const pa = Number(p.pa || 0);
              const up = Number(p.up || 0);
              if (!Number.isFinite(pa) || pa === 0) this.wsPositionsMap.delete(pKey);
              else if (Number.isFinite(up)) this.wsPositionsMap.set(pKey, up);
            }
            const totalUpnl = Array.from(this.wsPositionsMap.values()).reduce((acc, v) => (Number.isFinite(v) ? acc + v : acc), 0);
            if (usdt) {
              const wbRaw = Number(usdt.wb || 0);
              const wb = Number.isFinite(wbRaw) ? wbRaw : 0;
              const cwRaw = Number(usdt.cw ?? wb);
              const cw = Number.isFinite(cwRaw) ? cwRaw : wb;
              if (this.staleAfterReconnect) {
                this.cb.onWallet([
                  {
                    totalAvailableBalance: cw,
                    coin: [{ coin: String(usdt.a || "USDT"), availableToWithdraw: cw }],
                  },
                ]);
              } else {
                this.cb.onWallet([
                  {
                    totalEquity: wb + totalUpnl,
                    totalAvailableBalance: cw,
                    totalPerpUPL: totalUpnl,
                    coin: [{ coin: String(usdt.a || "USDT"), equity: wb + totalUpnl, availableToWithdraw: cw, unrealisedPnl: totalUpnl }],
                  },
                ]);
              }
            }
            if (posList.length && this.cb.onPosition) {
              this.cb.onPosition(
                posList.map((p) => {
                  const paRaw = Number(p.pa || 0);
                  const pa = Number.isFinite(paRaw) ? paRaw : 0;
                  const epRaw = Number(p.ep || 0);
                  const upRaw = Number(p.up || 0);
                  return {
                    symbol: String(p.s || ""),
                    side: pa > 0 ? "long" : pa < 0 ? "short" : "flat",
                    size: Math.abs(pa),
                    entry_price: Number.isFinite(epRaw) ? epRaw : 0,
                    unrealised_pnl: Number.isFinite(upRaw) ? upRaw : 0,
                    positionSide: p.ps || "BOTH",
                  };
                })
              );
            }
          } else if (msg.e === "ORDER_TRADE_UPDATE") {
            const o = msg.o;
            if (o) {
              const status = normalizeBinanceOrderStatus(String(o.X || ""));
              const ps = (o.ps === "LONG" || o.ps === "SHORT" ? o.ps : "BOTH") as "BOTH" | "LONG" | "SHORT";
              const isCloseExec =
                Number(o.rp || 0) !== 0 ||
                Boolean(o.R) ||
                (ps === "LONG" && o.S === "SELL") ||
                (ps === "SHORT" && o.S === "BUY");
              const execRow = {
                symbol: String(o.s || ""),
                orderId: String(o.i || ""),
                clientOrderId: String(o.c || ""),
                tradeId: String(o.t || ""),
                side: o.S === "BUY" ? "Buy" : "Sell",
                positionSide: ps,
                orderType: mapOrderTypeToDisplay(String(o.o || "")),
                status,
                lastQty: Number(o.l || 0),
                lastPrice: Number(o.L || 0),
                execQty: Number(o.z || 0),
                execPrice: Number(o.ap || o.L || 0),
                execFee: Math.abs(Number(o.n || 0)),
                feeAsset: String(o.N || "USDT"),
                realizedPnl: Number(o.rp || 0),
                closedSize: isCloseExec ? Number(o.l || 0) : 0,
                reduceOnly: Boolean(o.R),
                execType: String(o.x || ""),
              };
              if (Number(o.l || 0) > 0 || Number(o.z || 0) > 0) {
                this.cb.onExecution([execRow]);
              }
              if (this.cb.onOrder) {
                this.cb.onOrder([
                  {
                    symbol: String(o.s || ""),
                    orderId: String(o.i || ""),
                    clientOrderId: String(o.c || ""),
                    side: o.S === "BUY" ? "Buy" : "Sell",
                    positionSide: ps,
                    reduceOnly: Boolean(o.R),
                    orderStatus: status,
                    rawStatus: String(o.X || ""),
                    cumExecQty: Number(o.z || 0),
                    origQty: Number(o.q || 0),
                    avgPrice: Number(o.ap || 0),
                    rejectReason: String(o.r || ""),
                  },
                ]);
              }
            }
          } else if (msg.e === "ALGO_UPDATE") {
            const o = msg.o;
            if (o && this.cb.onOrder) {
              const aid = o.aid != null ? String(o.aid) : "";
              const caid = String(o.caid || "");
              const rawStatus = String(o.X || "");
              const status = normalizeAlgoOrderStatus(rawStatus);
              const ps = (o.ps === "LONG" || o.ps === "SHORT" ? o.ps : "BOTH") as "BOTH" | "LONG" | "SHORT";
              const spawnedId = o.ai != null && String(o.ai) !== "0" && String(o.ai) !== "" ? String(o.ai) : undefined;
              this.cb.onOrder([
                {
                  isAlgo: true,
                  symbol: String(o.s || ""),
                  orderId: aid ? `algo:${aid}` : caid ? `algo:${caid}` : "",
                  spawnedOrderId: spawnedId,
                  clientOrderId: caid,
                  side: o.S === "BUY" ? "Buy" : "Sell",
                  positionSide: ps,
                  reduceOnly: Boolean(o.R),
                  orderStatus: status,
                  rawStatus,
                  cumExecQty: Number(o.aq || 0),
                  origQty: Number(o.q || 0),
                  avgPrice: Number(o.ap || 0),
                  rejectReason: String(o.rm || o.r || ""),
                },
              ]);
            }
          }
        } catch {
          // ignore malformed ws frame
        }
      });

      ws.on("close", (code: number, reasonBuf: Buffer) => {
        if (this.stopped || gen !== this.generation) return;
        const rsn = reasonBuf?.toString() || `code ${code}`;
        this.connected = false;
        if (this.renewTimer) {
          clearInterval(this.renewTimer);
          this.renewTimer = null;
        }
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        this.ws = null;
        this.cb.onStatus(false, `Private WS closed (${rsn})`, this.getHealth());
        this.scheduleReconnect(`Private WS closed (${rsn})`);
      });

      ws.on("error", (err: Error) => {
        if (this.stopped || gen !== this.generation) return;
        const msg = redactSecrets(String(err?.message || err));
        this.lastError = msg;
        this.cb.onDiagnostic?.("private_ws_error", msg, "error");
        this.cb.onStatus(false, msg, this.getHealth());
      });
    } catch (err: any) {
      if (this.stopped || gen !== this.generation) return;
      const msg = redactSecrets(String(err?.message || err));
      this.connected = false;
      this.lastError = msg;
      this.cb.onDiagnostic?.("private_ws_connect", msg, "error");
      this.cb.onStatus(false, msg, this.getHealth());
      this.scheduleReconnect(msg);
    }
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.connected = false;
    this.clearTimers();
    this.cleanupSocket();
    const keyToDelete = this.listenKey;
    this.listenKey = "";
    if (keyToDelete) {
      void this.fetchImpl(`${this.venueSpec.private_rest}/fapi/v1/listenKey`, {
        method: "DELETE",
        headers: { "X-MBX-APIKEY": this.apiKey },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => {});
    }
    this.cb.onStatus(false, undefined, this.getHealth());
  }
}
