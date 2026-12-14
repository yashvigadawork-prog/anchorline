import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LineChart } from "@/components/LineChart";
import { NewsLink } from "@/components/NewsLink";
import { PageStatus } from "@/components/PageStatus";
import { Section } from "@/components/Section";
import { EmptyState } from "@/components/States";
import { BalanceCard } from "@/components/BalanceCard";
import { Donut } from "@/components/charts";
import { BackLink } from "@/components/BackLink";
import { FamilySwitcher } from "@/components/FamilySwitcher";
import { Icon } from "@/components/Icon";
import { SafetyTiles } from "@/components/SafetyTiles";
import { ist, istDay, money, pct, signedMoney, signedPct } from "@/lib/dashboard/format";

const NUMBERS = Array.from({ length: 14 }, (_, i) => String(i + 1));
// The page must answer 404 for numbers outside 1 to 14, so it reads the number up front and may block on navigation.
export const instant = false;
export const generateStaticParams = () => NUMBERS.map((n) => ({ n }));

export async function generateMetadata({ params }: PageProps<"/family/[n]">): Promise<Metadata> {
  const { n } = await params;
  return { title: `Family ${n} | Anchorline Capital pilot` };
}

export default async function FamilyPage({ params }: PageProps<"/family/[n]">) {
  const { n: raw } = await params;
  if (!NUMBERS.includes(raw)) notFound(); // only exactly 1 to 14 (no "01", no "2abc")
  const n = Number(raw);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <BackLink href="/#families" label="All families" />
        <FamilySwitcher n={n} />
      </div>
      <h1 className="text-[2rem] font-bold leading-tight sm:text-[2.75rem]">Family {n}</h1>
      <p className="inline-block rounded-full bg-lime px-4 py-1 text-sm font-semibold text-lime-ink">Illustrative share, not real data.</p>
      <PageStatus />
      <Section id="value" title={`Family ${n}'s value today`} k="family" arg={n} rows={3} icon="wallet">
        {(f) => {
          if (!f) return <EmptyState>This family page does not exist.</EmptyState>;
          const total = f.holdings.reduce((a, h) => a + h.dollars, 0);
          return (
            <div className="space-y-6">
              <div className="grid gap-3 lg:grid-cols-[1.3fr_1fr]">
                <BalanceCard label={`Family ${n}'s value today`} value={f.value} usd={f.started ? f.gain : null} pct={f.started ? f.gainPct : null}
                  note={f.started ? `Started at ${money(f.startValue)}` : "The pilot starts on 14 Dec 2026."} trend={f.series.map((p) => p.value)} />
                <div className="tile">
                  <h3 className="mb-3 font-semibold">Your share of the pool</h3>
                  <Donut center={`${f.fam.share}%`} sub="yours" format={(v) => `${v}%`}
                    slices={[{ label: "Your family", value: f.fam.share, color: "var(--brand)" }, { label: "Other families", value: 100 - f.fam.share, color: "var(--lime)" }]} />
                </div>
              </div>
              <p className="card-lime display text-xl font-semibold sm:text-2xl">
                Your {money(f.value)}: {money(total)} in stocks and {money(f.value - total)} in cash.
              </p>
              <p>All families share one pool, so every family gets the same percentage return. Only the dollar amounts differ.</p>

              <div>
                <h2 className="mb-2 text-xl font-semibold">What your money is in</h2>
                {f.holdings.length === 0 ? <EmptyState>Right now everything is in cash. Staying in cash is a valid choice.</EmptyState> : (
                  <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {f.holdings.map((h, i) => (
                      <li key={h.symbol} className={`rise ${i % 3 === 0 ? "card-brand" : i % 3 === 1 ? "card-lime" : "card-deep"}`} style={{ "--i": i } as React.CSSProperties}>
                        <p className="font-semibold">{h.name} ({h.symbol})</p>
                        <p className="display num mt-3 text-2xl font-semibold">{money(h.dollars)}</p>
                        <p className="text-sm">{pct(total > 0 ? (h.dollars / f.value) * 100 : 0)} of your total</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="min-w-0">
                <h2 className="mb-2 text-xl font-semibold">Value over time</h2>
                <LineChart caption={`Family ${n} value over time`} series={[{ name: `Family ${n}`, color: "var(--accent)", points: f.series.map((p, i) => ({ x: i, y: p.value })) }]}
                  summary={f.series.length > 1 ? `Family ${n}'s value moved from ${money(f.series[0].value)} to ${money(f.series.at(-1)!.value)}.` : ""}
                  xLabels={[f.series[0] ? istDay(f.series[0].at) : "", f.series.at(-1) ? istDay(f.series.at(-1)!.at) : ""]}
                  tableHeads={["Time", "Value"]} tableRows={f.series.filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 60)) === 0).map((p) => [ist(p.at), money(p.value)])} />
              </div>

              <div>
                <h2 className="mb-2 text-2xl font-semibold">Recent decisions</h2>
                {f.decisions.length === 0 ? <EmptyState>No trades yet. The pilot starts on 14 Dec 2026. The first trades appear here after the 6:00 pm IST planning run.</EmptyState> : (
                  <ol className="space-y-3">
                    {f.decisions.map((d, i) => (
                      <li key={d.code} className="tile rise flex gap-3" style={{ "--i": i } as React.CSSProperties}>
                        <span className="grid h-11 w-11 flex-none place-items-center rounded-2xl bg-brand text-white"><Icon name={d.closed ? "flag" : "swap"} /></span>
                        <div className="min-w-0 space-y-1">
                        <p>Bought {d.name} on {istDay(d.entryAt)} at {ist(d.entryAt).split(", ")[1]} because {d.entryReason ?? "a reason was not recorded"}.
                          {d.url && <> <NewsLink url={d.url} urlStatus={d.urlStatus}>Read the news</NewsLink></>}</p>
                        {d.closed && <p>Sold {d.name} on {istDay(d.exitAt)} because {d.exitReason ?? "the holding period ended"}. Result:{" "}
                          <span className="num">{d.resultUsd == null ? "-" : signedMoney(d.resultUsd)}{d.resultPct == null ? "" : ` (${signedPct(d.resultPct)})`}</span></p>}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>
          );
        }}
      </Section>
      <section className="card" aria-labelledby="safe-h">
        <h2 id="safe-h" className="text-xl font-semibold sm:text-2xl">Why this is safe</h2>
        <SafetyTiles items={[
          ["coin", "It is simulated money. Nothing real can be lost."],
          ["calendar", "No single stock can be more than 10% of the pool, and every stock is sold within 3 trading days."],
          ["shield", "Every purchase has an automatic safety sell, and the system pauses itself if losses grow."],
        ]} />
      </section>
    </div>
  );
}
