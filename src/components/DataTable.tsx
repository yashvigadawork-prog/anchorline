import { EmptyState } from "./States";

export type Col<T> = { head: string; cell: (row: T) => React.ReactNode; num?: boolean; wide?: boolean };

/** Table that becomes stacked cards on phones. An empty table shows one sentence, never blank. */
export function DataTable<T>({ caption, cols, rows, empty, rowKey }: {
  caption: string; cols: Col<T>[]; rows: T[]; empty: string; rowKey: (r: T, i: number) => string | number;
}) {
  if (rows.length === 0) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className="scroll-x">
      <table className="data stack">
        <caption>{caption}</caption>
        <thead><tr>{cols.map((c) => <th key={c.head} scope="col">{c.head}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={rowKey(r, i)}>
              {cols.map((c) => <td key={c.head} data-label={c.head} className={`${c.num ? "num" : ""} ${c.wide ? "wide" : ""}`}>{c.cell(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
