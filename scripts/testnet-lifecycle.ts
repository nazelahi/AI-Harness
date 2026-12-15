/**
 * Supervised Binance USDⓈ-M Futures TESTNET order lifecycle verification.
 *
 * Thin CLI wrapper over runTestnetLifecycle() in testnet-lifecycle-core.ts.
 * All safety gates (config, exclusive lock, flat preflight, explicit position
 * mode, wallet check, ownership-safe cleanup) live in the core and are covered
 * by mocked orchestration tests — see tests/testnetOrchestration.test.ts.
 *
 * REQUIRED TESTNET ACCOUNT ISOLATION:
 * - Use a dedicated Binance Futures Testnet account or isolated test environment.
 * - Do not trade manually on the account during the lifecycle run.
 * - Do not run other automated trading processes on the same account/symbol.
 * - Do not keep unrelated open positions or orders on the account/symbol.
 * - CONFIRM_TESTNET_LIFECYCLE=YES is required for explicit Testnet confirmation.
 *
 * The local lifecycle lock prevents only concurrent executions of this script.
 * It does NOT prevent manual or external trading activity on the account.
 * Matching position quantity does not mathematically prove ownership. If you
 * cannot establish this account isolation, do not run the script. If external
 * activity is detected, cleanup stops with CLEANUP_AMBIGUOUS instead of closing.
 *
 * Run: CONFIRM_TESTNET_LIFECYCLE=YES npx tsx scripts/testnet-lifecycle.ts
 */
import "dotenv/config";
import { BinancePrivateClient } from "../server/binancePrivate.ts";
import { VENUES } from "../server/config.ts";
import { runTestnetLifecycle, assertTestnetConfig, LIFECYCLE_SYMBOL } from "./testnet-lifecycle-core.ts";

let cfg: { apiKey: string; apiSecret: string };
try {
  cfg = assertTestnetConfig();
} catch (err: any) {
  console.error(String(err?.message || err));
  process.exit(2);
}

const client = new BinancePrivateClient(cfg.apiKey, cfg.apiSecret, VENUES["binance-testnet"]);

console.log("WARNING: this script places REAL Binance Futures TESTNET orders (small size). Testnet only — no real funds.");

const outcome = await runTestnetLifecycle({
  client,
  symbol: LIFECYCLE_SYMBOL,
  qty: 0.002,
  log: (m) => console.log(m),
});

console.log(`\nLifecycle result: runId=${outcome.runId} failures=${outcome.failures} aborted=${outcome.aborted}`);
if (outcome.aborted) console.log(`ABORT REASON: ${outcome.abortReason}`);
if (outcome.cleanupError) console.log(`CLEANUP ERROR: ${outcome.cleanupError}`);
if (outcome.cleanup?.unrelatedOrdersLeft.length) {
  console.log(`UNRELATED ORDERS LEFT (not ours, untouched): ${outcome.cleanup.unrelatedOrdersLeft.join(", ")}`);
}
if (outcome.cleanup?.externalResidualQty) {
  console.log(`EXTERNAL RESIDUAL PRESERVED: ${outcome.cleanup.externalResidualQty}`);
}
process.exit(outcome.failures === 0 && !outcome.aborted && !outcome.cleanupError ? 0 : 1);
