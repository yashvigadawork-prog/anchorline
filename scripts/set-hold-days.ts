// npm run db:hold. Saves the 2-day hold limit as a rule version. Idempotent.
import { createDb } from "../src/lib/db/client";
import { SystemClock } from "../src/lib/market/clock";
import { ensureHoldDays } from "../src/lib/rules/hold";
import { runDbScript } from "./_db-script";

void runDbScript("set-hold-days", async (url) => {
  const db = createDb(url);
  try {
    const id = await ensureHoldDays(db, new SystemClock().now());
    console.log(id === null ? "Hold limit already 2. Nothing changed." : `Saved rule version ${id} with a 2-day hold.`);
  } finally {
    await db.close();
  }
});
