// The one cached door to the database for pages (docs/ARCHITECTURE.md section 12, rule 3): 60 seconds.
// A thrown error is never cached, so "Try again" really tries again.
import { cacheLife } from "next/cache";
import { ro } from "./db";
import { SECTIONS, type SectionData as Ret, type SectionKey } from "./sections";

export async function loadSection<K extends SectionKey>(key: K, arg?: number): Promise<Ret<K>> {
  "use cache";
  cacheLife({ stale: 30, revalidate: 60, expire: 300 });
  const f = SECTIONS[key] as (db: ReturnType<typeof ro>, a?: number) => Promise<Ret<K>>;
  return f(ro(), arg);
}
