import { EXIT_WORDS, isoDay, money } from "@/lib/dashboard/format";
import { todaySummary } from "@/lib/dashboard/metrics";
import type { SectionData } from "@/lib/dashboard/sections";
import { Icon, type IconName } from "./Icon";
import { Delta } from "./StatCard";

/** Bought, sold and skipped on the current US trading day, each with its reason. */
export function TodayBox({ data, now }: { data: SectionData<"today">; now: Date }) {
  const t = todaySummary(data.trades, data.skipped, data.cycles, now);
  const column = (icon: IconName, title: string, items: React.ReactNode[], none: string) => (
    <div className="tile min-w-0">
      <h3 className="flex items-center gap-2 font-semibold"><Icon name={icon} size={18} className="text-accent" />{title}: <span className="num">{items.length}</span></h3>
      {items.length === 0 ? <p className="mt-2 text-sm text-muted">{none}</p> : <ul className="mt-2 space-y-2 text-sm">{items.slice(0, 4)}</ul>}
      {items.length > 4 && <p className="mt-2 text-sm text-muted">and {items.length - 4} more below.</p>}
    </div>
  );
  return (
    <div>
      <p className="mb-3 text-sm text-muted">
        US trading day {isoDay(t.date)}.{" "}
        {t.cycle?.quietReason && t.cycle.approved === 0 ? `No trade was made: ${t.cycle.quietReason}.` : !t.cycle ? "The planning run for this day has not been recorded yet." : ""}
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        {column("swap", "Bought", t.bought.map((x) => <li key={x.code}><strong>{x.ticker}</strong>{x.entryPrice == null ? "" : ` at ${money(x.entryPrice)}`}: {x.entryReason ?? "no reason recorded"}</li>), "Nothing bought.")}
        {column("flag", "Sold", t.sold.map((x) => <li key={x.code}><strong>{x.ticker}</strong>: {x.exitReasonText ?? EXIT_WORDS[x.exitReasonCode ?? ""] ?? "no reason recorded"} {x.pnlUsd != null && <Delta usd={x.pnlUsd} />}</li>), "Nothing sold.")}
        {column("stop", "Skipped", t.skipped.map((x) => <li key={x.id}><strong>{x.ticker}</strong>: {x.reason}</li>), "Nothing skipped.")}
      </div>
    </div>
  );
}
