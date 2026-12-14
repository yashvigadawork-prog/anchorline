// Written by backend, to be reviewed. Checks readonly-role.sql on in-memory Postgres.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { seed } from "@/lib/db/seed";
import { failure, freshDb } from "./_db-test-utils";

let client: PGlite;
beforeAll(async () => {
  const f = await freshDb();
  client = f.client;
  await seed(f.db);
  await client.query(
    "insert into emails (direction, message_id, category, verification, from_addr, subject, body) values ('inbound', 'k1', 'question', 'verified', 'k@x.com', 's', 'private body')",
  );
  await client.exec(readFileSync("src/lib/db/readonly-role.sql", "utf8"));
  await client.exec("set role anchorline_readonly");
});
afterAll(() => client.close());

describe("read-only role", () => {
  it("can read what the dashboard needs", async () => {
    expect(await failure(client, "select label, share_pct from families")).toBeNull();
    expect(await failure(client, "select id, from_domain, category, verification from emails")).toBeNull();
    expect(await failure(client, "select status, started_at from job_runs")).toBeNull();
  });
  it("cannot read emails.body, from_addr, subject, orders.raw or job_runs.error", async () => {
    for (const q of [
      "select body from emails", "select from_addr from emails", "select subject from emails",
      "select auth_results from emails", "select * from emails", "select raw from orders", "select error from job_runs",
    ]) expect(await failure(client, q), q).toMatch(/permission denied/);
  });
  it("cannot read tables it was not given", async () => {
    for (const t of ["fetch_cache", "state_transitions"])
      expect(await failure(client, `select 1 from ${t}`), t).toMatch(/permission denied/);
  });
  it("reads llm_calls cost columns and pending_confirmations without its private columns", async () => {
    expect(await failure(client, "select id, stage, prompt_version, model, tokens_in, tokens_out, cost_usd, status, at from llm_calls")).toBeNull();
    expect(await failure(client, "select ref_code, kind, status, patch from pending_confirmations")).toBeNull();
    for (const q of ["select * from llm_calls", "select output_json from llm_calls", "select prompt_name from llm_calls", "select * from pending_confirmations", "select thread_message_ids from pending_confirmations"])
      expect(await failure(client, q), q).toMatch(/permission denied/);
  });
  it("cannot write", async () => {
    expect(await failure(client, "insert into families (label, share_pct) values ('x', 1)")).toMatch(/permission denied/);
    expect(await failure(client, "update families set share_pct = 1")).toMatch(/permission denied/);
    expect(await failure(client, "delete from families")).toMatch(/permission denied/);
    expect(await failure(client, "drop table families")).toMatch(/must be owner|permission denied/);
  });
});
