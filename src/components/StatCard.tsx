import { signedMoney, signedPct, tone } from "@/lib/dashboard/format";
import { Icon, type IconName } from "./Icon";

export const toneClass = (n: number | null | undefined) =>
  ({ gain: "text-[var(--gain)]", loss: "text-[var(--loss)]", flat: "" })[tone(n)];

/** Value with its sign, arrow and colour together (never colour alone). */
export function Delta({ usd, pct }: { usd?: number | null; pct?: number | null }) {
  const ref = usd ?? pct;
  if (ref == null) return <span className="font-sans text-base font-medium text-muted">Not started</span>;
  const word = tone(ref) === "gain" ? "gain" : tone(ref) === "loss" ? "loss" : "no change";
  return (
    <span className={`num ${toneClass(ref)}`}>
      {usd != null && signedMoney(usd)}{usd != null && pct != null && " "}
      {pct != null && (usd == null ? `${tone(pct) === "gain" ? "▲ " : tone(pct) === "loss" ? "▼ " : ""}${signedPct(pct)}` : `(${signedPct(pct)})`)}
      <span className="sr-only"> {word}</span>
    </span>
  );
}

export function StatCard({ label, children, note, big, wide, title, icon, i }: {
  label: string; children: React.ReactNode; note?: React.ReactNode; big?: boolean; wide?: boolean; title?: string; icon?: IconName; i?: number;
}) {
  return (
    <div className={`tile rise @container ${wide ? "col-span-2 sm:col-span-1" : ""}`} style={{ "--i": i ?? 0 } as React.CSSProperties}>
      <h3 className="flex items-start justify-between gap-2 !font-sans text-sm font-semibold !tracking-normal text-muted" title={title}>
        {label}
        {icon && <Icon name={icon} size={18} className="text-accent" />}
      </h3>
      <p className={`display num mt-2 whitespace-nowrap font-semibold ${big ? "text-[length:clamp(1.25rem,12cqw,2.5rem)] leading-tight" : "text-[length:clamp(1rem,11cqw,1.5rem)]"}`}>{children}</p>
      {note && <p className="mt-2 text-sm text-muted">{note}</p>}
    </div>
  );
}
