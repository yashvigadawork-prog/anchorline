import type { Metadata } from "next";
import { EquityChart } from "@/components/EquityChart";
import { LineChart, type Marker, type Series } from "@/components/LineChart";
import { DataTable } from "@/components/DataTable";
import { EmptyState } from "@/components/States";
import { Section, Loaded } from "@/components/Section";
import { PageStatus } from "@/components/PageStatus";
import { StatCard, Delta } from "@/components/StatCard";
import { AnalystCost } from "@/components/AnalystCost";
import { BackLink } from "@/components/BackLink";
import { Tabs } from "@/components/Tabs";
import { TodayBox } from "@/components/TodayBox";
import { TradeStory } from "@/components/TradeStory";
import { BalanceCard } from "@/components/BalanceCard";
import { BarRows, DayBars, Donut, PnlCalendar, SHADES } from "@/components/charts";
import { Icon } from "@/components/Icon";
import { RangeTabs } from "@/components/RangeTabs";
import { StatusChip } from "@/components/StatusChip";
import { TradesTable } from "@/components/TradesTable";
import { ist, isoDay, istDay, istKey, money, pct, signedPct, timeLeft, settingLines } from "@/lib/dashboard/format";
import { computeStatus, countBy, returnAfterCosts, type ChartPoint } from "@/lib/dashboard/metrics";
import { PILOT_TRADES } from "@/lib/dashboard/queries";
import { EXIT_WORDS } from "@/lib/dashboard/format";

export const metadata: Metadata = { title: "Karthik view | Anchorline Capital pilot" };

const TRUST_COLORS = ["var(--accent)", "var(--gain)", "var(--loss)", "#b7791f", "#2b8ca3", "var(--spy)"];

/** Today, the last 7 days, or everything, measured back from the newest point. */
function ranges(pts: ChartPoint[]) {
  const end = pts.at(-1)?.at ?? new Date(0);
  const weekAgo = new Date(end);
  weekAgo.setUTCDate(weekAgo.getUTCDate() - 6);
  return [
    { name: "Today", points: pts.filter((p) => istKey(p.at) === istKey(end)) },
    { name: "Week", points: pts.filter((p) => istKey(p.at) >= istKey(weekAgo)) },
    { name: "All", points: pts },
  ];
}

export default function KarthikPage() {
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <BackLink compact />
        <h1 className="text-[1.75rem] font-bold leading-tight sm:text-[2.5rem]">Karthik view: full detail</h1>
      </div>
      <PageStatus detailed />

      <Tabs label="Parts of this page" tabs={[
        { id: "now", label: "Today", icon: "clock", sections: ["today", "outcome", "positions", "pending"], body: <>
            <Section id="today" title="Today" k="today" rows={3} icon="clock">
              {(d, now) => <TodayBox data={d} now={now} />}
            </Section>

            <Section id="outcome" title="Results so far" k="outcome" rows={4} icon="wallet"
              help="Outcome numbers first, then activity. Running costs are estimates.">
              {(o) => (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <BalanceCard className="col-span-2 row-span-2" label="Portfolio value" value={o.head.equity} usd={o.head.started ? o.head.returnUsd : null} pct={o.head.returnPct} />
                  <StatCard icon="up" i={1} label="Total return">{o.head.started ? <Delta usd={o.head.returnUsd} pct={o.head.returnPct} /> : <Delta />}</StatCard>
                  <StatCard icon="chart" i={2} label="Ahead of / behind the market (SPY)" title="SPY is a fund that follows the 500 largest US companies; it is the yardstick.">
                    {<Delta pct={o.head.vsSpy} />}
                  </StatCard>
                  <StatCard icon="coin" i={3} label="Return after running costs (estimate)" note={o.aiAvailable ? `Costs so far: ${money(o.costTotal)}` : `Data-tool costs only: ${money(o.costTotal)}. AI cost not available yet.`}>
                    {<Delta pct={returnAfterCosts(o.head, o.costTotal)} />}
                  </StatCard>
                  <StatCard icon="pie" i={4} label="Largest single position" note={o.head.largestTicker ? `${o.head.largestTicker}. Limit is 10%.` : "No open positions"}>{o.head.largestPct == null ? "-" : pct(o.head.largestPct)}</StatCard>
                  <StatCard icon="shield" i={5} label="Rule breaches found by the auditor" note="Must always be 0.">
                    {o.auditor === 0 ? <span className="text-[var(--gain)]"><Icon name="check" size={22} className="mr-1 inline" />0 found</span> : <span className="text-[var(--loss)]"><Icon name="alert" size={22} className="mr-1 inline" />{o.auditor} found</span>}
                  </StatCard>
                  <StatCard icon="stop" i={6} label="Safety brakes tripped" note={o.active > 0 ? "Active now. See the banner at the top." : "None active."}>{o.active}</StatCard>
                  <StatCard icon="flag" i={7} label="Completed trades (of 20)">{o.done} of {PILOT_TRADES}</StatCard>
                  <StatCard icon="clock" i={8} label="System status">
                    <Loaded k="header">{(h, now) => { const st = computeStatus(h.lastAt ? [{ at: h.lastAt, equity: 0, cash: 0, positionsValue: 0, spy: null, positions: [] }] : [], h.brakes, now); return <span className="whitespace-normal font-sans text-base"><StatusChip level={st.level} label={st.label} /></span>; }}</Loaded>
                  </StatCard>
                </div>
              )}
            </Section>

            <Section id="positions" icon="pie" title="Open positions" k="positions" help="From the latest portfolio snapshot. Safety sell = the automatic sell order that limits a loss.">
              {(p) => (
                <div className="space-y-6">
                  {p.length > 0 && <BarRows empty="" max={10} rows={p.map((r) => ({ label: `${r.symbol}: share of portfolio (limit 10%)${r.deadline ? `, sell by ${isoDay(r.deadline)}` : ""}`, value: r.pctOfEquity, text: pct(r.pctOfEquity) }))} />}
                <DataTable caption="Open positions" empty="No open positions. Staying in cash is allowed." rowKey={(r) => r.symbol} rows={p}
                  cols={[
                    { head: "Stock", cell: (r) => `${r.company ?? r.symbol} (${r.symbol})` },
                    { head: "Shares", cell: (r) => r.qty, num: true },
                    { head: "Value", cell: (r) => money(r.value), num: true },
                    { head: "% of portfolio", cell: (r) => pct(r.pctOfEquity), num: true },
                    { head: "Safety sell price", cell: (r) => (r.stop == null ? "-" : money(r.stop)), num: true },
                    { head: "Sell by", cell: (r) => isoDay(r.deadline) },
                  ]} />
                </div>
              )}
            </Section>

            <Section id="pending" icon="clock" title="Waiting for Karthik" k="pending"
              help="Changes and trade requests that need a yes or no. Karthik's emails are not shown word for word; this shows the number of rounds and the times.">
              {(rows, now) => (
                <DataTable caption="Pending confirmations" empty="Nothing is waiting." rowKey={(r) => r.ref} rows={rows}
                  cols={[
                    { head: "Reference", cell: (r) => r.ref, num: true }, { head: "Kind", cell: (r) => (r.kind === "rule_change" ? "rule change" : "trade request") },
                    { head: "Risk level", cell: (r) => r.tier, num: true }, { head: "Status", cell: (r) => r.status },
                    { head: "Rounds", cell: (r) => r.rounds, num: true }, { head: "Reminders", cell: (r) => `${r.reminders}${r.lastReminded ? `, last ${ist(r.lastReminded)}` : ""}` },
                    { head: "Asked", cell: (r) => ist(r.createdAt) },
                    { head: "Time left", cell: (r) => (r.status === "pending" ? timeLeft(r.closesAt, now) : `closes ${ist(r.closesAt)}`) },
                    { head: "Proposed change", cell: (r) => settingLines(r.patch).join("; ") || "no setting change", wide: true },
                  ]} />
              )}
            </Section>
        </> },
        { id: "activity", label: "Trades", icon: "swap", sections: ["stories", "trades", "skipped", "blocked"], body: <>
            <Section id="stories" title="Trade stories" k="stories" rows={4} icon="news" help="Each trade from the news to what the system learned, newest first.">
              {(all) => all.length === 0 ? <p className="rounded-2xl border border-dashed border-line p-4 text-muted">No trades yet, so there are no stories to tell.</p> : (
                <div className="space-y-3">
                  {all.slice(0, 5).map((x) => <TradeStory key={x.trade.id} story={x} />)}
                  {all.length > 5 && (
                    <details><summary className="btn">Show {all.length - 5} older</summary><div className="mt-3 space-y-3">{all.slice(5).map((x) => <TradeStory key={x.trade.id} story={x} />)}</div></details>
                  )}
                </div>
              )}
            </Section>

            <Section id="trades" icon="swap" title="Trades" k="trades" rows={5}
              help="Every trade. Fill = how much of an order was actually completed. Tier = how strong the system's belief was (A strongest). Select a trade to see the reason, the news link and the orders.">
              {(t) => <TradesTable trades={t} />}
            </Section>

            <Section id="skipped" icon="news" title="Skipped candidates" k="skipped"
              help="News events the system looked at and did not trade, with the check that stopped each. Reasons come from the risk log.">
              {(rows) => (
                <div className="space-y-6">
                  {rows.length > 0 && <BarRows empty="" rows={countBy(rows, (r) => r.reason.split(":")[0]).slice(0, 6)} />}
                <DataTable caption="Skipped candidates" empty="Nothing skipped yet." rowKey={(r) => r.id} rows={rows}
                  cols={[
                    { head: "Seen", cell: (r) => ist(r.at) },
                    { head: "Stock", cell: (r) => r.ticker },
                    { head: "Event", cell: (r) => `${r.type}, ${r.direction}` },
                    { head: "What the news said", cell: (r) => r.summary, wide: true },
                    { head: "Why not traded", cell: (r) => r.reason, wide: true },
                  ]} />
                </div>
              )}
            </Section>

            <Section id="blocked" icon="stop" title="Blocked proposals" k="blocked" help="Trades the rules stopped, and why.">
              {(rows) => (
                <div className="space-y-6">
                  {rows.length > 0 && <BarRows empty="" rows={countBy(rows, (r) => r.rule).slice(0, 6)} />}
                <DataTable caption="Blocked proposals" empty="Nothing has been blocked yet." rowKey={(_, i) => i} rows={rows}
                  cols={[
                    { head: "When", cell: (r) => ist(r.at) },
                    { head: "Stock", cell: (r) => r.ticker ?? "-" },
                    { head: "Rule", cell: (r) => r.rule },
                    { head: "Why", cell: (r) => r.detail ?? "-", wide: true },
                  ]} />
                </div>
              )}
            </Section>
        </> },
        { id: "money", label: "Charts", icon: "chart", sections: ["equity", "calendar", "daily", "falls", "score", "costs", "families"], body: <>
            <Section id="equity" empty={(p) => p.length < 2} title="Portfolio value against SPY" k="equity" rows={5} icon="up"
              help="Both lines start at the same value, so you can see who is ahead. SPY is a fund that follows the 500 largest US companies.">
              {(pts) => <RangeTabs label="Time range" panels={ranges(pts).map((r) => ({ name: r.name, body: <EquityChart points={r.points} /> }))} />}
            </Section>

            <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
              <Section id="calendar" empty={(p) => p.days.length === 0} title="Profit calendar" k="performance" rows={5} icon="calendar"
                help="Each day's change in portfolio value (IST dates) and how many buys were filled.">
                {(p) => <PnlCalendar month={p.month} days={p.days} />}
              </Section>
              <div className="flex min-w-0 flex-col gap-5">
                <Section id="daily" empty={(p) => p.days.every((d) => d.change == null)} title="Daily gains and losses" k="performance" rows={3} icon="chart">
                  {(p) => <DayBars days={p.days} />}
                </Section>
                <Section id="falls" empty={(p) => p.falls.length === 0} title="Fall from the highest point" k="performance" rows={3} icon="alert" help="0% means the portfolio is at its best value so far. Lower means it has slipped from that peak.">
                  {(p) => {
                    const worst = Math.min(0, ...p.falls.map((f) => f.pct));
                    return <BarRows empty="Appears after the first snapshot." max={Math.max(5, -worst)} rows={p.falls.length === 0 ? [] : [
                      { label: "Right now", value: p.falls.at(-1)!.pct, text: signedPct(p.falls.at(-1)!.pct), color: "var(--loss)" },
                      { label: "Worst so far", value: worst, text: signedPct(worst), color: "var(--loss)" },
                    ]} />;
                  }}
                </Section>
              </div>
            </div>

            <Section id="score" empty={(p) => p.cash == null && p.completed === 0} title="Scorecard" k="performance" rows={4} icon="pie" help="Finished trades, where the money sits, and how close the rules are to their limits.">
              {(p) => (
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="tile"><h3 className="mb-3 font-semibold">Wins and losses</h3>
                    <Donut empty="No finished trades yet." center={p.completed === 0 ? "-" : pct((p.wins / Math.max(1, p.wins + p.losses + p.flat)) * 100)} sub="win rate"
                      slices={[{ label: "Made money", value: p.wins, color: "var(--gain)" }, { label: "Lost money", value: p.losses, color: "var(--loss)" }, { label: "No change", value: p.flat, color: "var(--spy)" }]} /></div>
                  <div className="tile"><h3 className="mb-3 font-semibold">Why positions were sold</h3>
                    <Donut empty="Nothing has been sold yet." center={p.completed} sub="sold"
                      slices={p.exits.map((e, i) => ({ label: EXIT_WORDS[e.label] ?? e.label, value: e.value, color: SHADES[i % SHADES.length] }))} /></div>
                  <div className="tile"><h3 className="mb-3 font-semibold">Cash and stocks</h3>
                    <Donut empty="Appears after the first snapshot." format={money}
                      center={p.cash == null || p.invested == null ? "-" : pct((p.invested / Math.max(1, p.cash + p.invested)) * 100)} sub="in stocks"
                      slices={[{ label: "In stocks", value: p.invested ?? 0, color: "var(--brand)" }, { label: "Cash", value: p.cash ?? 0, color: "var(--lime)" }]} /></div>
                  <div className="tile"><h3 className="mb-3 font-semibold">Limits in use</h3>
                    <BarRows empty="No limits set yet." rows={[
                      { label: "Completed trades", value: p.completed, max: PILOT_TRADES, text: `${p.completed} of ${PILOT_TRADES}` },
                      ...(p.maxHeld == null ? [] : [{ label: "Stocks held", value: p.held, max: p.maxHeld, text: `${p.held} of ${p.maxHeld}` }]),
                      ...(p.capPct == null ? [] : [{ label: "Largest single stock", value: p.head.largestPct ?? 0, max: p.capPct, text: `${pct(p.head.largestPct ?? 0)} of ${p.capPct}% allowed` }]),
                    ]} /></div>
                </div>
              )}
            </Section>

            <Section id="costs" icon="coin" title="Daily costs (estimates)" k="costs"
              help="AI cost counts tokens (the small pieces of text an AI reads and writes). Hosting and database are on free tiers. Day result = change in portfolio value that day minus that day's costs.">
              {(c) => (
                <div className="space-y-6">
                  <AnalystCost total={c.total} days={c.days.length} />
                  {c.days.length > 0 && <BarRows empty="" rows={c.days.slice(-7).map((d) => ({ label: isoDay(d.date), value: d.total, text: money(d.total) }))} />}
                <DataTable caption="Daily costs, all estimates" empty="No costs recorded yet." rowKey={(r) => r.date} rows={c.days}
                  cols={[
                    { head: "Day", cell: (r) => isoDay(r.date) },
                    { head: "AI cost", cell: (r) => (r.aiCost == null ? "not available" : `${money(r.aiCost)} (${r.tokensIn} in, ${r.tokensOut} out)`), num: true },
                    { head: "Data tools", cell: (r) => (r.tools.length ? `${r.tools.reduce((a, t) => a + t.calls, 0)} calls, ${money(r.toolCost)}` : "-"), num: true },
                    { head: "Hosting", cell: () => "$0 (free tier)", num: true },
                    { head: "Total", cell: (r) => money(r.total), num: true },
                    { head: "Per completed trade", cell: (r) => (r.costPerTrade == null ? "-" : money(r.costPerTrade)), num: true },
                    { head: "Day result after costs", cell: (r) => (r.afterCosts == null ? "-" : <Delta usd={r.afterCosts} />), num: true },
                  ]} />
                </div>
              )}
            </Section>

            <Section id="families" icon="family" title="Family allocations" k="families"
              help="Illustrative shares of the one shared pool. Not real data.">
              {(rows) => <BarRows empty="No families set up." rows={rows.map((r) => ({ label: `${r.label} (${r.share}%)`, value: r.value, text: money(r.value) }))} />}
            </Section>
        </> },
        { id: "records", label: "Records", icon: "list", sections: ["trust", "rules", "emails", "jobs"], body: <>
            <Section id="trust" icon="star" title="Source trust" k="trust" rows={4}
              help="How much the system trusts each news source (0 to 1). It changes after trades close. Points on the chart are trust changes; each names the trade behind it.">
              {({ sources, history }) => {
                const name = new Map(sources.map((s) => [s.id, s.name]));
                const moved = [...new Set(history.map((h) => h.sourceId))].slice(0, 6);
                const t0 = history[0]?.at.getTime() ?? 0, t1 = history.at(-1)?.at.getTime() ?? 0;
                const series: Series[] = moved.map((id, i) => {
                  const h = history.filter((x) => x.sourceId === id);
                  return { name: name.get(id) ?? `Source ${id}`, color: TRUST_COLORS[i], dashed: i > 2, points: [{ x: h[0].at.getTime(), y: h[0].old }, ...h.map((x) => ({ x: x.at.getTime(), y: x.now }))] };
                });
                const markers: Marker[] = moved.flatMap((id, i) => history.filter((x) => x.sourceId === id && x.trade).map((x) => ({ x: x.at.getTime(), y: x.now, color: TRUST_COLORS[i], label: `${x.trade}: ${name.get(id)} trust ${x.old.toFixed(2)} to ${x.now.toFixed(2)}. ${x.reason}` })));
                return (
                  <div className="space-y-6">
                    <DataTable caption="Sources and their trust" empty="No sources yet." rowKey={(r) => r.id} rows={sources}
                      cols={[
                        { head: "Source", cell: (r) => r.name }, { head: "Tier", cell: (r) => r.tier ?? "-", num: true },
                        { head: "Trust now", cell: (r) => r.current.toFixed(2), num: true }, { head: "Starting trust", cell: (r) => r.base.toFixed(2), num: true },
                        { head: "Trades credited", cell: (r) => r.credited, num: true }, { head: "Of which won", cell: (r) => r.wins, num: true },
                      ]} />
                    {history.length === 0 ? <EmptyState>No trust changes yet. They appear after trades close.</EmptyState> : (
                      <LineChart series={series} markers={markers} format={(n) => n.toFixed(2)} caption="Source trust over time"
                        summary={`${history.length} trust changes between ${istDay(new Date(t0))} and ${istDay(new Date(t1))}.`}
                        xLabels={[istDay(new Date(t0)), istDay(new Date(t1))]} tableHeads={["When", "Source", "Old", "New", "Trade", "Reason"]}
                        tableRows={history.map((x) => [ist(x.at), name.get(x.sourceId) ?? String(x.sourceId), x.old.toFixed(2), x.now.toFixed(2), x.trade ?? "-", x.reason])} />
                    )}
                  </div>
                );
              }}
            </Section>

            <Section id="rules" icon="shield" title="Rules in force and change log" k="rules"
              help="The newest row is in force. Each change shows the email behind it (sender domain and category only, never the text).">
              {(rows) => (
                <DataTable caption="Rule versions, newest first" empty="No rule versions yet." rowKey={(r) => r.id} rows={rows}
                  cols={[
                    { head: "From", cell: (r) => ist(r.from) }, { head: "Made by", cell: (r) => r.by },
                    { head: "Note", cell: (r) => r.note ?? "-", wide: true },
                    { head: "Extra instructions", cell: (r) => (r.custom.length ? r.custom.join("; ") : "none"), wide: true },
                    { head: "Email behind it", cell: (r) => (r.mailAt ? `${r.mailDomain ?? "unknown domain"}, ${r.mailCategory}, ${ist(r.mailAt)}` : "none") },
                    { head: "Settings", wide: true, cell: (r) => {
                      const prev = rows[rows.indexOf(r) + 1];
                      const lines = settingLines(r.params, prev?.params);
                      const list = <ul className="text-sm">{lines.map((l) => <li key={l}>{l}</li>)}</ul>;
                      if (!prev) return <details><summary className="cursor-pointer text-accent">Starting settings</summary>{list}</details>;
                      return lines.length ? list : "no setting changed";
                    } },
                  ]} />
              )}
            </Section>

            <Section id="emails" icon="mail" title="Email log" k="emails" help="The system's own mail and mail from the verified sender. Sender domain only, never the message text.">
              {(rows) => (
                <DataTable caption="Email log, newest first" empty="No emails yet." rowKey={(r) => r.id} rows={rows}
                  cols={[
                    { head: "When", cell: (r) => ist(r.sentAt ?? r.at) }, { head: "Direction", cell: (r) => (r.direction === "inbound" ? "received" : "sent by the system") },
                    { head: "Sender domain", cell: (r) => r.domain ?? "-" }, { head: "Category", cell: (r) => r.category },
                    { head: "Sender check", cell: (r) => r.verification ?? "-" }, { head: "What was done", cell: (r) => r.action ?? "-", wide: true },
                  ]} />
              )}
            </Section>

            <Section id="jobs" icon="list" title="Job log" k="jobs" help="Every scheduled job run. Error text is private and not shown.">
              {(rows) => (
                <div className="space-y-6">
                  {rows.length > 0 && (
                    <div className="flex flex-wrap gap-1" role="img" aria-label={`Last ${Math.min(rows.length, 60)} job runs: ${countBy(rows.slice(0, 60), (r) => r.status).map((x) => `${x.value} ${x.label}`).join(", ")}`}>
                      {rows.slice(0, 60).reverse().map((r, i) => <span key={i} title={`${r.name}: ${r.status}`} className={`rise h-6 w-2.5 rounded-full ${r.status === "failed" ? "bg-[var(--loss)]" : r.status === "succeeded" || r.status === "done" ? "bg-brand" : "bg-surface-2"}`} />)}
                    </div>
                  )}
                <DataTable caption="Job runs, newest first" empty="No jobs have run yet." rowKey={(_, i) => i} rows={rows}
                  cols={[
                    { head: "Job", cell: (r) => r.name }, { head: "Trading day", cell: (r) => isoDay(r.date) }, { head: "Slot", cell: (r) => r.slot },
                    { head: "Status", cell: (r) => r.status }, { head: "Started", cell: (r) => ist(r.startedAt) }, { head: "Finished", cell: (r) => ist(r.finishedAt) },
                  ]} />
                </div>
              )}
            </Section>
        </> },
      ]} />
    </div>
  );
}
