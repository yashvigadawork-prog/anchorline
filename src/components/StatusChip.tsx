import type { Level } from "@/lib/dashboard/metrics";
import { Icon, type IconName } from "./Icon";

const STYLE: Record<Level, { icon: IconName; cls: string }> = {
  running: { icon: "check", cls: "text-[var(--gain)] border-[var(--gain)]" },
  paused: { icon: "pause", cls: "text-[var(--loss)] border-[var(--loss)]" },
  waiting: { icon: "clock", cls: "text-muted border-line" },
  stale: { icon: "alert", cls: "bg-[var(--warn-bg)] text-[var(--warn-fg)] border-[var(--warn-fg)]" },
};

export function StatusChip({ level, label }: { level: Level; label: string }) {
  const s = STYLE[level];
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm font-semibold ${s.cls}`}>
      {level === "running" && <span className="pulse h-2 w-2 flex-none rounded-full bg-current" aria-hidden="true" />}
      <Icon name={s.icon} size={16} />{label}
    </span>
  );
}
