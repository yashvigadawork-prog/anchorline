// Confirmation and challenge protocol (spec 11.3, D5, D8). Code writes every number and every reply text; the AI only reads
// the reply (Prompt G for yes/no, Prompt F for a high-risk reason). Silence never approves. All status changes use transition().
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { emails, pending_confirmations } from "@/lib/db/schema";
import type { JobDeps } from "@/lib/jobs/context";
import { classifyChange } from "@/lib/rules/change";
import { loadActiveRules, createRuleVersion } from "@/lib/rules/loader";
import type { RuleParams } from "@/lib/rules/types";
import { MAX_ROUNDS } from "@/lib/state/tables";
import { createWithState, transition } from "@/lib/state/transition";
import { getPrompt } from "@/prompts";
import type { IncomingMessage } from "./types";

export type PendingRow = typeof pending_confirmations.$inferSelect;
const H = 3600_000;
export const REMIND_EVERY_MS = 4 * H, CLOSE_AFTER_MS = 36 * H;

/** Queues an outbound mail row; sendQueued sends it. Deterministic id makes a repeat harmless. */
export async function queueMail(db: Db, m: { key: string; to: "karthik" | "report" | "admin"; subject: string; text: string; inReplyTo?: string | null; confirmationId?: number | null; category: string; at: Date; tradingDate?: string }): Promise<void> {
  await db.insert(emails).values({
    direction: "outbound", message_id: `<${m.key}@anchorline.local>`, to_addr: m.to, subject: m.subject, body: m.text, in_reply_to: m.inReplyTo ?? null,
    received_at: m.at, category: m.category, confirmation_id: m.confirmationId ?? null, trading_date: m.tradingDate ?? null,
  }).onConflictDoNothing();
}

const refOf = (kind: string, n: number) => `${kind === "trade_request" ? "REQ" : "CHG"}-${String(n).padStart(4, "0")}`;

export async function openConfirmation(db: Db, x: { kind: "rule_change" | "trade_request"; tier: 2 | 3; field: string | null; ticker: string | null; patch: unknown; riskNumbers: unknown; sourceEmailId: number; now: Date }): Promise<{ id: number; refCode: string }> {
  const pend = await db.select().from(pending_confirmations).where(and(eq(pending_confirmations.status, "pending"), eq(pending_confirmations.kind, x.kind)));
  for (const p of pend) { // a newer email on the same field replaces the pending one
    if ((x.field !== null && p.field === x.field) || (x.ticker !== null && p.ticker === x.ticker)) {
      await transition(db, "confirmation", p.id, "superseded", { from: "pending", reason: "newer email on the same item", at: x.now, patch: { resolved_at: x.now } });
    }
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(pending_confirmations);
  const refCode = refOf(x.kind, n + 1);
  const id = await createWithState(db, "confirmation", {
    ref_code: refCode, kind: x.kind, tier: x.tier, patch: x.patch as never, risk_numbers: x.riskNumbers as never, field: x.field, ticker: x.ticker,
    source_email_id: x.sourceEmailId, created_at: x.now, last_question_at: x.now, closes_at: new Date(x.now.getTime() + CLOSE_AFTER_MS),
  } as never, "pending", "opened by email", x.now);
  return { id, refCode };
}

export function challengeText(p: { refCode: string; tier: number; understood: string; risk: string[]; kind: string }): { subject: string; text: string } {
  const how = p.kind === "trade_request"
    ? "Reply YES if you want the system to watch for a qualifying news event on this stock, or NO to cancel. The system trades only if a specific news event is found, its link opens, and every risk rule passes."
    : p.tier === 2 ? "Reply YES to apply this change, or NO to cancel."
    : "This change breaks a committee rule or could cause a large loss. Reply with your reason in your own words, and say that you accept the possible loss. I will ask follow-up questions if needed (up to 5 rounds).";
  return {
    subject: `Anchorline Pilot: ${p.kind === "trade_request" ? "Trade request" : "Rule change"} needs your answer (${p.refCode})`,
    text: [`Reference: ${p.refCode}`, "", `What I understood: ${p.understood}`, "", ...(p.risk.length ? ["Risk, in numbers:", ...p.risk.map((r) => `- ${r}`), ""] : []),
      "Until you answer, the current rules stay in force. Nothing is applied by silence.", "", how, "", "Paper trading exercise. Nothing here is investment advice."].join("\n"),
  };
}

const yesNoLocal = (t: string): "yes" | "no" | null => {
  const s = t.trim().toLowerCase().replace(/[^a-z ]/g, "").trim();
  return s === "yes" || s === "y" ? "yes" : s === "no" || s === "n" ? "no" : null;
};

async function reply(deps: JobDeps, c: PendingRow, key: string, subject: string, text: string, inReplyTo: string | null, now: Date) {
  await queueMail(deps.db, { key, to: "karthik", subject, text, inReplyTo, confirmationId: c.id, category: "confirmation_reply", at: now });
}

/** Applies a confirmed rule change. Code ceilings win: createRuleVersion refuses anything above them. */
async function applyConfirmed(deps: JobDeps, c: PendingRow, note: string, now: Date): Promise<number> {
  const patch = c.patch as { params?: Partial<RuleParams>; custom?: string[]; liquidate?: boolean };
  if (patch.params || patch.custom) {
    const cur = await loadActiveRules(deps.db, now);
    // Re-check against the rules as they are NOW: a change that became riskier since it was asked needs a fresh confirmation (security S-M2).
    if (patch.params && classifyChange(cur.params, patch.params).tier > c.tier) throw new Error("the rules changed since you were asked, so this needs a fresh confirmation");
    return createRuleVersion(deps.db, { patch: patch.params ?? {}, customInstructions: patch.custom ? [...cur.customInstructions, ...patch.custom] : undefined, createdBy: "email", sourceEmailId: c.source_email_id ?? undefined, note, at: now });
  }
  return 0;
}

export async function handleReply(deps: JobDeps, c: PendingRow, msg: IncomingMessage, now: Date): Promise<void> {
  const { db, llm } = deps;
  const inReply = msg.envelope.messageId;
  const subj = `Re: Anchorline Pilot: ${c.ref_code}`;
  const fail = (why: string) => reply(deps, c, `rep-${c.ref_code}-${msg.envelope.uid}`, subj, why, inReply, now);
  const close = async (to: "accepted" | "declined", text: string, ruleId?: number) => {
    await transition(db, "confirmation", c.id, to, { from: "pending", reason: `reply ${to}`, at: now, patch: { resolved_at: now, rule_version_id: ruleId ?? null } });
    await reply(deps, c, `rep-${c.ref_code}-${msg.envelope.uid}`, subj, `${text}\n\nPaper trading exercise. Nothing here is investment advice.`, inReply, now);
  };
  const patchDoc = c.patch as { params?: Partial<RuleParams>; liquidate?: boolean; text?: string };
  const understood = patchDoc.text ?? c.ref_code;

  if (c.tier === 2 || c.kind === "trade_request") {
    let intent = yesNoLocal(msg.newText);
    if (!intent && llm) {
      const p = getPrompt("yes_no_reader");
      const r = await llm.generateJson({ stage: "yesno", promptName: p.name, promptVersion: p.version, tier: p.tier, system: p.system, input: p.buildInput({ ref_code: c.ref_code, question: understood, reply: msg.newText }), schema: p.schema, runId: `mail-${c.id}`, maxOutputTokens: p.maxOutputTokens });
      if (r.ok && r.data.intent !== "unclear") intent = r.data.intent;
    }
    if (intent === "no") return close("declined", `Understood. ${c.ref_code} is cancelled. The current rules stay in force.`);
    if (intent === "yes") {
      try {
        const id = await applyConfirmed(deps, c, `Confirmed by email ${c.ref_code}: ${understood}`, now);
        return close("accepted", c.kind === "trade_request" ? `Confirmed. I will look for a qualifying news event on ${c.ticker} at the next decision cycle. I trade only if the event is found, its link opens and every risk rule passes. Today's report will say what happened.` : `Confirmed and now in force (rule version ${id}): ${understood}.`, id || undefined);
      } catch (e) {
        return close("declined", `I could not apply ${c.ref_code}: ${e instanceof Error ? e.message : "a limit was breached"}. The current rules stay in force.`);
      }
    }
    return fail(`I could not tell whether that was a yes or a no for ${c.ref_code}. Please reply with just YES to apply it, or NO to cancel.`);
  }

  // Tier 3: judge the reason (Prompt F). Code decides the ceilings.
  if (!llm) return;
  const cur = await loadActiveRules(db, now);
  const within = !patchDoc.params || classifyChange(cur.params, patchDoc.params).tier < 4;
  const earlier = await db.select().from(emails).where(and(eq(emails.confirmation_id, c.id), eq(emails.direction, "inbound"))).orderBy(asc(emails.id));
  const round = c.rounds + 1;
  const p = getPrompt("challenge_judge");
  const r = await llm.generateJson({ stage: "judge", promptName: p.name, promptVersion: p.version, tier: p.tier, system: p.system,
    input: p.buildInput({ ref_code: c.ref_code, requested_change: understood, risk_numbers: ((c.risk_numbers as string[]) ?? []), within_ceilings: within, round, max_rounds: MAX_ROUNDS, earlier_rounds: earlier.slice(-4).map((e) => ({ question: "(earlier question)", reply: (e.body ?? "").slice(0, 600) })), reply: msg.newText }),
    schema: p.schema, runId: `mail-${c.id}`, maxOutputTokens: p.maxOutputTokens });
  if (!r.ok) return; // AI unavailable: nothing changes; the reminder timers keep running
  const v = r.data;
  if (v.verdict === "satisfied" && within && Object.values(v.met).every(Boolean)) {
    try {
      const id = await applyConfirmed(deps, c, `High-risk change ${c.ref_code} accepted after ${round} round(s). Reason given: ${msg.newText.slice(0, 500)}`, now);
      return close("accepted", `Thank you. ${c.ref_code} is accepted and now in force (rule version ${id}): ${understood}.`, id || undefined);
    } catch (e) {
      return close("declined", `I could not apply ${c.ref_code}: ${e instanceof Error ? e.message : "a limit was breached"}. The current rules stay in force.`);
    }
  }
  if (v.verdict === "decline" || round >= MAX_ROUNDS || !within) {
    return close("declined", `I cannot accept ${c.ref_code}${round >= MAX_ROUNDS ? " after 5 rounds" : ""}${!within ? " (it is above a limit that cannot be changed)" : ""}. The current rules stay in force. You can send a new email to start again.`);
  }
  const q = v.follow_up_question ?? "Please say which specific risk you accept, and why it serves the pilot's goals.";
  await transition(db, "confirmation", c.id, "pending", { from: "pending", reason: `round ${round} follow-up`, at: now, patch: { rounds: round, last_question_at: now, reminder_count: 0, closes_at: new Date(now.getTime() + CLOSE_AFTER_MS) } });
  await reply(deps, c, `rep-${c.ref_code}-${msg.envelope.uid}`, subj, `Round ${round} of ${MAX_ROUNDS}. ${q}\n\nUntil it is accepted, the current rules stay in force.`, inReply, now);
}

/** Reminders every 4 hours (up to 8), then a closing mail at 36 hours (11.3). Deterministic ids stop a double send. */
export async function runConfirmationTimers(deps: JobDeps, now: Date): Promise<{ reminders: number; closed: number }> {
  const { db } = deps;
  let reminders = 0, closed = 0;
  for (const c of await db.select().from(pending_confirmations).where(eq(pending_confirmations.status, "pending"))) {
    const base = c.last_question_at ?? c.created_at;
    const subj = `Re: Anchorline Pilot: ${c.ref_code}`;
    const doc = c.patch as { text?: string };
    if (c.closes_at && now >= c.closes_at) {
      await transition(db, "confirmation", c.id, "expired", { from: "pending", reason: "36 hours with no answer", at: now, patch: { resolved_at: now } });
      await queueMail(db, { key: `close-${c.ref_code}`, to: "karthik", subject: subj, confirmationId: c.id, category: "confirmation_close", at: now,
        text: `${c.ref_code} was not applied. I heard nothing for 36 hours, so it is closed with no action taken. The current rules stay in force. You can send a new email to start again.\n\nPaper trading exercise. Nothing here is investment advice.` });
      closed++;
    } else if (c.reminder_count < 8 && now.getTime() >= base.getTime() + REMIND_EVERY_MS * (c.reminder_count + 1)) {
      const left = c.closes_at ? Math.max(0, Math.round((c.closes_at.getTime() - now.getTime()) / H)) : 0;
      await queueMail(db, { key: `rem-${c.ref_code}-${c.reminder_count + 1}`, to: "karthik", subject: subj, confirmationId: c.id, category: "confirmation_reminder", at: now,
        text: `Reminder ${c.reminder_count + 1}: ${c.ref_code} is still waiting for your answer.\n\nWhat it is: ${doc.text ?? c.ref_code}\nTo answer: ${c.tier === 2 || c.kind === "trade_request" ? "reply YES or NO" : "reply with your reason"}.\nTime left before it is closed with no action: about ${left} hours.\nThe current rules stay in force.` });
      await transition(db, "confirmation", c.id, "pending", { from: "pending", reason: "reminder", at: now, patch: { reminder_count: c.reminder_count + 1, last_reminded_at: now } });
      reminders++;
    }
  }
  return { reminders, closed };
}

/** Accepted trade requests not yet used by a decision cycle (D8). */
export async function priorityTickers(db: Db): Promise<{ id: number; ticker: string }[]> {
  const rows = await db.select().from(pending_confirmations).where(and(eq(pending_confirmations.kind, "trade_request"), eq(pending_confirmations.status, "accepted"), isNull(pending_confirmations.used_cycle_id)));
  return rows.filter((r) => r.ticker).map((r) => ({ id: r.id, ticker: r.ticker as string }));
}
export async function markPriorityUsed(db: Db, ids: number[], cycleId: number): Promise<void> {
  if (ids.length) await db.update(pending_confirmations).set({ used_cycle_id: cycleId }).where(inArray(pending_confirmations.id, ids));
}
