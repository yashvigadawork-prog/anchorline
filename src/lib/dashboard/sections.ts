// One function per dashboard section. Each returns plain data (no JSX, no secrets) ready to render.
import { chartPoints, countBy, dayResults, drawdown, headline, tradeStats, todayChange } from "./metrics";
import { istKey } from "./format";
import type { RoDb } from "./queries";
import * as q from "./queries";

async function snapsAndBrakes(db: RoDb) {
  const [snaps, brakes] = await Promise.all([q.getSnapshots(db), q.getBrakes(db)]);
  return { snaps, brakes };
}

export const SECTIONS = {
  /** Status chip, last-updated time, active brakes, newest cycle. */
  async header(db: RoDb) {
    const [{ snaps, brakes }, cycles] = await Promise.all([snapsAndBrakes(db), q.getCycles(db)]);
    return { lastAt: snaps.at(-1)?.at ?? null, brakes: q.getBrakesActive(brakes), cycles: cycles.slice(0, 1) };
  },

  async outcome(db: RoDb) {
    const { snaps, brakes } = await snapsAndBrakes(db);
    const [trades, costs] = await Promise.all([q.getTrades(db), q.getCosts(db, snaps)]);
    return {
      head: headline(snaps), costTotal: costs.total, aiAvailable: costs.aiAvailable,
      done: tradeStats(trades).done, auditor: brakes.filter((b) => b.brake === "auditor").length,
      active: q.getBrakesActive(brakes).length,
    };
  },

  /** Calendar, daily bars, rings and limit meters. */
  async performance(db: RoDb) {
    const [snaps, trades, rules] = await Promise.all([q.getSnapshots(db), q.getTrades(db), q.getRules(db)]);
    const last = snaps.at(-1), done = trades.filter((t) => q.isCompleted(t) && t.pnlUsd != null);
    const params = (rules[0]?.params ?? {}) as Record<string, unknown>;
    const limit = (k: string) => (typeof params[k] === "number" ? (params[k] as number) : null);
    return {
      days: dayResults(snaps, trades), month: istKey(last?.at ?? snaps[0]?.at ?? new Date("2026-12-14T00:00:00Z")).slice(0, 7),
      falls: drawdown(snaps), cash: last?.cash ?? null, invested: last?.positionsValue ?? null,
      wins: done.filter((t) => t.pnlUsd! > 0).length, losses: done.filter((t) => t.pnlUsd! < 0).length, flat: done.filter((t) => t.pnlUsd === 0).length,
      exits: countBy(done, (t) => t.exitReasonCode ?? "other"), completed: trades.filter(q.isCompleted).length,
      held: last?.positions.length ?? 0, maxHeld: limit("max_open_positions"), capPct: limit("hard_cap_pct"), head: headline(snaps),
    };
  },

  async equity(db: RoDb) {
    return chartPoints(await q.getSnapshots(db));
  },

  trades: (db: RoDb) => q.getTrades(db),

  async today(db: RoDb) {
    const [trades, skipped, cycles] = await Promise.all([q.getTrades(db), q.getSkipped(db), q.getCycles(db)]);
    return { trades, skipped, cycles };
  },

  /** Each trade with the source-trust change it caused, if any. */
  async stories(db: RoDb) {
    const [trades, trust] = await Promise.all([q.getTrades(db), q.getTrust(db)]);
    const name = new Map(trust.sources.map((x) => [x.id, x.name]));
    return trades.map((t) => ({
      trade: t,
      lessons: trust.history.filter((h) => h.trade === t.code).map((h) => `${name.get(h.sourceId) ?? "Source"} trust ${h.old.toFixed(2)} to ${h.now.toFixed(2)}`),
    }));
  },

  async positions(db: RoDb) {
    const [snaps, trades] = await Promise.all([q.getSnapshots(db), q.getTrades(db)]);
    const last = snaps.at(-1);
    const open = trades.filter((t) => ["open", "closing"].includes(t.status));
    const names = await q.getNames(db);
    return (last?.positions ?? []).map((p) => {
      const t = open.find((x) => x.ticker === p.symbol);
      return { ...p, company: names.get(p.symbol) ?? null, pctOfEquity: last && last.equity > 0 ? (p.value / last.equity) * 100 : 0,
        stop: t?.stopPrice ?? null, deadline: t?.exitDeadline ?? null };
    });
  },

  skipped: (db: RoDb) => q.getSkipped(db),
  blocked: (db: RoDb) => q.getBlocked(db),
  cycles: (db: RoDb) => q.getCycles(db),
  async costs(db: RoDb) {
    return q.getCosts(db, await q.getSnapshots(db));
  },
  trust: (db: RoDb) => q.getTrust(db),
  rules: (db: RoDb) => q.getRules(db),
  emails: (db: RoDb) => q.getEmails(db),
  pending: (db: RoDb) => q.getPending(db),
  jobs: (db: RoDb) => q.getJobs(db),

  async families(db: RoDb) {
    const [fams, snaps] = await Promise.all([q.getFamilies(db), q.getSnapshots(db)]);
    const equity = snaps.at(-1)?.equity ?? q.START_EQUITY;
    return fams.map((f) => ({ ...f, value: (equity * f.share) / 100 }));
  },

  async family(db: RoDb, n: number) {
    const [fams, snaps, trades, names] = await Promise.all([q.getFamilies(db), q.getSnapshots(db), q.getTrades(db), q.getNames(db)]);
    const fam = fams.find((f) => f.n === n) ?? null;
    if (!fam) return null;
    const k = fam.share / 100;
    const last = snaps.at(-1), first = snaps[0];
    const h = headline(snaps);
    return {
      fam, started: h.started, value: (last?.equity ?? q.START_EQUITY) * k, startValue: (first?.equity ?? q.START_EQUITY) * k,
      gain: h.returnUsd * k, gainPct: h.returnPct, firstAt: first?.at ?? null,
      series: snaps.map((sn) => ({ at: sn.at, value: sn.equity * k })),
      holdings: (last?.positions ?? []).map((p) => ({ symbol: p.symbol, name: names.get(p.symbol) ?? p.symbol, dollars: p.value * k })),
      decisions: trades.filter((t) => t.entryAt && t.status !== "rejected" && t.status !== "cancelled").slice(0, 8).map((t) => ({
        code: t.code, name: t.company ?? t.ticker, entryAt: t.entryAt, entryReason: t.entryReason, exitAt: t.exitAt,
        exitReason: t.exitReasonText, resultUsd: t.pnlUsd == null ? null : t.pnlUsd * k, resultPct: t.pnlPct,
        closed: q.isCompleted(t), url: t.news?.url ?? null, urlStatus: t.news?.urlStatus ?? null,
      })),
    };
  },

  async overview(db: RoDb) {
    const { snaps, brakes } = await snapsAndBrakes(db);
    const [trades, costs] = await Promise.all([q.getTrades(db), q.getCosts(db, snaps)]);
    const head = headline(snaps), stats = tradeStats(trades), last = snaps.at(-1);
    return {
      head, costTotal: costs.total, today: todayChange(snaps), points: chartPoints(snaps), stats: { ...stats, best: slim(stats.best), worst: slim(stats.worst) },
      exposure: last && last.equity > 0 ? (last.positionsValue / last.equity) * 100 : null,
      startAt: snaps[0]?.at ?? null, paused: q.getBrakesActive(brakes).length > 0,
    };
  },
};

function slim(t: q.TradeRow | null) {
  return t && { name: t.company ?? t.ticker, pnlUsd: t.pnlUsd, pnlPct: t.pnlPct };
}

export type SectionKey = keyof typeof SECTIONS;
export type SectionData<K extends SectionKey> = Awaited<ReturnType<(typeof SECTIONS)[K]>>;
