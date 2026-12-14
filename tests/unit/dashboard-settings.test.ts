import { describe, expect, it } from "vitest";
import { settingLines } from "../../src/lib/dashboard/format";

describe("rule settings in plain words", () => {
  it("shows only what changed, old to new", () => {
    expect(settingLines({ hard_cap_pct: 8, stop_loss_pct: 4 }, { hard_cap_pct: 10, stop_loss_pct: 4 })).toEqual(["Max per stock: 10% to 8%"]);
  });
  it("lists a proposed patch without code", () => {
    expect(settingLines({ blocked_tickers: ["ACME"], new_entries_paused: true })).toEqual(["Blocked stocks: ACME", "New buys paused: yes"]);
  });
});
