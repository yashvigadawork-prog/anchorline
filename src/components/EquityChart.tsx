import { ist, istDay, signedPct } from "@/lib/dashboard/format";
import type { ChartPoint } from "@/lib/dashboard/metrics";
import { LineChart } from "./LineChart";

export function EquityChart({ points }: { points: ChartPoint[] }) {
  const first = points[0], last = points.at(-1);
  const hasSpy = points.some((p) => p.spy != null);
  const summary = first && last && points.length > 1
    ? `From ${istDay(first.at)} to ${istDay(last.at)} the portfolio moved ${signedPct((last.equity / first.equity - 1) * 100)}${hasSpy && last.spy ? ` while the market (SPY) moved ${signedPct((last.spy / first.equity - 1) * 100)}` : ""}.`
    : "";
  // keep the table to about 60 rows so a long day stays readable
  const step = Math.max(1, Math.floor(points.length / 60));
  const rows = points.filter((_, i) => i % step === 0 || i === points.length - 1);
  return (
    <LineChart
      caption="Portfolio value and SPY, both starting from the same value"
      summary={summary}
      xLabels={[first ? istDay(first.at) : "", last ? istDay(last.at) : ""]}
      series={[
        { name: "Portfolio", color: "var(--accent)", points: points.map((p, i) => ({ x: i, y: p.equity })) },
        ...(hasSpy ? [{ name: "SPY (the market, rebased)", color: "var(--spy)", dashed: true, points: points.flatMap((p, i) => (p.spy == null ? [] : [{ x: i, y: p.spy }])) }] : []),
      ]}
      tableHeads={["Time", "Portfolio", "SPY rebased"]}
      tableRows={rows.map((p) => [ist(p.at), p.equity.toFixed(2), p.spy == null ? "-" : p.spy.toFixed(2)])}
    />
  );
}
