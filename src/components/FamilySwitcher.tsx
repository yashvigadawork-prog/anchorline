"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Icon } from "./Icon";

const COUNT = 14;

/** Jump to any family, or step to the one before or after, without going back to the list. */
export function FamilySwitcher({ n }: { n: number }) {
  const router = useRouter();
  const step = (to: number) => ((to - 1 + COUNT) % COUNT) + 1;
  return (
    <div className="flex items-center gap-2">
      <Link href={`/family/${step(n - 1)}`} className="chip-link !px-3" aria-label={`Previous: Family ${step(n - 1)}`}><Icon name="arrow" size={18} className="rotate-180" /></Link>
      <select aria-label="Choose a family" className="btn min-h-[44px] font-semibold" value={n} onChange={(e) => router.push(`/family/${e.target.value}`)}>
        {Array.from({ length: COUNT }, (_, i) => <option key={i} value={i + 1}>Family {i + 1}</option>)}
      </select>
      <Link href={`/family/${step(n + 1)}`} className="chip-link !px-3" aria-label={`Next: Family ${step(n + 1)}`}><Icon name="arrow" size={18} /></Link>
    </div>
  );
}
