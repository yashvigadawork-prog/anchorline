// Shared start-up for db scripts: load .env.local, apply the production guard, never print the URL.
import { config } from "dotenv";
import { redact } from "../src/lib/config/env";
import { assertDbChangeAllowed } from "../src/lib/db/guard";

export async function runDbScript(label: string, fn: (url: string) => Promise<void>): Promise<void> {
  config({ path: ".env.local", quiet: true });
  try {
    assertDbChangeAllowed(process.env.APP_ENV, process.argv);
    const url = (process.env.DATABASE_URL ?? "").trim();
    if (url === "") throw new Error("DATABASE_URL is blank. Set it in .env.local first.");
    await fn(url);
    console.log(`${label}: done.`);
  } catch (e) {
    console.error(`${label} failed: ${redact(e instanceof Error ? e.message : String(e))}`);
    process.exitCode = 1;
  }
}
