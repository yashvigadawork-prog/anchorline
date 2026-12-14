// The only code that writes a `status` column (docs/ARCHITECTURE.md 5.4, 13.3). Each move is one
// transaction: compare-and-set on the row plus an append-only state_transitions audit row.
import { and, eq } from "drizzle-orm";
import { job_runs, pending_confirmations, state_transitions, trades } from "@/lib/db/schema";
import { ConcurrentUpdateError, InvalidTransitionError } from "@/lib/safety/errors";
import { INITIAL, TRANSITIONS } from "./tables";
import type { DbOrTx, Machine, Patch, RowOf, StateOf } from "./types";

const TABLES = { trade: trades, confirmation: pending_confirmations, job: job_runs } as const;

// Drizzle's generic table types do not narrow per machine; one loose handle keeps this file short.
// shortcut: runtime values are checked by the tables above, not by the compiler.
/* eslint-disable @typescript-eslint/no-explicit-any */
const asAny = (db: DbOrTx) => db as any;

function refuse(m: Machine, id: number, from: string, to: string, why: string): never {
  console.warn(JSON.stringify({ event: "illegal_transition", machine: m, entityId: id, from, to, why }));
  throw new InvalidTransitionError("state", `${m} ${id}: ${from} -> ${to} refused: ${why}`, {
    code: "STATE_INVALID_TRANSITION", safeDetail: { machine: m, entityId: id, from, to },
  });
}

export async function createWithState<M extends Machine>(
  db: DbOrTx, m: M, row: Omit<RowOf<M>, "id" | "status">, initial: StateOf<M>, reason: string, at: Date,
): Promise<number> {
  if (!(INITIAL[m] as readonly string[]).includes(initial)) refuse(m, 0, "(new)", initial, "not an initial state");
  return asAny(db).transaction(async (tx: any) => {
    const [{ id }] = await tx.insert(TABLES[m]).values({ ...row, status: initial }).returning({ id: TABLES[m].id });
    await tx.insert(state_transitions).values({ machine: m, entity_id: id, from_state: null, to_state: initial, reason, at });
    return id as number;
  });
}

export async function transition<M extends Machine>(
  db: DbOrTx, m: M, entityId: number, to: StateOf<M>,
  opts: { from: StateOf<M>; reason: string; at: Date; patch?: Patch<M> },
): Promise<RowOf<M>> {
  const edge = (TRANSITIONS[m] as readonly { from: string; to: string; guard?: (r: any) => string | null }[])
    .find((e) => e.from === opts.from && e.to === to);
  if (!edge) refuse(m, entityId, opts.from, to, "pair not in the transition table");
  const table: any = TABLES[m];
  return asAny(db).transaction(async (tx: any) => {
    const [row] = await tx.select().from(table).where(eq(table.id, entityId));
    if (!row) throw new ConcurrentUpdateError("state", `${m} ${entityId} not found`, { code: "STATE_NOT_FOUND" });
    if (row.status === to && opts.from !== to) return row; // repeat of a move already made: no second audit row
    if (row.status !== opts.from) {
      throw new ConcurrentUpdateError("state", `${m} ${entityId} is ${row.status}, expected ${opts.from}`, {
        code: "STATE_CONCURRENT_UPDATE", safeDetail: { machine: m, entityId, expected: opts.from, actual: row.status },
      });
    }
    const why = edge!.guard?.(row);
    if (why) refuse(m, entityId, opts.from, to, why);
    const [updated] = await tx.update(table).set({ ...opts.patch, status: to })
      .where(and(eq(table.id, entityId), eq(table.status, opts.from))).returning();
    if (!updated) throw new ConcurrentUpdateError("state", `${m} ${entityId} moved by someone else`, { code: "STATE_CONCURRENT_UPDATE" });
    await tx.insert(state_transitions).values({
      machine: m, entity_id: entityId, from_state: opts.from, to_state: to, reason: opts.reason, at: opts.at,
    });
    return updated as RowOf<M>;
  });
}
