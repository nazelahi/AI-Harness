/**
 * Supervised Binance USDⓈ-M Futures TESTNET order lifecycle verification.
 *
 * Uses the app's own BinancePrivateClient to run ONE small round-trip:
 * market entry -> protective SL/TP -> verify orders -> market close -> verify flat.
 *
 * SAFETY (see scripts/testnet-lifecycle-core.ts):
 * - Testnet only: requires CTB_VENUE=binance-testnet AND CONFIRM_TESTNET_LIFECYCLE=YES.
 * - Preflight refuses to run if ANY BTCUSDT position or open order (regular or
 *   algo) already exists — the script never touches state it did not create.
 * - Cleanup closes only the tracked run's exposure and halts on ambiguity.
 *
 * Run: CONFIRM_TESTNET_LIFECYCLE=YES npx tsx scripts/testnet-lifecycle.ts
 */
import "dotenv/config";
import { BinancePrivateClient, generateClientOrderId } from "../server/binancePrivate.ts";
import { VENUES } from "../server/config.ts";
import {
  assertTestnetConfig,
  preflightFlat,
  newRun,
  trackProtective,
  cleanupRun,
  LIFECYCLE_SYMBOL,
} from "./testnet-lifecycle-core.ts";

const SYMBOL = LIFECYCLE_SYMBOL;
const QTY = 0.002; // ~US$200 notional — above typical testnet minNotional

let cfg: { apiKey: string; apiSecret: string };
try {
  cfg = assertTestnetConfig();
} catch (err: any) {
  console.error(String(err?.message || err));
  process.exit(2);
}
const client = new BinancePrivateClient(cfg.apiKey, cfg.apiSecret, VENUES["binance-testnet"]);

console.log("WARNING: this script places REAL Binance Futures TESTNET orders (small size). Testnet only — no real funds.");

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

const run = newRun(generateClientOrderId("cb_tn"), QTY);

try {
  await step("server_time_sync", async () => {
    const off = await client.syncServerTime();
    return { offset_ms: Math.round(off) };
  });

  await step("preflight_flat_account", async () => {
    await preflightFlat(client, SYMBOL);
    return { flat: true };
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

  // Market entry — tracked for ownership-safe cleanup
  const order: any = await step("market_entry", async () => {
    const res = await client.placeOrder({
      symbol: SYMBOL,
      side: "Buy",
      orderType: "Market",
      qty: QTY,
      positionSide: dual ? "LONG" : "BOTH",
      clientOrderId: run.clientOrderId,
    });
    run.entryOrderId = res.order_id;
    run.executedQty = Number(res.executed_qty || 0);
    run.side = "long";
    run.positionSide = dual ? "LONG" : "BOTH";
    return { order_id: res.order_id, executed_qty: res.executed_qty, avg_price: res.avg_price };
  });

  if (order) {
    const pos: any = await step("position_confirmed", async () => {
      const positions = await client.getPositions(false);
      const p = positions.find(
        (x) =>
          x.symbol === SYMBOL &&
          Math.abs(x.size) > 0 &&
          (run.positionSide === "BOTH" || String(x.positionSide || "").toUpperCase() === run.positionSide)
      );
      if (!p) throw new Error("position not visible after entry");
      return { side: p.side, size: p.size, entry: p.entry_price, mark: p.mark_price, positionSide: p.positionSide };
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
        trackProtective(run, res);
        return { sl_order: res.slOrder?.order_id ?? null, tp_order: res.tpOrder?.order_id ?? null, verified: res.verified };
      });

      await step("open_orders_verify", async () => {
        const orders = await client.getOpenOrders(SYMBOL);
        return { open_orders: orders.length, ids: orders.map((o) => o.order_id) };
      });

      // Reduce half — tracked so cleanup knows the remaining exposure
      await step("partial_reduce", async () => {
        const positions = await client.getPositions(false);
        const p = positions.find(
          (x) =>
            x.symbol === SYMBOL &&
            Math.abs(x.size) > 0 &&
            (run.positionSide === "BOTH" || String(x.positionSide || "").toUpperCase() === run.positionSide)
        );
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
        run.reduceOrderIds.push(res.order_id);
        run.reduceExecutedQty += Number(res.executed_qty || 0);
        return { reduced_qty: res.executed_qty };
      });
    }
  }
} finally {
  // Ownership-safe cleanup: closes ONLY this run's tracked exposure.
  try {
    const res = await cleanupRun(client, run, SYMBOL);
    results.emergency_flatten = { ok: true, value: res };
    console.log(
      `PASS emergency_flatten (closed=${res.closed}, cancelled=${res.cancelledOrders.length}${res.notes.length ? `, notes=${res.notes.join(" | ")}` : ""})`
    );
  } catch (err: any) {
    failures++;
    results.emergency_flatten = { ok: false, error: String(err?.message || err) };
    console.log(`FAIL emergency_flatten: ${err?.message || err}`);
    if (/AMBIGUOUS|Manual recovery/.test(String(err?.message || err))) {
      console.log("!! OWNERSHIP AMBIGUITY — no automatic close performed. See message above for recovery steps.");
    }
  }
}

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
