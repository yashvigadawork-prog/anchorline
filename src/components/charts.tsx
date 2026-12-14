// Small server-rendered charts. Each one states its numbers in text, so no information is colour or shape only.
import type { DayResult } from "@/lib/dashboard/metrics";
import { signedMoney } from "@/lib/dashboard/format";

export type Slice = { label: string; value: number; color: string };
export const SHADES = ["var(--brand)", "var(--lime)", "#a98bff", "var(--spy)", "#2fb6c9", "#e58bd0"];

/** Ring split into slices with a legend. With no data it shows an empty ring and says so. */
export function Donut({ slices, center, sub, empty, format = String }: { slices: Slice[]; center: React.ReactNode; sub?: string; empty?: string; format?: (n: number) => string }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  let at = 0;
  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="relative h-36 w-36 flex-none">
        <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90" aria-hidden="true">
          <circle cx="21" cy="21" r="15.915" fill="none" stroke="var(--surface-2)" strokeWidth="5" />
          {total > 0 && slices.filter((s) => s.value > 0).map((s) => {
            const len = (s.value / total) * 100, offset = -at;
            at += len;
            return <circle key={s.label} className="sweep" cx="21" cy="21" r="15.915" fill="none" stroke={s.color} strokeWidth="5" strokeDasharray={`${len} ${100 - len}`} strokeDashoffset={offset} />;
          })}
        </svg>
        <div className="absolute inset-0 grid place-content-center text-center">
          <span className="display num text-2xl font-semibold">{center}</span>
          {sub && <span className="text-xs text-muted">{sub}</span>}
        </div>
      </div>
      {total === 0 ? <p className="max-w-[14rem] text-sm text-muted">{empty ?? "Nothing to show yet."}</p> : (
        <ul className="space-y-1 text-sm">
          {slices.map((s) => (
            <li key={s.label} className="flex items-center gap-2">
              <span className="h-3 w-3 flex-none rounded" style={{ background: s.color }} aria-hidden="true" />
              <span>{s.label}: <strong className="num">{format(s.value)}</strong></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Horizontal bar rows: label, bar, value. `max` draws the bar against a limit instead of the largest row. */
export function BarRows({ rows, empty, max }: { rows: { label: string; value: number; text?: string; color?: string; max?: number }[]; empty: string; max?: number }) {
  if (rows.length === 0) return <p className="rounded-2xl border border-dashed border-line p-4 text-muted">{empty}</p>;
  const top = max ?? Math.max(...rows.map((r) => Math.abs(r.value)), 0);
  return (
    <ul className="space-y-3">
      {rows.map((r, i) => {
        const of = r.max ?? top;
        return (
          <li key={r.label}>
            <div className="flex justify-between gap-3 text-sm"><span>{r.label}</span><span className="num flex-none font-semibold">{r.text ?? r.value}</span></div>
            <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
              <div className="grow-x h-full rounded-full" style={{ width: `${of > 0 ? Math.min(100, (Math.abs(r.value) / of) * 100) : 0}%`, background: r.color ?? "var(--brand)", "--i": i } as React.CSSProperties} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Up and down bars around a zero line, one per day. */
export function DayBars({ days }: { days: DayResult[] }) {
  const shown = days.filter((d) => d.change != null).slice(-20);
  if (shown.length === 0) return <p className="rounded-2xl border border-dashed border-line p-4 text-muted">Daily gains and losses appear after the second trading day.</p>;
  const top = Math.max(...shown.map((d) => Math.abs(d.change!)), 1);
  const best = Math.max(...shown.map((d) => d.change!)), worst = Math.min(...shown.map((d) => d.change!));
  return (
    <figure>
      <div className="flex h-40 items-stretch gap-1" role="img" aria-label={`Daily results for ${shown.length} days. Best ${signedMoney(best)}, worst ${signedMoney(worst)}.`}>
        {shown.map((d, i) => {
          const h = `${(Math.abs(d.change!) / top) * 100}%`, up = d.change! >= 0;
          return (
            <div key={d.date} className="flex max-w-10 flex-1 flex-col" title={`${d.date}: ${signedMoney(d.change!)}`}>
              <div className="flex flex-1 items-end border-b border-line">{up && <div className="grow-y w-full rounded-t-md bg-[var(--gain)]" style={{ height: h, "--i": i } as React.CSSProperties} />}</div>
              <div className="flex-1">{!up && <div className="w-full rounded-b-md bg-[var(--loss)]" style={{ height: h }} />}</div>
            </div>
          );
        })}
      </div>
      <figcaption className="mt-2 text-sm text-muted">Best day {signedMoney(best)}, worst day {signedMoney(worst)}.</figcaption>
    </figure>
  );
}

/** "+$450", "-$1.2k": short enough for a calendar cell; the full figure is in the hover text. */
export const compactMoney = (n: number) =>
  `${n > 0 ? "+" : n < 0 ? "-" : ""}$${Math.abs(n) >= 1000 ? `${(Math.abs(n) / 1000).toFixed(1)}k` : Math.round(Math.abs(n))}`;

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

/** A month of weekdays with each day's result and the number of trades bought. `month` is "YYYY-MM". */
export function PnlCalendar({ month, days }: { month: string; days: DayResult[] }) {
  const [y, m] = month.split("-").map(Number);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = WEEK.indexOf(WEEKDAY.format(new Date(Date.UTC(y, m - 1, 1)))); // blank cells before the 1st, Monday first
  const cells = [...Array<number>(lead).fill(0), ...Array.from({ length: last }, (_, i) => i + 1)];
  const total = days.filter((d) => d.date.startsWith(month)).reduce((a, d) => a + (d.change ?? 0), 0);
  return (
    <div>
      <p className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <span className="display text-lg font-semibold">{MONTH.format(new Date(Date.UTC(y, m - 1, 1)))}</span>
        <span className="text-sm text-muted">Month so far: <strong className={`num ${total > 0 ? "text-[var(--gain)]" : total < 0 ? "text-[var(--loss)]" : "text-ink"}`}>{signedMoney(total)}</strong></span>
      </p>
      <ul className="grid grid-cols-7 gap-1 sm:gap-1.5">
        {WEEK.map((d) => <li key={d} aria-hidden="true" className="text-center text-xs font-semibold text-muted">{d}</li>)}
        {cells.map((n, i) => {
          if (n === 0) return <li key={`x${i}`} aria-hidden="true" />;
          const d = byDate.get(`${month}-${String(n).padStart(2, "0")}`);
          const c = d?.change;
          const tint = c == null || Math.round(c * 100) === 0 ? undefined : `color-mix(in srgb, var(--${c > 0 ? "gain" : "loss"}) 24%, var(--surface))`;
          return (
            <li key={n} className={`rise flex min-h-14 min-w-0 flex-col justify-between rounded-xl p-0.5 text-[0.625rem] sm:text-xs sm:min-h-[4.5rem] sm:p-2 ${d ? "bg-surface-2" : "border border-dashed border-line"}`}
              style={{ background: tint, "--i": Math.floor(i / 7) } as React.CSSProperties}>
              <span className="num text-muted">{n}</span>
              {c != null && <span className={`num truncate font-semibold ${c > 0 ? "text-[var(--gain)]" : c < 0 ? "text-[var(--loss)]" : ""}`} title={signedMoney(c)}><span className="sm:hidden">{compactMoney(c).replace("$", "")}</span><span className="hidden sm:inline">{compactMoney(c)}</span><span className="sr-only"> ({signedMoney(c)})</span></span>}
              {!!d?.trades && <span className="truncate text-accent">{d.trades} buy{d.trades > 1 ? "s" : ""}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A tiny trend line for the balance card. Decorative: the number beside it carries the information. */
export function Spark({ values }: { values: number[] }) {
  if (values.length < 2) return (
    <svg viewBox="0 0 300 60" preserveAspectRatio="none" className="h-14 w-full" aria-hidden="true">
      <path d="M0 48 40 40l45 6 50-18 45 8 60-24 60 4" fill="none" stroke="currentColor" opacity="0.3" strokeWidth="2" strokeDasharray="5 6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
  const min = Math.min(...values), span = Math.max(...values) - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 300).toFixed(1)},${(56 - ((v - min) / span) * 52).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 300 60" preserveAspectRatio="none" className="wipe h-14 w-full" aria-hidden="true">
      <polygon points={`0,60 ${pts} 300,60`} fill="var(--brand)" opacity="0.28" />
      <polyline points={pts} fill="none" stroke="var(--lime)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
