import { Suspense } from "react";
import { connection } from "next/server";
import { loadSection } from "@/lib/dashboard/cached";
import type { SectionData as Ret, SectionKey } from "@/lib/dashboard/sections";
import { SystemClock } from "@/lib/market/clock";
import { ErrorState, Skeleton } from "./States";
import { Icon, type IconName } from "./Icon";

const clock = new SystemClock();

/** Loads one section's data inside its own Suspense boundary; an error here never breaks the rest of the page. */
export async function Loaded<K extends SectionKey>({ k, arg, children }: { k: K; arg?: number; children: (data: Ret<K>, now: Date) => React.ReactNode }) {
  await connection(); // "now" differs per request
  let data: Ret<K>;
  try {
    data = await loadSection(k, arg);
  } catch {
    console.error(`dashboard section failed: ${k}`);
    return <ErrorState />;
  }
  return <>{children(data, clock.now())}</>;
}

export function Section<K extends SectionKey>({ id, title, help, k, arg, children, rows, icon, className, empty }: {
  id?: string; title: string; help?: string; k: K; arg?: number; rows?: number; icon?: IconName; className?: string;
  /** When true for the loaded data, the body folds into one line. */
  empty?: (data: Ret<K>) => boolean; children: (data: Ret<K>, now: Date) => React.ReactNode;
}) {
  const hid = `${id ?? k}-h`;
  return (
    <section id={id} aria-labelledby={hid} className={`card min-w-0 scroll-mt-36 ${className ?? ""}`}>
      <h2 id={hid} className="flex items-center gap-3 text-xl font-semibold sm:text-2xl">
        {icon && <span className="grid h-10 w-10 flex-none place-items-center rounded-2xl bg-brand text-white"><Icon name={icon} /></span>}
        {title}
      </h2>
      {help && <p className="mt-2 max-w-[75ch] text-sm text-muted">{help}</p>}
      <div className="mt-4" />
      <Suspense fallback={<Skeleton rows={rows} />}>
        <Loaded k={k} arg={arg}>
          {(data, now) => (empty?.(data) ? (
            <details className="rounded-2xl border border-dashed border-line px-4">
              <summary className="tap flex cursor-pointer items-center text-muted">Nothing to show yet. Tap to look anyway.</summary>
              <div className="pb-4">{children(data, now)}</div>
            </details>
          ) : children(data, now))}
        </Loaded>
      </Suspense>
    </section>
  );
}
