"use client";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <div role="alert" className="card">
      <h1 className="text-2xl font-semibold">We could not load this page</h1>
      <p className="mt-2">The dashboard cannot reach its data right now. Nothing has been lost; the system keeps running. Try again in a minute.</p>
      <button type="button" className="btn mt-4" onClick={() => retry()}>Try again</button>
    </div>
  );
}
