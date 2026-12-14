import { EXIT_WORDS, istDay, money } from "@/lib/dashboard/format";
import type { SectionData } from "@/lib/dashboard/sections";
import { Icon, type IconName } from "./Icon";
import { NewsLink } from "./NewsLink";
import { Delta } from "./StatCard";

/** One trade told in order: news, reason, buy, sell, result, lesson. */
export function TradeStory({ story: { trade: t, lessons } }: { story: SectionData<"stories">[number] }) {
  const steps: [IconName, string, React.ReactNode][] = [
    ["news", "News", t.news ? <><NewsLink url={t.news.url} urlStatus={t.news.urlStatus}>{t.news.title}</NewsLink> ({t.news.source})</> : "No news link recorded."],
    ["bulb", "Reason", t.entryReason ?? "No reason recorded."],
    ["swap", "Bought", t.entryAt ? `${istDay(t.entryAt)}: ${t.entryQty} shares at ${t.entryPrice == null ? "-" : money(t.entryPrice)}` : "Not filled yet."],
    ["flag", "Sold", t.exitAt ? `${istDay(t.exitAt)} at ${t.exitPrice == null ? "-" : money(t.exitPrice)}: ${t.exitReasonText ?? EXIT_WORDS[t.exitReasonCode ?? ""] ?? "no reason recorded"}` : "Still held."],
    ["coin", "Result", t.pnlUsd == null ? "Not finished." : <Delta usd={t.pnlUsd} pct={t.pnlPct} />],
    ["star", "Lesson", lessons.length ? lessons.join("; ") : t.exitAt ? "No change to source trust." : "Comes after the sale."],
  ];
  return (
    <article className="tile rise min-w-0">
      <h3 className="font-semibold">{t.code} {t.company ? `${t.company} (${t.ticker})` : t.ticker}</h3>
      <ol className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map(([icon, name, body]) => (
          <li key={name} className="flex min-w-0 gap-2 text-sm">
            <span className="grid h-8 w-8 flex-none place-items-center rounded-xl bg-brand text-white"><Icon name={icon} size={16} /></span>
            <span className="min-w-0 break-words"><strong className="block">{name}</strong>{body}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}
