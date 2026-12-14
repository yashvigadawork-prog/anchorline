/** One small hand-drawn icon set (24px grid, 1.8 stroke). Decorative: the words next to it carry the meaning. */
const PATHS = {
  home: "M4 11 12 4l8 7M6 10v10h12V10M10 20v-5h4v5",
  chart: "M4 4v16h16M7 15l4-5 3 3 5-7",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM5 20c1-4 4-5 7-5s6 1 7 5",
  family: "M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM17 12a2.5 2.5 0 1 0 0-5M3 19c.6-3.5 3-5 6-5s5.400 1.5 6 5M17 14c2.400.2 3.6 1.8 4 4.5",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.600 7 7M17 17l1.4 1.400M18.4 5.6 17 7M7 17l-1.400 1.4",
  moon: "M20 14.500A8 8 0 0 1 9.500 4a8 8 0 1 0 10.5 10.500Z",
  wallet: "M4 7h14a2 2 0 0 1 2 2v9H6a2 2 0 0 1-2-2V7Zm0 0 11-3v3M16 13.500h.01",
  up: "M4 17 10 11l4 4 6-8M15 7h5v5",
  shield: "M12 3 5 6v5c0 5 3 8 7 10 4-2 7-5 7-10V6l-7-3ZM9 12l2 2 4-4",
  news: "M5 5h11v14H6a2 2 0 0 1-2-2V5h1Zm11 4h4v8a2 2 0 0 1-4 0M7 9h6M7 13h6M7 16h4",
  bulb: "M9 17h6M10 20h4M12 4a5 5 0 0 0-3 9c.8.8 1 1.400 1 2h4c0-.6.2-1.2 1-2a5 5 0 0 0-3-9Z",
  swap: "M7 7h12l-3-3M17 17H5l3 3",
  flag: "M6 21V4h11l-2 4 2 4H6",
  clock: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8v4l3 2",
  check: "M5 12.500 10 17l9-10",
  pause: "M9 6v12M15 6v12",
  alert: "M12 4 2.500 20h19L12 4ZM12 10v4M12 17h.01",
  coin: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM14.500 9.500C14 8.500 13 8 12 8c-1.400 0-2.5.8-2.500 2s1 1.600 2.500 2 2.500.8 2.500 2-1.100 2-2.500 2c-1 0-2-.5-2.500-1.500M12 6.500v11",
  mail: "M4 6h16v12H4V6Zm0 1 8 6 8-6",
  calendar: "M5 6h14v14H5V6Zm0 4h14M9 4v4M15 4v4",
  list: "M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01",
  stop: "M9 3h6l6 6v6l-6 6H9l-6-6V9l6-6Zm0 9h6",
  pie: "M12 4a8 8 0 1 0 8 8h-8V4ZM15 3.500A8 8 0 0 1 20.500 9H15V3.500Z",
  arrow: "M5 12h14M13 6l6 6-6 6",
  star: "m12 4 2.400 5 5.600.6-4.200 3.800 1.200 5.600-5-3-5 3 1.200-5.600L4 9.600 9.600 9 12 4Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`flex-none ${className ?? ""}`}>
      <path d={PATHS[name]} />
    </svg>
  );
}
