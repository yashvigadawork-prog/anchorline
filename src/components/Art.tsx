/** Original line drawing: stacked blocks rising behind an anchor buoy. Decorative only. */
export function HarborArt({ className }: { className?: string }) {
  const block = (x: number, y: number, h: number, top: string, i: number) => (
    <g className="float" style={{ animationDelay: `${i * 0.5}s` }}>
      <path d={`M${x} ${y}l28 -14 28 14 -28 14z`} fill={top} />
      <path d={`M${x} ${y}v${h}l28 14v-${h}z`} fill="#4a1fb8" />
      <path d={`M${x + 28} ${y + 14}v${h}l28 -14v-${h}z`} fill="#6a35ee" />
    </g>
  );
  return (
    <svg viewBox="0 0 240 180" className={className} aria-hidden="true">
      {block(16, 118, 24, "var(--art, #cdf34b)", 0)}
      {block(82, 90, 52, "#a98bff", 1)}
      {block(148, 54, 88, "var(--art, #cdf34b)", 2)}
      <path d="M14 82 66 58l30 14 62-52" fill="none" stroke="var(--art, #cdf34b)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M140 18h20v20" fill="none" stroke="var(--art, #cdf34b)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
