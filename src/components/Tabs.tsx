"use client";
import { useEffect, useRef, useState } from "react";
import { Icon, type IconName } from "./Icon";

export type Tab = { id: string; label: string; icon: IconName; sections: string[]; body: React.ReactNode };

/** Splits a long page into a few views. Panels stay mounted, and a link to a section opens its view. */
export function Tabs({ label, tabs }: { label: string; tabs: Tab[] }) {
  const [open, setOpen] = useState(tabs[0].id);
  const [deep, setDeep] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const select = (id: string) => {
    setOpen(id);
    history.replaceState(null, "", `#${id}`);
    // switching from far down starts the new view at its beginning, not halfway through
    const top = list.current?.parentElement?.offsetTop ?? 0;
    if (window.scrollY > top) window.scrollTo({ top, behavior: "instant" });
  };
  useEffect(() => {
    const fromHash = () => {
      const h = location.hash.slice(1);
      const tab = tabs.find((t) => t.id === h || t.sections.includes(h));
      if (tab) setOpen(tab.id);
    };
    const onScroll = () => setDeep(window.scrollY > 600);
    fromHash();
    window.addEventListener("hashchange", fromHash);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("hashchange", fromHash); window.removeEventListener("scroll", onScroll); };
  }, [tabs]);
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const next = tabs[(tabs.findIndex((t) => t.id === open) + step + tabs.length) % tabs.length].id;
    select(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  return (
    <div>
      <div ref={list} role="tablist" aria-label={label} onKeyDown={onKey} className="sticky top-12 z-20 -mx-4 bg-bg px-4 py-2 sm:-mx-6 sm:top-14 sm:px-6">
        <div className="grid grid-cols-4 gap-1 rounded-3xl bg-surface-2 p-1">
          {tabs.map((t) => (
            <button key={t.id} id={`tab-${t.id}`} type="button" role="tab" aria-selected={open === t.id} aria-controls={`panel-${t.id}`} tabIndex={open === t.id ? 0 : -1}
              className="tab flex flex-col items-center justify-center gap-0.5 !rounded-[20px] !px-1 py-1 text-xs font-semibold sm:flex-row sm:gap-2 sm:text-sm" onClick={() => select(t.id)}>
              <Icon name={t.icon} size={18} />{t.label}
            </button>
          ))}
        </div>
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={`panel-${t.id}`} role="tabpanel" aria-labelledby={`tab-${t.id}`} hidden={open !== t.id} className="space-y-6 pt-3">{t.body}</div>
      ))}
      {deep && (
        <button type="button" className="btn rise fixed bottom-24 right-4 z-30 !border-brand !bg-brand font-semibold !text-white shadow-[var(--shadow)] lg:bottom-6 lg:right-6"
          onClick={() => window.scrollTo({ top: 0 })}>
          <Icon name="arrow" size={18} className="-rotate-90" />Top
        </button>
      )}
    </div>
  );
}
