// Daily report and wrap-up (spec 11.1). Every number comes from the database; no AI writes any figure.
// The text is the same each day, so a quiet day still gets a full report (H8). Times are shown in IST.
import { and, asc, desc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { cycles, emails, job_runs, llm_calls, pending_confirmations, portfolio_snapshots, risk_events, rule_versions, source_trust_history, sources, trades } from "@/lib/db/schema";
import { queueMail } from "@/lib/email/confirm";
import type { OutgoingEmail } from "@/lib/email/types";
import type { JobDeps } from "@/lib/jobs/context";
import { tradingDateNY } from "@/lib/market/calendar";
import { loadCalendar } from "@/lib/jobs/trading";

const START_EQUITY = 100_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const IST = "Asia/Kolkata";
const usd = (n: number | null | undefined) => (n === null || n === undefined ? "n/a" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pc = (n: number | null | undefined) => (n === null || n === undefined ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`);
const istDate = (d: Date) => d.toLocaleDateString("en-GB", { timeZone: IST, day: "numeric", month: "short", year: "numeric" });
const istTime = (d: Date) => d.toLocaleString("en-GB", { timeZone: IST, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
const FOOT = "Paper trading exercise. Nothing here is investment advice.";

export function subjectFor(tradingDate: string, start: string, end: string, tradingDays?: readonly string[]): string {
  const d = new Date(`${tradingDate}T12:00:00Z`);
  // With the trading calendar the count skips weekends; without it (tests, no calendar) it falls back to calendar days.
  const dayNo = tradingDays ? tradingDays.filter((x) => x >= start && x <= tradingDate).length : Math.round((d.getTime() - new Date(`${start}T12:00:00Z`).getTime()) / DAY_MS) + 1;
  const total = tradingDays ? tradingDays.filter((x) => x >= start && x <= end).length : 5;
  const tag = tradingDate >= start && tradingDate <= end ? `Day ${dayNo} of ${total}` : "Extra day";
  return `Anchorline Pilot: Daily Report, ${istDate(d)} (${tag})`;
}

const tradeLine = (t: typeof trades.$inferSelect) => {
  const snap = t.risk_snapshot as { newsUrl?: string } | null;
  return `- ${t.ticker}: ${t.entry_qty ?? "?"} shares${t.entry_price ? ` at ${usd(t.entry_price)}` : ""}. Reason: ${(t.entry_reason ?? "").slice(0, 400)}${snap?.newsUrl ? ` Source: ${snap.newsUrl}` : ""}`;
};

export async function buildDailyReport(db: Db, x: { tradingDate: string; now: Date; pilotStart: string; pilotEnd: string; tradingDays?: readonly string[] }): Promise<OutgoingEmail> {
  const { tradingDate, now } = x;
  const since = (await db.select({ at: emails.sent_at }).from(emails).where(and(eq(emails.category, "daily_report"), sql`${emails.sent_at} IS NOT NULL`)).orderBy(desc(emails.sent_at)).limit(1))[0]?.at ?? new Date(0);
  const snaps = await db.select().from(portfolio_snapshots).where(sql`${portfolio_snapshots.trading_date} IS NOT NULL`).orderBy(desc(portfolio_snapshots.taken_at)).limit(40);
  const last = snaps[0], prevDay = snaps.find((s) => last && s.trading_date !== last.trading_date);
  const all = await db.select().from(trades);
  const completed = all.filter((t) => t.status === "closed").length;
  const open = all.filter((t) => ["open", "closing", "submitted"].includes(t.status));
  const planned = all.filter((t) => t.status === "planned");
  const L: string[] = [];
  const h = (s: string) => L.push("", s.toUpperCase(), "");

  h("1. Headline");
  if (last) {
    const total = ((last.equity - START_EQUITY) / START_EQUITY) * 100;
    L.push(`Portfolio value: ${usd(last.equity)} (as of ${istTime(last.taken_at)} IST)`, `Day change: ${prevDay ? pc(((last.equity - prevDay.equity) / prevDay.equity) * 100) : "n/a (first day)"}`,
      `Total return: ${pc(total)}`, `Cash: ${((last.cash / last.equity) * 100).toFixed(1)}% of the portfolio`);
  } else L.push("No portfolio figures yet: no trades have happened yet and no snapshot has been taken.");
  L.push(`Completed trades: ${completed} of 20`);

  h("2. What happened in the last session");
  const lastDay = last?.trading_date ?? null;
  const acted = all.filter((t) => lastDay && ((t.entry_at && tradingDateNY(t.entry_at) === lastDay) || (t.exit_at && tradingDateNY(t.exit_at) === lastDay)));
  if (acted.length === 0) L.push("No buys or sells in the last session.");
  for (const t of acted) {
    if (t.exit_at && tradingDateNY(t.exit_at) === lastDay) L.push(`- SOLD ${t.ticker}: ${usd(t.exit_price)}, result ${usd(t.pnl_usd)} (${pc(t.pnl_pct)}). Why: ${t.exit_reason_text ?? t.exit_reason_code ?? "n/a"}`);
    else L.push(`- BOUGHT ${tradeLine(t).slice(2)}`);
  }

  h("3. Plan for tonight");
  if (planned.length) for (const t of planned) L.push(tradeLine(t));
  else {
    const [cy] = await db.select().from(cycles).where(and(eq(cycles.trading_date, tradingDate), eq(cycles.round, 1)));
    const blocked = cy ? await db.select({ t: risk_events.ticker, r: risk_events.rule_id, d: risk_events.detail }).from(risk_events).where(eq(risk_events.cycle_id, cy.id)).limit(6) : [];
    L.push(`No trades planned today, because ${cy?.quiet_reason ? cy.quiet_reason.replace(/_/g, " ") : cy ? "no candidate passed every check" : "the decision cycle has not run"}.`);
    for (const b of blocked) L.push(`  - ${b.t ?? "item"}: ${b.r.replace(/_/g, " ")} (${(b.d ?? "").slice(0, 120)})`);
  }
  const due = open.filter((t) => t.exit_deadline_date && t.exit_deadline_date <= tradingDate);
  if (due.length) L.push(`Sells due: ${due.map((t) => t.ticker).join(", ")} (deadline reached).`);

  h("4. Open positions");
  if (open.length === 0) L.push("None.");
  for (const t of open) L.push(`- ${t.ticker}: ${t.entry_qty ?? "?"} shares, bought at ${usd(t.entry_price)}, sell by ${t.exit_deadline_date ?? "n/a"}, status ${t.status}`);

  h("5. Rules in force");
  const rv = await db.select().from(rule_versions).orderBy(desc(rule_versions.effective_from), desc(rule_versions.id));
  const cur = rv[0];
  if (cur) {
    const p = cur.params as Record<string, unknown>;
    L.push(`Version ${cur.id}: largest position ${p.hard_cap_pct}%, hold up to ${p.max_hold_trading_days} trading days, cash reserve ${p.cash_reserve_pct}%, stop-loss ${p.stop_loss_pct}%, up to ${p.max_open_positions} open positions.${p.new_entries_paused ? " NEW BUYS ARE PAUSED." : ""}`);
    const changed = rv.filter((r) => r.effective_from > since && r.created_by === "email");
    for (const r of changed) L.push(`*** CHANGED since the last report: ${r.note ?? "rule change"} (${istTime(r.effective_from)} IST)`);
  }

  h("6. Emails received");
  const inbound = await db.select().from(emails).where(and(eq(emails.direction, "inbound"), gt(emails.received_at, since)));
  const by = (v: string) => inbound.filter((e) => e.verification === v).length;
  L.push(`${inbound.length} received. ${by("verified") + by("weakly_verified")} from you, ${by("other_sender")} from other senders (not read), ${by("failed")} failed sender checks and were not applied${by("failed") ? " (please resend if it was you)" : ""}.`);
  const weak = inbound.filter((e) => e.verification === "weakly_verified").length;
  if (weak) L.push(`  - ${weak} email(s) from you had no full authentication results and were accepted as weakly verified.`);
  const pend = await db.select().from(pending_confirmations).where(eq(pending_confirmations.status, "pending"));
  for (const c of pend) L.push(`WAITING FOR YOUR ANSWER ${c.ref_code}: ${(c.patch as { text?: string })?.text ?? c.kind}. Closes ${istTime(c.closes_at ?? now)} IST if unanswered.`);
  const recent = await db.select().from(pending_confirmations).where(and(inArray(pending_confirmations.status, ["accepted", "declined", "expired", "superseded"]), gt(pending_confirmations.resolved_at, since)));
  for (const c of recent) L.push(`${c.ref_code}: ${c.status}.`);
  const reqs = await db.select().from(pending_confirmations).where(and(eq(pending_confirmations.kind, "trade_request"), eq(pending_confirmations.status, "accepted")));
  for (const c of reqs) L.push(`Trade request ${c.ref_code} (${c.ticker}): ${c.used_cycle_id ? "watched at a decision cycle; see section 3 for whether a trade was planned." : "will be watched at the next decision cycle."}`);

  h("7. Source trust changes");
  const th = await db.select({ h: source_trust_history, s: sources.name }).from(source_trust_history).innerJoin(sources, eq(source_trust_history.source_id, sources.id)).where(gt(source_trust_history.at, since));
  if (!th.length) L.push("No changes: no trades closed since the last report.");
  for (const r of th) L.push(`- ${r.s}: ${r.h.old.toFixed(3)} to ${r.h.new.toFixed(3)} (${r.h.reason})`);

  h("8. Running cost");
  const [{ c: cost, n }] = await db.select({ c: sql<number>`coalesce(sum(${llm_calls.cost_usd}),0)::float`, n: sql<number>`count(*)::int` }).from(llm_calls).where(gte(llm_calls.at, new Date(`${tradingDate}T00:00:00Z`)));
  const [{ t: total }] = await db.select({ t: sql<number>`coalesce(sum(${llm_calls.cost_usd}),0)::float` }).from(llm_calls);
  L.push(`AI today: ${n} calls, about ${usd(cost)} (estimate). AI total: about ${usd(total)}.`);

  h("9. Problems");
  const failed = await db.select().from(job_runs).where(and(eq(job_runs.trading_date, tradingDate), eq(job_runs.status, "failed")));
  const [cy2] = await db.select().from(cycles).where(and(eq(cycles.trading_date, tradingDate), eq(cycles.round, 1)));
  const probs = [...failed.map((j) => `Job ${j.job_name} failed: ${(j.error ?? "see logs").slice(0, 120)}`), ...(cy2?.stage === "failed" ? [`Decision cycle failed: ${cy2.quiet_reason ?? "unknown"}. No new buys were made.`] : [])];
  L.push(...(probs.length ? probs.map((p) => `- ${p}`) : ["None."]));
  L.push("", FOOT);
  const text = L.join("\n").trim();
  const html = `<html><body style="font-family:Arial,sans-serif;max-width:680px;white-space:pre-wrap;line-height:1.45">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</body></html>`;
  return { to: "report", subject: subjectFor(tradingDate, x.pilotStart, x.pilotEnd, x.tradingDays), text, html };
}

/** Stores the report as a queued outbound row (one per day). sendQueued sends it; email-intake retries every 5 minutes. */
export async function queueDailyReport(deps: JobDeps, tradingDate: string, now: Date): Promise<boolean> {
  const exists = await deps.db.select().from(emails).where(and(eq(emails.category, "daily_report"), eq(emails.trading_date, tradingDate))).limit(1);
  if (exists.length) return false;
  const tradingDays = (await loadCalendar(deps, now).catch(() => [])).map((d) => d.date);
  const r = await buildDailyReport(deps.db, { tradingDate, now, pilotStart: deps.env.PILOT_START_DATE ?? tradingDate, pilotEnd: deps.env.PILOT_END_DATE ?? tradingDate, tradingDays: tradingDays.length ? tradingDays : undefined });
  await queueMail(deps.db, { key: `report-${tradingDate}`, to: "report", subject: r.subject, text: r.text, category: "daily_report", at: now, tradingDate });
  return true;
}

export async function buildWrapUp(db: Db, now: Date): Promise<OutgoingEmail> {
  const all = await db.select().from(trades).where(eq(trades.status, "closed")).orderBy(asc(trades.exit_at));
  const last = (await db.select().from(portfolio_snapshots).orderBy(desc(portfolio_snapshots.taken_at)).limit(1))[0];
  const wins = all.filter((t) => (t.pnl_usd ?? 0) > 0).length;
  const th = await db.select({ h: source_trust_history, s: sources.name }).from(source_trust_history).innerJoin(sources, eq(source_trust_history.source_id, sources.id)).orderBy(asc(source_trust_history.at));
  const L = [`Final result: ${last ? `${usd(last.equity)}, total return ${pc(((last.equity - START_EQUITY) / START_EQUITY) * 100)}` : "n/a"}`, `Completed trades: ${all.length} of 20. Winners: ${wins}.`, "", "ALL COMPLETED TRADES", ""];
  for (const t of all) L.push(`- ${t.ticker}: ${usd(t.pnl_usd)} (${pc(t.pnl_pct)}). Bought for: ${(t.entry_reason ?? "").slice(0, 200)} Sold: ${t.exit_reason_text ?? t.exit_reason_code ?? "n/a"}`);
  L.push("", "WHAT THE SYSTEM LEARNED (source trust)", "");
  if (!th.length) L.push("No source trust changes.");
  for (const r of th) L.push(`- ${r.s}: ${r.h.old.toFixed(3)} to ${r.h.new.toFixed(3)} (${r.h.reason})`);
  L.push("", FOOT);
  return { to: "report", subject: `Anchorline Pilot: Final wrap-up (${istDate(now)})`, text: L.join("\n") };
}

/** E7: one wrap-up, ever (deterministic message id). */
export async function sendWrapUp(deps: JobDeps, now: Date): Promise<void> {
  const r = await buildWrapUp(deps.db, now);
  await queueMail(deps.db, { key: "wrapup", to: "report", subject: r.subject, text: r.text, category: "wrap_up", at: now });
}
