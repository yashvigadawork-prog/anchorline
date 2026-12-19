// SEC 8-K reader: parse a real filing index page, and fill in a pending SEC item (items, accepted time, press release text).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { createFakeClock } from "@/lib/market/clock";
import { bodyExcerpt, buildExcerpt, enrichSecFilings, GENERIC_MARK, parseFilingIndex, pickDocument } from "@/lib/news/sec-filing";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const real = readFileSync(join(__dirname, "../fixtures/news/sec_8k_index_real.htm"), "utf8");
const BASE = "Form 8-K (current report) filed on 2026-12-17 by AGCO CORP /DE, CIK 880266, ticker AGCO. " + GENERIC_MARK;

describe("filing index page", () => {
  it("reads the accepted time, the item codes and the documents from a real page", () => {
    const i = parseFilingIndex(real);
    expect(i.accepted).toBe("2026-12-17 16:49:49");
    expect(i.items.map((x) => x.code)).toEqual(["5.02"]);
    expect(i.items[0].title).toContain("Departure of Directors");
    expect(pickDocument(i.docs)).toBe("/Archives/edgar/data/880266/000088026626000087/agco-20261214.htm"); // /ix?doc= wrapper removed
  });
  it("prefers the press release exhibit and drops the document header from the text", () => {
    const docs = [{ path: "/Archives/edgar/data/1/2/main.htm", type: "8-K" }, { path: "/Archives/edgar/data/1/2/ex99.htm", type: "EX-99.1" }];
    expect(pickDocument(docs)).toBe("/Archives/edgar/data/1/2/ex99.htm");
    expect(bodyExcerpt("EX-99.1 2 ach-ex99d1.htm Exhibit 99.1 Acme raises guidance")).toBe("Exhibit 99.1 Acme raises guidance");
  });
  it("builds an excerpt without the 'items are on the filing page' line", () => {
    const x = buildExcerpt(BASE, parseFilingIndex(real), "Acme raises guidance");
    expect(x).toContain("Items: 5.02");
    expect(x).toContain("Filing text: Acme raises guidance");
    expect(x).not.toContain(GENERIC_MARK);
  });
});

async function world(url: string) {
  const { db: raw } = await freshDb();
  const db = raw as unknown as Db;
  await seed(db, createFakeClock(new Date("2026-12-18T12:30:00Z")));
  const sec = (await db.select().from(s.sources)).find((x) => x.name.startsWith("SEC EDGAR"))!;
  const [cy] = await db.insert(s.cycles).values({ trading_date: "2026-12-18", round: 1, status: "running", stage: "extract" }).returning();
  const [n] = await db.insert(s.news_items).values({ source_id: sec.id, url, title: "AGCO filed a Form 8-K with the SEC", excerpt: BASE, cycle_id: cy.id, extract_status: "pending" } as never).returning();
  return { db, cy, n };
}
const deps = (f: typeof fetch) => ({ fetch: f, userAgent: "TestAgent test@example.org", pauseMs: 0, now: () => new Date("2026-12-18T12:31:00Z"), deadline: new Date("2026-12-18T12:35:00Z") });
const URL5 = "https://www.sec.gov/Archives/edgar/data/880266/000088026626000087/0000880266-26-000087-index.htm";
const reply = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });

describe("enrichSecFilings", () => {
  it("a routine filing (item 5.02 only): items recorded, dropped in code, no exhibit fetched, no AI call", async () => {
    const w = await world(URL5);
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return reply(real); }) as unknown as typeof fetch;
    await enrichSecFilings(w.db, w.cy.id, deps(f));
    expect(calls).toHaveLength(1);
    const [n] = await w.db.select().from(s.news_items);
    expect(n).toMatchObject({ extract_status: "dropped", extract_reason: "routine_filing_items" });
    expect(n.excerpt).toContain("Items: 5.02");
    expect(n.excerpt).not.toContain(GENERIC_MARK);
  });
  it("a filing accepted before the previous close is dropped in code", async () => {
    const w = await world(URL5);
    const f = (async () => reply(real.replace("Item 5.02", "Item 2.02"))) as unknown as typeof fetch;
    await enrichSecFilings(w.db, w.cy.id, { ...deps(f), previousClose: new Date("2026-12-18T21:00:00Z") }); // accepted 17 Dec 16:49 New York time
    expect((await w.db.select().from(s.news_items))[0]).toMatchObject({ extract_status: "dropped", extract_reason: "filed_before_previous_close" });
  });
  it("a results filing (item 2.02): the press release text is added", async () => {
    const w = await world(URL5);
    const idx = real.replace("Item 5.02: Departure of Directors or Certain Officers; Election of Directors; Appointment of Certain Officers: Compensatory Arrangements of Certain Officers", "Item 2.02: Results of Operations and Financial Condition")
      .replace("</table>", `<tr><td>2</td><td>EX-99.1</td><td><a href="/Archives/edgar/data/880266/000088026626000087/ex99.htm">ex99.htm</a></td><td>EX-99.1</td><td>9</td></tr></table>`);
    const f = (async (u: string) => reply(u.endsWith("ex99.htm") ? "<html><body><p>AGCO reports record fourth quarter earnings and raises 2027 guidance.</p></body></html>" : idx)) as unknown as typeof fetch;
    await enrichSecFilings(w.db, w.cy.id, { ...deps(f), previousClose: new Date("2026-12-17T21:00:00Z") });
    const [n] = await w.db.select().from(s.news_items);
    expect(n.extract_status).toBe("pending");
    expect(n.excerpt).toContain("Items: 2.02 Results of Operations");
    expect(n.excerpt).toContain("raises 2027 guidance");
  });
  it("a failed fetch, a blank User-Agent or a non-sec.gov address leaves the item as it was", async () => {
    const w = await world(URL5);
    const bad = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    expect(await enrichSecFilings(w.db, w.cy.id, deps(bad))).toBe(0);
    expect(await enrichSecFilings(w.db, w.cy.id, { ...deps(bad), userAgent: "" })).toBe(0);
    const w2 = await world("https://evil.example.com/Archives/edgar/data/1/2/x-index.htm");
    const calls: string[] = [];
    const f = (async (u: string) => { calls.push(u); return reply(real); }) as unknown as typeof fetch;
    await enrichSecFilings(w2.db, w2.cy.id, deps(f));
    expect(calls).toHaveLength(0);
    expect((await w.db.select().from(s.news_items))[0].excerpt).toContain(GENERIC_MARK);
  });
});
