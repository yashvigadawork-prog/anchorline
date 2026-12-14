// send-report 13:30 UTC (19:00 IST): build the day's report (quiet days too, H8) and send it. email-intake retries every 5 minutes.
import { queueAlert } from "../alerts";
import type { JobHandler } from "../context";
import { queueDailyReport } from "@/lib/reports/daily";
import { sendQueued } from "@/lib/email/intake";

export const sendReportHandler: JobHandler = async (run, deps) => {
  const now = deps.clock.now();
  const made = await queueDailyReport(deps, run.tradingDate, now);
  const sent = await sendQueued(deps, now);
  if (!deps.mailer) await queueAlert(deps.db, { key: "no-mailer", subject: "The daily report could not be sent", text: "Mail settings are missing. The report is saved and will be sent when mail works.", at: now });
  return { status: "succeeded", detail: { reportQueued: made, sent } };
};
