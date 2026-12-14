import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";
import { assertDbChangeAllowed } from "./src/lib/db/guard";

config({ path: ".env.local", quiet: true });

// Also guards a direct `drizzle-kit migrate` or `push`. Use `npm run db:migrate` instead.
if (process.argv.some((a) => a === "migrate" || a === "push")) {
  assertDbChangeAllowed(process.env.APP_ENV, process.argv);
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.ts",
  out: "./src/lib/db/migrations",
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
