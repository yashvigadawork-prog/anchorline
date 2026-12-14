// npm run db:migrate. Applies the committed SQL files in src/lib/db/migrations.
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { createDb } from "../src/lib/db/client";
import { runDbScript } from "./_db-script";

void runDbScript("migrate", async (url) => {
  const db = createDb(url);
  try {
    await migrate(db, { migrationsFolder: "src/lib/db/migrations" });
  } finally {
    await db.close();
  }
});
