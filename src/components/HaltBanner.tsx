import { BRAKE_MEANING, type Brake } from "@/lib/dashboard/queries";
import { ist } from "@/lib/dashboard/format";
import { Icon } from "./Icon";

/** Red-outlined, icon plus words, not dismissible. Karthik gets brake names; others get the soft version. */
export function HaltBanner({ brakes, detailed }: { brakes: Brake[]; detailed: boolean }) {
  if (brakes.length === 0) return null;
  const since = ist(brakes.at(-1)!.at);
  return (
    <div role="alert" className="sticky top-14 z-30 mb-4 rounded-2xl border-2 border-[var(--loss)] bg-[var(--loss-bg)] p-4">
      <p className="font-semibold"><Icon name="pause" size={18} className="mr-2 inline" />{detailed ? `Trading is paused. Existing protections stay on. Since ${since}.` : "Trading is paused as a safety step. Your money is not at risk from new trades while paused."}</p>
      {detailed && (
        <ul className="mt-2 list-disc pl-5 text-sm">
          {brakes.map((b) => <li key={b.id}>{b.brake}: {BRAKE_MEANING[b.brake] ?? BRAKE_MEANING.other}. Since {ist(b.at)}. Not reset yet.</li>)}
        </ul>
      )}
    </div>
  );
}
