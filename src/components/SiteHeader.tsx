import Link from "next/link";
import { ThemeToggle } from "./ThemeToggle";

export function SiteHeader() {
  return (
    <header className="mx-auto flex w-full max-w-[1200px] items-center justify-between gap-3 px-4 pt-4 sm:px-6">
      <Link href="/" className="display flex items-center gap-2.5 text-lg font-semibold text-ink no-underline">
        <span className="grid h-10 w-10 place-items-center rounded-2xl bg-lime text-lime-ink" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 8v13M8 12h8M4 14c0 4 4 7 8 7s8-3 8-7" /><circle cx="12" cy="5" r="2.5" /></svg>
        </span>
        Anchorline Capital pilot
      </Link>
      <ThemeToggle />
    </header>
  );
}
