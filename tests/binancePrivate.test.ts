import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  BinanceError,
  BinancePrivateClient,
  BinancePrivateStream,
  BinanceValidationError,
  buildBinanceOrderParams,
  formatStep,
  parseInstrumentFilters,
} from "../server/binancePrivate.ts";

const SAMPLE_FILTERS = parseInstrumentFilters({
  symbol: "BTCUSDT",
  quantityPrecision: 3,
  pricePrecision: 1,
  filters: [
    { filterType: "PRICE_FILTER", tickSize: "0.10", minPrice: "10", maxPrice: "1000000" },
    { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001", maxQty: "1000" },
    { filterType: "MARKET_LOT_SIZE", stepSize: "0.002", minQty: "0.002", maxQty: "500" },
    { filterType: "MIN_NOTIONAL", notional: "5" },
  ],
});

function jsonResponse(body: any, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class MockWebSocket extends EventEmitter {
  static OPEN = 1;
  readyState = 0;
  url: string;
  sent: string[] = [];
  pings = 0;
  closed = false;
  terminated = false;

  constructor(url: string) {
    super();
    this.url = url;
  }

  open() {
    this.readyState = 1;
    this.emit("open");
  }

  send(data: string) {
    this.sent.push(data);
  }

  ping() {
    this.pings++;
  }

  close(code = 1000, reason = "") {
    this.readyState = 3;
    this.closed = true;
    this.emit("close", code, Buffer.from(reason));
  }

  terminate() {
    this.terminated = true;
    this.readyState = 3;
  }
}

test("buildBinanceOrderParams translates Market, Limit, PostOnly, reduceOnly, and Hedge Mode parameters accurately", () => {
  // 1. Market order respects MARKET_LOT_SIZE stepSize (0.002)
  const mkt = buildBinanceOrderParams(
    { symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: 0.0159, refPrice: 60000, clientOrderId: "cb_mkt_1" },
    SAMPLE_FILTERS,
    false
  );
  assert.equal(mkt.params.type, "MARKET");
  assert.equal(mkt.params.side, "BUY");
  assert.equal(mkt.params.quantity, "0.014"); // floored to 0.002 step
  assert.equal(mkt.params.newClientOrderId, "cb_mkt_1");
  assert.equal(mkt.params.reduceOnly, undefined);

  // 2. Limit PostOnly translates to timeInForce=GTX and snaps price to tickSize
  const lim = buildBinanceOrderParams(
    { symbol: "BTCUSDT", side: "Sell", orderType: "Limit", qty: 0.0124, price: 65432.17, timeInForce: "PostOnly" },
    SAMPLE_FILTERS,
    false
  );
  assert.equal(lim.params.type, "LIMIT");
  assert.equal(lim.params.timeInForce, "GTX");
  assert.equal(lim.params.price, "65432.2");
  assert.equal(lim.params.quantity, "0.012");

  // 3. One-way reduceOnly passes reduceOnly="true", Hedge mode passes positionSide and omits reduceOnly
  const oneWayClose = buildBinanceOrderParams(
    { symbol: "BTCUSDT", side: "Sell", orderType: "Market", qty: 0.01, reduceOnly: true, positionSide: "LONG" },
    SAMPLE_FILTERS,
    false
  );
  assert.equal(oneWayClose.params.reduceOnly, "true");
  assert.equal(oneWayClose.params.positionSide, undefined);

  const hedgeClose = buildBinanceOrderParams(
    { symbol: "BTCUSDT", side: "Sell", orderType: "Market", qty: 0.01, reduceOnly: true, positionSide: "LONG" },
    SAMPLE_FILTERS,
    true
  );
  assert.equal(hedgeClose.params.reduceOnly, undefined);
  assert.equal(hedgeClose.params.positionSide, "LONG");

  // 4. Protective STOP_MARKET & TAKE_PROFIT_MARKET with closePosition=true and MARK_PRICE trigger
  const sl = buildBinanceOrderParams(
    {
      symbol: "BTCUSDT",
      side: "Sell",
      orderType: "StopMarket",
      stopPrice: 58500.04,
      closePosition: true,
      workingType: "MarkPrice",
      positionSide: "LONG",
    },
    SAMPLE_FILTERS,
    true
  );
  assert.equal(sl.params.type, "STOP_MARKET");
  assert.equal(sl.params.closePosition, "true");
  assert.equal(sl.params.quantity, undefined);
  assert.equal(sl.params.stopPrice, "58500.0");
  assert.equal(sl.params.workingType, "MARK_PRICE");
  assert.equal(sl.params.priceProtect, "TRUE");
  assert.equal(sl.params.positionSide, "LONG");
});

test("precision and filter validation rejects below minQty and below minNotional", () => {
  assert.equal(formatStep(1.2399, "0.01", "floor"), "1.23");
  assert.equal(formatStep(1.231, "0.01", "ceil"), "1.24");
  assert.equal(formatStep(1.236, "0.01", "nearest"), "1.24");

  assert.throws(
    () => buildBinanceOrderParams({ symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: 0.001 }, SAMPLE_FILTERS, false),
    (err) => err instanceof BinanceValidationError && /minQty/.test(err.message)
  );

  assert.throws(
    () => buildBinanceOrderParams({ symbol: "BTCUSDT", side: "Buy", orderType: "Limit", qty: 0.001, price: 2000 }, SAMPLE_FILTERS, false),
    (err) => err instanceof BinanceValidationError && /minNotional/.test(err.message)
  );
});

test("placeOrder prevents duplicate orders on retryable 5xx/timeout by checking clientOrderId first", async () => {
  const calls: { method: string; url: string; body?: string }[] = [];
  let postCount = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.includes("/fapi/v1/positionSide/dual")) {
      return jsonResponse({ dualSidePosition: false });
    }
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      postCount++;
      return jsonResponse({ code: -1001, msg: "Internal error; unable to process request" }, 502);
    }
    if (method === "GET" && url.includes("/fapi/v1/order")) {
      return jsonResponse({
        orderId: 998877,
        clientOrderId: "cb_idemp_1",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        origQty: "0.010",
        executedQty: "0.010",
        avgPrice: "60120.5",
        status: "FILLED",
      });
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  const ord = await client.placeOrder(
    { symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: 0.01, refPrice: 60100, clientOrderId: "cb_idemp_1" },
    SAMPLE_FILTERS
  );

  assert.equal(postCount, 1, "must NOT re-POST when order is confirmed present on exchange");
  assert.equal(ord.order_id, "998877");
  assert.equal(ord.status, "Filled");
  assert.equal(ord.executed_qty, 0.01);
});

test("placeOrder safely retries once with identical clientOrderId if exchange lookup returns -2013", async () => {
  const postedIds: string[] = [];
  let postAttempts = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      postAttempts++;
      const body = String(init?.body || "");
      const m = body.match(/newClientOrderId=([^&]+)/);
      if (m) postedIds.push(decodeURIComponent(m[1]));
      if (postAttempts === 1) {
        return jsonResponse({ code: -1007, msg: "Timeout waiting for response" }, 504);
      }
      return jsonResponse({
        orderId: 554433,
        clientOrderId: "cb_retry_once",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        origQty: "0.010",
        executedQty: "0.010",
        avgPrice: "60000",
        status: "FILLED",
      });
    }
    if (method === "GET" && url.includes("/fapi/v1/order")) {
      return jsonResponse({ code: -2013, msg: "Order does not exist." }, 400);
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  const ord = await client.placeOrder(
    { symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: 0.01, refPrice: 60000, clientOrderId: "cb_retry_once" },
    SAMPLE_FILTERS
  );

  assert.equal(postAttempts, 2);
  assert.deepEqual(postedIds, ["cb_retry_once", "cb_retry_once"]);
  assert.equal(ord.order_id, "554433");
});

test("setTradingStop verifies protective orders in openOrders and rejects unverified SL/TP placement", async () => {
  const openOrdersList: any[] = [];
  const openAlgoOrdersList: any[] = [];
  let injectVerifiedOrders = true;
  let algoSeq = 7000;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (url.includes("/fapi/v2/positionRisk")) {
      return jsonResponse([{ symbol: "BTCUSDT", positionAmt: "0.020", entryPrice: "60000", markPrice: "60200", leverage: "3", unRealizedProfit: "4" }]);
    }
    if (method === "GET" && url.includes("/fapi/v1/openAlgoOrders")) {
      return jsonResponse(openAlgoOrdersList);
    }
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) {
      return jsonResponse(openOrdersList);
    }
    if (method === "DELETE" && url.includes("/fapi/v1/algoOrder")) {
      const m = url.match(/algoId=([^&]+)/);
      const idx = openAlgoOrdersList.findIndex((o) => String(o.algoId) === (m?.[1] || ""));
      if (idx >= 0) openAlgoOrdersList.splice(idx, 1);
      return jsonResponse({ code: 200, msg: "success" });
    }
    if (method === "DELETE" && url.includes("/fapi/v1/order")) {
      const idx = openOrdersList.findIndex((o) => url.includes(`orderId=${o.orderId}`));
      if (idx >= 0) openOrdersList.splice(idx, 1);
      return jsonResponse({ status: "CANCELED" });
    }
    if (method === "POST" && url.includes("/fapi/v1/algoOrder")) {
      const body = String(init?.body || "");
      const param = (k: string) => decodeURIComponent((body.match(new RegExp(`(?:^|&)${k}=([^&]*)`)) || [])[1] || "");
      const orderType = param("type");
      const ord = {
        algoId: ++algoSeq,
        clientAlgoId: param("clientAlgoId"),
        symbol: "BTCUSDT",
        side: param("side"),
        orderType,
        triggerPrice: param("triggerPrice"),
        closePosition: param("closePosition") === "true",
        workingType: param("workingType"),
        algoStatus: "NEW",
        createTime: Date.now(),
        updateTime: Date.now(),
      };
      if (injectVerifiedOrders) openAlgoOrdersList.push(ord);
      return jsonResponse(ord);
    }
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      const body = String(init?.body || "");
      const isSl = body.includes("type=STOP_MARKET");
      const ord = {
        orderId: isSl ? 7001 : 7002,
        clientOrderId: "cb_prot",
        symbol: "BTCUSDT",
        side: "SELL",
        type: isSl ? "STOP_MARKET" : "TAKE_PROFIT_MARKET",
        stopPrice: isSl ? "59500.0" : "61500.0",
        closePosition: true,
        status: "NEW",
      };
      if (injectVerifiedOrders) openOrdersList.push(ord);
      return jsonResponse(ord);
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  const res = await client.setTradingStop({ symbol: "BTCUSDT", stopLoss: 59500, takeProfit: 61500, filters: SAMPLE_FILTERS });
  assert.equal(res.verified, true);
  assert.equal(res.slOrder?.order_id, "algo:7001");
  assert.equal(res.tpOrder?.order_id, "algo:7002");

  // If exchange silently omits protective order from openOrders, setTradingStop MUST throw
  injectVerifiedOrders = false;
  openOrdersList.length = 0;
  openAlgoOrdersList.length = 0;
  await assert.rejects(
    () => client.setTradingStop({ symbol: "BTCUSDT", stopLoss: 59400, filters: SAMPLE_FILTERS }),
    (err) => err instanceof BinanceError && /could not be verified/.test(err.message)
  );
});

test("setTradingStop leaves existing SL intact on replacement failure and cancels stale SL only after verified placement", async () => {
  const openAlgoOrdersList: any[] = [
    { algoId: 6001, clientAlgoId: "cb_old_sl", symbol: "BTCUSDT", side: "SELL", orderType: "STOP_MARKET", triggerPrice: "59000.0", closePosition: true, algoStatus: "NEW", positionSide: "BOTH", createTime: Date.now(), updateTime: Date.now() },
  ];
  const deletedOrderIds: string[] = [];
  let failPlacement = true;
  let algoSeq = 7100;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (url.includes("/fapi/v2/positionRisk")) {
      return jsonResponse([{ symbol: "BTCUSDT", positionAmt: "0.020", entryPrice: "60000", markPrice: "60200", leverage: "3", unRealizedProfit: "4" }]);
    }
    if (method === "GET" && url.includes("/fapi/v1/openAlgoOrders")) {
      return jsonResponse(openAlgoOrdersList);
    }
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) {
      return jsonResponse([]);
    }
    if (method === "DELETE" && url.includes("/fapi/v1/algoOrder")) {
      const m = url.match(/algoId=([^&]+)/);
      if (m) {
        deletedOrderIds.push(m[1]);
        const idx = openAlgoOrdersList.findIndex((o) => String(o.algoId) === m[1]);
        if (idx >= 0) openAlgoOrdersList.splice(idx, 1);
      }
      return jsonResponse({ code: 200, msg: "success" });
    }
    if (method === "DELETE" && url.includes("/fapi/v1/order")) {
      const m = url.match(/orderId=([^&]+)/);
      if (m) deletedOrderIds.push(m[1]);
      return jsonResponse({ status: "CANCELED" });
    }
    if (method === "POST" && url.includes("/fapi/v1/algoOrder")) {
      if (failPlacement) {
        return jsonResponse({ code: -2021, msg: "Order would immediately trigger." }, 400);
      }
      const body = String(init?.body || "");
      const param = (k: string) => decodeURIComponent((body.match(new RegExp(`(?:^|&)${k}=([^&]*)`)) || [])[1] || "");
      const ord = {
        algoId: ++algoSeq,
        clientAlgoId: param("clientAlgoId"),
        symbol: "BTCUSDT",
        side: param("side"),
        orderType: param("type"),
        triggerPrice: param("triggerPrice"),
        closePosition: true,
        algoStatus: "NEW",
        createTime: Date.now(),
        updateTime: Date.now(),
      };
      openAlgoOrdersList.push(ord);
      return jsonResponse(ord);
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  await assert.rejects(() => client.setTradingStop({ symbol: "BTCUSDT", stopLoss: 60050, filters: SAMPLE_FILTERS }));
  assert.equal(deletedOrderIds.length, 0, "prior SL must NOT be cancelled when replacement fails");
  assert.equal(openAlgoOrdersList.length, 1);
  assert.equal(openAlgoOrdersList[0].algoId, 6001);

  failPlacement = false;
  const ok = await client.setTradingStop({ symbol: "BTCUSDT", stopLoss: 60050, filters: SAMPLE_FILTERS });
  assert.equal(ok.verified, true);
  assert.deepEqual(deletedOrderIds, ["6001"]);
  assert.equal(openAlgoOrdersList.length, 1);
  assert.equal(openAlgoOrdersList[0].algoId, 7101);
});

test("placeProtectiveOrders resolves -4130 by cancelling a conflicting closePosition stop and retrying", async () => {
  const openAlgoOrdersList: any[] = [
    { algoId: 6500, clientAlgoId: "cb_old_sl", symbol: "BTCUSDT", side: "SELL", orderType: "STOP_MARKET", triggerPrice: "59000.0", closePosition: true, algoStatus: "NEW", positionSide: "BOTH", workingType: "CONTRACT_PRICE", createTime: Date.now(), updateTime: Date.now() },
  ];
  const deletedIds: string[] = [];
  const diagnostics: string[] = [];
  let algoSeq = 6600;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (method === "GET" && url.includes("/fapi/v1/openAlgoOrders")) return jsonResponse(openAlgoOrdersList);
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) return jsonResponse([]);
    if (method === "DELETE" && url.includes("/fapi/v1/algoOrder")) {
      const m = url.match(/algoId=([^&]+)/);
      if (m) {
        deletedIds.push(m[1]);
        const idx = openAlgoOrdersList.findIndex((o) => String(o.algoId) === m[1]);
        if (idx >= 0) openAlgoOrdersList.splice(idx, 1);
      }
      return jsonResponse({ code: 200, msg: "success" });
    }
    if (method === "POST" && url.includes("/fapi/v1/algoOrder")) {
      const body = String(init?.body || "");
      const param = (k: string) => decodeURIComponent((body.match(new RegExp(`(?:^|&)${k}=([^&]*)`)) || [])[1] || "");
      const type = param("type");
      const conflicting = openAlgoOrdersList.some(
        (o) => o.orderType === type && o.closePosition && o.side === param("side")
      );
      if (conflicting) {
        return jsonResponse(
          { code: -4130, msg: "An open stop or take profit order with GTE and closePosition in the direction is existing." },
          400
        );
      }
      const ord = {
        algoId: ++algoSeq,
        clientAlgoId: param("clientAlgoId"),
        symbol: "BTCUSDT",
        side: param("side"),
        orderType: type,
        triggerPrice: param("triggerPrice"),
        closePosition: param("closePosition") === "true",
        algoStatus: "NEW",
        positionSide: "BOTH",
        workingType: param("workingType"),
        createTime: Date.now(),
        updateTime: Date.now(),
      };
      openAlgoOrdersList.push(ord);
      return jsonResponse(ord);
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, {
    fetchImpl: mockFetch,
    onDiagnostic: (source: string) => diagnostics.push(source),
  });
  const res = await client.placeProtectiveOrders({
    symbol: "BTCUSDT",
    positionSide: "long",
    stopLoss: 59500,
    takeProfit: 61500,
    filters: SAMPLE_FILTERS,
  });
  assert.equal(res.verified, true);
  assert.deepEqual(deletedIds, ["6500"]);
  assert.deepEqual(openAlgoOrdersList.map((o) => o.orderType).sort(), ["STOP_MARKET", "TAKE_PROFIT_MARKET"]);
  assert.ok(diagnostics.includes("binance_protective_conflict"));
});

test("placeProtectiveOrders restores the cancelled conflicting stop when the conflict retry fails", async () => {
  const openAlgoOrdersList: any[] = [
    { algoId: 6500, clientAlgoId: "cb_old_sl", symbol: "BTCUSDT", side: "SELL", orderType: "STOP_MARKET", triggerPrice: "59000.0", closePosition: true, algoStatus: "NEW", positionSide: "BOTH", workingType: "CONTRACT_PRICE", createTime: Date.now(), updateTime: Date.now() },
  ];
  let stopAttempts = 0;
  let algoSeq = 6700;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (method === "GET" && url.includes("/fapi/v1/openAlgoOrders")) return jsonResponse(openAlgoOrdersList);
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) return jsonResponse([]);
    if (method === "DELETE" && url.includes("/fapi/v1/algoOrder")) {
      const m = url.match(/algoId=([^&]+)/);
      if (m) {
        const idx = openAlgoOrdersList.findIndex((o) => String(o.algoId) === m[1]);
        if (idx >= 0) openAlgoOrdersList.splice(idx, 1);
      }
      return jsonResponse({ code: 200, msg: "success" });
    }
    if (method === "POST" && url.includes("/fapi/v1/algoOrder")) {
      const body = String(init?.body || "");
      const param = (k: string) => decodeURIComponent((body.match(new RegExp(`(?:^|&)${k}=([^&]*)`)) || [])[1] || "");
      const clientAlgoId = param("clientAlgoId");
      if (param("type") === "STOP_MARKET") {
        if (clientAlgoId.includes("_rst")) {
          const restored = {
            algoId: ++algoSeq,
            clientAlgoId,
            symbol: "BTCUSDT",
            side: param("side"),
            orderType: "STOP_MARKET",
            triggerPrice: param("triggerPrice"),
            closePosition: true,
            algoStatus: "NEW",
            positionSide: "BOTH",
            createTime: Date.now(),
            updateTime: Date.now(),
          };
          openAlgoOrdersList.push(restored);
          return jsonResponse(restored);
        }
        stopAttempts++;
        if (stopAttempts === 1) {
          return jsonResponse(
            { code: -4130, msg: "An open stop or take profit order with GTE and closePosition in the direction is existing." },
            400
          );
        }
        return jsonResponse({ code: -2021, msg: "Order would immediately trigger." }, 400);
      }
      return jsonResponse({ algoId: ++algoSeq, clientAlgoId, orderType: param("type"), triggerPrice: param("triggerPrice"), closePosition: true, algoStatus: "NEW", symbol: "BTCUSDT", side: param("side") });
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  await assert.rejects(
    () => client.placeProtectiveOrders({ symbol: "BTCUSDT", positionSide: "long", stopLoss: 59500, filters: SAMPLE_FILTERS }),
    (err) => err instanceof BinanceError && err.code === -2021
  );
  assert.equal(openAlgoOrdersList.length, 1);
  assert.equal(openAlgoOrdersList[0].triggerPrice, "59000.0");
  assert.ok(openAlgoOrdersList[0].clientAlgoId.includes("_rst"));
});

test("closePositionMarket uses reduceOnly Market order, cancels leftovers, and detects partial closure", async () => {
  let remainingPos = 0.05;
  const cancelledOrderIds: string[] = [];
  const leftoverOrders = [
    { orderId: 6001, clientOrderId: "cb_old_sl", symbol: "BTCUSDT", side: "SELL", type: "STOP_MARKET", stopPrice: "59000.0", closePosition: true, status: "NEW" },
  ];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (url.includes("/fapi/v2/positionRisk")) {
      return jsonResponse(remainingPos > 0 ? [{ symbol: "BTCUSDT", positionAmt: String(remainingPos), entryPrice: "60000", markPrice: "60050" }] : []);
    }
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) {
      return jsonResponse(leftoverOrders);
    }
    if (method === "DELETE" && url.includes("/fapi/v1/order")) {
      const m = url.match(/orderId=([^&]+)/);
      if (m) {
        cancelledOrderIds.push(m[1]);
        const idx = leftoverOrders.findIndex((o) => String(o.orderId) === m[1]);
        if (idx >= 0) leftoverOrders.splice(idx, 1);
      }
      return jsonResponse({ status: "CANCELED" });
    }
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      // Simulate partial execution leaving 0.02 open
      remainingPos = 0.02;
      return jsonResponse({ orderId: 8801, symbol: "BTCUSDT", side: "SELL", type: "MARKET", origQty: "0.050", executedQty: "0.030", avgPrice: "60040", status: "PARTIALLY_FILLED" });
    }
    return jsonResponse([]);
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });
  const out = await client.closePositionMarket("BTCUSDT", SAMPLE_FILTERS);
  assert.equal(out.closed, false);
  assert.equal(out.remainingSize, 0.02);
  assert.deepEqual(cancelledOrderIds, []);
});

test("BinancePrivateStream handles listen-key renewal, listenKeyExpired reconnect, single-connection guard, and updates", async () => {
  const sockets: MockWebSocket[] = [];
  let listenKeyCounter = 0;
  let putCalls = 0;
  let deleteCalls = 0;

  const statuses: boolean[] = [];
  const wallets: any[] = [];
  const executions: any[] = [];
  const positions: any[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/listenKey")) {
      if (method === "POST") {
        listenKeyCounter++;
        return jsonResponse({ listenKey: `lk_${listenKeyCounter}` });
      }
      if (method === "PUT") {
        putCalls++;
        return jsonResponse({});
      }
      if (method === "DELETE") {
        deleteCalls++;
        return jsonResponse({});
      }
    }
    return jsonResponse({});
  };

  const stream = new BinancePrivateStream(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com", private_ws: "wss://stream.binancefuture.com/ws" },
    {
      onStatus: (c) => statuses.push(c),
      onWallet: (rows) => wallets.push(...rows),
      onExecution: (rows) => executions.push(...rows),
      onPosition: (rows) => positions.push(...rows),
    },
    {
      fetchImpl: mockFetch,
      wsFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as any;
      },
      renewIntervalMs: 60_000,
      pingIntervalMs: 60_000,
      baseBackoffMs: 25,
      maxBackoffMs: 60,
    }
  );

  await stream.start();
  assert.equal(sockets.length, 1);
  assert.match(sockets[0].url, /\/lk_1$/);
  sockets[0].open();
  assert.equal(stream.getHealth().connected, true);
  assert.equal(stream.getHealth().listenKeyActive, true);

  // Renew listen key
  const renewed = await stream.renewListenKey();
  assert.equal(renewed, true);
  assert.equal(putCalls, 1);

  // Account balance & position frame
  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ACCOUNT_UPDATE",
        a: {
          B: [{ a: "USDT", wb: "1000.5", cw: "850.25" }],
          P: [{ s: "BTCUSDT", pa: "0.05", ep: "60000", up: "25.5", ps: "BOTH" }],
        },
      })
    )
  );
  assert.equal(wallets.length, 1);
  assert.equal(wallets[0].totalEquity, 1026);
  assert.equal(positions.length, 1);
  assert.equal(positions[0].side, "long");

  // Execution frame
  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ORDER_TRADE_UPDATE",
        o: { s: "BTCUSDT", i: 12345, c: "cb_1", S: "BUY", o: "MARKET", X: "FILLED", l: "0.05", L: "60000", z: "0.05", ap: "60000", n: "1.5", N: "USDT", rp: "0" },
      })
    )
  );
  assert.equal(executions.length, 1);
  assert.equal(executions[0].status, "Filled");

  // listenKeyExpired triggers reconnect to lk_2 and terminates old socket cleanly
  sockets[0].emit("message", Buffer.from(JSON.stringify({ e: "listenKeyExpired" })));
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(sockets.length >= 2, true);
  assert.equal(sockets[0].terminated, true);
  assert.match(sockets[sockets.length - 1].url, /\/lk_2$/);

  stream.stop();
  assert.equal(deleteCalls >= 1, true);
  assert.equal(stream.getHealth().connected, false);
});

test("placeOrder handles failed order lookup cleanly (uncertain error, NO blind retry) and -4116 duplicate clientOrderId", async () => {
  // 1. Timeout on POST + 502 on GET /order -> must throw uncertain=true and NEVER re-POST
  let postCount1 = 0;
  const mockFetchLookupFail: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      postCount1++;
      return jsonResponse({ code: -1007, msg: "Timeout waiting for response" }, 504);
    }
    if (method === "GET" && url.includes("/fapi/v1/order")) {
      return jsonResponse({ code: -1001, msg: "Gateway lookup failed" }, 502);
    }
    return jsonResponse({});
  };

  const client1 = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetchLookupFail });
  await assert.rejects(
    () =>
      client1.placeOrder(
        { symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: 0.01, refPrice: 60000, clientOrderId: "cb_uncertain_1" },
        SAMPLE_FILTERS
      ),
    (err) => err instanceof BinanceError && err.uncertain === true && err.retryable === false && !!err.lookupError
  );
  assert.equal(postCount1, 1, "failed lookup must NEVER trigger blind re-POST");

  // 2. Duplicate clientOrderId (-4116) -> recovers exchange order via getOrder without duplicate POST
  let postCount2 = 0;
  const mockFetchDup: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: false });
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      postCount2++;
      return jsonResponse({ code: -4116, msg: "ClientOrderId is duplicated." }, 400);
    }
    if (method === "GET" && url.includes("/fapi/v1/order")) {
      return jsonResponse({
        orderId: 778899,
        clientOrderId: "cb_dup_4116",
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        origQty: "0.010",
        executedQty: "0.010",
        avgPrice: "59950",
        status: "FILLED",
      });
    }
    return jsonResponse({});
  };

  const client2 = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetchDup });
  const recovered = await client2.placeOrder(
    { symbol: "BTCUSDT", side: "Buy", orderType: "Limit", qty: 0.01, price: 59950, clientOrderId: "cb_dup_4116" },
    SAMPLE_FILTERS
  );
  assert.equal(postCount2, 1);
  assert.equal(recovered.order_id, "778899");
  assert.equal(recovered.status, "Filled");
});

test("Hedge Mode closePositionMarket scopes closure/cancels by positionSide, rejects ambiguous close, and preserves stops on partial close", async () => {
  const positions = [
    { symbol: "BTCUSDT", positionSide: "LONG", positionAmt: "0.040", entryPrice: "60000", markPrice: "60200", unRealizedProfit: "8" },
    { symbol: "BTCUSDT", positionSide: "SHORT", positionAmt: "-0.030", entryPrice: "60500", markPrice: "60200", unRealizedProfit: "9" },
  ];
  const openAlgoOrders = [
    { algoId: 1001, clientAlgoId: "cb_sl_long", symbol: "BTCUSDT", side: "SELL", positionSide: "LONG", orderType: "STOP_MARKET", triggerPrice: "59500.0", closePosition: true, algoStatus: "NEW", createTime: Date.now(), updateTime: Date.now() },
    { algoId: 2001, clientAlgoId: "cb_sl_short", symbol: "BTCUSDT", side: "BUY", positionSide: "SHORT", orderType: "STOP_MARKET", triggerPrice: "61200.0", closePosition: true, algoStatus: "NEW", createTime: Date.now(), updateTime: Date.now() },
  ];
  const postedOrders: string[] = [];
  const cancelledIds: string[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = (init?.method || "GET").toUpperCase();
    if (url.includes("/fapi/v1/positionSide/dual")) return jsonResponse({ dualSidePosition: true });
    if (url.includes("/fapi/v2/positionRisk")) return jsonResponse(positions);
    if (method === "GET" && url.includes("/fapi/v1/openAlgoOrders")) return jsonResponse(openAlgoOrders);
    if (method === "GET" && url.includes("/fapi/v1/openOrders")) return jsonResponse([]);
    if (method === "DELETE" && url.includes("/fapi/v1/algoOrder")) {
      const m = url.match(/algoId=([^&]+)/);
      if (m) {
        cancelledIds.push(m[1]);
        const idx = openAlgoOrders.findIndex((o) => String(o.algoId) === m[1]);
        if (idx >= 0) openAlgoOrders.splice(idx, 1);
      }
      return jsonResponse({ code: 200, msg: "success" });
    }
    if (method === "DELETE" && url.includes("/fapi/v1/order")) {
      const m = url.match(/orderId=([^&]+)/);
      if (m) cancelledIds.push(m[1]);
      return jsonResponse({ status: "CANCELED" });
    }
    if (method === "POST" && url.includes("/fapi/v1/order")) {
      const body = String(init?.body || "");
      postedOrders.push(body);
      if (body.includes("positionSide=LONG")) {
        // First close of LONG leaves partial 0.010; second closes remaining 0.010
        const longPos = positions.find((p) => p.positionSide === "LONG")!;
        if (Number(longPos.positionAmt) > 0.02) {
          longPos.positionAmt = "0.010";
          return jsonResponse({ orderId: 9001, symbol: "BTCUSDT", side: "SELL", positionSide: "LONG", type: "MARKET", origQty: "0.040", executedQty: "0.030", avgPrice: "60190", status: "PARTIALLY_FILLED" });
        }
        longPos.positionAmt = "0";
        return jsonResponse({ orderId: 9002, symbol: "BTCUSDT", side: "SELL", positionSide: "LONG", type: "MARKET", origQty: "0.010", executedQty: "0.010", avgPrice: "60180", status: "FILLED" });
      }
    }
    return jsonResponse({});
  };

  const client = new BinancePrivateClient("k_test_1234", "s_test_1234", { private_rest: "https://testnet.binancefuture.com" }, { fetchImpl: mockFetch });

  // 1. Ambiguous close without side when both LONG & SHORT exist must throw
  await assert.rejects(
    () => client.closePositionMarket("BTCUSDT", SAMPLE_FILTERS),
    (err) => err instanceof BinanceValidationError && /Ambiguous/.test(err.message)
  );

  // 2. Partial close of LONG with preserveStopsIfPartial=true must KEEP LONG stop 1001 and NEVER touch SHORT stop 2001
  const partialRes = await client.closePositionMarket("BTCUSDT", SAMPLE_FILTERS, "cb_part_long", {
    preferredSide: "long",
    positionSide: "LONG",
    preserveStopsIfPartial: true,
  });
  assert.equal(partialRes.closed, false);
  assert.equal(partialRes.remainingSize, 0.01);
  assert.deepEqual(cancelledIds, [], "protective stops must stay active during partial close");
  assert.match(postedOrders[0], /positionSide=LONG/);
  assert.doesNotMatch(postedOrders[0], /reduceOnly=true/);

  // 3. Full close of remaining LONG cancels ONLY LONG stop 1001 and leaves SHORT position + SHORT stop 2001 untouched
  const fullRes = await client.closePositionMarket("BTCUSDT", SAMPLE_FILTERS, "cb_full_long", {
    preferredSide: "long",
    positionSide: "LONG",
    preserveStopsIfPartial: true,
  });
  assert.equal(fullRes.closed, true);
  assert.equal(fullRes.remainingSize, 0);
  assert.deepEqual(cancelledIds, ["1001"]);
  assert.equal(openAlgoOrders.length, 1);
  assert.equal(openAlgoOrders[0].algoId, 2001);
});

test("BinancePrivateStream preserves tradeId, positionSide, and reduceOnly on ORDER_TRADE_UPDATE", async () => {
  const sockets: MockWebSocket[] = [];
  const executions: any[] = [];
  const orders: any[] = [];
  const mockFetch: typeof fetch = async () => jsonResponse({ listenKey: "lk_ps_test" });

  const stream = new BinancePrivateStream(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com", private_ws: "wss://stream.binancefuture.com/ws" },
    {
      onStatus: () => {},
      onWallet: () => {},
      onExecution: (rows) => executions.push(...rows),
      onOrder: (rows) => orders.push(...rows),
      onPosition: () => {},
    },
    {
      fetchImpl: mockFetch,
      wsFactory: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws as any;
      },
      renewIntervalMs: 60_000,
      pingIntervalMs: 60_000,
    }
  );
  await stream.start();
  sockets[0].open();
  sockets[0].emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ORDER_TRADE_UPDATE",
        o: { s: "BTCUSDT", i: 555, c: "cb_ps", t: 987654, ps: "SHORT", R: true, S: "BUY", o: "MARKET", X: "PARTIALLY_FILLED", l: "0.02", L: "60100", z: "0.02", ap: "60100", n: "0.6", N: "USDT", rp: "5.2" },
      })
    )
  );
  assert.equal(executions.length, 1);
  assert.equal(executions[0].tradeId, "987654");
  assert.equal(executions[0].positionSide, "SHORT");
  assert.equal(executions[0].reduceOnly, true);
  assert.equal(orders[0].positionSide, "SHORT");
  assert.equal(orders[0].reduceOnly, true);
  stream.stop();
});

test("BinancePrivateClient tracks rate-limit headers, parses 429 Retry-After, and enforces 418 IP ban cooldown", async () => {
  let calls = 0;
  const diags: string[] = [];
  const mockFetch: typeof fetch = async () => {
    calls++;
    if (calls === 1) {
      return new Response(JSON.stringify({ dualSidePosition: false }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "x-mbx-used-weight-1m": "2050",
          "x-mbx-order-count-10s": "3",
          "x-mbx-order-count-1m": "12",
        },
      });
    }
    if (calls === 2) {
      return new Response(JSON.stringify({ code: -1003, msg: "Too many requests" }), {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "7" },
      });
    }
    return new Response(JSON.stringify({ code: -1003, msg: "Way too many requests; IP banned" }), {
      status: 418,
      headers: { "content-type": "application/json", "retry-after": "120" },
    });
  };

  const client = new BinancePrivateClient(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com" },
    { fetchImpl: mockFetch, onDiagnostic: (_src, msg) => diags.push(msg) }
  );

  // 1. Tracks weight and order-count headers on normal responses
  await client.getDualSidePosition(true);
  const s1 = client.getRateLimitState();
  assert.equal(s1.usedWeight1m, 2050);
  assert.equal(s1.orderCount10s, 3);
  assert.equal(s1.orderCount1m, 12);
  assert.ok(diags.some((m) => /weight/i.test(m)));

  // 2. 429 parses Retry-After, remains retryable, and short-circuits follow-up requests during cooldown
  let err429: any = null;
  try {
    await client.getDualSidePosition(true);
  } catch (e) {
    err429 = e;
  }
  assert.ok(err429);
  assert.match(String(err429.message), /-1003/);
  assert.ok(client.getRateLimitState().rateLimitUntilMs > Date.now());
  const callsAfter429 = calls;
  let err429Cooldown: any = null;
  try {
    await client.getDualSidePosition(true);
  } catch (e) {
    err429Cooldown = e;
  }
  assert.ok(err429Cooldown);
  assert.equal(err429Cooldown.httpStatus, 429);
  assert.equal(err429Cooldown.retryable, true);
  assert.ok(err429Cooldown.retryAfterMs > 0);
  assert.equal(calls, callsAfter429, "must not hammer Binance while 429 cooldown is active");

  // 3. 418 triggers non-retryable IP ban cooldown and short-circuits follow-up requests
  let banCalls = 0;
  const banClient = new BinancePrivateClient(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com" },
    {
      fetchImpl: async () => {
        banCalls += 1;
        return new Response(JSON.stringify({ code: -1003, msg: "Way too many requests; IP banned" }), {
          status: 418,
          headers: { "content-type": "application/json", "retry-after": "120" },
        });
      },
      onDiagnostic: (_src, msg) => diags.push(msg),
    }
  );
  await assert.rejects(() => banClient.getDualSidePosition(true));
  const callsAfterBan = banCalls;
  assert.ok(banClient.getRateLimitState().ipBannedUntilMs > Date.now());
  await assert.rejects(() => banClient.getDualSidePosition(true));
  assert.equal(banCalls, callsAfterBan, "must not hammer Binance while IP ban cooldown is active");
});

test("Regression: placeAlgoOrder preserves definite rejections, placeOrder 429 skips immediate lookup, and ACCOUNT_UPDATE guards NaN", async () => {
  const filters = {
    qtyStep: "0.001",
    minQty: 0.001,
    maxQty: 100,
    marketQtyStep: "0.001",
    marketMinQty: 0.001,
    marketMaxQty: 100,
    tickSize: "0.1",
    minPrice: 0.1,
    maxPrice: 1_000_000,
    minNotional: 5,
    qtyPrecision: 3,
    pricePrecision: 1,
  };

  // 1. placeProtectiveOrders -> placeAlgoOrder definite rejection (-2021) must NOT call getOpenOrders or become uncertain
  const algoPaths: string[] = [];
  const algoClient = new BinancePrivateClient(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com" },
    {
      fetchImpl: async (url) => {
        const u = String(url);
        algoPaths.push(u);
        if (u.includes("/fapi/v1/positionSide/dual")) {
          return new Response(JSON.stringify({ dualSidePosition: false }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({ code: -2021, msg: "Order would immediately trigger." }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      },
    }
  );
  let algoErr: any = null;
  try {
    await algoClient.placeProtectiveOrders({
      symbol: "BTCUSDT",
      positionSide: "long",
      stopLoss: 50000,
      filters,
    });
  } catch (e) {
    algoErr = e;
  }
  assert.ok(algoErr instanceof BinanceError);
  assert.equal(algoErr.code, -2021);
  assert.equal(algoErr.uncertain, false);
  assert.equal(algoPaths.some((p) => p.includes("openOrders") || p.includes("openAlgoOrders")), false);

  // 2. placeOrder on HTTP 429 must NOT immediately call getOrder into our own active cooldown
  let orderCalls = 0;
  const rlClient = new BinancePrivateClient(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com" },
    {
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/fapi/v1/positionSide/dual")) {
          return new Response(JSON.stringify({ dualSidePosition: false }), { status: 200, headers: { "content-type": "application/json" } });
        }
        orderCalls += 1;
        return new Response(JSON.stringify({ code: -1003, msg: "Too many requests" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "15" },
        });
      },
    }
  );
  let rlErr: any = null;
  try {
    await rlClient.placeOrder(
      { symbol: "BTCUSDT", side: "Buy", orderType: "Market", qty: "0.01" },
      filters
    );
  } catch (e) {
    rlErr = e;
  }
  assert.ok(rlErr instanceof BinanceError);
  assert.equal(rlErr.httpStatus, 429);
  assert.equal(rlErr.uncertain, true);
  assert.equal(rlErr.retryable, false);
  assert.ok(typeof rlErr.retryAfterMs === "number" && rlErr.retryAfterMs > 0);
  assert.equal(orderCalls, 1, "must not immediately issue getOrder while 429 cooldown is active");

  // 3. ACCOUNT_UPDATE ignores NaN unrealized PnL so totalEquity stays finite
  let lastWallet: any = null;
  let fakeWs: any = null;
  const stream = new BinancePrivateStream(
    "k_test_1234",
    "s_test_1234",
    { private_rest: "https://testnet.binancefuture.com", private_ws: "wss://stream.binancefuture.com/ws" },
    {
      onWallet: (w) => { lastWallet = w; },
      onExecution: () => {},
      onStatus: () => {},
    },
    {
      fetchImpl: async () => new Response(JSON.stringify({ listenKey: "lk_test" }), { status: 200, headers: { "content-type": "application/json" } }),
      wsFactory: (url) => {
        const ws = new MockWebSocket(url);
        fakeWs = ws;
        return ws as any;
      },
    }
  );
  await stream.start();
  fakeWs.emit("open");
  fakeWs.emit(
    "message",
    Buffer.from(
      JSON.stringify({
        e: "ACCOUNT_UPDATE",
        a: {
          B: [{ a: "USDT", wb: "1000", cw: "900" }],
          P: [{ s: "BTCUSDT", ps: "BOTH", pa: "0.1", ep: "50000", up: "not-a-number" }],
        },
      })
    )
  );
  stream.stop();
  assert.ok(lastWallet);
  assert.equal(Number.isFinite(lastWallet[0].totalEquity), true);
  assert.equal(lastWallet[0].totalEquity, 1000);
});


