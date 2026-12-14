/** External news link. A link that did not answer with 2xx is still shown, with a warning. */
export function NewsLink({ url, urlStatus, children }: { url: string; urlStatus: number | null; children: React.ReactNode }) {
  const ok = urlStatus != null && urlStatus >= 200 && urlStatus < 300;
  const safe = /^https?:\/\//i.test(url);
  return (
    <>
      {safe ? <a href={url} target="_blank" rel="noopener noreferrer">{children}<span className="sr-only"> (opens in a new tab)</span></a> : <span>{children}</span>}
      {!ok && <span className="ml-2 text-sm text-[var(--warn-fg)]"> link may be unavailable</span>}
    </>
  );
}
