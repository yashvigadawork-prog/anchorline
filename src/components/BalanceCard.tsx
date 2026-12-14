import { money } from "@/lib/dashboard/format";
import { Spark } from "./charts";
import { Delta } from "./StatCard";

/** The bank-card style hero: value, gain or loss, and the trend so far. */
export function BalanceCard({ label, value, usd, pct, note, trend, className }: {
  label: string; value: number; usd?: number | null; pct?: number | null; note?: React.ReactNode; trend?: number[]; className?: string;
}) {
  return (
    <div className={`card-deep rise @container flex flex-col justify-between gap-4 ${className ?? ""}`}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="!font-sans text-sm font-semibold !tracking-normal text-muted">{label}</h3>
        <span className="rounded-full bg-lime px-3 py-1 text-xs font-bold text-lime-ink">Paper money</span>
      </div>
      <div>
        <p className="display num whitespace-nowrap text-[length:clamp(1.75rem,12cqw,3.5rem)] font-semibold leading-none">{money(value)}</p>
        <p className="mt-2 text-lg">{pct == null ? <span className="text-muted">Not started</span> : <Delta usd={usd} pct={pct} />}</p>
        {note && <p className="mt-1 text-sm text-muted">{note}</p>}
      </div>
      {trend && <Spark values={trend} />}
    </div>
  );
}
