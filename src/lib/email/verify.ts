// Sender check (spec 11.2). Pure. The address must equal KARTHIK_SENDER_EMAIL exactly; Reply-To may not point elsewhere;
// a failed SPF, DKIM or DMARC refuses the mail; missing or neutral results with an exact address are "weakly_verified".
import type { AuthVerdict, Envelope } from "./types";

export type SenderVerdict = "verified" | "weakly_verified" | "failed" | "other_sender";

export function checkSender(e: Envelope, karthik: string): { verdict: SenderVerdict; reason: string } {
  const want = karthik.trim().toLowerCase();
  if (!want || e.fromAddress.trim().toLowerCase() !== want) return { verdict: "other_sender", reason: "address is not the verified address" };
  if (e.replyTo && e.replyTo.trim().toLowerCase() !== want) return { verdict: "failed", reason: "reply-to points elsewhere" };
  const { spf, dkim, dmarc } = e.auth;
  if (spf === "fail" || dkim === "fail" || dmarc === "fail") return { verdict: "failed", reason: "authentication failed" };
  if (dmarc === "pass" || (spf === "pass" && dkim === "pass")) return { verdict: "verified", reason: "authentication passed" };
  return { verdict: "weakly_verified", reason: "authentication results missing or neutral" };
}

// ---- Authentication-Results reading (security review S-H1) ----
const strip = (s: string): string => {
  let out = s.replace(/"(?:[^"\\]|\\.)*"/g, " "); // quoted strings can hide fake results
  for (let i = 0; i < 5 && out.includes("("); i++) out = out.replace(/\([^()]*\)/g, " "); // comments
  return out;
};
const aligned = (domain: string | undefined, want: string): boolean => !!domain && (domain === want || domain.endsWith(`.${want}`));

/**
 * Reads results from the FIRST Authentication-Results header only, and only when Gmail (mx.google.com) wrote it: headers added by the
 * sender sit lower down and are ignored. A pass counts only when it names Karthik's own domain. Everything else is "none" or "neutral".
 */
export function parseAuthResults(headers: string[], karthikEmail: string): { spf: AuthVerdict; dkim: AuthVerdict; dmarc: AuthVerdict } {
  const none = { spf: "none", dkim: "none", dmarc: "none" } as const;
  const want = karthikEmail.split("@")[1]?.trim().toLowerCase();
  const first = headers[0];
  if (!want || !first || !/^\s*mx\.google\.com\b/i.test(first)) return { ...none };
  const out: Record<"spf" | "dkim" | "dmarc", AuthVerdict> = { spf: "none", dkim: "none", dmarc: "none" };
  for (const part of strip(first).split(";")) {
    const m = /^\s*(spf|dkim|dmarc)\s*=\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b([\s\S]*)$/i.exec(part);
    if (!m) continue;
    const k = m[1].toLowerCase() as "spf" | "dkim" | "dmarc", r = m[2].toLowerCase(), rest = m[3];
    const dom = (k === "dkim" ? /header\.(?:d|i)=@?([^\s;]+)/i : k === "spf" ? /smtp\.(?:mailfrom|helo)=(?:[^\s@;]*@)?([^\s;]+)/i : /header\.from=([^\s;]+)/i).exec(rest)?.[1]?.toLowerCase();
    const v: AuthVerdict = r === "pass" ? (aligned(dom, want) ? "pass" : "neutral") : r === "fail" || r === "permerror" ? "fail" : r === "none" ? "none" : "neutral";
    if (out[k] === "pass") continue; // one aligned pass is enough
    if (v === "pass" || out[k] === "none" || (v === "fail" && out[k] !== "fail")) out[k] = v;
  }
  return out;
}
