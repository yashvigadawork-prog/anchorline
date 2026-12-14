"use client";
import { useRouter } from "next/navigation";

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-busy="true" role="status" className="space-y-3">
      <span className="sr-only">Loading latest numbers...</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-6 animate-pulse rounded-full bg-surface-2 motion-reduce:animate-none" style={{ width: `${90 - i * 12}%` }} />)}
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="rounded-2xl border border-dashed border-line p-4 text-muted">{children}</p>;
}

export function ErrorState() {
  const router = useRouter();
  return (
    <div role="alert" className="rounded-2xl border border-[var(--loss)] bg-[var(--loss-bg)] p-4">
      <p>We could not load this part. Other parts are fine.</p>
      <button type="button" className="btn mt-2" onClick={() => router.refresh()}>Try again</button>
    </div>
  );
}
