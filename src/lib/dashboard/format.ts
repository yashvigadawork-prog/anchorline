// The single place for display formats (UX_SPEC section 6). Pure functions, no I/O.
const TZ = "Asia/Kolkata";
const MINUS = "-"; // ASCII minus, same as the CSV

export const money = (n: number): string =>
  `${n < 0 ? MINUS : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Gains "+$123.45 ▲", losses "-$123.45 ▼", zero "$0.00 -". Never colour alone. */
export function signedMoney(n: number): string {
  const r = Math.round(n * 100) / 100;
  if (r === 0) return "$0.00 -";
  return `${r > 0 ? "+" : MINUS}${money(Math.abs(r))} ${r > 0 ? "▲" : "▼"}`;
}

export const pct = (n: number): string => `${n.toFixed(1)}%`;

/** "+1.2%" or "-1.2%"; a value that rounds to zero is "0.0%". */
export function signedPct(n: number): string {
  const r = Math.round(n * 10) / 10;
  return r === 0 ? "0.0%" : `${r > 0 ? "+" : MINUS}${Math.abs(r).toFixed(1)}%`;
}

export const tone = (n: number | null | undefined): "gain" | "loss" | "flat" =>
  n == null || Math.round(n * 100) === 0 ? "flat" : n > 0 ? "gain" : "loss";

function parts(d: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  });
  return Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value])) as Record<string, string>;
}

/** "14 Dec 2026, 7:00 pm IST" */
export function ist(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "-";
  const p = parts(date);
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()} IST`;
}

/** "14 Dec 2026" */
export function istDay(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return "-";
  const p = parts(date);
  return `${p.day} ${p.month} ${p.year}`;
}

/** "2026-12-14" in IST, used as a filter key. */
export const istKey = (d: Date | string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(d));

/** "2026-12-14" (a date-only value from the database) as "14 Dec 2026". */
export function isoDay(s: string | null | undefined): string {
  if (!s) return "-";
  return istDay(new Date(`${s}T12:00:00Z`));
}

export function timeLeft(closesAt: Date | string | null, now: Date): string {
  if (!closesAt) return "-";
  const ms = new Date(closesAt).getTime() - now.getTime();
  if (ms <= 0) return "closed";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

/** CSV cell: quotes, and a leading = + - @ is neutralised so a spreadsheet never runs it. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v == null ? "" : String(v);
  if (/^[=+@]/.test(s) || (/^-/.test(s) && Number.isNaN(Number(s)))) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const SETTING: Record<string, [string, string?]> = {
  max_position_pct: ["Max new buy per stock", "%"], hard_cap_pct: ["Max per stock", "%"], cap_exit_trigger_pct: ["Sell a stock that grows past", "%"],
  position_size_pct_by_tier: ["Buy size by confidence level", "%"], cash_reserve_pct: ["Cash kept aside", "%"], max_open_positions: ["Max stocks held"],
  max_hold_trading_days: ["Max trading days held"], stop_loss_pct: ["Safety sell after a fall of", "%"], take_profit_pct: ["Profit target", "%"],
  max_sector_pct: ["Max per industry", "%"], daily_loss_halt_pct: ["Pause after a daily loss of", "%"], drawdown_halt_pct: ["Pause after a total fall of", "%"],
  min_price_usd: ["Lowest share price ($)"], min_avg_dollar_volume_usd: ["Lowest daily trading value ($)"], min_trade_size_usd: ["Smallest buy ($)"],
  skip_if_above_decision_price_pct: ["Skip a buy if the price has risen", "%"], target_completed_trades: ["Target completed trades"],
  min_quality_score: ["Lowest news quality score"], blocked_tickers: ["Blocked stocks"], blocked_sectors: ["Blocked industries"], new_entries_paused: ["New buys paused"],
};

/** Rule settings as plain lines, "Max per stock: 10% to 8%". With `prev`, only what changed. */
export function settingLines(next: unknown, prev?: unknown): string[] {
  const n = (next ?? {}) as Record<string, unknown>, p = prev as Record<string, unknown> | undefined;
  const show = (v: unknown, unit = ""): string =>
    v == null || (Array.isArray(v) && v.length === 0) ? "none"
    : Array.isArray(v) ? v.join(", ")
    : typeof v === "boolean" ? (v ? "yes" : "no")
    : typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${x}${unit}`).join(", ")
    : `${typeof v === "number" ? v.toLocaleString("en-US") : v}${unit}`;
  return Object.entries(n).flatMap(([key, value]) => {
    const [label, unit] = SETTING[key] ?? [key.replaceAll("_", " ")];
    if (!p) return [`${label}: ${show(value, unit)}`];
    if (!(key in p) && show(value) === "none" || !(key in p) && value === false) return []; // a new field at its default is not a change
    const was = show(p[key], unit), now = show(value, unit);
    return was === now ? [] : [`${label}: ${key in p ? `${was} to ` : ""}${now}`];
  });
}

export const EXIT_WORDS: Record<string, string> = {
  time_limit: "3-day time limit", stop_loss: "automatic safety sell (stop-loss)", take_profit: "profit target",
  adverse_news: "bad news arrived", rule_change: "rule change", cap_protection: "position got too large",
  halt: "trading was paused", pilot_end: "pilot ended",
};
