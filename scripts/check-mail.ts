// npm run check-mail [send|read]. Real Gmail test. send: one test email to ADMIN_ALERT_EMAIL. read: lists mail since MAIL_IGNORE_BEFORE as
// sender DOMAIN + authentication results + the code's verdict. Never prints subjects, bodies or full addresses. Mailbox is opened read-only.
import { config } from "dotenv";
import { loadEnv } from "../src/lib/config/env";
import { createGmailMailer } from "../src/lib/email/gmail";
import { checkSender } from "../src/lib/email/verify";
import { SystemClock } from "../src/lib/market/clock";

config({ path: ".env.local", quiet: true });
(async () => {
  const env = loadEnv(process.env);
  const mailer = createGmailMailer(env);
  if (process.argv[2] === "send") {
    const r = await mailer.send({ to: "admin", subject: "Anchorline mail test", text: "Test message from the Anchorline system mailbox. No action needed.", html: "<p>Test message from the Anchorline system mailbox. No action needed.</p>" } as never);
    console.log("SEND ok", r.messageId ? "(message id received)" : "");
    return;
  }
  const since = new Date(env.MAIL_IGNORE_BEFORE ?? new SystemClock().now().toISOString());
  const list = await mailer.listNewEnvelopes(0, since, 50);
  console.log(`READ ok: ${list.length} message(s) since setup time`);
  for (const e of list) {
    const v = checkSender(e as never, env.KARTHIK_SENDER_EMAIL ?? "");
    console.log(`  from-domain=${e.fromAddress.split("@")[1]} spf=${e.auth.spf} dkim=${e.auth.dkim} dmarc=${e.auth.dmarc} exact-karthik=${e.fromAddress.toLowerCase() === (env.KARTHIK_SENDER_EMAIL ?? "").toLowerCase()} verdict=${v.verdict}`);
  }
})().catch((e) => { console.error("mail check failed:", String(e instanceof Error ? e.message : e).replace(/[\w.+-]+@[\w.-]+/g, "***").slice(0, 200)); process.exitCode = 1; });
