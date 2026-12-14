import type { Metadata } from "next";
import { BackLink } from "@/components/BackLink";
import { BalanceCard } from "@/components/BalanceCard";
import { BarRows, Donut } from "@/components/charts";
import { EquityChart } from "@/components/EquityChart";
import { PageStatus } from "@/components/PageStatus";
import { SafetyTiles } from "@/components/SafetyTiles";
import { Section } from "@/components/Section";
import { Delta, StatCard } from "@/components/StatCard";
import { istDay, money, pct, signedPct } from "@/lib/dashboard/format";
import { returnAfterCosts, sentences } from "@/lib/dashboard/metrics";
import { PILOT_TRADES } from "@/lib/dashboard/queries";

export const metadata: Metadata = { title: "Overview | Anchorline Capital pilot" };

export default function OverviewPage() {
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <BackLink compact />
        <h1 className="text-[1.75rem] font-bold leading-tight sm:text-[2.5rem]">Overview for Mr Anand</h1>
      </div>
      <PageStatus />
      <Section id="numbers" title="How the pilot is doing" k="overview" rows={4} icon="chart"
        help="SPY is a fund that follows the 500 largest US companies; it is our yardstick.">
        {(o) => {
          const lines = sentences(o.head, o.stats, o.startAt ? istDay(o.startAt) : null);
          return (
            <div className="space-y-5">
              <div className="card-lime rise !rounded-[28px]">
                <p className="display text-2xl font-semibold leading-snug sm:text-3xl">{lines[0]}</p>
                {lines.slice(1).map((s) => <p key={s} className="mt-2 text-lg">{s}</p>)}
              </div>
              <div className="grid gap-3 lg:grid-cols-[1.3fr_1fr]">
                <BalanceCard label="Portfolio value" value={o.head.equity} usd={o.head.started ? o.head.returnUsd : null} pct={o.head.returnPct} trend={o.points.map((p) => p.equity)} />
                <div className="grid gap-3">
                  <StatCard label="Return since start" icon="up" big i={1} note={o.head.spyPct == null ? undefined : `The market (SPY): ${signedPct(o.head.spyPct)}`}>
                    <Delta pct={o.head.returnPct} />
                  </StatCard>
                  <StatCard label="Today's change" icon="clock" big i={2} note={o.today ? undefined : "Needs an earlier trading day"}>
                    <Delta usd={o.today?.usd} pct={o.today?.pct} />
                  </StatCard>
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="tile">
                  <h3 className="mb-3 font-semibold">You against the market</h3>
                  <BarRows empty="The race starts after the first trading day." rows={o.head.returnPct == null ? [] : [
                    { label: "The pilot", value: o.head.returnPct, text: signedPct(o.head.returnPct) },
                    ...(o.head.spyPct == null ? [] : [{ label: "The market (SPY)", value: o.head.spyPct, text: signedPct(o.head.spyPct), color: "var(--spy)" }]),
                  ]} />
                </div>
                <div className="tile">
                  <h3 className="mb-3 font-semibold">Progress to {PILOT_TRADES} trades</h3>
                  <Donut empty="No finished trades yet." center={o.stats.done} sub={`of ${PILOT_TRADES}`}
                    slices={[{ label: "Finished", value: o.stats.done, color: "var(--brand)" }, { label: "To go", value: o.stats.done ? Math.max(0, PILOT_TRADES - o.stats.done) : 0, color: "var(--surface-2)" }]} />
                </div>
              </div>
              <div className="min-w-0">
                <h3 className="mb-2 text-xl font-semibold">Portfolio against the market (SPY)</h3>
                <EquityChart points={o.points} />
              </div>
              <p>
                Running costs so far: {money(o.costTotal)} (estimate). Return after costs:{" "}
                {returnAfterCosts(o.head, o.costTotal) == null ? "Not started" : signedPct(returnAfterCosts(o.head, o.costTotal)!)}.
              </p>
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                <StatCard icon="flag" i={1} label="Completed trades (of 20)">{o.stats.done} of {PILOT_TRADES}</StatCard>
                <StatCard icon="check" i={2} label="Win rate">{o.stats.winRate == null ? "-" : pct(o.stats.winRate)}</StatCard>
                <StatCard icon="star" i={3} label="Best trade" note={o.stats.best?.name}>{o.stats.best?.pnlUsd == null ? "-" : <Delta usd={o.stats.best.pnlUsd} />}</StatCard>
                <StatCard icon="alert" i={4} label="Worst trade" note={o.stats.worst?.name}>{o.stats.worst?.pnlUsd == null ? "-" : <Delta usd={o.stats.worst.pnlUsd} />}</StatCard>
                <StatCard icon="pie" i={5} wide label="Money in stocks right now" note="The rest is cash.">{o.exposure == null ? "-" : pct(o.exposure)}</StatCard>
              </div>
            </div>
          );
        }}
      </Section>
      <section className="card" aria-labelledby="why-h">
        <h2 id="why-h" className="text-xl font-semibold sm:text-2xl">Why we did not put everything in one hot stock</h2>
        <p className="mt-2">Putting all the money in one exciting stock can lose a lot quickly. So the system follows simple limits:</p>
        <SafetyTiles items={[
          ["pie", "No single stock can be more than 10% of the portfolio."],
          ["calendar", "Every position is sold within 3 trading days."],
          ["shield", "Every purchase has an automatic safety sell if the price falls too far."],
          ["pause", "If losses grow, the system pauses itself and stops opening new trades."],
        ]} />
      </section>
    </div>
  );
}
