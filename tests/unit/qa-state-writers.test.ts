// QA Step 3: nothing outside src/lib/state may write trades.status, pending_confirmations.status or job_runs.status
// (ARCHITECTURE 5.4: "no other code writes the status columns"). Static search over src/ and scripts/.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const TABLES = ["trades", "pending_confirmations", "job_runs"];

function files(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f === "node_modules" || f === ".next") continue;
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx|mts|js|mjs|sql)$/.test(f)) out.push(p);
  }
  return out;
}

/** Returns a list of suspicious writes in one file's text. Exported shape is tested below with planted samples. */
export function findWrites(text: string): string[] {
  const hits: string[] = [];
  // Names the tables go by in this file: `trades`, `schema.trades`, `s.trades`, `X` from `trades as X`.
  const names = new Set<string>(TABLES);
  for (const m of text.matchAll(/\b(trades|pending_confirmations|job_runs)\s+as\s+(\w+)/g)) names.add(m[2]);
  for (const t of TABLES) for (const m of text.matchAll(new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*[\\w.]*\\b${t}\\b\\s*[;,\\n]`, "g"))) names.add(m[1]);
  for (const nm of names) {
    const re = new RegExp(`\\.(update|insert|delete)\\(\\s*(?:\\w+\\.)?${nm}\\s*\\)`, "g");
    for (const m of text.matchAll(re)) {
      // An update that never mentions `status` in its statement (e.g. reconcile fixing entry_qty) is not a status write.
      const rest = text.slice(m.index, m.index + 600).split(/;\s*\n|\n\s*\n/)[0];
      if (m[1] === "delete" || /\bstatus\b/.test(rest)) hits.push(m[0]);
    }
  }
  // Raw SQL, any case, any quoting.
  for (const t of TABLES) {
    const raw = new RegExp(`(update|insert\\s+into|delete\\s+from|truncate)\\s+(only\\s+)?"?(public"?\\.)?"?${t}\\b`, "gi");
    for (const m of text.matchAll(raw)) {
      const rest = text.slice(m.index, m.index + 300);
      if (!/^update/i.test(m[0]) || /\bstatus\b/i.test(rest)) hits.push(m[0]);
    }
  }
  if (/\bonConflictDoUpdate\b/.test(text) && TABLES.some((t) => new RegExp(`\\b${t}\\b`).test(text))) hits.push("onConflictDoUpdate near a state table");
  return hits;
}

describe("QA: only src/lib/state writes the three status columns", () => {
  const scan = [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts"))]
    .filter((f) => !relative(ROOT, f).startsWith(join("src", "lib", "state") + "/"))
    .filter((f) => !relative(ROOT, f).includes(join("src", "lib", "db", "migrations")))
    .filter((f) => relative(ROOT, f) !== join("scripts", "seed-demo.ts")); // dev-only demo data, see the guard test below

  it("scans a meaningful number of files", () => { expect(scan.length).toBeGreaterThan(30); });

  it("no file outside src/lib/state updates, inserts into or deletes from those tables", () => {
    const bad = scan.map((f) => ({ f: relative(ROOT, f), h: findWrites(readFileSync(f, "utf8")) })).filter((x) => x.h.length > 0);
    expect(bad).toEqual([]);
  });

  it("known exception: scripts/seed-demo.ts writes demo rows with a status directly; it must stay local-only and refuse production", () => {
    const t = readFileSync(join(ROOT, "scripts", "seed-demo.ts"), "utf8");
    expect(t).toMatch(/APP_ENV/);
    expect(t).toMatch(/production|local/);
  });

  it("the state folder is the one place that does write them (the search can see writes)", () => {
    const own = files(join(ROOT, "src", "lib", "state")).flatMap((f) => findWrites(readFileSync(f, "utf8")));
    expect(own.length).toBeGreaterThan(0);
  });

  it("detector self-test: it catches planted writes in several styles", () => {
    const samples = [
      "await db.update(trades).set({ status: 'closed' })",
      "await tx.update(schema.job_runs).set({ status: 'failed' })",
      "import { pending_confirmations as pc } from 'x'; db.update(pc).set({ status: 'x' })",
      "await db.execute(sql`UPDATE trades SET status = 'open'`)",
      "client.query('update \"job_runs\" set status = 1')",
      "await db.insert(trades).values({ status: 'open' })",
      "db.delete(job_runs)",
      "const t = schema.trades; db.update(t).set({ status: 'x' })",
    ];
    for (const s of samples) expect(findWrites(s), s).not.toEqual([]);
    expect(findWrites("await tx.update(schema.trades).set({ entry_qty: 3 }).where(x)")).toEqual([]); // not a status write
    expect(findWrites("await db.select().from(trades).where(eq(trades.status, 'open'))")).toEqual([]);
  });
});
