// Neon serverless clients. The connection strings are read from the environment and never logged.
import { neon, Pool } from "@neondatabase/serverless";
import { drizzle as drizzleHttp } from "drizzle-orm/neon-http";
import { drizzle as drizzlePool } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

function need(name: "DATABASE_URL" | "DATABASE_URL_READONLY"): string {
  const v = (process.env[name] ?? "").trim();
  if (v === "") throw new Error(`${name} is blank. Set it in .env.local.`);
  return v;
}

/** Read-write client for jobs (pooled DATABASE_URL; WebSocket driver so transactions work). */
export function createDb(url: string = need("DATABASE_URL")) {
  const pool = new Pool({ connectionString: url });
  return Object.assign(drizzlePool(pool, { schema }), { close: () => pool.end() });
}

/** Read-only client for public pages (DATABASE_URL_READONLY, a role that can only SELECT). */
export function createReadonlyDb(url: string = need("DATABASE_URL_READONLY")) {
  return drizzleHttp(neon(url), { schema });
}

export type Db = ReturnType<typeof createDb>;
export { schema };
