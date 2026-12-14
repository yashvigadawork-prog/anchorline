"use client";
import { Fragment, useMemo, useState } from "react";
import { csvCell, EXIT_WORDS, ist, istDay, istKey, money, signedPct } from "@/lib/dashboard/format";
import type { TradeRow } from "@/lib/dashboard/queries";
import { NewsLink } from "./NewsLink";
import { Delta } from "./StatCard";

const CSV_HEAD = ["trade_code", "ticker", "status", "conviction_tier", "entry_at", "entry_qty", "entry_price", "exit_at", "exit_price", "exit_reason_code", "pnl_usd", "pnl_pct", "market_move_pct", "why_bought", "news_title", "news_link"];

function toCsv(rows: TradeRow[]): string {
  const lines = rows.map((t) => [t.code, t.ticker, t.status, t.tier, t.entryAt?.toISOString(), t.entryQty, t.entryPrice, t.exitAt?.toISOString(), t.exitPrice, t.exitReasonCode, t.pnlUsd, t.pnlPct, t.marketMovePct, t.entryReason, t.news?.title, t.news?.url].map(csvCell).join(","));
  return [CSV_HEAD.join(","), ...lines].join("\n");
}

function Detail({ t }: { t: TradeRow }) {
  return (
    <div className="grid gap-4 text-sm sm:grid-cols-2">
      <div>
        <h4 className="font-semibold">Why it was bought</h4>
        <p>{t.entryReason ?? "No reason recorded."}</p>
        <h4 className="mt-3 font-semibold">The news event</h4>
        <p>{t.eventSummary ?? "No event summary."}</p>
        {t.news && (
          <p className="mt-1">
            <NewsLink url={t.news.url} urlStatus={t.news.urlStatus}>{t.news.title}</NewsLink><br />
            <span className="text-muted">Source: {t.news.source}{t.news.publisher ? `, publisher: ${t.news.publisher}` : ""}, published {ist(t.news.publishedAt)}</span>
          </p>
        )}
        <h4 className="mt-3 font-semibold">Why it was sold</h4>
        <p>{t.exitReasonText ?? (t.exitReasonCode ? EXIT_WORDS[t.exitReasonCode] : "Not sold yet.")}</p>
      </div>
      <div>
        <h4 className="font-semibold">Checks and settings</h4>
        <dl className="num grid grid-cols-[auto_1fr] gap-x-3">
          <dt className="text-muted">Safety sell price</dt><dd>{t.stopPrice == null ? "-" : money(t.stopPrice)}</dd>
          <dt className="text-muted">Sell by</dt><dd>{t.exitDeadline ?? "-"}</dd>
          <dt className="text-muted">Source trust used</dt><dd>{t.trustUsed == null ? "-" : t.trustUsed.toFixed(2)}</dd>
          <dt className="text-muted">Model / prompt</dt><dd>{t.model ? `${t.model} / ${t.promptVersion ?? "-"}` : "not available"}</dd>
        </dl>
        <h4 className="mt-3 font-semibold">Risk checks passed</h4>
        {t.riskChecks.length === 0 ? <p className="text-muted">None recorded.</p> : <ul className="list-disc pl-5">{t.riskChecks.map((c, i) => <li key={i}>{c}</li>)}</ul>}
        <h4 className="mt-3 font-semibold">Orders</h4>
        {t.orders.length === 0 ? <p className="text-muted">No orders yet.</p> : (
          <ul className="num space-y-1">
            {t.orders.map((o, i) => (
              <li key={i}>{o.purpose ?? o.side} {o.side} {o.type}: {o.filledQty}/{o.qty} filled{o.avgPrice != null ? ` at ${money(o.avgPrice)}` : ""}, {o.status}. ID {o.alpacaId ?? "not sent"}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function TradesTable({ trades }: { trades: TradeRow[] }) {
  const [day, setDay] = useState(""), [status, setStatus] = useState(""), [ticker, setTicker] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const days = useMemo(() => [...new Set(trades.flatMap((t) => (t.entryAt ? [istKey(t.entryAt)] : [])))].sort(), [trades]);
  const statuses = useMemo(() => [...new Set(trades.map((t) => t.status))].sort(), [trades]);
  const shown = trades.filter((t) => (!day || (t.entryAt && istKey(t.entryAt) === day)) && (!status || t.status === status) && (!ticker || t.ticker.toLowerCase().includes(ticker.trim().toLowerCase())));

  if (trades.length === 0) return <p className="rounded-2xl border border-dashed border-line p-4 text-muted">No trades yet. The pilot starts on 14 Dec 2026. The first trades appear here after the 6:00 pm IST planning run.</p>;

  const download = () => {
    const url = URL.createObjectURL(new Blob([toCsv(shown)], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "anchorline-trades.csv" });
    a.click();
    URL.revokeObjectURL(url);
  };
  const field = "mt-1 block min-h-[44px] rounded-2xl border border-line bg-surface px-2 text-ink";
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="text-sm">Day (IST)<select className={field} value={day} onChange={(e) => setDay(e.target.value)}><option value="">All days</option>{days.map((d) => <option key={d} value={d}>{istDay(d + "T12:00:00+05:30")}</option>)}</select></label>
        <label className="text-sm">Status<select className={field} value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{statuses.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label className="text-sm">Ticker<input className={field} value={ticker} onChange={(e) => setTicker(e.target.value)} placeholder="e.g. ACME" /></label>
        <button type="button" className="btn hidden sm:inline-flex" onClick={download}>Download CSV</button>
        <details className="sm:hidden"><summary className="btn">More</summary><button type="button" className="btn mt-2" onClick={download}>Download CSV</button></details>
      </div>
      {shown.length === 0 ? <p className="rounded-2xl border border-dashed border-line p-4 text-muted">No trades match these filters.</p> : (
        <div className="scroll-x">
          <table className="data stack">
            <caption>{shown.length} of {trades.length} trades. Tap a trade to see the full detail.</caption>
            <thead><tr><th scope="col">Trade</th><th scope="col">Status</th><th scope="col">Bought</th><th scope="col">Sold</th><th scope="col">Result</th></tr></thead>
            <tbody>
              {shown.map((t, i) => (
                <Fragment key={t.id}>
                  <tr className="cursor-pointer" onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button")) setOpen(open === t.id ? null : t.id); }}>
                    <td data-label="Trade" className="wide">
                      <button type="button" aria-expanded={open === t.id} aria-controls={`trade-${t.id}`} className="btn num !rounded-2xl py-2 text-left font-semibold" onClick={() => setOpen(open === t.id ? null : t.id)}>
                        <span aria-hidden="true">{open === t.id ? "▾" : "▸"}</span> {t.code} {t.company ? `${t.company} (${t.ticker})` : t.ticker}
                      </button>
                      <span className="mt-1 block max-w-[32rem] text-sm">
                        {t.entryReason ?? "No reason recorded."}
                        {t.news && <span className="block"><NewsLink url={t.news.url} urlStatus={t.news.urlStatus}>{t.news.title}</NewsLink></span>}
                      </span>
                    </td>
                    <td data-label="Status">{t.status}{t.tier ? `, tier ${t.tier}` : ""}</td>
                    <td data-label="Bought" className="num">{t.entryAt ? `${ist(t.entryAt)}: ${t.entryQty} at ${t.entryPrice == null ? "-" : money(t.entryPrice)}` : "-"}</td>
                    <td data-label="Sold" className="num">{t.exitAt ? `${ist(t.exitAt)}: ${t.exitPrice == null ? "-" : money(t.exitPrice)} (${t.exitReasonCode ? EXIT_WORDS[t.exitReasonCode] ?? t.exitReasonCode : "-"})` : "-"}</td>
                    <td data-label="Result" className="num">{t.pnlUsd == null ? "-" : <Delta usd={t.pnlUsd} pct={t.pnlPct} />}{t.marketMovePct != null && <span className="block text-xs text-muted">market {signedPct(t.marketMovePct)}</span>}</td>
                  </tr>
                  {open === t.id && <tr id={`trade-${t.id}`}><td colSpan={5} className="wide" data-label="Detail">
                    <div className="mb-3 flex flex-wrap gap-2">
                      <button type="button" className="btn text-sm" disabled={i === 0} onClick={() => setOpen(shown[i - 1].id)}>Previous trade</button>
                      <button type="button" className="btn text-sm" disabled={i === shown.length - 1} onClick={() => setOpen(shown[i + 1].id)}>Next trade</button>
                      <button type="button" className="btn text-sm" onClick={() => setOpen(null)}>Close</button>
                    </div>
                    <Detail t={t} />
                  </td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
