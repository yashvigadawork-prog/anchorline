"use client";
import { useState } from "react";

/** Pill tabs over server-rendered panels. */
export function RangeTabs({ label, panels }: { label: string; panels: { name: string; body: React.ReactNode }[] }) {
  const [i, setI] = useState(panels.length - 1);
  return (
    <div>
      <div role="group" aria-label={label} className="mb-4 inline-flex gap-1 rounded-full bg-surface-2 p-1">
        {panels.map((p, k) => <button key={p.name} type="button" className="tab text-sm font-semibold" aria-pressed={i === k} onClick={() => setI(k)}>{p.name}</button>)}
      </div>
      <div key={i}>{panels[i].body}</div>
    </div>
  );
}
