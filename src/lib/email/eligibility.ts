import { loadEnv } from "@/lib/config/env";

// CLAUDE.md "System mailbox": mail received before MAIL_IGNORE_BEFORE is never read, stored or sent to AI.

/** True only when the message arrived at or after the cutoff. No valid cutoff means nothing is eligible. */
export function isMailEligible(receivedAt: Date, ignoreBefore: Date | null): boolean {
  if (ignoreBefore === null || Number.isNaN(ignoreBefore.getTime())) return false;
  if (Number.isNaN(receivedAt.getTime())) return false;
  return receivedAt.getTime() >= ignoreBefore.getTime();
}

/** Reads MAIL_IGNORE_BEFORE (ISO time with Z or an offset). Blank, missing or invalid gives null (safe default). */
export function parseMailIgnoreBefore(source: Record<string, string | undefined> = process.env): Date | null {
  try {
    const v = loadEnv({ MAIL_IGNORE_BEFORE: source.MAIL_IGNORE_BEFORE }).MAIL_IGNORE_BEFORE;
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}
