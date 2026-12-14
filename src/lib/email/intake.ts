// Inbox reading and mail sending (spec 11.2, CLAUDE.md mailbox safeguards). Mail from anyone but the verified Karthik address
// is stored as domain + date + category only: never read, never sent to the AI, never answered. The mailbox is never changed.
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { emails, pending_confirmations } from "@/lib/db/schema";
import type { JobDeps } from "@/lib/jobs/context";
import { loadActiveRules, createRuleVersion } from "@/lib/rules/loader";
import { getPrompt } from "@/prompts";
import { toAiSafeText } from "@/lib/news/text";
import { challengeText, handleReply, openConfirmation, queueMail, type PendingRow } from "./confirm";
import { parseMailIgnoreBefore } from "./eligibility";
import { riskNumbersFor, splitPatch } from "./rule-patch";
import type { Envelope, IncomingMessage, Recipient } from "./types";
import { checkSender } from "./verify";

export interface IntakeSummary { read: number; applied: number; pending: number; refused: number; otherSenders: number }
const MAX_PER_RUN = 50, MAX_SENDS_PER_DAY = 40;
const REF = /\b(?:CHG|REQ)-\d{4}\b/i;

async function matchPending(deps: JobDeps, env: Envelope, text: string): Promise<PendingRow | null> {
  const pend = await deps.db.select().from(pending_confirmations).where(eq(pending_confirmations.status, "pending"));
  const ids = new Set([env.inReplyTo, ...env.references].filter(Boolean));
  const outbound = pend.length ? await deps.db.select().from(emails).where(and(eq(emails.direction, "outbound"), sql`${emails.confirmation_id} IS NOT NULL`)) : [];
  const ref = (REF.exec(env.subject) ?? REF.exec(text))?.[0]?.toUpperCase();
  for (const c of pend) {
    if (ref === c.ref_code) return c;
    if (outbound.some((o) => o.confirmation_id === c.id && ids.has(o.message_id))) return c;
  }
  return null;
}

export async function processInbox(deps: JobDeps, now: Date): Promise<IntakeSummary> {
  const sum: IntakeSummary = { read: 0, applied: 0, pending: 0, refused: 0, otherSenders: 0 };
  const { db, mailer, env } = deps;
  const karthik = env.KARTHIK_SENDER_EMAIL;
  const notBefore = parseMailIgnoreBefore(env as never);
  if (!mailer || !karthik || !notBefore) return sum; // no setup timestamp = read nothing (safeguard 1)
  const [{ m }] = await db.select({ m: sql<number>`coalesce(max(${emails.imap_uid}), 0)::int` }).from(emails);
  const envs = await mailer.listNewEnvelopes(m, notBefore, MAX_PER_RUN);
  for (const e of envs.sort((a, b) => a.uid - b.uid)) {
    const domain = (e.fromAddress.split("@")[1] ?? "unknown").toLowerCase();
    const { verdict } = checkSender(e, karthik);
    const base = { direction: "inbound", message_id: e.messageId, from_domain: domain, received_at: e.receivedAt, imap_uid: e.uid, verification: verdict } as const;
    sum.read++;
    if (verdict === "other_sender" || verdict === "failed") {
      await db.insert(emails).values({ ...base, category: verdict === "failed" ? "failed_verification" : "other_sender" }).onConflictDoNothing();
      if (verdict === "failed") sum.refused++; else sum.otherSenders++;
      continue;
    }
    if (e.autoSubmitted) { await db.insert(emails).values({ ...base, category: "noise", from_addr: e.fromAddress, subject: e.subject.slice(0, 200), action_taken: "auto_submitted_ignored" }).onConflictDoNothing(); continue; }
    const text = await mailer.fetchNewText(e.uid);
    const msg: IncomingMessage = { envelope: e, newText: text };
    const weak = verdict === "weakly_verified"; // approved 14 Dec: a weak sender may only tighten rules; no YES, trade request or sell-everything
    const pend = weak ? null : await matchPending(deps, e, text);
    if (!pend && !deps.llm) break; // cannot analyze now: leave it for the next run (the high-water mark stays below it)
    const [row] = await db.insert(emails).values({ ...base, category: pend ? "confirmation_reply" : "unclassified", from_addr: e.fromAddress, subject: e.subject.slice(0, 200), body: text, in_reply_to: e.inReplyTo ?? null, confirmation_id: pend?.id ?? null }).onConflictDoNothing().returning();
    if (!row) continue; // already processed
    if (pend) { await handleReply(deps, pend, msg, now); await db.update(emails).set({ action_taken: "reply_handled" }).where(eq(emails.id, row.id)); sum.applied++; continue; }

    const p = getPrompt("email_analyzer");
    const safe = toAiSafeText(text).text;
    const r = await deps.llm!.generateJson({ stage: "email", promptName: p.name, promptVersion: p.version, tier: p.tier, system: p.system,
      input: p.buildInput({ from_verified_karthik: true, received: e.receivedAt.toISOString(), subject: toAiSafeText(e.subject).text, new_text: safe }), schema: p.schema, runId: `mail-${row.id}`, maxOutputTokens: p.maxOutputTokens });
    if (!r.ok) { await db.update(emails).set({ category: "unclassified", action_taken: `analyzer_${r.reason}` }).where(eq(emails.id, row.id)); continue; }
    const a = r.data;
    const thread = { inReplyTo: e.messageId };
    const subject = `Re: ${e.subject}`.slice(0, 200);
    const out = (key: string, body: string) => queueMail(db, { key: `${key}-${row.id}`, to: "karthik", subject, text: `${body}\n\nPaper trading exercise. Nothing here is investment advice.`, ...thread, category: "reply", at: now });
    await db.update(emails).set({ category: a.category }).where(eq(emails.id, row.id));

    if (a.category === "suspicious" || a.category === "noise") { await db.update(emails).set({ action_taken: "logged_only" }).where(eq(emails.id, row.id)); continue; }
    if (a.category === "question") {
      await out("q", "Thank you. I have logged your question. Positions, rules and results are in the daily report, which is sent every evening. I will not answer from memory here.");
      await db.update(emails).set({ action_taken: "question_logged" }).where(eq(emails.id, row.id)); continue;
    }
    const cur = await loadActiveRules(db, now);
    if (weak && a.category === "direct_trade_request") { await out("w", "I could not fully verify that this email came from you, so I did nothing. Please send it again later."); await db.update(emails).set({ action_taken: "weak_sender_refused" }).where(eq(emails.id, row.id)); continue; }
    if (a.category === "direct_trade_request" && a.trade_request) {
      const t = a.trade_request;
      const text2 = `${t.side} ${t.ticker}${t.note ? ` (${t.note})` : ""}`;
      if (t.side !== "buy") { await out("t", "I only trade long-only buys from news events, and never place a direct order from an email. Sales are made by the system's own exit rules. Nothing was done."); continue; }
      const { id, refCode } = await openConfirmation(db, { kind: "trade_request", tier: 2, field: null, ticker: t.ticker, patch: { text: text2 }, riskNumbers: [], sourceEmailId: row.id, now });
      const ch = challengeText({ refCode, tier: 2, kind: "trade_request", understood: `You asked me to buy ${t.ticker}. I do not buy on request. I can watch for a qualifying news event on ${t.ticker}.`, risk: [] });
      await queueMail(db, { key: `ch-${refCode}`, to: "karthik", subject: ch.subject, text: ch.text, ...thread, confirmationId: id, category: "challenge", at: now });
      await db.update(emails).set({ action_taken: `pending_${refCode}` }).where(eq(emails.id, row.id)); sum.pending++; continue;
    }
    // rule_change
    const sp = a.patch || a.custom_instructions.length ? splitPatch(cur.params, a.patch ?? ({} as never), a.custom_instructions) : { units: [], liquidate: false, unsupported: [], customInstructions: [] };
    const lowConf = a.confidence < 0.8 || a.ambiguities.length > 0;
    // A change "tightens" only when every field in it moves toward fewer, smaller or safer buys (approved 14 Dec).
    const tightens = (u: (typeof sp.units)[number]): boolean => Object.entries(u.patch as Record<string, unknown>).every(([k, v]) => {
      const c = (cur.params as unknown as Record<string, unknown>)[k];
      if (k === "new_entries_paused") return v === true;
      if (k === "blocked_tickers" || k === "blocked_sectors") return Array.isArray(v) && Array.isArray(c) && c.every((x) => v.includes(x));
      if (["max_position_pct", "max_open_positions", "max_hold_trading_days", "stop_loss_pct"].includes(k)) return typeof v === "number" && typeof c === "number" && v <= c;
      if (k === "cash_reserve_pct") return typeof v === "number" && typeof c === "number" && v >= c;
      return false;
    });
    const applyNow = sp.units.filter((u) => (u.tier === 1 && !lowConf || (u.tier === 1 && u.patch.new_entries_paused !== undefined)) && (!weak || tightens(u)));
    const refused = sp.units.filter((u) => u.tier === 4);
    const wait = weak ? [] : sp.units.filter((u) => (u.tier === 2 || u.tier === 3) || (u.tier === 1 && !applyNow.includes(u)));
    const lines: string[] = [`What I understood: ${a.plain_summary}`];
    if (applyNow.length) {
      const id = await createRuleVersion(db, { patch: Object.assign({}, ...applyNow.map((u) => u.patch)), createdBy: "email", sourceEmailId: row.id, note: `Safe change by email: ${applyNow.map((u) => u.text).join("; ")}`, at: now });
      lines.push(`Applied now (rule version ${id}): ${applyNow.map((u) => u.text).join("; ")}.`); sum.applied++;
      await db.update(emails).set({ rule_version_id: id, action_taken: "applied_tier1" }).where(eq(emails.id, row.id));
    }
    for (const u of wait) {
      const tier = u.tier === 3 ? 3 : 2;
      const risk = riskNumbersFor(cur.params, u, 100_000);
      const { id, refCode } = await openConfirmation(db, { kind: "rule_change", tier, field: u.field, ticker: null, patch: { params: u.patch, text: u.text }, riskNumbers: risk, sourceEmailId: row.id, now });
      const ch = challengeText({ refCode, tier, kind: "rule_change", understood: u.text, risk });
      await queueMail(db, { key: `ch-${refCode}`, to: "karthik", subject: ch.subject, text: ch.text, ...thread, confirmationId: id, category: "challenge", at: now });
      lines.push(`Waiting for your answer (${refCode}): ${u.text}. I sent a separate email about it.`); sum.pending++;
    }
    if (weak) lines.push("I could not fully verify that this email came from you, so I applied only changes that make the rules stricter. Please send anything else again once the sender check passes.");
    if (sp.customInstructions.length && !weak) {
      const { id, refCode } = await openConfirmation(db, { kind: "rule_change", tier: 2, field: "custom_instructions", ticker: null, patch: { custom: sp.customInstructions, text: `new standing instruction: ${sp.customInstructions.join(" | ")}` }, riskNumbers: [], sourceEmailId: row.id, now });
      const ch = challengeText({ refCode, tier: 2, kind: "rule_change", understood: `Add this standing instruction: "${sp.customInstructions.join(" | ")}". Each buy will be checked against it.`, risk: [] });
      await queueMail(db, { key: `ch-${refCode}`, to: "karthik", subject: ch.subject, text: ch.text, ...thread, confirmationId: id, category: "challenge", at: now });
      lines.push(`Waiting for your answer (${refCode}): a new standing instruction.`); sum.pending++;
    }
    if (sp.liquidate && !weak) {
      const { id, refCode } = await openConfirmation(db, { kind: "rule_change", tier: 2, field: "liquidate_all", ticker: null, patch: { liquidate: true, text: "sell every open position at the next opportunity" }, riskNumbers: ["All open positions would be sold at market prices and results would be locked in."], sourceEmailId: row.id, now });
      const ch = challengeText({ refCode, tier: 2, kind: "rule_change", understood: "Sell every open position now.", risk: ["All open positions would be sold at market prices and results would be locked in."] });
      await queueMail(db, { key: `ch-${refCode}`, to: "karthik", subject: ch.subject, text: ch.text, ...thread, confirmationId: id, category: "challenge", at: now });
      lines.push(`Waiting for your answer (${refCode}): sell everything.`); sum.pending++;
    }
    for (const u of refused) { lines.push(`Not allowed: ${u.text}. ${u.why}. No reason can change this.`); sum.refused++; }
    for (const s of sp.unsupported) lines.push(`Not supported: ${s}.`);
    if (lowConf && a.ambiguities.length) lines.push(`I need one thing clarified before applying more: ${a.ambiguities[0]}`);
    lines.push("Open positions that no longer fit the rules are sold at the next market open (or at once if the market is open).");
    await out("rc", lines.join("\n"));
    if (!applyNow.length && !wait.length && !refused.length) await db.update(emails).set({ action_taken: "nothing_to_apply" }).where(eq(emails.id, row.id));
  }
  return sum;
}

/** Sends queued outbound rows (alerts, replies, reports). A failure leaves the row for the next run; cap 40 a day. */
export async function sendQueued(deps: JobDeps, now: Date): Promise<number> {
  const { db, mailer } = deps;
  if (!mailer) return 0;
  const day = now.toISOString().slice(0, 10);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(emails).where(and(eq(emails.direction, "outbound"), sql`${emails.sent_at}::date = ${day}::date`));
  let budget = Math.max(0, MAX_SENDS_PER_DAY - n), sent = 0;
  const rows = await db.select().from(emails).where(and(eq(emails.direction, "outbound"), isNull(emails.sent_at))).orderBy(desc(sql`${emails.category} = 'admin_alert'`), emails.id);
  for (const r of rows) {
    if (budget <= 0) break;
    const to = r.to_addr as Recipient;
    if (!["report", "karthik", "admin"].includes(to)) continue;
    try {
      const res = await mailer.send({ to, subject: r.subject ?? "", text: r.body ?? "", inReplyTo: r.in_reply_to ?? undefined });
      await db.update(emails).set({ sent_at: now, message_id: res.messageId }).where(eq(emails.id, r.id));
      budget--; sent++;
    } catch { /* retried at the next run; the report path alerts the admin after 7:55 pm IST */ }
  }
  return sent;
}
