import { money } from "@/lib/dashboard/format";

export type Series = { name: string; color: string; dashed?: boolean; points: { x: number; y: number }[] };
export type Marker = { x: number; y: number; color: string; label: string };

/**
 * Plain SVG line chart (no chart library): stretched lines, HTML labels so text never distorts.
 * Always carries a text summary and a "View as table" section (UX_SPEC section 8).
 */
export function LineChart({ series, summary, xLabels, markers = [], format = money, tableHeads, tableRows, caption }: {
  series: Series[]; summary: string; xLabels: [string, string]; markers?: Marker[]; format?: (n: number) => string;
  tableHeads: string[]; tableRows: string[][]; caption: string;
}) {
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return (
    <div className="relative h-[220px] overflow-hidden rounded-2xl border border-dashed border-line">
      <svg viewBox="0 0 1000 220" preserveAspectRatio="none" className="h-full w-full text-line" aria-hidden="true">
        {[55, 110, 165].map((y) => <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="currentColor" vectorEffect="non-scaling-stroke" />)}
        <polyline points="0,180 150,160 300,170 450,125 600,140 750,90 900,100 1000,60" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="6 6" vectorEffect="non-scaling-stroke" />
      </svg>
      <p className="absolute inset-0 grid place-content-center px-4 text-center text-muted">The chart appears after the first full day.</p>
    </div>
  );
  const xs = all.map((p) => p.x), ys = all.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 === y0) { y0 -= 1; y1 += 1; }
  const pad = (y1 - y0) * 0.08; y0 -= pad; y1 += pad;
  const W = 1000, H = 220;
  const px = (x: number) => (x1 === x0 ? 0 : ((x - x0) / (x1 - x0)) * W);
  const py = (y: number) => H - ((y - y0) / (y1 - y0)) * H;
  return (
    <figure>
      <figcaption className="sr-only">{caption}</figcaption>
      <div className="flex gap-2">
        <div className="num flex w-20 flex-none flex-col justify-between text-xs text-muted" aria-hidden="true">
          <span>{format(y1)}</span><span>{format(y0)}</span>
        </div>
        <div className="relative h-[220px] flex-1">
          <svg role="img" aria-label={summary} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="wipe h-full w-full border-b border-l border-line">
            <defs><linearGradient id="area-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--brand)" stopOpacity="0.35" /><stop offset="1" stopColor="var(--brand)" stopOpacity="0" /></linearGradient></defs>
            {series.length <= 2 && series[0] && !series[0].dashed && series[0].points.length > 1 && (
              <polygon fill="url(#area-fill)" points={`${px(series[0].points[0].x).toFixed(1)},${H} ${series[0].points.map((p) => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(" ")} ${px(series[0].points.at(-1)!.x).toFixed(1)},${H}`} />
            )}
            {[0.25, 0.5, 0.75].map((f) => <line key={f} x1="0" x2={W} y1={H * f} y2={H * f} stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
            {series.map((s) => (
              <polyline key={s.name} fill="none" stroke={s.color} strokeWidth="2.5" strokeLinejoin="round" strokeDasharray={s.dashed ? "6 4" : undefined}
                vectorEffect="non-scaling-stroke" points={s.points.map((p) => `${px(p.x).toFixed(1)},${py(p.y).toFixed(1)}`).join(" ")} />
            ))}
          </svg>
          {markers.map((m, i) => (
            <button key={i} type="button" title={m.label} aria-label={m.label}
              className="absolute -ml-[22px] -mt-[22px] flex h-[44px] w-[44px] items-center justify-center bg-transparent p-0"
              style={{ left: `${(px(m.x) / W) * 100}%`, top: `${(py(m.y) / H) * 100}%` }}>
              <span className="block h-2.5 w-2.5 rounded-full border-2 border-surface" style={{ background: m.color }} />
            </button>
          ))}
        </div>
      </div>
      <div className="num ml-[88px] flex justify-between text-xs text-muted"><span>{xLabels[0]}</span><span>{xLabels[1]}</span></div>
      <ul className="mt-2 flex flex-wrap gap-x-4 text-sm">
        {series.map((s) => (
          <li key={s.name} className="flex items-center gap-2">
            <svg width="24" height="8" aria-hidden="true"><line x1="0" x2="24" y1="4" y2="4" stroke={s.color} strokeWidth="2" strokeDasharray={s.dashed ? "6 4" : undefined} /></svg>{s.name}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm text-muted">{summary}</p>
      <details className="mt-2">
        <summary className="tap flex cursor-pointer items-center text-accent">View as table</summary>
        <div className="scroll-x max-h-64 overflow-y-auto">
          <table className="data num"><caption>{caption}</caption>
            <thead><tr>{tableHeads.map((h) => <th key={h} scope="col">{h}</th>)}</tr></thead>
            <tbody>{tableRows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row" className="font-normal">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
