import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TradesTable } from "../../src/components/TradesTable";

describe("trade row", () => {
  it("shows the reason, news link and plain sell reason without opening the row", () => {
    const at = new Date("2026-12-14T15:00:00Z");
    const trade = {
      id: 1, code: "T1214_1", ticker: "ACME", company: null, status: "closed", tier: "A", entryAt: at, entryQty: 1, entryPrice: 10,
      exitAt: at, exitPrice: 11, exitReasonCode: "time_limit", pnlUsd: 1, pnlPct: 10, marketMovePct: null,
      entryReason: "Won a large contract", news: { url: "https://news.example/a", urlStatus: "ok", title: "Acme wins" },
    };
    const html = renderToStaticMarkup(createElement(TradesTable, { trades: [trade as never] }));
    expect(html).toContain("Won a large contract");
    expect(html).toContain("https://news.example/a");
    expect(html).toContain("3-day time limit");
    expect(html).not.toContain("time_limit");
  });
});
