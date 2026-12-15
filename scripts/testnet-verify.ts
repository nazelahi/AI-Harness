/**
 * Read-only Binance USDⓈ-M Futures TESTNET verification.
 *
 * Uses the app's own BinancePrivateClient against the configured testnet venue
 * credentials. Performs ONLY signed GET requests (time sync, wallet balance,
 * positions, open orders, position mode, leverage bracket). It never places,
 * cancels or modifies any order. Credentials come from the environment and are
 * never printed.
 *
 * Run: npx tsx scripts/testnet-verify.ts
 */
import "dotenv/config";
import { BinancePrivateClient } from "../server/binancePrivate.ts";
import { VENUES } from "../server/config.ts";

const venue = (process.env.CTB_VENUE || "binance-testnet").trim().toLowerCase();
if (venue !== "binance-testnet") {
  console.error(`Refusing to run: CTB_VENUE=${venue} (this script is testnet-only)`);
  process.exit(2);
}

const apiKey = (process.env.BINANCE_BINANCE_TESTNET_API_KEY || process.env.BINANCE_TESTNET_API_KEY || "").trim();
const apiSecret = (process.env.BINANCE_BINANCE_TESTNET_API_SECRET || process.env.BINANCE_TESTNET_API_SECRET || "").trim();
if (!apiKey || !apiSecret) {
  console.error("Missing testnet credentials (BINANCE_BINANCE_TESTNET_API_KEY / _SECRET)");
  process.exit(2);
}

const client = new BinancePrivateClient(apiKey, apiSecret, VENUES["binance-testnet"]);

const checks: Record<string, unknown> = {};
let failures = 0;

async function check(name: string, fn: () => Promise<unknown>) {
  try {
    const v = await fn();
    checks[name] = { ok: true, value: v };
    console.log(`PASS ${name}`);
  } catch (err: any) {
    failures++;
    checks[name] = { ok: false, error: String(err?.message || err) };
    console.log(`FAIL ${name}: ${err?.message || err}`);
  }
}

await check("server_time_sync", async () => {
  const off = await client.syncServerTime();
  return { time_offset_ms: Math.round(off) };
});

await check("wallet_balance_read", async () => {
  const bal = await client.getWalletBalance();
  return {
    total_wallet_balance: bal.total,
    available_balance: bal.available,
    equity: bal.equity,
    total_unrealized_profit: bal.unrealized_pnl,
    currency: bal.currency,
  };
});

await check("position_risk_read", async () => {
  const positions = await client.getPositions(false);
  const open = positions.filter((p) => Math.abs(Number(p.size ?? 0)) > 0);
  return { positions_returned: positions.length, open_positions: open.length, sides: open.map((p) => `${p.symbol}:${p.side}`) };
});

await check("open_orders_read", async () => {
  const orders = await client.getOpenOrders();
  return { open_orders: orders.length };
});

await check("position_mode_read", async () => {
  const dual = await client.getDualSidePosition(true);
  return { dual_side_position: dual };
});

await check("leverage_bracket_read", async () => {
  const bracket = await client.getSymbolLeverageBracket("BTCUSDT");
  return bracket ? { symbol: "BTCUSDT", max_leverage: bracket.maxLeverage, notional_cap: bracket.notionalCap } : { symbol: "BTCUSDT", bracket: null };
});

console.log(`\nResult: ${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
