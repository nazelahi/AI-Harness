import assert from "node:assert/strict";
import test from "node:test";
import {
  attributeFundingFeesToTrades,
  computeTradeFinancials,
  recordPartialClose,
  computeAccountingLedger,
} from "../server/accounting.ts";
import {
  evaluatePortfolioRisk,
  evaluatePreTradePortfolioRisk,
} from "../server/portfolioRisk.ts";
import {
  detectMarketRegime,
} from "../server/regime.ts";
import { AdaptiveStrategyManager } from "../server/adaptiveStrategy.ts";
import { MarketStore, SymbolState } from "../server/store.ts";
import { Settings } from "../server/config.ts";

test("Trading Intelligence: Realized PnL Accounting & Funding Attribution", () => {
  const trade: any = {
    id: 1,
    run_id: 1,
    symbol: "BTCUSDT",
    side: "long",
    status: "closed",
    opened_ts: 1000,
    closed_ts: 2000,
    qty: 1.0,
    notional: 50000,
    risk_usd: 1000,
    initial_risk_usd: 1000,
    entry_price: 50000,
    exit_price: 51000,
    fees: 15,
    pnl_usdt: 1000,
    partial_realized_pnl_usdt: 200,
    partial_commissions_usdt: 3,
  };

  const income = [
    {
      time: 1500, // seconds within trade interval [1000-5, 2000+5]
      symbol: "BTCUSDT",
      income_type: "FUNDING_FEE",
      income: "-5.5",
      manual: false,
    },
  ];

  const fundingMap = attributeFundingFeesToTrades([trade], income as any, 3000);
  assert.equal(fundingMap.get(1), -5.5);

  const fin = computeTradeFinancials(trade, fundingMap.get(1));
  assert.equal(fin.gross_pnl_usdt, 1200);
  assert.equal(fin.commissions_usdt, 18);
  assert.equal(fin.funding_usdt, -5.5);
  assert.equal(fin.net_pnl_usdt, 1176.5);
  assert.equal(fin.net_r_multiple, 1.177);

  const openTrade: any = {
    id: 2,
    run_id: 1,
    symbol: "ETHUSDT",
    side: "long",
    status: "open",
    opened_ts: 1000,
    closed_ts: null,
    qty: 2.0,
    notional: 6000,
    risk_usd: 300,
    initial_risk_usd: 300,
    entry_price: 3000,
  };

  recordPartialClose(openTrade, {
    closedQty: 1.0,
    remainingQty: 1.0,
    exitPrice: 3100,
    grossPnlUsdt: 100,
    commissionUsdt: 2.5,
  });

  assert.equal(openTrade.qty, 1.0);
  assert.equal(openTrade.partial_realized_pnl_usdt, 100);
  assert.equal(openTrade.partial_commissions_usdt, 2.5);
  assert.equal(openTrade.risk_usd, 150);
  assert.equal(openTrade.initial_risk_usd, 300);

  const ledger = computeAccountingLedger([trade], income as any, [], { runId: 1 });
  assert.equal(ledger.closed_trades, 1);
  assert.equal(ledger.bot_net_realized_pnl_usdt, 1176.5);
});

test("Trading Intelligence: Portfolio & Correlated Position Risk", () => {
  const store = new MarketStore(["BTCUSDT", "ETHUSDT"]);
  const s = new Settings();
  s.symbols = ["BTCUSDT", "ETHUSDT"];

  const btcSym = store.get("BTCUSDT");
  const ethSym = store.get("ETHUSDT");
  const now = Date.now();
  for (let i = 0; i < 30; i++) {
    const t = now - (30 - i) * 300_000;
    const btcPrice = 50000 + Math.sin(i * 0.2) * 1000;
    const ethPrice = 3000 + Math.sin(i * 0.2) * 80;
    btcSym.bars["5"].push({ t, o: btcPrice, h: btcPrice + 100, l: btcPrice - 100, c: btcPrice, v: 100, turnover: 1000, closed: true });
    ethSym.bars["5"].push({ t, o: ethPrice, h: ethPrice + 10, l: ethPrice - 10, c: ethPrice, v: 100, turnover: 1000, closed: true });
  }

  const openTrades = [
    { symbol: "BTCUSDT", side: "long" as const, notional: 10000, risk_usd: 200 },
    { symbol: "ETHUSDT", side: "long" as const, notional: 10000, risk_usd: 200 },
  ];

  const portfolioSnap = evaluatePortfolioRisk(openTrades, [], store, s, 10000);
  assert.equal(portfolioSnap.positions_count, 2);
  assert.equal(portfolioSnap.undiversified_risk_usd, 400);
  assert.ok(portfolioSnap.diversified_risk_usd > 0);
  assert.equal(portfolioSnap.correlation_matrix.sufficient_history, true);

  s.max_pairwise_corr = 0.85;
  const preTrade = evaluatePreTradePortfolioRisk(
    { symbol: "ETHUSDT", side: "long", notional_usdt: 15000, risk_usd: 300 },
    openTrades,
    [],
    store,
    s,
    10000
  );
  assert.ok(preTrade.corr_scale < 1.0);
});

test("Trading Intelligence: Market Regime Detection", () => {
  const st = new SymbolState("SOLUSDT");
  const s = new Settings();
  const now = Date.now();
  for (let i = 0; i < 60; i++) {
    const t = now - (60 - i) * 300_000;
    const c = 100 + i * 0.5;
    st.bars["5"].push({ t, o: c - 0.2, h: c + 0.8, l: c - 0.8, c, v: 1000, turnover: 1000, closed: true });
  }

  const regimeRes = detectMarketRegime(st, s, { spreadBp: 3 });
  assert.ok(regimeRes.regime);
  assert.ok(regimeRes.efficiency_ratio > 0);
  assert.ok(regimeRes.confidence > 0);
});

test("Trading Intelligence: Adaptive Strategy Management & Sticky Suspension", () => {
  const manager = new AdaptiveStrategyManager();
  const strategies = manager.listStrategies();
  assert.ok(strategies.length >= 4);

  const s = new Settings();
  s.adaptive_strategy_mode = "auto";

  const selection = manager.selectForContext("trend_up/normal_vol", s);
  assert.equal(selection.strategy_id, "trend-momentum-v1");
  assert.equal(selection.blocked, false);

  manager.promoteStrategy("trend-momentum-v1", "SUSPENDED", { notes: "severe drawdown test" });
  const suspendedRec = manager.listStrategies().find((r) => r.strategy_id === "trend-momentum-v1")!;
  assert.equal(suspendedRec.lifecycle_state, "SUSPENDED");

  const selAfterSuspend = manager.selectForContext("trend_up/normal_vol", s);
  assert.notEqual(selAfterSuspend.strategy_id, "trend-momentum-v1");

  s.adaptive_strategy_mode = "pinned";
  s.pinned_strategy_id = "trend-momentum-v1";
  const pinnedSel = manager.selectForContext("trend_up/normal_vol", s);
  assert.equal(pinnedSel.blocked, true);

  manager.promoteStrategy("trend-momentum-v1", "APPROVED", { operatorApproved: true, notes: "re-approved" });
  manager.promoteStrategy("trend-momentum-v1", "ACTIVE", { notes: "reactivated" });
});
