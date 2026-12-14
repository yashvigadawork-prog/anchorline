// Rule auditor (spec 7.5 item 3, ARCHITECTURE 14.4): checks the hard rules against the database and Alpaca after the fact.
// A finding trips the `auditor` brake (new buys stop; sales continue) and queues an alert. The auditor never trades.
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { ReconcileResult } from "@/lib/broker/reconcile";
import type { Db } from "@/lib/db/client";
import { events, news_items, trades } from "@/lib/db/schema";
import { tradingDateNY } from "@/lib/market/calendar";
import type { ActiveRules } from "@/lib/rules/types";
import { loadActiveBrakes, tripBrake } from "./breaker";

export type AuditFinding = { rule: "H2" | "H3" | "H4" | "H5" | "H6"; tradeId: number | null; detail: string };
type Recon = Extract<ReconcileResult, { status: "fresh" }> | null;

export async function auditRules(db: Db, recon: Recon, rules: ActiveRules, now: Date): Promise<AuditFinding[]> {
  const out: AuditFinding[] = [];
  const today = tradingDateNY(now);
  const live = await db.select().from(trades).where(inArray(trades.status, ["submitted", "open", "closing"]));
  for (const t of live) {
    if (t.primary_event_id === null) out.push({ rule: "H2", tradeId: t.id, detail: `${t.ticker} has no news event` });
    else {
      const [row] = await db.select({ url: news_items.url }).from(events).innerJoin(news_items, eq(events.news_item_id, news_items.id)).where(eq(events.id, t.primary_event_id));
      if (!row?.url || !t.entry_reason) out.push({ rule: "H6", tradeId: t.id, detail: `${t.ticker} lacks a written reason or a news link` });
    }
    if (t.exit_deadline_date && today > t.exit_deadline_date && t.status !== "closing") out.push({ rule: "H3", tradeId: t.id, detail: `${t.ticker} held past ${t.exit_deadline_date}` });
  }
  const [unlinked] = await db.select({ id: trades.id }).from(trades).where(and(eq(trades.status, "open"), isNull(trades.entry_reason))).limit(1);
  if (unlinked) out.push({ rule: "H6", tradeId: unlinked.id, detail: "an open trade has no written reason" });
  if (recon) {
    if (recon.account.cash < 0) out.push({ rule: "H5", tradeId: null, detail: "cash is negative" });
    const limit = rules.params.hard_cap_pct;
    for (const p of recon.positions) {
      if (p.side === "long" && recon.account.equity > 0 && (p.marketValue / recon.account.equity) * 100 > limit + 1e-9) {
        out.push({ rule: "H4", tradeId: null, detail: `${p.symbol} is above ${limit}% of equity` });
      }
    }
  }
  return out;
}

/** Trips the auditor brake once for a set of findings. Returns true if it tripped now. */
export async function tripOnFindings(db: Db, findings: AuditFinding[], now: Date): Promise<boolean> {
  if (findings.length === 0) return false;
  if ((await loadActiveBrakes(db)).some((b) => b.brake === "auditor")) return false;
  await tripBrake(db, { brake: "auditor", detail: { rules: [...new Set(findings.map((f) => f.rule))].join(","), first: findings[0].detail }, at: now });
  return true;
}
