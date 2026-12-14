import { describe, expect, it } from "vitest";
import { compactMoney } from "@/components/charts";
import { nextDecisionRun, todaySummary, countBy, dayResults, drawdown } from "@/lib/dashboard/metrics";
import type { Snap } from "@/lib/dashboard/queries";

const snap = (at: string, equity: number): Snap => ({ at: new Date(at), equity, cash: 0, positionsValue: 0, spy: null, positions: [] });
const snaps = [snap("2026-12-14T15:00:00Z", 100), snap("2026-12-14T17:00:00Z", 110), snap("2026-12-15T17:00:00Z", 99)];

describe("chart numbers", () => {
  it("gives each day its change from the previous day, and none for the first day", () => {
    const days = dayResults(snaps, [{ entryAt: new Date("2026-12-15T15:00:00Z") }]);
    expect(days.map((d) => [d.date, d.change, d.trades])).toEqual([["2026-12-14", null, 0], ["2026-12-15", -11, 1]]);
  });
  it("measures the fall from the highest point", () => {
    expect(drawdown(snaps).map((f) => Math.round(f.pct))).toEqual([0, 0, -10]);
  });
  it("shortens money for calendar cells without losing the sign", () => {
    expect([compactMoney(450), compactMoney(-1180), compactMoney(0)]).toEqual(["+$450", "-$1.2k", "$0"]);
  });
  it("counts labels, biggest first", () => {
    expect(countBy(["a", "b", "b"], (x) => x)).toEqual([{ label: "b", value: 2 }, { label: "a", value: 1 }]);
  });
});

describe("next planned decision run", () => {
  it("is today before 12:30 UTC, otherwise the next trading day, skipping the weekend", () => {
    const next = (at: string) => nextDecisionRun(new Date(at)).toISOString();
    expect(next("2026-12-14T10:00:00Z")).toBe("2026-12-14T12:30:00.000Z");
    expect(next("2026-12-14T13:00:00Z")).toBe("2026-12-15T12:30:00.000Z");
    expect(next("2026-12-19T10:00:00Z")).toBe("2026-12-21T12:30:00.000Z");
  });
});

describe("today box", () => {
  it("keeps one US session together across India's midnight", () => {
    const trade = (code: string, at: string) => ({ code, entryAt: new Date(at), exitAt: null }) as never;
    // 18:00 UTC on the 14th and 01:00 IST on the 15th (19:30 UTC) are the same New York day
    const t = todaySummary([trade("a", "2026-12-14T18:00:00Z"), trade("b", "2026-12-11T18:00:00Z")], [], [], new Date("2026-12-14T19:30:00Z"));
    expect([t.date, t.bought.length, t.sold.length]).toEqual(["2026-12-14", 1, 0]);
  });
});
