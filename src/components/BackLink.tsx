import Link from "next/link";
import { Icon } from "./Icon";

/** A fixed destination rather than browser history, so it never leaves the site when opened from an email. */
export function BackLink({ href = "/", label = "Back to home", compact }: { href?: string; label?: string; compact?: boolean }) {
  return (
    <Link href={href} className={`chip-link font-semibold ${compact ? "flex-none !px-3" : ""}`} aria-label={compact ? label : undefined} title={compact ? label : undefined}>
      <Icon name="arrow" size={18} className="rotate-180" />{compact ? null : label}
    </Link>
  );
}
