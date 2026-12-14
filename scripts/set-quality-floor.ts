// npm run db:floor. Saves the quality-score floor (45) as a rule version. Idempotent.
import { createDb } from "../src/lib/db/client";
import { SystemClock } from "../src/lib/market/clock";
import { ensureQualityFloor } from "../src/lib/rules/floor";
import { runDbScript } from "./_db-script";

void runDbScript("set-quality-floor", async (url) => {
  const db = createDb(url);
  try {
    const id = await ensureQualityFloor(db, new SystemClock().now());
    console.log(id === null ? "Floor already set. Nothing changed." : `Saved rule version ${id} with floor 45.`);
  } finally {
    await db.close();
  }
});
