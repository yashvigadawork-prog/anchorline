// Written by backend, to be reviewed. Code searches (T-K1-18, T-CON-12, T-CLK-01, T-CLK-10, T-SIM-19).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
  });
}
const src = [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts"))].map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }));
const hits = (re: RegExp, only: (p: string) => boolean = () => true) =>
  src.filter((f) => only(f.path) && re.test(f.text)).map((f) => f.path);

describe("K1: only the paper host, no default for the address", () => {
  it("no live or broker host anywhere in src or scripts", () => {
    expect(hits(/(?<!paper-)api\.alpaca\.markets/)).toEqual([]);
  });
  it("ALPACA_BASE_URL has no default", () => {
    expect(hits(/ALPACA_BASE_URL[^\n]*(\?\?|\|\|)/)).toEqual([]);
  });
});

describe("single path to the order endpoints", () => {
  it("only the Alpaca adapter talks to /v2/orders", () => {
    expect(hits(/["'`]\/v2\/orders/, (p) => !p.endsWith("broker/alpaca.ts"))).toEqual([]);
  });
  it("placeOrder is called only by submit.ts (which takes a GatedOrder; the Step 3 gate calls submit.ts)", () => {
    expect(hits(/\.placeOrder\(/)).toEqual(["src/lib/broker/submit.ts"]);
  });
  it("no exported convenience wrapper builds a GatedOrder", () => {
    expect(hits(/as GatedOrder/)).toEqual([]);
  });
});

describe("time comes from the clock only", () => {
  const mine = (p: string) => /^src\/lib\/(broker|market)\//.test(p) && !p.endsWith("market/clock.ts");
  it("no Date.now() or new Date() without an argument in broker or market code", () => {
    expect(hits(/Date\.now\(\)|new Date\(\s*\)/, mine)).toEqual([]);
  });
  it("no literal market hours in broker or market code", () => {
    // fixtures.ts holds the NYSE fixture times by design; everything else must read the calendar
    expect(hits(/["'`](14:30|21:00|9:30|09:30|16:00)["'`]|getUTCHours\(\)\s*===/, (p) => mine(p) && !p.endsWith("market/fixtures.ts"))).toEqual([]);
  });
});
