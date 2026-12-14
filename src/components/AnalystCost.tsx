"use client";
import { useState } from "react";
import { money } from "@/lib/dashboard/format";

const HOURS_A_DAY = 2; // from the assignment: what the analyst spends before each US market open

/** Running cost beside the time it replaces. Karthik types the value of an hour; no salary is assumed. */
export function AnalystCost({ total, days }: { total: number; days: number }) {
  const [rate, setRate] = useState("");
  const hours = HOURS_A_DAY * days;
  const worth = Number(rate) > 0 ? Number(rate) * hours : null;
  return (
    <div className="card-lime">
      <h3 className="display text-lg font-semibold">Compared with the analyst</h3>
      <p className="mt-2">
        {days === 0 ? "The analyst this replaces spends about 2 hours before each US market open. No running costs are recorded yet."
          : `Over ${days} day${days > 1 ? "s" : ""}, the system cost about ${money(total)} (estimate). The analyst would have spent about ${hours} hours.`}
      </p>
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm font-semibold">
        Your value for one analyst hour, in dollars
        <input inputMode="decimal" className="min-h-[44px] w-28 rounded-2xl border border-current bg-transparent px-3" value={rate} onChange={(e) => setRate(e.target.value.replace(/[^\d.]/g, ""))} />
      </label>
      {worth != null && days > 0 && <p className="mt-2 font-semibold" aria-live="polite">Analyst time: {money(worth)}. System: {money(total)}. Difference: {money(worth - total)}.</p>}
    </div>
  );
}
