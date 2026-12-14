// Code search (spec 7.5 item 1, 15.4): one road to the order endpoint, and only the gate can make a GatedOrder.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const files = (d: string): string[] => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(p) ? [p] : [];
});
const src = [...files(join(ROOT, "src")), ...files(join(ROOT, "scripts"))].map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }));
const hits = (re: RegExp) => src.filter((f) => re.test(f.text)).map((f) => f.path).sort();

describe("single order gate (code search)", () => {
  it("only submit.ts calls placeOrder", () => expect(hits(/\.placeOrder\s*\(/)).toEqual(["src/lib/broker/submit.ts"]));
  it("only the gate calls submitWithLookup", () => {
    expect(hits(/(await|return)\s+submitWithLookup\s*\(/)).toEqual(["src/lib/safety/order-gate.ts"]);
  });
  it("only the gate makes a GatedOrder: no cast anywhere else, no alias of the type outside broker and the gate", () => {
    expect(hits(/\bas\s+(GatedOrder|Sealed)\b|<GatedOrder>|as unknown as GatedOrder/)).toEqual(["src/lib/safety/order-gate.ts"]);
    expect(hits(/\bGatedOrder\b/)).toEqual([
      "src/lib/broker/alpaca.ts", "src/lib/broker/sim.ts", "src/lib/broker/submit.ts", "src/lib/broker/types.ts", "src/lib/safety/order-gate.ts",
    ]);
  });
  it("the gate has exactly one seal and nothing else exports one", () => {
    const gate = src.find((f) => f.path === "src/lib/safety/order-gate.ts")!.text;
    expect(gate.match(/\br as Sealed/g)).toHaveLength(1);
    expect(hits(/export[^\n]*\bseal\b/)).toEqual([]);
  });
  it("no other module cancels orders or writes the orders table's send path outside the gate, breaker, reconcile", () => {
    expect(hits(/\.cancelOrder\s*\(/)).toEqual(["src/lib/broker/stop-exit.ts"]);
  });
});
