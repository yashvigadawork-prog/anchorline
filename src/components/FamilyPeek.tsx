"use client";
import Link from "next/link";
import { useState } from "react";
import { money } from "@/lib/dashboard/format";
import { Icon } from "./Icon";

/** Tap a family to see it right here; the full page is one more tap away. */
export function FamilyPeek({ fams }: { fams: { n: number; label: string; share: number; value: number }[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const f = fams.find((x) => x.n === open);
  return (
    <div>
      <ul className="grid grid-cols-4 gap-2 sm:gap-3 lg:grid-cols-7">
        {fams.map((x) => (
          <li key={x.n}>
            <button type="button" aria-expanded={open === x.n} aria-controls="family-peek" onClick={() => setOpen(open === x.n ? null : x.n)}
              className={`tile !px-1 tap lift flex h-full w-full cursor-pointer flex-col items-center gap-2 border-2 text-center text-xs font-semibold text-ink sm:text-sm ${open === x.n ? "border-brand" : "border-transparent"}`}>
              <span className={`display grid h-11 w-11 place-items-center rounded-full text-base ${x.n % 2 ? "bg-brand text-white" : "bg-lime text-lime-ink"}`} aria-hidden="true">{x.n}</span>
              {x.label}
            </button>
          </li>
        ))}
      </ul>
      <div id="family-peek" aria-live="polite">
        {f && (
          <div key={f.n} ref={(el) => el?.scrollIntoView({ block: "nearest" })} className="card-deep rise mt-3 mb-1 scroll-mb-28 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm text-muted">{f.label}: {f.share}% of the pool. Illustrative share, not real data.</p>
              <p className="display num mt-1 text-3xl font-semibold">{money(f.value)}</p>
            </div>
            <Link href={`/family/${f.n}`} className="btn !border-transparent !bg-lime font-semibold !text-lime-ink no-underline">
              Open {f.label}&apos;s full page<Icon name="arrow" size={18} />
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
