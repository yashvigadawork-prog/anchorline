import { Icon, type IconName } from "./Icon";

export function SafetyTiles({ items }: { items: [IconName, string][] }) {
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map(([icon, text], i) => (
        <li key={text} className="tile rise flex gap-3 sm:flex-col" style={{ "--i": i } as React.CSSProperties}>
          <span className="grid h-11 w-11 flex-none place-items-center rounded-2xl bg-lime text-lime-ink"><Icon name={icon} /></span>
          {text}
        </li>
      ))}
    </ul>
  );
}
