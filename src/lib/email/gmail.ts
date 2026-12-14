// Real mailer: Nodemailer (SMTP send) and ImapFlow (read-only inbox) with the system Gmail App Password (CLAUDE.md safeguards).
// The mailbox is opened read-only: no flags, moves or deletes. The password is read from env and never logged.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import nodemailer from "nodemailer";
import type { Env } from "@/lib/config/env";
import type { Envelope, Mailer, OutgoingEmail } from "./types";
import { parseAuthResults } from "./verify";


/** Text of the newest message only: drops quoted earlier mail and signatures (best effort; the AI treats it as data). */
export function newTextOf(text: string): string {
  const lines = text.replace(/\r/g, "").split("\n");
  const cut = lines.findIndex((l) => /^On .+ wrote:$/i.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l.trim()) || /^>/.test(l.trim()) || l.trim() === "-- ");
  return (cut === -1 ? lines : lines.slice(0, cut)).join("\n").trim().slice(0, 4000);
}

/** While REPORT_TO_EMAIL_TEST is set, everything meant for Karthik's group goes there instead. Remove it to go live. */
export function recipients(env: Env) {
  const test = env.REPORT_TO_EMAIL_TEST;
  return { report: test ?? env.REPORT_TO_EMAIL, karthik: test ?? env.KARTHIK_SENDER_EMAIL, admin: env.ADMIN_ALERT_EMAIL } as const;
}

export function createGmailMailer(env: Env): Mailer {
  const user = env.SYSTEM_EMAIL_ADDRESS, pass = env.SYSTEM_EMAIL_APP_PASSWORD;
  if (!user || !pass || !env.SMTP_HOST || !env.IMAP_HOST) throw new Error("Mail settings are incomplete.");
  const to = recipients(env);
  const imap = () => new ImapFlow({ host: env.IMAP_HOST!, port: env.IMAP_PORT ?? 993, secure: true, auth: { user, pass }, logger: false });
  return {
    async send(msg: OutgoingEmail) {
      const addr = to[msg.to];
      if (!addr) throw new Error(`No address configured for ${msg.to}.`);
      const t = nodemailer.createTransport({ host: env.SMTP_HOST, port: env.SMTP_PORT ?? 465, secure: (env.SMTP_PORT ?? 465) === 465, auth: { user, pass } });
      const r = await t.sendMail({ from: user, to: addr, subject: msg.subject, text: msg.text, html: msg.html, inReplyTo: msg.inReplyTo, references: msg.references });
      return { messageId: r.messageId };
    },
    async listNewEnvelopes(afterUid, notBefore, max) {
      const c = imap();
      await c.connect();
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      const out: Envelope[] = [];
      try {
        // search by date first, so an old mailbox is never scanned from message 1 (security S-M5)
        const found = (await c.search({ since: new Date(notBefore.getTime() - 24 * 3600_000) }, { uid: true })) || [];
        const uids = found.filter((u) => u > afterUid);
        if (uids.length === 0) return out;
        for await (const m of c.fetch(uids.join(","), { uid: true, envelope: true, internalDate: true, headers: ["authentication-results", "auto-submitted", "reply-to", "references"] }, { uid: true })) {
          if (m.uid <= afterUid) continue; // "n:*" always returns the last message
          const received = new Date(m.internalDate as Date);
          if (received < notBefore) continue; // mail from before setup is never read
          const parsed = await simpleParser(m.headers as Buffer);
          const raw = parsed.headers.get("authentication-results");
          const hs = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((x) => (typeof x === "string" ? x : String((x as { text?: string }).text ?? "")));
          out.push({
            uid: m.uid, messageId: m.envelope?.messageId ?? `<uid-${m.uid}@unknown>`, inReplyTo: m.envelope?.inReplyTo || undefined,
            references: String(parsed.headers.get("references") ?? "").split(/\s+/).filter(Boolean),
            fromAddress: (m.envelope?.from?.length ?? 0) > 1 ? "multiple-from@invalid" : (m.envelope?.from?.[0]?.address ?? ""), // two From addresses are never Karthik replyTo: m.envelope?.replyTo?.[0]?.address || undefined,
            subject: m.envelope?.subject ?? "", receivedAt: received,
            auth: parseAuthResults(hs, env.KARTHIK_SENDER_EMAIL ?? ""),
            autoSubmitted: !!parsed.headers.get("auto-submitted") && String(parsed.headers.get("auto-submitted")).toLowerCase() !== "no",
          });
          if (out.length >= max) break;
        }
      } finally { lock.release(); await c.logout(); }
      return out;
    },
    async fetchNewText(uid) {
      const c = imap();
      await c.connect();
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        const d = await c.download(String(uid), undefined, { uid: true });
        if (!d.content) return "";
        const p = await simpleParser(d.content);
        return newTextOf(p.text ?? "");
      } finally { lock.release(); await c.logout(); }
    },
  };
}
