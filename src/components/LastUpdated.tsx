"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** Re-fetches the page every 60 seconds. Only the "Last updated" text is announced to screen readers. */
export function LastUpdated({ label, renderedAt }: { label: string; renderedAt: string }) {
  const router = useRouter();
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const start = performance.now();
    const tick = setInterval(() => setSecs(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [renderedAt]);
  useEffect(() => {
    const t = setInterval(() => router.refresh(), 60_000);
    return () => clearInterval(t);
  }, [router]);
  return (
    <p className="text-sm text-muted">
      <span aria-live="polite">Last updated {label}</span> <span aria-hidden="true" className="hidden sm:inline">(updated {secs}s ago)</span>
    </p>
  );
}
