// Written by backend, to be reviewed. The BrokerAdapter contract (T-CON-01 to T-CON-08), run against SimBroker.
// `runContract` takes any adapter, so the same checks can be pointed at another implementation.
import { describe, expect, it } from "vitest";
import type { BrokerAdapter } from "@/lib/broker/types";
import { NotFoundError } from "@/lib/broker/types";
import { buy, id, makeSim, sell, stopOrder } from "./_sim-utils";

function runContract(name: string, make: () => BrokerAdapter) {
  describe(`BrokerAdapter contract: ${name}`, () => {
    it("clock: UTC instants and an open flag", async () => {
      const c = await make().getClock();
      expect(typeof c.isOpen).toBe("boolean");
      for (const d of [c.timestamp, c.nextOpen, c.nextClose]) expect(d).toBeInstanceOf(Date);
      expect(c.nextOpen.getTime()).toBeGreaterThan(c.timestamp.getTime());
    });
    it("calendar: ordered trading days with open before close, five days for the pilot week", async () => {
      const cal = await make().getCalendar("2026-12-14", "2026-12-18");
      expect(cal.map((d) => d.date)).toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
      for (const d of cal) expect(d.closeUtc.getTime()).toBeGreaterThan(d.openUtc.getTime());
    });
    it("account: cash and equity are numbers, no buying power field", async () => {
      const a = await make().getAccount();
      expect(Number.isFinite(a.cash) && Number.isFinite(a.equity)).toBe(true);
      expect(Object.keys(a).join()).not.toMatch(/buying/i);
    });
    it("positions: an empty list, not null", async () => expect(await make().getPositions()).toEqual([]));
    it("lookup: existing order found, missing order is null", async () => {
      const b = make();
      await b.placeOrder(buy("T1", 5));
      expect((await b.getOrderByClientId(id("T1", "B")))?.clientOrderId).toBe(id("T1", "B"));
      expect(await b.getOrderByClientId(id("T9", "B"))).toBeNull();
    });
    it("duplicate client order ID: same typed permanent error", async () => {
      const b = make();
      await b.placeOrder(buy("T1", 5));
      await expect(b.placeOrder(buy("T1", 5))).rejects.toMatchObject({ code: "ALPACA_DUPLICATE_CLIENT_ORDER_ID", retryClass: "permanent" });
    });
    it("cancel: an open stop is cancelled; cancelling a final order is a no-op; an unknown id is NotFound", async () => {
      const b = make();
      await b.placeOrder(buy("T1", 10));
      await b.getAccount();
      await b.placeOrder(stopOrder("T1", 10, 40));
      const stop = (await b.getOrderByClientId(id("T1", "STP")))!;
      await b.cancelOrder(stop.brokerOrderId);
      expect((await b.getOrderByClientId(id("T1", "STP")))?.status).toBe("canceled");
      await b.cancelOrder(stop.brokerOrderId);
      await b.placeOrder(sell("T1", 10));
      const filled = (await b.getOrderByClientId(id("T1", "S")))!;
      await b.cancelOrder(filled.brokerOrderId); // final: success, order stays filled
      expect((await b.getOrderByClientId(id("T1", "S")))?.status).toBe("filled");
      await expect(b.cancelOrder("no-such-id")).rejects.toBeInstanceOf(NotFoundError);
    });
    it("asset and prices: unknown symbol is null / has no quote", async () => {
      const b = make();
      expect(await b.getAsset("ZZZZ")).toBeNull();
      expect((await b.getAsset("AAPL"))?.tradable).toBe(true);
      expect(Object.keys(await b.getLatestPrices(["AAPL", "ZZZZ"]))).toEqual(["AAPL"]);
    });
  });
}

runContract("SimBroker", () => makeSim().sim);
