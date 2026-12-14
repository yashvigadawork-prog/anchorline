"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./Icon";

const LINKS: [string, string, IconName][] = [["/", "Home", "home"], ["/karthik", "Karthik", "chart"], ["/overview", "Mr Anand", "person"]];

const item = (on: boolean) =>
  `tap flex flex-1 flex-col items-center justify-center gap-0.5 rounded-full py-2 text-[0.6875rem] font-semibold no-underline transition-colors lg:flex-none lg:rounded-2xl lg:py-3 ${on ? "bg-brand text-white" : "bg-transparent text-muted hover:bg-surface-2 hover:text-ink"}`;

/** Side rail on wide screens, floating pill at the bottom on phones. */
export function NavBar({ path }: { path: string }) {
  return (
    <nav aria-label="Main" className="fixed inset-x-3 bottom-3 z-40 flex justify-between gap-1 rounded-full border border-line bg-surface p-1.5 shadow-[var(--shadow)] lg:inset-x-auto lg:bottom-auto lg:left-4 lg:top-1/2 lg:w-[80px] lg:-translate-y-1/2 lg:flex-col lg:rounded-[28px] lg:p-2">
      {LINKS.filter(([href]) => !path.startsWith("/family") || href === "/").map(([href, label, icon]) => (
        <Link key={href} href={href} aria-current={path === href ? "page" : undefined} className={item(path === href)}>
          <Icon name={icon} size={22} />
          {label}
        </Link>
      ))}
      <button type="button" popoverTarget="family-menu" className={`${item(path.startsWith("/family"))} cursor-pointer border-0`}>
        <Icon name="family" size={22} />
        Families
      </button>
      <div id="family-menu" popover="auto" className="card m-auto w-[min(22rem,calc(100vw-2rem))] text-ink backdrop:bg-black/50">
        <p className="display mb-3 text-lg font-semibold">Choose a family</p>
        <ul className="grid grid-cols-3 gap-2">
          {Array.from({ length: 14 }, (_, i) => i + 1).map((n) => (
            <li key={n}>
              <Link href={`/family/${n}`} aria-current={path === `/family/${n}` ? "page" : undefined}
                onClick={() => document.getElementById("family-menu")?.hidePopover()}
                className={`tap flex items-center justify-center rounded-2xl text-sm font-semibold no-underline ${path === `/family/${n}` ? "bg-brand text-white" : "bg-surface-2 text-ink"}`}>
                Family {n}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </nav>
  );
}

export function NavLinks() {
  return <NavBar path={usePathname()} />;
}
