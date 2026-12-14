import { Suspense } from "react";
import { ist } from "@/lib/dashboard/format";
import { computeStatus, nextDecisionRun, quietDay, quietText } from "@/lib/dashboard/metrics";
import { HaltBanner } from "./HaltBanner";
import { LastUpdated } from "./LastUpdated";
import { Loaded } from "./Section";
import { Skeleton } from "./States";
import { StatusChip } from "./StatusChip";

/** Status chip, stale and market-closed notes, halt banner, quiet-day bar and the 60 s refresher. */
function Inner({ detailed, bars = true }: { detailed: boolean; bars?: boolean }) {
  return (
    <Loaded k="header">
      {(h, now) => {
        const st = computeStatus(h.lastAt ? [{ at: h.lastAt, equity: 0, cash: 0, positionsValue: 0, spy: null, positions: [] }] : [], h.brakes, now);
        const quiet = quietDay(h.cycles);
        return (
          <div className="mb-4 space-y-3">
            {bars && <HaltBanner brakes={h.brakes} detailed={detailed} />}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <StatusChip level={st.level} label={st.label} />
              <span>Next planned decision run: <strong className="text-ink">{ist(nextDecisionRun(now))}</strong></span>
              {h.lastAt ? <LastUpdated label={ist(h.lastAt)} renderedAt={now.toISOString()} /> : <><LastUpdated label={ist(now)} renderedAt={now.toISOString()} /><span>No trading data yet.</span></>}
              {h.lastAt && st.marketNote && <span>{st.marketNote}</span>}
            </div>
            {st.level === "stale" && <p className="rounded-2xl bg-[var(--warn-bg)] p-3 text-[var(--warn-fg)]" role="status">Data may be out of date. Last update {ist(st.lastAt)}.</p>}
            {bars && quiet && <p className="rounded-2xl bg-[var(--info-bg)] p-3 text-[var(--info-fg)]" role="status">{quietText(quiet)}</p>}
          </div>
        );
      }}
    </Loaded>
  );
}

export function PageStatus({ detailed = false, bars = true }: { detailed?: boolean; bars?: boolean }) {
  return <Suspense fallback={<div className="mb-4"><Skeleton rows={1} /></div>}><Inner detailed={detailed} bars={bars} /></Suspense>;
}
