// email-intake every 5 minutes (ARCHITECTURE 14.6): send queued mail -> read the inbox -> reminders -> send replies.
// Also retries an unsent daily report every run until 7:55 pm IST (14:25 UTC), then alerts the admin (Y1).
import { and, eq, sql } from "drizzle-orm";
import { emails } from "@/lib/db/schema";
import { queueAlert } from "../alerts";
import type { JobHandler } from "../context";
import { runConfirmationTimers } from "@/lib/email/confirm";
import { processInbox, sendQueued } from "@/lib/email/intake";
import { queueDailyReport } from "@/lib/reports/daily";

export const emailIntakeHandler: JobHandler = async (run, deps) => {
  const { db, clock } = deps;
  const now = clock.now();
  const mins = now.getUTCHours() * 60 + now.getUTCMinutes();
  let before = await sendQueued(deps, now);
  const intake = await processInbox(deps, now);
  const timers = await runConfirmationTimers(deps, now);
  if (run.isTradingDay && mins >= 13 * 60 + 30) await queueDailyReport(deps, run.tradingDate, now); // a missed send-report is made up here
  const after = await sendQueued(deps, now);
  before += after;
  if (mins > 14 * 60 + 25 && mins < 16 * 60) {
    const [late] = await db.select({ n: sql<number>`count(*)::int` }).from(emails).where(and(eq(emails.category, "daily_report"), eq(emails.trading_date, run.tradingDate), sql`${emails.sent_at} IS NULL`));
    if (late.n > 0) await queueAlert(db, { key: "report-unsent", subject: "The daily report was not sent by 7:55 pm IST", text: "Sending failed after repeated tries. Check the mail settings.", at: now });
  }
  return { status: "succeeded", detail: { sent: before, read: intake.read, applied: intake.applied, pending: intake.pending, refused: intake.refused, otherSenders: intake.otherSenders, reminders: timers.reminders, closed: timers.closed } };
};
