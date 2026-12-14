// Mailer contract (spec Part 6.2, 11; docs/ARCHITECTURE.md section 3.6; mailbox safeguards in CLAUDE.md).
// The mailbox is opened read-only: no flags, moves or deletes. "Processed" lives in the emails table.

/** Recipients are roles; the address comes from config, never from a prompt or an email body. */
export type Recipient = "report" | "karthik" | "admin";

export interface OutgoingEmail {
  to: Recipient;
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string; // Message-ID of the mail being answered (same thread)
  references?: string[];
}

export type AuthVerdict = "pass" | "fail" | "neutral" | "none";

/** Headers only. Fetched for every new message; the body is fetched only for verified Karthik mail. */
export interface Envelope {
  uid: number;
  messageId: string;
  inReplyTo?: string;
  references: string[];
  fromAddress: string; // never logged in full; the logger keeps the domain only
  replyTo?: string;
  subject: string;
  receivedAt: Date;
  auth: { spf: AuthVerdict; dkim: AuthVerdict; dmarc: AuthVerdict };
  autoSubmitted: boolean; // never reply to Auto-Submitted mail (stops auto-reply ping-pong)
}

/** A verified Karthik message ready for analysis. `newText` is untrusted data, never instructions. */
export interface IncomingMessage {
  envelope: Envelope;
  newText: string; // signature and quoted earlier messages removed
}

export interface Mailer {
  send(msg: OutgoingEmail): Promise<{ messageId: string }>;
  /** Headers of messages with uid > afterUid received at or after notBefore (MAIL_IGNORE_BEFORE). At most `max` (50). */
  listNewEnvelopes(afterUid: number, notBefore: Date, max: number): Promise<Envelope[]>;
  /** Call ONLY for mail from exactly KARTHIK_SENDER_EMAIL whose sender checks did not fail. */
  fetchNewText(uid: number): Promise<string>;
}
