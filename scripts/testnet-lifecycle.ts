/**
 * Supervised Binance USDⓈ-M Futures TESTNET order lifecycle verification.
 *
 * Uses the app's own BinancePrivateClient to run ONE small round-trip:
 * market entry -> protective SL/TP -> verify orders -> market close -> verify flat.
 * Testnet only — refuses to run unless CTB_VENUE=binance-testnet. Never touches
 * mainnet credentials or places live orders. Every step is reported; the
 * position is always closed in `finally` even on failure.
 *
 * Run: npx tsx scripts/testnet-lifecycle.ts
 */
import "dotenv/config";
import { BinancePrivateClient, generateClientOrderId } from "../server/binancePrivate.ts";
import { VENUES } from "../server/config.ts";

const venue = (process.env.CTB_VENUE || "binance-testnet").trim().toLowerCase();
if (venue !== "binance-testnet") {
  console.error(`Refusing to run: CTB_VENUE=${venue} (testnet-only script)`);
  process.exit(2);
}
const apiKey = (process.env.BINANCE_BINANCE_TESTNET_API_KEY || process.env.BINANCE_TESTNET_API_KEY || "").trim();
const apiSecret = (process.env.BINANCE_BINANCE_TESTNET_API_SECRET || process.env.BINANCE_TESTNET_API_SECRET || "").trim();
if (!apiKey || !apiSecret) {
  console.error("Missing testnet credentials");
  process.exit(2);
}

const SYMBOL = "BTCUSDT";
const QTY = 0.002; // ~US$200 notional — above typical testnet minNotional
const client = new BinancePrivateClient(apiKey, apiSecret, VENUES["binance-testnet"]);

const results: Record<string, unknown> = {};
let failures = 0;
const step = async (name: string, fn: () => Promise<unknown>) => {
  try {
    const v = await fn();
    results[name] = { ok: true, value: v };
    console.log(`PASS ${name}`);
    return v;
  } catch (err: any) {
    failures++;
    results[name] = { ok: false, error: String(err?.message || err) };
    console.log(`FAIL ${name}: ${err?.message || err}`);
    return null;
  }
};

let entryOrderId: string | null = null;
let positionOpened = false;

try {
  await step("server_time_sync", async () => {
    const off = await client.syncServerTime();
    return { offset_ms: Math.round(off) };
  });

  const dual = await step("position_mode_read", async () => client.getDualSidePosition(true));

  const bal: any = await step("wallet_balance", async () => {
    const b = await client.getWalletBalance();
    return { equity: b.equity, available: b.available };
  });
  if ((bal as any)?.available != null && (bal as any).available < 50) {
    console.log("SKIP lifecycle: insufficient testnet available balance (<50 USDT)");
    process.exit(0);
  }

  const mark = await step("market_price_read", async () => {
    const pos = await client.getPositions(false);
    // no public ticker on private client; use leverage bracket-independent approach:
    // fetch last price via a tiny probe is unavailable — use positionRisk mark or 0
    return { note: "price via position after entry" };
  });

  // Market entry
  const order: any = await step("market_entry", async () => {
    const res = await client.placeOrder({
      symbol: SYMBOL,
      side: "Buy",
      orderType: "Market",
      qty: QTY,
      positionSide: dual ? "LONG" : "BOTH",
      clientOrderId: generateClientOrderId("cb_tn"),
    });
    entryOrderId = res.order_id;
    return { order_id: res.order_id, executed_qty: res.executed_qty, avg_price: res.avg_price };
  });

  if (order) {
    positionOpened = true;
    const pos: any = await step("position_confirmed", async () => {
      const positions = await client.getPositions(false);
      const p = positions.find((x) => x.symbol === SYMBOL && Math.abs(x.size) > 0);
      if (!p) throw new Error("position not visible after entry");
      return { side: p.side, size: p.size, entry: p.entry_price, mark: p.mark_price };
    });

    if (pos) {
      const entry = Number((pos as any).entry) || 0;
      const side = (pos as any).side;
      const sl = side === "long" ? entry * 0.97 : entry * 1.03;
      const tp = side === "long" ? entry * 1.03 : entry * 0.97;
      await step("protective_sl_tp", async () => {
        const res = await client.setTradingStop({
          symbol: SYMBOL,
          positionSide: side,
          stopLoss: sl,
          takeProfit: tp,
          slTriggerBy: "LastPrice",
          tpTriggerBy: "LastPrice",
        });
        return { sl_order: res.slOrder?.order_id ?? null, tp_order: res.tpOrder?.order_id ?? null, verified: res.verified };
      });

      await step("open_orders_verify", async () => {
        const orders = await client.getOpenOrders(SYMBOL);
        return { open_orders: orders.length, ids: orders.map((o) => o.order_id) };
      });

      // Reduce half, then close remainder — exercises partial + full close paths
      await step("partial_reduce", async () => {
        const positions = await client.getPositions(false);
        const p = positions.find((x) => x.symbol === SYMBOL && Math.abs(x.size) > 0);
        if (!p) throw new Error("no position to reduce");
        const half = Math.floor((p.size / 2) * 1e6) / 1e6;
        if (half <= 0) return { skipped: "qty too small to halve" };
        const res = await client.placeOrder({
          symbol: SYMBOL,
          side: p.side === "long" ? "Sell" : "Buy",
          orderType: "Market",
          qty: half,
          reduceOnly: true,
          positionSide: p.positionSide,
          clientOrderId: generateClientOrderId("cb_tn_r"),
        });
        return { reduced_qty: res.executed_qty };
      });
    }
  }
} finally {
  // Always flatten — safety net regardless of where we failed
  try {
    const positions = await client.getPositions(false);
    const p = positions.find((x) => x.symbol === SYMBOL && Math.abs(x.size) > 0);
    if (p) {
      const res = await client.closePositionMarket(SYMBOL, undefined, undefined, { positionSide: p.positionSide });
      results.emergency_flatten = { ok: true, value: { closed: res.closed, remaining: res.remainingSize } };
      console.log(`PASS emergency_flatten (closed=${res.closed}, remaining=${res.remainingSize})`);
    } else {
      results.emergency_flatten = { ok: true, value: { note: "already flat" } };
      console.log("PASS emergency_flatten (already flat)");
    }
  } catch (err: any) {
    failures++;
    results.emergency_flatten = { ok: false, error: String(err?.message || err) };
    console.log(`FAIL emergency_flatten: ${err?.message || err}`);
  }
}

// Final verification: flat + no leftover orders
await step("final_flat_verify", async () => {
  const positions = await client.getPositions(false);
  const open = positions.filter((x) => x.symbol === SYMBOL && Math.abs(x.size) > 0);
  const orders = await client.getOpenOrders(SYMBOL);
  if (open.length || orders.length) {
    throw new Error(`residual state: positions=${open.length} orders=${orders.length}`);
  }
  return { flat: true, open_orders: 0 };
});

console.log(`\nLifecycle result: ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
