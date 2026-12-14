// npm run db:seed. Idempotent.
import { createDb } from "../src/lib/db/client";
import { seed } from "../src/lib/db/seed";
import { runDbScript } from "./_db-script";

void runDbScript("seed", async (url) => {
  const db = createDb(url);
  try {
    await seed(db);
  } finally {
    await db.close();
  }
});
