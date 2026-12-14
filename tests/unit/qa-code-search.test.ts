// QA (independent). Code searches for K1, K11, K9 and the clock rules. These do not call any code: they read files.
// The single order gate (src/lib/safety) is built in Step 3, so the "only the gate may place orders" cases are
// listed at the end as todo ("Deferred to Step 3") and are never counted as passed.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts|js|mjs|sql|json)$/.test(p) ? [p] : [];
  });
const SRC = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))].map((p) => ({ path: relative(ROOT, p), text: readFileSync(p, "utf8") }));
const hits = (re: RegExp, only: (p: string) => boolean = () => true) =>
  SRC.filter((f) => only(f.path) && re.test(f.text)).map((f) => f.path);
/** Lines (path:line) so a failure says exactly where. */
const isComment = (l: string) => /^\s*(\/\/|\/\*|\*)/.test(l);
const lines = (re: RegExp, only: (p: string) => boolean = () => true) =>
  SRC.filter((f) => only(f.path)).flatMap((f) => f.text.split("\n").flatMap((l, i) => (!isComment(l) && re.test(l) ? [`${f.path}:${i + 1}`] : [])));

describe("code search control", () => {
  it("scans a plausible amount of code", () => {
    expect(SRC.length).toBeGreaterThan(30);
    expect(SRC.some((f) => f.path === "src/lib/broker/alpaca.ts")).toBe(true);
  });
  it("the patterns below can match: each fires on a planted bad line", () => {
    expect(/(?<![\w-])api\.alpaca\.markets/.test("fetch('https://api.alpaca.markets/v2')")).toBe(true);
    expect(/(?<![\w-])api\.alpaca\.markets/.test("https://paper-api.alpaca.markets")).toBe(false);
    expect(/\.placeOrder\(/.test("await broker.placeOrder(o)")).toBe(true);
  });
});

describe("[T-K1-18] no live or broker address in src or scripts", () => {
  it("no live Alpaca host (api.alpaca.markets without the paper- prefix)", () => {
    expect(lines(/(?<![\w-])api\.alpaca\.markets/)).toEqual([]);
  });
  it("no broker-api host and no other alpaca host except paper-api and data", () => {
    const allowed = /(paper-api|data|stream\.data)\.alpaca\.markets/g;
    const bad = SRC.flatMap((f) => f.text.split("\n").flatMap((l, i) => (/alpaca\.markets/.test(l) && /alpaca\.markets/.test(l.replace(allowed, "")) ? [`${f.path}:${i + 1}`] : [])));
    expect(bad).toEqual([]);
  });
  it("no default value for ALPACA_BASE_URL or ALPACA_DATA_URL (?? or ||) anywhere", () => {
    expect(lines(/ALPACA_(BASE|DATA)_URL[^\n]*(\?\?|\|\|)/)).toEqual([]);
    expect(lines(/(\?\?|\|\|)\s*["'`]https?:\/\/[^"'`]*alpaca/)).toEqual([]);
  });
  it("the string 'paper' is checked as a host, not with includes, startsWith or endsWith on the URL", () => {
    expect(lines(/(BASE_URL|baseUrl|base_url)[^\n]*\.(includes|startsWith|endsWith|indexOf)\(/i)).toEqual([]);
  });
  it("the Alpaca host names appear only in the config guard, the broker and the fixtures (not scattered)", () => {
    expect(hits(/alpaca\.markets/, (p) => p.startsWith("src/")).sort()).toEqual(
      hits(/alpaca\.markets/, (p) => p.startsWith("src/")).filter((p) => /^src\/lib\/(config|broker|market)\//.test(p)).sort(),
    );
  });
});

describe("[T-CON-12] order endpoints and the order-placing method", () => {
  it("only the Alpaca adapter names the /v2/orders path", () => {
    expect(hits(/["'`]\/v2\/orders/, (p) => p !== "src/lib/broker/alpaca.ts")).toEqual([]);
  });
  it("no module outside src/lib/broker calls an order-placing method (placeOrder)", () => {
    expect(lines(/\.placeOrder\s*\(/, (p) => !p.startsWith("src/lib/broker/"))).toEqual([]);
  });
  it("inside src/lib/broker the only caller is submit.ts (which takes a GatedOrder)", () => {
    expect(hits(/\.placeOrder\s*\(/, (p) => p.startsWith("src/lib/broker/"))).toEqual(["src/lib/broker/submit.ts"]);
  });
  it("nothing in src or scripts builds a GatedOrder by type cast (the gate will be the only builder)", () => {
    expect(lines(/as\s+GatedOrder|<GatedOrder>/)).toEqual([]);
  });
  it("no raw HTTP call to the broker outside the adapter: fetch( appears only in files that are allowed to talk to the network", () => {
    const allowed = ["src/lib/broker/alpaca.ts", "src/lib/db/client.ts"];
    expect(lines(/(?<![\w.])fetch\s*\(/, (p) => !allowed.includes(p) && p.startsWith("src/"))).toEqual([]);
  });
  it("no order is sent from a scripts/ file", () => {
    expect(lines(/placeOrder|\/v2\/orders|submitWithLookup/, (p) => p.startsWith("scripts/"))).toEqual([]);
  });
  it("cancelOrder callers are limited to the broker folder (exit flow lives there until Step 3)", () => {
    expect(lines(/\.cancelOrder\s*\(/, (p) => !p.startsWith("src/lib/broker/"))).toEqual([]);
  });
});

describe("[T-K9-13, AC 1.6] logging, mail and secrets in code", () => {
  it("no code reads Alpaca key variables outside the config module and the Alpaca adapter and check-env", () => {
    // jobs/health.ts only tests "is it blank" (read on 12 Dec 2026); its output is checked in qa-health.test.ts
    const ok = (p: string) => ["src/lib/config/env.ts", "src/lib/broker/alpaca.ts", "scripts/check-env.ts", "src/lib/jobs/health.ts"].includes(p);
    expect(lines(/process\.env\.ALPACA_(KEY_ID|SECRET_KEY)|env\.ALPACA_(KEY_ID|SECRET_KEY)/, (p) => !ok(p))).toEqual([]);
  });
  it("no console output of a request, headers or a secret-named variable", () => {
    expect(lines(/console\.\w+\([^)]*(headers|authorization|APCA|SECRET|PASSWORD|API_KEY|DATABASE_URL)/i)).toEqual([]);
  });
  it("no mail code deletes, moves or flags messages (none exists yet)", () => {
    expect(lines(/\.(messageDelete|messageMove|messageFlagsAdd|messageFlagsSet|messageFlagsRemove|deleteMessage|expunge|addFlags|setFlags|delFlags)\b/)).toEqual([]);
  });
  it("no column named like a secret in the database schema", () => {
    expect(lines(/["'`](password|secret|api_key|apikey|token|private_key)["'`]/i, (p) => p.startsWith("src/lib/db/"))).toEqual([]);
  });
  it("every blank-default brake read goes through requireBrakes: no other file reads the four brake variables", () => {
    const ok = (p: string) => ["src/lib/config/env.ts", "scripts/check-env.ts"].includes(p);
    expect(lines(/process\.env\.(AI_DAILY_BUDGET_USD|AI_TOTAL_BUDGET_USD|MAX_LLM_CALLS_PER_RUN|MAX_ORDERS_PER_DAY)/, (p) => !ok(p))).toEqual([]);
  });
  it("no default for a brake name (?? 5, || 100)", () => {
    expect(lines(/(AI_DAILY_BUDGET_USD|AI_TOTAL_BUDGET_USD|MAX_LLM_CALLS_PER_RUN|MAX_ORDERS_PER_DAY)[^\n]*(\?\?|\|\|)\s*[\d"'`]/)).toEqual([]);
  });
});

describe("[T-CLK-01, T-CLK-10] time comes from the clock; market hours come from the calendar", () => {
  it("no Date.now() or new Date() without an argument anywhere in src or scripts except the clock implementation", () => {
    expect(lines(/Date\.now\(\)|new Date\(\s*\)/, (p) => p !== "src/lib/market/clock.ts")).toEqual([]);
  });
  it("no literal market hours (09:30, 9:30, 16:00, 14:30, 21:00, 13:00) outside the fixture file", () => {
    expect(lines(/["'`](0?9:30|16:00|14:30|21:00|13:00|20:30|20:52)(:00)?["'`]/, (p) => p.startsWith("src/") && p !== "src/lib/market/fixtures.ts")).toEqual([]);
  });
  it("no getUTCHours-based market-open test and no hard-coded 'T14:30'/'T21:00' instants", () => {
    expect(lines(/getUTCHours\(\)\s*[=<>]|T14:30|T21:00|T13:30/, (p) => p.startsWith("src/") && p !== "src/lib/market/fixtures.ts")).toEqual([]);
  });
  it("no weekday guess: no getUTCDay or getDay used outside the calendar module", () => {
    expect(lines(/\.getUTCDay\(\)|\.getDay\(\)/, (p) => p.startsWith("src/") && !/^src\/lib\/market\/(calendar|fixtures)\.ts$/.test(p))).toEqual([]);
  });
  it("no 24-hour arithmetic for days outside the fixtures builder (86_400_000 or 86400000)", () => {
    // reconcile.ts uses 3 x 86_400_000 as an order look-back window: tested by behaviour in qa-reconcile.test.ts
    expect(lines(/86_?400_?000/, (p) => p.startsWith("src/") && !["src/lib/market/fixtures.ts", "src/lib/broker/reconcile.ts"].includes(p))).toEqual([]);
  });
});

describe("deferred: the single order gate does not exist yet", () => {
  it.todo("[T-CON-12 / K11, Deferred to Step 3] only src/lib/safety (the gate) imports submit.ts or calls placeOrder");
  it.todo("[T-BRK-02, Deferred to Step 5] LLM client refuses before any request when a brake is blank");
  it.todo("[T-BRK-03, Deferred to Step 3] order gate refuses before any request when a brake is blank");
  it.todo("[T-BRK-07, Deferred to Step 3] unknown TRADING_ENABLED or DRY_RUN text means no orders");
  it.todo("[T-BRK-08, Deferred to Step 3] TRADING_ENABLED=true and DRY_RUN=false lets an order through (positive control)");
  it.todo("[T-CON-15, Deferred to Step 12] live paper rehearsal");
});
