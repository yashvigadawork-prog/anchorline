import { describe, expect, it } from "vitest";
import {
  AlpacaAccountSchema, AlpacaAssetSchema, AlpacaClockSchema, AlpacaLatestTradesSchema, AlpacaOrderSchema,
  AlpacaPositionSchema,
} from "@/lib/broker/types";

// Shapes copied from the examples in the Alpaca API reference (read 12 Dec 2026).
describe("Alpaca reply schemas", () => {
  it("account: parses cash and equity, drops buying power", () => {
    const a = AlpacaAccountSchema.parse({
      account_blocked: false, buying_power: "262113.632", cash: "-23140.2", equity: "103820.56",
      status: "ACTIVE", trading_blocked: false, trade_suspended_by_user: false,
    });
    expect(a).toEqual({ cash: -23140.2, equity: 103820.56, status: "ACTIVE", tradingBlocked: false, accountBlocked: false });
    expect("buyingPower" in a || "buying_power" in a).toBe(false);
  });
  it("account: suspended-by-user counts as trading blocked", () => {
    const a = AlpacaAccountSchema.parse({
      account_blocked: false, cash: "1", equity: "1", status: "ACTIVE", trading_blocked: false, trade_suspended_by_user: true,
    });
    expect(a.tradingBlocked).toBe(true);
  });
  it("account: a missing cash field fails the shape check (never guessed)", () => {
    expect(AlpacaAccountSchema.safeParse({ equity: "1", status: "ACTIVE", trading_blocked: false, account_blocked: false }).success).toBe(false);
  });
  it.each(["1e5", "", "NaN", "12,000.00"])("rejects non-decimal money %j", (cash) => {
    expect(AlpacaAccountSchema.safeParse({ cash, equity: "1", status: "ACTIVE", trading_blocked: false, account_blocked: false }).success).toBe(false);
  });
  it("position", () => {
    expect(AlpacaPositionSchema.parse({
      symbol: "AAPL", side: "long", qty: "10", avg_entry_price: "100.5", market_value: "1010", current_price: "101",
    })).toEqual({ symbol: "AAPL", side: "long", qty: 10, avgEntryPrice: 100.5, marketValue: 1010, currentPrice: 101 });
  });
  it("order: nulls, fills and an unknown future status", () => {
    const base = {
      id: "61e69015-8549-4bfd-b9c3-01e75843f47d", client_order_id: "ANCH-T1-B", symbol: "AAPL", side: "buy",
      type: "market", time_in_force: "day", qty: "10", filled_qty: "0", filled_avg_price: null, stop_price: null,
      status: "new", submitted_at: "2026-12-14T14:35:01.123456Z", filled_at: null,
    };
    const o = AlpacaOrderSchema.parse(base);
    expect(o).toMatchObject({ clientOrderId: "ANCH-T1-B", qty: 10, filledQty: 0, filledAvgPrice: null, status: "new", filledAt: null });
    expect(o.submittedAt?.toISOString()).toBe("2026-12-14T14:35:01.123Z");
    expect(AlpacaOrderSchema.parse({ ...base, status: "something_new" }).status).toBe("other");
  });
  it("clock with a New York offset becomes UTC", () => {
    const c = AlpacaClockSchema.parse({
      timestamp: "2026-12-14T09:00:00.000-05:00", is_open: false,
      next_open: "2026-12-14T09:30:00-05:00", next_close: "2026-12-14T16:00:00-05:00",
    });
    expect(c.nextOpen.toISOString()).toBe("2026-12-14T14:30:00.000Z");
  });
  it("asset: any status other than active is inactive", () => {
    const a = { symbol: "X", name: "X Corp", exchange: "NYSE", class: "us_equity", tradable: true, status: "weird" };
    expect(AlpacaAssetSchema.parse(a).status).toBe("inactive");
  });
  it("latest trades with nanosecond timestamps", () => {
    const r = AlpacaLatestTradesSchema.parse({ trades: { AAPL: { p: 190.1, t: "2026-12-14T15:00:00.123456789Z", s: 100 } } });
    expect(r.trades.AAPL.p).toBe(190.1);
  });
});
