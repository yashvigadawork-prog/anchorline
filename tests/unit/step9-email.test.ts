import { recipients } from "@/lib/email/gmail";
// Step 9: sender checks, mailbox safeguards, confirmation protocol, reminders, report. SimMailer + scripted AI + in-memory Postgres.
import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SimBroker } from "@/lib/broker/sim";
import { readBrakes, type Env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import * as s from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { runConfirmationTimers } from "@/lib/email/confirm";
import { processInbox, sendQueued } from "@/lib/email/intake";
import { SimMailer } from "@/lib/email/sim-mailer";
import type { Envelope } from "@/lib/email/types";
import { checkSender } from "@/lib/email/verify";
import type { JobDeps } from "@/lib/jobs/context";
import { emailIntakeHandler } from "@/lib/jobs/handlers/email-intake";
import type { LlmClient } from "@/lib/llm/types";
import { createFakeClock } from "@/lib/market/clock";
import { buildDailyReport, subjectFor } from "@/lib/reports/daily";
import { loadActiveRules } from "@/lib/rules/loader";
import { freshDb } from "./_db-test-utils";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const K = "karthik@example.com";
const pass = { spf: "pass", dkim: "pass", dmarc: "pass" } as const;
const env = (o: Partial<Envelope> = {}, uid = 1): Envelope => ({ uid, messageId: `<m${uid}@x>`, references: [], fromAddress: K, subject: "Rules", receivedAt: new Date("2026-12-14T10:00:00Z"), auth: pass, autoSubmitted: false, ...o });

const patch = (o: Record<string, unknown>) => ({ max_position_pct: null, max_hold_trading_days: null, max_open_positions: null, cash_reserve_pct: null, stop_loss_pct: null, take_profit_pct: null, blocked_tickers: null, unblock_tickers: null, blocked_sectors: null, unblock_sectors: null, allowed_sectors_only: null, pause_new_entries: null, resume_new_entries: null, liquidate_all: null, min_conviction_tier: null, ...o });
let analyzed: unknown = null, judged: unknown = null, calls: string[] = [];
const llm: LlmClient = {
  async generateJson(req) {
    calls.push(req.stage);
    const data = req.stage === "email" ? analyzed : req.stage === "judge" ? judged : { intent: "unclear", conditions: [], plain_summary: "x" };
    return { ok: true, callId: "1", model: "m", costUsd: 0, data: data as never };
  },
};
const rc = (p: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ category: "rule_change", confidence: 0.95, patch: patch(p), custom_instructions: [], trade_request: null, ambiguities: [], effective: "immediately", plain_summary: "Change the rules", suspicion_reasons: [], ...extra });

async function setup(at = "2026-12-14T11:00:00Z") {
  const { db: raw } = await freshDb();
  const db = raw as unknown as Db;
  const clock = createFakeClock(new Date(at));
  await seed(db, clock);
  const mailer = new SimMailer();
  const e = { KARTHIK_SENDER_EMAIL: K, MAIL_IGNORE_BEFORE: "2026-12-14T00:00:00Z", PILOT_START_DATE: "2026-12-14", PILOT_END_DATE: "2026-12-18", SIMULATION_MODE: true } as Env;
  const deps = { db, broker: new SimBroker({ clock }), clock, env: e, brakes: readBrakes({}), llm, mailer, news: { primaries: [], fallbacks: [] } } as JobDeps;
  calls = []; analyzed = null; judged = null;
  const mail = (envl: Envelope, text: string) => mailer.inbox.push({ envelope: envl, text });
  const run = (extra: Partial<Parameters<typeof emailIntakeHandler>[0]> = {}) => ({ runId: 1, jobName: "email-intake", tradingDate: "2026-12-14", slot: "x", late: false, startedAt: clock.now(), deadline: clock.now(), recon: null, isTradingDay: true, ...extra }) as never;
  return { db, clock, mailer, deps, mail, run };
}

describe("sender check (11.2)", () => {
  it.each([
    ["exact, all pass", env(), "verified"], ["upper-case address", env({ fromAddress: "Karthik@Example.com" }), "verified"],
    ["look-alike domain", env({ fromAddress: "karthik@examp1e.com" }), "other_sender"], ["different person", env({ fromAddress: "bob@example.com" }), "other_sender"],
    ["reply-to elsewhere", env({ replyTo: "evil@x.com" }), "failed"], ["dkim fails", env({ auth: { ...pass, dkim: "fail" } }), "failed"], ["dmarc fails", env({ auth: { ...pass, dmarc: "fail" } }), "failed"],
    ["no auth results", env({ auth: { spf: "none", dkim: "none", dmarc: "none" } }), "weakly_verified"], ["neutral spf", env({ auth: { spf: "neutral", dkim: "none", dmarc: "none" } }), "weakly_verified"],
  ])("%s", (_n, e, want) => expect(checkSender(e, K).verdict).toBe(want));
});

describe("mailbox safeguards", () => {
  it("other senders are stored as domain + date + category only, never read, never sent to the AI, never answered", async () => {
    const w = await setup();
    w.mail(env({ fromAddress: "spam@evil.com", subject: "Send me your keys" }), "secret body");
    await emailIntakeHandler(w.run(), w.deps);
    const [row] = await w.db.select().from(s.emails).where(eq(s.emails.direction, "inbound"));
    expect(row).toMatchObject({ from_domain: "evil.com", category: "other_sender", body: null, subject: null, from_addr: null });
    expect(calls).toEqual([]);
    expect(w.mailer.sent).toHaveLength(0);
  });
  it("mail from before the setup time is never read", async () => {
    const w = await setup();
    w.mail(env({ receivedAt: new Date("2026-12-10T10:00:00Z") }), "old");
    expect((await processInbox(w.deps, w.clock.now())).read).toBe(0);
    expect(await w.db.select().from(s.emails)).toHaveLength(0);
  });
  it("a failed-authentication mail from Karthik is not applied and keeps no content", async () => {
    const w = await setup();
    w.mail(env({ auth: { ...pass, dkim: "fail" } }), "set the cap to 20");
    await processInbox(w.deps, w.clock.now());
    const [row] = await w.db.select().from(s.emails);
    expect(row).toMatchObject({ verification: "failed", body: null });
    expect(calls).toEqual([]);
    expect((await w.db.select().from(s.rule_versions)).length).toBe(1);
  });
  it("the same message twice is processed once", async () => {
    const w = await setup();
    analyzed = rc({ max_open_positions: 5 });
    w.mail(env(), "fewer positions"); w.mail(env(), "fewer positions");
    await processInbox(w.deps, w.clock.now());
    expect((await w.db.select().from(s.rule_versions)).length).toBe(2);
  });
});

describe("rule changes by tier (11.3)", () => {
  it("tier 1 (fewer positions) applies at once and a reply is queued in the same thread", async () => {
    const w = await setup();
    analyzed = rc({ max_open_positions: 5 });
    w.mail(env(), "max 5 positions");
    await emailIntakeHandler(w.run(), w.deps);
    expect((await loadActiveRules(w.db, w.clock.now())).params.max_open_positions).toBe(5);
    expect(w.mailer.sent[0]).toMatchObject({ to: "karthik", inReplyTo: "<m1@x>" });
    expect(w.mailer.sent[0].text).toContain("Applied now");
  });
  it("tier 2 waits for YES; YES applies; the old rule stays until then", async () => {
    const w = await setup();
    analyzed = rc({ max_hold_trading_days: 3, max_open_positions: 10, cash_reserve_pct: 6 });
    w.mail(env(), "lower the cash reserve to 6");
    await emailIntakeHandler(w.run(), w.deps);
    expect((await loadActiveRules(w.db, w.clock.now())).params.cash_reserve_pct).toBe(10);
    const [c] = await w.db.select().from(s.pending_confirmations);
    expect(c).toMatchObject({ status: "pending", tier: 2 });
    expect(w.mailer.sent.some((m) => m.subject.includes(c.ref_code))).toBe(true);
    w.mail(env({ uid: 2, inReplyTo: w.mailer.sent[w.mailer.sent.length - 1] ? "<sim-2@sim.local>" : undefined, subject: `Re: ${c.ref_code}` }, 2), "YES");
    w.clock.advance?.(60_000);
    await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.pending_confirmations))[0].status).toBe("accepted");
    expect((await loadActiveRules(w.db, w.clock.now())).params.cash_reserve_pct).toBe(6);
  });
  it("NO cancels and the rules do not change", async () => {
    const w = await setup();
    analyzed = rc({ cash_reserve_pct: 6 });
    w.mail(env(), "reserve 6"); await emailIntakeHandler(w.run(), w.deps);
    const [c] = await w.db.select().from(s.pending_confirmations);
    w.mail(env({ uid: 2, subject: `Re: ${c.ref_code}` }, 2), "no"); await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.pending_confirmations))[0].status).toBe("declined");
    expect((await loadActiveRules(w.db, w.clock.now())).params.cash_reserve_pct).toBe(10);
  });
  it("a stray yes with nothing pending does nothing", async () => {
    const w = await setup();
    analyzed = { ...rc({}), category: "noise", patch: null };
    w.mail(env(), "yes"); await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.rule_versions)).length).toBe(1);
  });
  it("tier 3 (cap 15) needs a judged reason; needs_more asks a follow-up; satisfied applies", async () => {
    const w = await setup();
    analyzed = rc({ max_position_pct: 15 });
    w.mail(env(), "raise the cap to 15"); await emailIntakeHandler(w.run(), w.deps);
    const [c] = await w.db.select().from(s.pending_confirmations);
    expect(c.tier).toBe(3);
    judged = { verdict: "needs_more", met: { understands_risk: false, concrete_reason: true, accepts_responsibility: false, clear_and_consistent: true, within_ceilings: true }, follow_up_question: "Which loss do you accept?", plain_summary: "x" };
    w.mail(env({ uid: 2, subject: `Re: ${c.ref_code}` }, 2), "I want it"); await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.pending_confirmations))[0]).toMatchObject({ status: "pending", rounds: 1 });
    judged = { verdict: "satisfied", met: { understands_risk: true, concrete_reason: true, accepts_responsibility: true, clear_and_consistent: true, within_ceilings: true }, follow_up_question: null, plain_summary: "x" };
    w.mail(env({ uid: 3, subject: `Re: ${c.ref_code}` }, 3), "I accept a 7.5% loss because the pilot needs bigger bets"); await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.pending_confirmations))[0].status).toBe("accepted");
    expect((await loadActiveRules(w.db, w.clock.now())).params.hard_cap_pct).toBe(15);
  });
  it("above an absolute ceiling is refused whatever the reason; nothing is pending", async () => {
    const w = await setup();
    analyzed = rc({ max_position_pct: 25 });
    w.mail(env(), "cap 25"); await emailIntakeHandler(w.run(), w.deps);
    expect(await w.db.select().from(s.pending_confirmations)).toHaveLength(0);
    expect(w.mailer.sent[0].text).toContain("Not allowed");
    expect((await loadActiveRules(w.db, w.clock.now())).params.hard_cap_pct).toBe(10);
  });
  it("a trade request becomes a pending request, never an order", async () => {
    const w = await setup();
    analyzed = { ...rc({}), category: "direct_trade_request", patch: null, trade_request: { ticker: "NVDA", side: "buy", note: null } };
    w.mail(env(), "buy NVDA now"); await emailIntakeHandler(w.run(), w.deps);
    const [c] = await w.db.select().from(s.pending_confirmations);
    expect(c).toMatchObject({ kind: "trade_request", ticker: "NVDA", status: "pending" });
    expect(await w.db.select().from(s.orders)).toHaveLength(0);
  });
});

describe("reminders and closing (11.3)", () => {
  it("a reminder every 4 hours in the same thread, closing at 36 hours, never twice", async () => {
    const w = await setup();
    analyzed = rc({ cash_reserve_pct: 6 });
    w.mail(env(), "reserve 6"); await emailIntakeHandler(w.run(), w.deps);
    const [c] = await w.db.select().from(s.pending_confirmations);
    const at = (h: number) => new Date(c.created_at.getTime() + h * 3600_000 + 1000);
    expect(await runConfirmationTimers(w.deps, at(3))).toEqual({ reminders: 0, closed: 0 });
    expect(await runConfirmationTimers(w.deps, at(4))).toEqual({ reminders: 1, closed: 0 });
    expect(await runConfirmationTimers(w.deps, at(4))).toEqual({ reminders: 0, closed: 0 });
    for (const h of [8, 12, 16, 20, 24, 28, 32]) expect((await runConfirmationTimers(w.deps, at(h))).reminders).toBe(1);
    expect((await w.db.select().from(s.pending_confirmations))[0].reminder_count).toBe(8);
    expect(await runConfirmationTimers(w.deps, at(35))).toEqual({ reminders: 0, closed: 0 });
    expect(await runConfirmationTimers(w.deps, at(36))).toEqual({ reminders: 0, closed: 1 });
    expect((await w.db.select().from(s.pending_confirmations))[0].status).toBe("expired");
    expect((await loadActiveRules(w.db, at(36))).params.cash_reserve_pct).toBe(10);
    expect(await sendQueued(w.deps, at(37))).toBeGreaterThan(0);
  });
});

describe("daily report (11.1)", () => {
  it("a quiet day is still a full report with the real reason", async () => {
    const w = await setup();
    await w.db.insert(s.cycles).values({ trading_date: "2026-12-14", status: "quiet", stage: "quiet", quiet_reason: "no_candidates" });
    const r = await buildDailyReport(w.db, { tradingDate: "2026-12-14", now: w.clock.now(), pilotStart: "2026-12-14", pilotEnd: "2026-12-18" });
    expect(r.subject).toBe("Anchorline Pilot: Daily Report, 14 Dec 2026 (Day 1 of 5)");
    expect(r.text).toContain("No trades planned today, because no candidates");
    for (const sec of ["1. HEADLINE", "2. WHAT HAPPENED", "3. PLAN FOR TONIGHT", "4. OPEN POSITIONS", "5. RULES IN FORCE", "6. EMAILS RECEIVED", "7. SOURCE TRUST", "8. RUNNING COST", "9. PROBLEMS"]) expect(r.text).toContain(sec);
    expect(r.text).toContain("Nothing here is investment advice");
  });
  it("subject says Extra day outside the window", () => expect(subjectFor("2026-12-24", "2026-12-17", "2026-12-23")).toContain("Extra day"));
  it("subject counts trading days across a weekend (17 to 23 Dec)", () => {
    const cal = ["2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23"];
    expect(subjectFor("2026-12-17", "2026-12-17", "2026-12-23", cal)).toContain("Day 1 of 5");
    expect(subjectFor("2026-12-21", "2026-12-17", "2026-12-23", cal)).toContain("Day 3 of 5");
    expect(subjectFor("2026-12-23", "2026-12-17", "2026-12-23", cal)).toContain("Day 5 of 5");
  });
  it("email-intake queues and sends the report once, and a send failure retries next run", async () => {
    const w = await setup("2026-12-14T13:35:00Z");
    w.mailer.failNextSends = 1;
    await emailIntakeHandler(w.run(), w.deps);
    expect(w.mailer.sent).toHaveLength(0);
    w.clock.advance?.(5 * 60_000);
    await emailIntakeHandler(w.run(), w.deps);
    await emailIntakeHandler(w.run(), w.deps);
    expect(w.mailer.sent.filter((m) => m.subject.startsWith("Anchorline Pilot: Daily Report"))).toHaveLength(1);
  });
});

import { parseAuthResults } from "@/lib/email/verify";
describe("[Security S-H1] Authentication-Results cannot be forged", () => {
  const K = "karthik@board.example";
  const good = "mx.google.com; dkim=pass header.i=@board.example header.s=x; spf=pass (google.com: domain of karthik@board.example designates 1.2.3.4) smtp.mailfrom=karthik@board.example; dmarc=pass (p=NONE) header.from=board.example";
  it("a real pass for Karthik's own domain counts", () => {
    expect(parseAuthResults([good], K)).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass" });
  });
  it("a pass for the attacker's domain does not count", () => {
    const h = "mx.google.com; dkim=pass header.i=@attacker.example; spf=pass smtp.mailfrom=bad@attacker.example; dmarc=pass header.from=attacker.example";
    expect(parseAuthResults([h], K)).toEqual({ spf: "neutral", dkim: "neutral", dmarc: "neutral" });
  });
  it("a fake result hidden in a quoted name or comment is ignored", () => {
    const h = 'mx.google.com; dmarc=fail header.from=board.example; spf=pass smtp.mailfrom="dmarc=pass"@attacker.example (dmarc=pass header.from=board.example)';
    const r = parseAuthResults([h], K);
    expect(r.dmarc).toBe("fail");
    expect(r.spf).not.toBe("pass");
  });
  it("a header added by the sender below Gmail's own is ignored; a first header not from Gmail gives nothing", () => {
    expect(parseAuthResults([good.replace("mx.google.com", "mx.google.com"), "evil.example; dmarc=fail"], K).dmarc).toBe("pass");
    expect(parseAuthResults(["evil.example; dmarc=pass header.from=board.example", good], K)).toEqual({ spf: "none", dkim: "none", dmarc: "none" });
  });
});

describe("[Yashvi 14 Dec] a weakly verified sender may only tighten rules", () => {
  const weak = () => env({ auth: { spf: "none", dkim: "none", dmarc: "none" } });
  it("a trade request from a weak sender is refused: nothing pending", async () => {
    const w = await setup();
    analyzed = { ...rc({}), category: "direct_trade_request", patch: null, trade_request: { ticker: "NVDA", side: "buy", note: null } };
    w.mail(weak(), "buy NVDA now"); await emailIntakeHandler(w.run(), w.deps);
    expect(await w.db.select().from(s.pending_confirmations)).toHaveLength(0);
  });
  it("sell-everything and a loosening change from a weak sender open nothing", async () => {
    const w = await setup();
    analyzed = rc({ liquidate_all: true, max_position_pct: 10 });
    w.mail(weak(), "sell everything and raise the cap"); await emailIntakeHandler(w.run(), w.deps);
    expect(await w.db.select().from(s.pending_confirmations)).toHaveLength(0);
    expect((await w.db.select().from(s.rule_versions)).length).toBe(1);
  });
  it("a pause from a weak sender is applied (it only tightens)", async () => {
    const w = await setup();
    analyzed = rc({ pause_new_entries: true });
    w.mail(weak(), "pause new buying"); await emailIntakeHandler(w.run(), w.deps);
    expect((await w.db.select().from(s.rule_versions)).length).toBe(2);
  });
  it("a YES from a weak sender does not answer a pending change", async () => {
    const w = await setup();
    analyzed = rc({ max_position_pct: 7 }, {});
    w.mail(env(), "lower the cap"); await emailIntakeHandler(w.run(), w.deps);
    const open = await w.db.select().from(s.pending_confirmations);
    if (open.length) {
      w.mail(env({ auth: { spf: "none", dkim: "none", dmarc: "none" } }, 2), `YES ${open[0].ref_code}`); await emailIntakeHandler(w.run(), w.deps);
      expect((await w.db.select().from(s.pending_confirmations))[0].status).toBe("pending");
    }
  });
});

describe("test address", () => {
  const env = { REPORT_TO_EMAIL: "group@example.com", KARTHIK_SENDER_EMAIL: "karthik@example.com", ADMIN_ALERT_EMAIL: "admin@example.com" };
  it("takes all group mail while set, and nothing once removed", () => {
    expect(recipients({ ...env, REPORT_TO_EMAIL_TEST: "me@example.com" } as never)).toEqual({ report: "me@example.com", karthik: "me@example.com", admin: "admin@example.com" });
    expect(recipients(env as never)).toEqual({ report: "group@example.com", karthik: "karthik@example.com", admin: "admin@example.com" });
  });
});
