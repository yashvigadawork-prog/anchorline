// Written by backend, to be reviewed. In-memory Postgres (PGlite, dev-only) with the real migrations applied.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";

export async function freshDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "src/lib/db/migrations" });
  return { client, db };
}

/** Runs a statement and returns the error message, or null if it succeeded. */
export async function failure(client: PGlite, sqlText: string): Promise<string | null> {
  try {
    await client.query(sqlText);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
