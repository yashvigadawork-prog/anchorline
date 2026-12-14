// The dashboard's only database door. Read-only role in every environment except a local test machine,
// where DATABASE_URL_READONLY may be blank (the test database has no read-only role yet).
import { createReadonlyDb } from "@/lib/db/client";
import type { RoDb } from "./queries";

let cached: RoDb | undefined;
export function ro(): RoDb {
  if (cached) return cached;
  const readonly = (process.env.DATABASE_URL_READONLY ?? "").trim();
  const local = process.env.APP_ENV === "local" ? (process.env.DATABASE_URL ?? "").trim() : "";
  const url = readonly || local;
  if (!url) throw new Error("The read-only database URL is not set.");
  cached = createReadonlyDb(url) as unknown as RoDb;
  return cached;
}
