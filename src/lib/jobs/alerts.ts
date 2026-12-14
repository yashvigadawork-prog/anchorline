// Admin alerts are queued as outbound emails rows (ARCHITECTURE 14.0 E4); email-intake sends them.
// One alert per key per day (deterministic message_id). Never throws, never carries secrets or addresses.
import { redact } from "@/lib/config/env";
import { emails } from "@/lib/db/schema";
import type { DbOrTx } from "@/lib/state/types";

const MAX_TEXT = 2000;

export async function queueAlert(db: DbOrTx, a: { key: string; subject: string; text: string; at: Date }): Promise<void> {
  try {
    const day = a.at.toISOString().slice(0, 10);
    const key = a.key.replace(/[^a-z0-9_-]/gi, "-").slice(0, 60);
    await db.insert(emails).values({
      direction: "outbound", message_id: `<alert-${key}-${day}@anchorline.local>`, to_addr: "admin",
      subject: redact(a.subject).slice(0, 200), body: redact(a.text).slice(0, MAX_TEXT),
      received_at: a.at, sent_at: null, category: "admin_alert",
    }).onConflictDoNothing();
  } catch (err) {
    console.error(JSON.stringify({ event: "alert_queue_failed", error: err instanceof Error ? err.name : "unknown" }));
  }
}
