import crypto from "node:crypto";
import WebSocket from "ws";
import type { VenueSpec } from "./config.ts";

export class BybitError extends Error {
  retCode: number;
  retMsg: string;
  constructor(retCode: number, retMsg: string) {
    super(`Bybit ${retCode}: ${retMsg}`);
    this.retCode = retCode;
    this.retMsg = retMsg;
  }
}

export class BybitPrivateClient {
  apiKey: string;
  apiSecret: string;
  venue: VenueSpec;

  constructor(apiKey: string, apiSecret: string, venue: VenueSpec) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.venue = venue;
  }

  private sign(ts: string, recvWindow: string, payload: string): string {
    const prehash = `${ts}${this.apiKey}${recvWindow}${payload}`;
    return crypto.createHmac("sha256", this.apiSecret).update(prehash).digest("hex");
  }

  async request(method: "GET" | "POST", path: string, params: Record<string, any> = {}): Promise<any> {
    const ts = String(Date.now());
    const recvWindow = "10000";
    let url = `${this.venue.private_rest}${path}`;
    let payload = "";
    let body: string | undefined;

    if (method === "GET") {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) {
        if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
      }
      payload = qs.toString();
      if (payload) url += `?${payload}`;
    } else {
      payload = JSON.stringify(params);
      body = payload;
    }

    const sig = this.sign(ts, recvWindow, payload);
    const res = await fetch(url, {
      method,
      headers: {
        "X-BAPI-API-KEY": this.apiKey,
        "X-BAPI-SIGN": sig,
        "X-BAPI-SIGN-TYPE": "2",
        "X-BAPI-TIMESTAMP": ts,
        "X-BAPI-RECV-WINDOW": recvWindow,
        "Content-Type": "application/json",
      },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    const data: any = await res.json();
    if (Number(data?.retCode ?? -1) !== 0) {
      throw new BybitError(Number(data?.retCode ?? -1), String(data?.retMsg || "Bybit error"));
    }
    return data.result;
  }

  async getWalletBalance() {
    const res = await this.request("GET", "/v5/account/wallet-balance", { accountType: "UNIFIED", coin: "USDT" });
    const acct = res?.list?.[0] || {};
    const usdt = (acct.coin || []).find((c: any) => c.coin === "USDT") || {};
    return {
      equity: Number(acct.totalEquity || usdt.equity || 0),
      available: Number(acct.totalAvailableBalance || usdt.availableToWithdraw || 0),
      wallet_balance: Number(usdt.walletBalance || 0),
      unrealised_pnl: Number(acct.totalPerpUPL || usdt.unrealisedPnl || 0),
    };
  }

  async getPositions() {
    const res = await this.request("GET", "/v5/position/list", { category: "linear", settleCoin: "USDT" });
    return (res?.list || [])
      .filter((p: any) => Number(p.size) > 0)
      .map((p: any) => ({
        symbol: p.symbol,
        side: p.side === "Buy" ? "long" : "short",
        size: Number(p.size),
        notional: Number(p.positionValue || 0),
        entry_price: Number(p.avgPrice || 0),
        mark_price: Number(p.markPrice || 0),
        unrealised_pnl: Number(p.unrealisedPnl || 0),
        leverage: Number(p.leverage || 1),
        stop_loss: Number(p.stopLoss || 0) || null,
        take_profit: Number(p.takeProfit || 0) || null,
      }));
  }

  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      await this.request("POST", "/v5/position/set-leverage", {
        category: "linear",
        symbol,
        buyLeverage: String(leverage),
        sellLeverage: String(leverage),
      });
    } catch (err: any) {
      // 110043 = leverage not modified
      if (!(err instanceof BybitError && err.retCode === 110043)) throw err;
    }
  }

  async placeOrder(params: {
    symbol: string;
    side: "Buy" | "Sell";
    qty: string;
    orderType: "Market" | "Limit";
    price?: string;
    timeInForce?: "IOC" | "PostOnly" | "GTC";
    reduceOnly?: boolean;
    stopLoss?: string;
    takeProfit?: string;
    tpslMode?: "Full" | "Partial";
    slTriggerBy?: string;
    tpTriggerBy?: string;
  }) {
    return this.request("POST", "/v5/order/create", {
      category: "linear",
      ...params,
    });
  }

  async cancelOrder(symbol: string, orderId: string) {
    return this.request("POST", "/v5/order/cancel", {
      category: "linear",
      symbol,
      orderId,
    });
  }

  async cancelAll(symbol?: string) {
    return this.request("POST", "/v5/order/cancel-all", {
      category: "linear",
      ...(symbol ? { symbol } : { settleCoin: "USDT" }),
    });
  }

  async getOpenOrders() {
    const res = await this.request("GET", "/v5/order/realtime", { category: "linear", settleCoin: "USDT" });
    return res?.list || [];
  }

  async getClosedPnl(symbol?: string, limit = 50) {
    const res = await this.request("GET", "/v5/position/closed-pnl", {
      category: "linear",
      limit,
      ...(symbol ? { symbol } : {}),
    });
    return (res?.list || []).map((r: any) => ({
      symbol: String(r.symbol || ""),
      side: r.side === "Buy" ? "short" : "long", // closed-pnl side is closing order side
      qty: Number(r.closedSize || r.qty || 0),
      entry_price: Number(r.avgEntryPrice || 0),
      exit_price: Number(r.avgExitPrice || 0),
      closed_pnl: Number(r.closedPnl || 0),
      open_fee: Number(r.openFee || 0),
      close_fee: Number(r.closeFee || 0),
      fill_count: Number(r.fillCount || 1),
      updated_ms: Number(r.updatedTime || r.createdTime || 0),
      order_id: String(r.orderId || ""),
    }));
  }

  async setTradingStop(params: { symbol: string; stopLoss?: string; takeProfit?: string; slTriggerBy?: string; tpTriggerBy?: string }) {
    return this.request("POST", "/v5/position/trading-stop", {
      category: "linear",
      positionIdx: 0,
      ...params,
    });
  }
}

export interface PrivateStreamCallbacks {
  onStatus?: (connected: boolean, error?: string | null) => void;
  onWallet?: (rows: any[]) => void;
  onPosition?: (rows: any[]) => void;
  onOrder?: (rows: any[]) => void;
  onExecution?: (rows: any[]) => void;
}

export class BybitPrivateStream {
  private apiKey: string;
  private apiSecret: string;
  private venue: VenueSpec;
  private cb: PrivateStreamCallbacks;
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private retryMs = 1500;
  connected = false;

  constructor(apiKey: string, apiSecret: string, venue: VenueSpec, cb: PrivateStreamCallbacks) {
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.venue = venue;
    this.cb = cb;
  }

  start() {
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    this.connected = false;
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.removeAllListeners();
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.cb.onStatus?.(false, null);
  }

  private connect() {
    if (this.stopped || !this.apiKey || !this.apiSecret) return;
    try {
      const ws = new WebSocket(this.venue.private_ws);
      this.ws = ws;

      ws.on("open", () => {
        const expires = Date.now() + 10_000;
        const signature = crypto.createHmac("sha256", this.apiSecret).update(`GET/realtime${expires}`).digest("hex");
        ws.send(JSON.stringify({ op: "auth", args: [this.apiKey, expires, signature] }));
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ op: "ping" }));
          }
        }, 20_000);
      });

      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg?.op === "auth") {
            if (msg.success) {
              this.connected = true;
              this.retryMs = 1500;
              this.cb.onStatus?.(true, null);
              ws.send(JSON.stringify({ op: "subscribe", args: ["position", "execution", "order", "wallet"] }));
            } else {
              this.connected = false;
              this.cb.onStatus?.(false, msg.ret_msg || "Bybit private stream auth failed");
            }
            return;
          }
          const topic = String(msg?.topic || "");
          const data = Array.isArray(msg?.data) ? msg.data : [];
          if (!data.length) return;
          if (topic.startsWith("wallet")) this.cb.onWallet?.(data);
          else if (topic.startsWith("position")) this.cb.onPosition?.(data);
          else if (topic.startsWith("order")) this.cb.onOrder?.(data);
          else if (topic.startsWith("execution")) this.cb.onExecution?.(data);
        } catch {
          // ignore malformed frames
        }
      });

      ws.on("close", () => {
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        const wasConnected = this.connected;
        this.connected = false;
        if (wasConnected) this.cb.onStatus?.(false, null);
        this.scheduleReconnect();
      });

      ws.on("error", (err: any) => {
        this.connected = false;
        this.cb.onStatus?.(false, String(err?.message || err));
      });
    } catch (err: any) {
      this.connected = false;
      this.cb.onStatus?.(false, String(err?.message || err));
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(30_000, Math.round(this.retryMs * 1.7));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, wait);
  }
}

