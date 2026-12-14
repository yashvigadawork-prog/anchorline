#!/usr/bin/env python3
"""QA Step 3 mutation run. Copies the project to a temp dir OUTSIDE the project, applies one change at a time,
runs the focused tests, and prints killed/SURVIVED. The real code is never touched.
Usage: python3 tests/harness/mutate-step3.py   (from the project root)"""
import os, shutil, subprocess, sys, tempfile
ROOT = os.getcwd()
TMP = tempfile.mkdtemp(prefix="anchorline-mut-")
for d in ["src", "tests", "scripts"]:
    shutil.copytree(os.path.join(ROOT, d), os.path.join(TMP, d), ignore=shutil.ignore_patterns("results"))
for f in ["package.json", "tsconfig.json", "vitest.config.mts", "drizzle.config.ts"]:
    shutil.copy(os.path.join(ROOT, f), TMP)
os.symlink(os.path.join(ROOT, "node_modules"), os.path.join(TMP, "node_modules"))
TESTS = ["tests/unit/qa-state.test.ts", "tests/unit/qa-risk-oracle.test.ts", "tests/unit/qa-rules-config.test.ts", "tests/unit/qa-state-writers.test.ts",
         "tests/unit/risk-engine.test.ts", "tests/unit/risk-examples.test.ts", "tests/unit/state-transition.test.ts", "tests/unit/env-brakes-read.test.ts"]
# (id, criterion, file, old, new)
M = [
 ("CTRL", "control (no real change, must SURVIVE)", "src/lib/risk/money.ts", "MAX_DATA_AGE_MS = 120_000", "MAX_DATA_AGE_MS = 120000"),
 ("K2a", "K2", "src/lib/risk/engine.ts", "const fine = atMost(total, c.equityC, n) && atMost(total, c.equityC, l);", "const fine = atMost(total, c.equityC, n);"),
 ("K2b", "K2", "src/lib/risk/engine.ts", "const fine = atMost(total, c.equityC, n) && atMost(total, c.equityC, l);", "const fine = atMost(total, c.equityC, l);"),
 ("K2c", "K2", "src/lib/risk/ceilings.ts", "export const HARD_CAP_CEILING_PCT = 20;", "export const HARD_CAP_CEILING_PCT = 25;"),
 ("K2d", "K2", "src/lib/risk/cap.ts", "const breach = v * 10_000 > Math.round(capInForcePct * 100) * E;", "const breach = v * 10_000 >= Math.round(capInForcePct * 100) * E;"),
 ("K2e", "K2", "src/lib/risk/cap.ts", "if (!atLeast(v, E, capExitTriggerPct)) return", "if (!(v * 10_000 > Math.round(capExitTriggerPct * 100) * E)) return"),
 ("K2f", "K2", "src/lib/rules/derive.ts", "capExitTriggerPct: r6(p.hard_cap_pct - 0.5),", "capExitTriggerPct: r6(p.hard_cap_pct - 1),"),
 ("K2g", "K2", "src/lib/rules/derive.ts", "capExitTriggerPct: r6(p.hard_cap_pct - 0.5),", "capExitTriggerPct: r6(p.hard_cap_pct),"),
 ("K2h", "K2", "src/lib/risk/engine.ts", "const pend = sum(c.i.pendingBuys.filter((p) => p.ticker === t).map((p) => valueC(p.qty, p.price)));", "const pend = 0;"),
 ("K2i", "K2", "src/lib/risk/cap.ts", "const v = cents(a.heldValue) + cents(a.pendingBuyValue)", "const v = cents(a.heldValue)"),
 ("K2j", "K2", "src/lib/rules/derive.ts", "buyLimitPct: Math.max(0, r6(Math.min(p.max_position_pct, p.hard_cap_pct - 2))),", "buyLimitPct: Math.max(0, r6(p.max_position_pct)),"),
 ("K2k", "K2", "src/lib/rules/derive.ts", "merged.max_position_pct = Math.max(0, r6(merged.hard_cap_pct - 2));", "/* cap not reset */"),
 ("K5a", "K5", "src/lib/risk/engine.ts", "const cashC = recon ? cents(recon.account.cash) : 0;", "const cashC = recon ? cents(recon.account.equity) : 0;"),
 ("K5b", "K5", "src/lib/risk/engine.ts", "pendC: sum(i.pendingBuys.map((p) => valueC(p.qty, p.price))),", "pendC: 0,"),
 ("K5c", "K5", "src/lib/risk/engine.ts", "return left * 10_000 >= bp(c.rules.params.cash_reserve_pct) * c.equityC", "return left * 10_000 > bp(c.rules.params.cash_reserve_pct) * c.equityC"),
 ("K5d", "K5", "src/lib/risk/money.ts", "MAX_DATA_AGE_MS = 120_000", "MAX_DATA_AGE_MS = 1_200_000"),
 ("K5e", "K5", "src/lib/risk/engine.ts", "now.getTime() - (oldest as Date).getTime() > MAX_DATA_AGE_MS", "now.getTime() - (oldest as Date).getTime() >= MAX_DATA_AGE_MS"),
 ("K5f", "K5", "src/lib/risk/engine.ts", "const stale = !recon || price === null || price <= 0 || market.priceAt === null\n    || ", "const stale = !recon || price === null || price <= 0\n    || "),
 ("K5g", "K5", "src/lib/risk/cap.ts", "if (!(a.dataAgeMs <= MAX_DATA_AGE_MS) || !(a.equity > 0)) return", "if (!(a.equity > 0)) return"),
 ("K4a", "K4", "src/lib/market/calendar.ts", "calendar[start + maxHoldDays - 1]", "calendar[start + maxHoldDays]"),
 ("K4b", "K4", "src/lib/risk/exits.ts", "today === dl.date && i.now >= sweepTime", "today === dl.date && i.now > sweepTime"),
 ("K4c", "K4", "src/lib/risk/exits.ts", "const due = today > dl.date ||", "const due = today >= dl.date ||"),
 ("K4d", "K4", "src/lib/risk/exits.ts", "const date = exitDeadlineDate(cal, entryDate, hold, pilotEnd, closeAll);", "const date = exitDeadlineDate(cal, entryDate, hold, undefined, false);"),
 ("K4e", "K4", "src/lib/risk/exits.ts", "const due = today > dl.date || (today === dl.date && i.now >= sweepTime(i.calendar, dl.date));", "const due = today > dl.date;"),
 ("H1a", "halts", "src/lib/risk/halts.ts", 'const latchedDaily = a.activeBrakes.some((b) => kindOf(b) === "daily_loss" && tradingDateNY(b.at) === today);', "const latchedDaily = false;"),
 ("H1b", "halts", "src/lib/risk/halts.ts", 'const latchedDraw = a.activeBrakes.some((b) => kindOf(b) === "drawdown");', "const latchedDraw = false;"),
 ("H1c", "halts", "src/lib/risk/halts.ts", ' && tradingDateNY(b.at) === today);', ');'),
 ("H1d", "halts", "src/lib/risk/halts.ts", "atLeast(B - E, B, a.params.daily_loss_halt_pct)", "atLeast(B - E - 1, B, a.params.daily_loss_halt_pct)"),
 ("H1e", "halts", "src/lib/risk/halts.ts", "atLeast(P - E, P, a.params.drawdown_halt_pct)", "atLeast(P - E - 1, P, a.params.drawdown_halt_pct)"),
 ("H1f", "halts", "src/lib/risk/halts.ts", "const P = Math.max(a.peakEquity === null ? 0 : cents(a.peakEquity), E);", "const P = a.peakEquity === null ? E : cents(a.peakEquity);"),
 ("H1g", "halts", "src/lib/risk/engine.ts", "if (h.dailyLoss) return no(", "if (false) return no("),
 ("S1a", "state", "src/lib/state/tables.ts", 't("closing", "closed"),', 't("closing", "closed"), t("closed", "open"),'),
 ("S1b", "state", "src/lib/state/tables.ts", 't("open", "closing"), t("open", "closed"),', 't("open", "closing"), t("open", "closed"), t("open", "planned"),'),
 ("S1c", "state", "src/lib/state/tables.ts", 'c("pending", "accepted"),', 'c("pending", "accepted"), c("expired", "accepted"),'),
 ("S1d", "state", "src/lib/state/tables.ts", "j(\"started\", \"failed\")]", "j(\"started\", \"failed\"), j(\"failed\", \"started\")]"),
 ("S1e", "state", "src/lib/state/transition.ts", "if (!edge) refuse(", "if (false) refuse("),
 ("S1f", "state", "src/lib/state/transition.ts", "if (row.status !== opts.from) {", "if (false) {"),
 ("S1g", "state", "src/lib/state/transition.ts", ".where(and(eq(table.id, entityId), eq(table.status, opts.from)))", ".where(eq(table.id, entityId))"),
 ("S1h", "state", "src/lib/state/transition.ts", "if (row.status === to && opts.from !== to) return row;", ""),
 ("S1i", "state", "src/lib/state/transition.ts", "const [updated] = await tx.update(table).set({ ...opts.patch, status: to })", "const [updated] = await tx.update(table).set({ status: to, ...opts.patch })"),
 ("S1j", "state", "src/lib/state/tables.ts", "r.reminder_count >= MAX_REMINDERS ?", "r.reminder_count > MAX_REMINDERS ?"),
 ("S1k", "state", "src/lib/state/jobs.ts", ".onConflictDoNothing()", ""),
 ("S1l", "state", "src/lib/state/jobs.ts", "lt(job_runs.started_at,", "lte(job_runs.started_at,"),
 ("S1m", "state", "src/lib/state/jobs.ts", "JOB_TIMEOUT_MS = 6 * 60_000", "JOB_TIMEOUT_MS = 60 * 60_000"),
 ("S1n", "state", "src/lib/state/trades.ts", 'from: "open", reason: "stop_loss', 'from: "closing", reason: "stop_loss'),
 ("S1o", "state", "src/lib/state/transition.ts", "const why = edge!.guard?.(row);", "const why = null as string | null;"),
 ("S1p", "state", "src/lib/state/transition.ts", "await tx.insert(state_transitions).values({\n      machine: m, entity_id: entityId,", "await asAny(db).insert(state_transitions).values({\n      machine: m, entity_id: entityId,"),
 ("X1a", "exits", "src/lib/risk/exits.ts", 'if (i.liquidateAll) return "halt";\n  if (i.ruleChange) return "rule_change";\n  if (i.cap.action === "sell") return "cap_protection";', 'if (i.cap.action === "sell") return "cap_protection";\n  if (i.liquidateAll) return "halt";\n  if (i.ruleChange) return "rule_change";'),
 ("X1b", "exits", "src/lib/risk/exits.ts", "if (px !== null && px <= stopC)", "if (px !== null && px < stopC)"),
 ("X1c", "exits", "src/lib/risk/exits.ts", "px * 10_000 >= entryC * (10_000 + tp)", "px * 10_000 > entryC * (10_000 + tp)"),
 ("X1d", "exits", "src/lib/risk/exits.ts", "return Math.ceil(a / 10_000) / 100;", "return Math.floor(a / 10_000) / 100;"),
 ("Z1a", "sizing", "src/lib/risk/sizing.ts", "Math.min(rules.params.position_size_pct_by_tier[tier] * scale, rules.derived.buyLimitPct)", "rules.params.position_size_pct_by_tier[tier] * scale"),
 ("Z1b", "sizing", "src/lib/risk/sizing.ts", "Math.min(1, Math.max(0, trust) / TRUST_FULL_SIZE)", "Math.max(0, trust) / TRUST_FULL_SIZE"),
 ("Z1c", "sizing", "src/lib/risk/sizing.ts", "Math.floor(targetC / priceC + 1e-9)", "Math.round(targetC / priceC)"),
 ("Z1d", "sizing", "src/lib/risk/sizing.ts", "return a.plannedQty === undefined ? qty : Math.min(qty, Math.max(0, a.plannedQty));", "return a.plannedQty === undefined ? qty : Math.max(qty, a.plannedQty);"),
 ("R1a", "checks", "src/lib/risk/engine.ts", "return atMost(total, c.equityC, c.rules.params.max_sector_pct) ? ok(", "return true ? ok("),
 ("R1b", "checks", "src/lib/risk/engine.ts", "return after <= max ? ok(", "return after <= max + 1 ? ok("),
 ("R1c", "checks", "src/lib/risk/engine.ts", "return since >= 5 && since <= 120 ?", "return since >= 5 ?"),
 ("R1d", "checks", "src/lib/risk/engine.ts", "now * 10_000 <= dec * (10_000 + bp(lim))", "now * 10_000 < dec * (10_000 + bp(lim))"),
 ("R1e", "checks", "src/lib/risk/engine.ts", "return p.trustUsed >= 0.3 ?", "return p.trustUsed > 0.3 ?"),
 ("R1f", "checks", "src/lib/risk/engine.ts", "c.newC < cents(p.min_trade_size_usd)", "c.newC <= cents(p.min_trade_size_usd)"),
 ("R1g", "checks", "src/lib/risk/engine.ts", "if (held) return no(", "if (false) return no("),
 ("B1a", "brakes", "src/lib/config/env.ts", "export const MAX_BUDGET_USD = 10_000;", "export const MAX_BUDGET_USD = 1e12;"),
 ("B1b", "brakes", "src/lib/config/env.ts", "export const MAX_COUNT = 100_000;", "export const MAX_COUNT = 1e12;"),
 ("B1c", "brakes", "src/lib/config/env.ts", "z.number().positive().max(MAX_BUDGET_USD)", "z.number().min(0).max(MAX_BUDGET_USD)"),
 ("C1a", "rules", "src/lib/rules/derive.ts", "if (p.stop_loss_pct > c.max_stop_loss_pct)", "if (false)"),
 ("C1b", "rules", "src/lib/rules/derive.ts", "if (p.max_hold_trading_days > c.max_hold_trading_days)", "if (p.max_hold_trading_days > 6)"),
 ("C1c", "rules", "src/lib/rules/loader.ts", "const ceiling = checkCeilings(parsed.data);\n  if (!ceiling.ok) throw new ConfigError(\"config\", `Refused", "const ceiling = { ok: true } as { ok: boolean; breaches: string[] };\n  if (!ceiling.ok) throw new ConfigError(\"config\", `Refused"),
 ("C1d", "rules", "src/lib/rules/change.ts", 'f("hard_cap_pct", 4, "above the ceiling")', 'f("hard_cap_pct", 3, "above the ceiling")'),
]
only = sys.argv[1:]
res = []
for mid, crit, f, old, new in M:
    if only and mid not in only: continue
    p = os.path.join(TMP, f)
    src = open(p).read()
    if src.count(old) != 1:
        res.append((mid, crit, "NOT APPLIED (pattern found %d times)" % src.count(old))); print(mid, res[-1][2], flush=True); continue
    open(p, "w").write(src.replace(old, new))
    r = subprocess.run(["npx", "vitest", "run", "--bail=1", *TESTS], cwd=TMP, capture_output=True, text=True)
    open(p, "w").write(src)
    if mid == "CTRL" and r.returncode != 0: print((r.stdout + r.stderr)[-1500:])
    verdict = "killed" if r.returncode != 0 else "SURVIVED"
    res.append((mid, crit, verdict)); print(mid, crit, verdict, flush=True)
print("\nkilled", sum(1 for x in res if x[2] == "killed"), "survived", [x[0] for x in res if x[2] == "SURVIVED"], "not applied", [x[0] for x in res if x[2].startswith("NOT")])
shutil.rmtree(TMP)
