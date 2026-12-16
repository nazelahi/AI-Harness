import assert from "node:assert/strict";
import test from "node:test";
import { mirrorState } from "../server/modelClient.ts";

test("mirrorState is idempotent for mirrored numeric fields", () => {
  const state = {
    trend_by_timeframe: {
      "5m": {
        return_last_12_bars_pct: 1.234,
        bollinger_position_0_to_1: 0.7,
        ema20_dist_pct: 2.5,
        chg_5_bars_pct: 3.0,
      },
    },
    derivatives: {
      accounts_long_share: 0.6,
      long_liquidations_15m_usd: 1000,
      short_liquidations_15m_usd: 500,
      long_liquidations_60m_usd: 2000,
      short_liquidations_60m_usd: 700,
      liquidations_15m: { long_liq_usd: 1000, short_liq_usd: 500, other: 42 },
    },
    cross_market: {
      btc_return_1h_pct: 1.5,
      btc_return_4h_pct: -2.0,
    },
    range_position_24h_0_to_1: 0.4,
  };
  const once = mirrorState(JSON.parse(JSON.stringify(state)));
  const twice = mirrorState(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice, state);
});