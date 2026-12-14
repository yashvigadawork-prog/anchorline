import Link from "next/link";
import { HarborArt } from "@/components/Art";
import { FamilyPeek } from "@/components/FamilyPeek";
import { BalanceCard } from "@/components/BalanceCard";
import { Icon, type IconName } from "@/components/Icon";
import { PageStatus } from "@/components/PageStatus";
import { Section, Loaded } from "@/components/Section";
import { Suspense } from "react";
import { Skeleton } from "@/components/States";
import { istDay } from "@/lib/dashboard/format";

const STEPS: [IconName, string, string][] = [
  ["news", "News", "Company news is read and checked."],
  ["bulb", "Reason", "A written reason with its news link."],
  ["swap", "Trade", "Rules in code decide if it may happen."],
  ["flag", "Result", "Sold within 3 trading days."],
  ["star", "Lesson", "Source trust moves up or down."],
];

export default function Home() {
  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[1.15fr_1fr]">
        <div className="card-lime rise flex flex-col justify-between gap-4 !rounded-[28px]">
          <h1 className="text-[2rem] font-bold leading-[1.05] sm:text-[3rem]">Anchorline Capital: news-driven paper-trading pilot</h1>
          <p className="max-w-md">A small experiment that buys US stocks after company news, using simulated money only. Pick a view below.</p>
          <HarborArt className="h-32 w-full max-w-[18rem] self-end" />
        </div>
        <Suspense fallback={<div className="card"><Skeleton rows={4} /></div>}>
          <Loaded k="overview">
            {(o) => (
              <BalanceCard label="Portfolio value" value={o.head.equity} usd={o.head.started ? o.head.returnUsd : null} pct={o.head.returnPct}
                note={o.startAt ? `Since ${istDay(o.startAt)}` : "The pilot starts on 14 Dec 2026."} trend={o.points.map((p) => p.equity)} />
            )}
          </Loaded>
        </Suspense>
      </div>
      <PageStatus />
      <div className="grid gap-4 md:grid-cols-3">
        <Link href="/karthik" className="card-brand lift rise flex flex-col gap-3 no-underline" style={{ "--i": 1 } as React.CSSProperties}>
          <Icon name="chart" size={34} />
          <h2 className="text-xl font-semibold">Karthik: full detail</h2>
          <p>Every trade with its reason and news link, costs, rules, emails and safety checks.</p>
        </Link>
        <Link href="/overview" className="card-deep lift rise flex flex-col gap-3 no-underline" style={{ "--i": 2 } as React.CSSProperties}>
          <Icon name="person" size={34} className="text-lime" />
          <h2 className="text-xl font-semibold">Mr Anand: summary</h2>
          <p>The headline numbers, a chart against the market, and a short explanation.</p>
        </Link>
        <a href="#families" className="card-lime lift rise flex flex-col gap-3 no-underline" style={{ "--i": 3 } as React.CSSProperties}>
          <Icon name="family" size={34} />
          <h2 className="text-xl font-semibold">14 family pages</h2>
          <p>Each family&apos;s share of the pool in plain words.</p>
        </a>
      </div>
      <section className="card" aria-labelledby="how-h">
        <h2 id="how-h" className="text-xl font-semibold sm:text-2xl">How a trade happens</h2>
        <ol className="mt-4 grid gap-3 sm:grid-cols-5">
          {STEPS.map(([icon, name, text], i) => (
            <li key={name} className="tile rise flex gap-3 sm:flex-col" style={{ "--i": i + 2 } as React.CSSProperties}>
              <span className="grid h-11 w-11 flex-none place-items-center rounded-2xl bg-brand text-white"><Icon name={icon} /></span>
              <span><strong className="display block">{name}</strong><span className="text-sm text-muted">{text}</span></span>
            </li>
          ))}
        </ol>
      </section>
      <Section id="families" title="Family pages" k="families" rows={2} icon="family"
        help="Tap a family to see its value here. Illustrative demonstration pages; in real use each contact would get a private link.">
        {(fams) => <FamilyPeek fams={fams} />}
      </Section>
    </div>
  );
}
