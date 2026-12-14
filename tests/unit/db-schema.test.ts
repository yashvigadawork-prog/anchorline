// Written by backend, to be reviewed. Runs the committed migrations on in-memory Postgres.
import { getTableName } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { ALL_TABLES } from "@/lib/db/schema";
import { failure, freshDb } from "./_db-test-utils";

let client: PGlite;
beforeAll(async () => {
  ({ client } = await freshDb());
});
afterAll(() => client.close());

const EXPECTED = [
  "rule_versions", "sources", "source_trust_history", "news_items", "events", "ticker_profiles", "cycles", "trades",
  "orders", "risk_events", "portfolio_snapshots", "emails", "llm_calls", "api_usage", "fetch_cache",
  "state_transitions", "brake_events", "job_runs", "families", "pending_confirmations",
];

describe("schema", () => {
  it("creates all 20 Part 12 tables", async () => {
    const r = await client.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' and table_name not like '\\_\\_%'",
    );
    const names = r.rows.map((x) => x.table_name).sort();
    expect(names).toEqual([...EXPECTED].sort());
    expect(ALL_TABLES.map(getTableName).sort()).toEqual([...EXPECTED].sort());
  });

  it("job_runs is unique on (job_name, trading_date, slot)", async () => {
    const ins = "insert into job_runs (job_name, trading_date, slot, status) values ('decide', '2026-12-14', 'main', 'started')";
    expect(await failure(client, ins)).toBeNull();
    expect(await failure(client, ins)).toMatch(/job_runs_name_date_slot_uq/);
    expect(await failure(client, ins.replace("'main'", "'catchup'"))).toBeNull();
  });

  it("orders.client_order_id is unique", async () => {
    const ins = "insert into orders (client_order_id, side, qty, type, status) values ('c-1', 'buy', 5, 'market', 'new')";
    expect(await failure(client, ins)).toBeNull();
    expect(await failure(client, ins)).toMatch(/orders_client_order_id_uq/);
  });

  it("trades: status enum, one open trade per ticker, reason required once submitted", async () => {
    const t = (code: string, ticker: string, status: string) =>
      `insert into trades (trade_code, ticker, status) values ('${code}', '${ticker}', '${status}')`;
    expect(await failure(client, t("T1", "AAPL", "bogus"))).toMatch(/violates check constraint/);
    expect(await failure(client, t("T1", "AAPL", "planned"))).toBeNull();
    expect(await failure(client, t("T2", "AAPL", "planned"))).toMatch(/trades_one_open_per_ticker_uq/);
    expect(await failure(client, t("T3", "AAPL", "closed"))).toMatch(/trades_event_and_reason_ck/);
    expect(await failure(client, t("T4", "AAPL", "cancelled"))).toBeNull(); // closed-out states may repeat
  });

  it("state_transitions and rule_versions are append-only", async () => {
    await client.query("insert into state_transitions (machine, entity_id, from_state, to_state) values ('trade', 1, null, 'planned')");
    expect(await failure(client, "update state_transitions set to_state = 'open'")).toMatch(/append-only/);
    expect(await failure(client, "delete from state_transitions")).toMatch(/append-only/);
    await client.query("insert into rule_versions (effective_from, created_by, params) values (now(), 'system', '{}')");
    expect(await failure(client, "update rule_versions set note = 'x'")).toMatch(/append-only/);
  });

  it("emails: duplicate message_id fails; unverified senders keep no content", async () => {
    const mail = (mid: string, verification: string, extra = "") =>
      `insert into emails (direction, message_id, category, verification, from_domain ${extra ? ", body" : ""})
       values ('inbound', '${mid}', 'other_sender', '${verification}', 'example.com' ${extra ? `, '${extra}'` : ""})`;
    expect(await failure(client, mail("m1", "other_sender"))).toBeNull();
    expect(await failure(client, mail("m1", "other_sender"))).toMatch(/emails_message_id_uq/);
    expect(await failure(client, mail("m2", "other_sender", "secret text"))).toMatch(/emails_unverified_minimal_ck/);
    expect(await failure(client, mail("m3", "failed", "secret text"))).toMatch(/emails_unverified_minimal_ck/);
    expect(await failure(client, mail("m4", "verified", "hello"))).toBeNull();
    expect(
      await failure(client, "insert into emails (direction, message_id, category, from_addr) values ('inbound', 'm5', 'x', 'a@b.com')"),
    ).toMatch(/emails_inbound_needs_verification_ck|emails_unverified/);
    expect(
      await failure(client, "insert into emails (direction, message_id, category, verification, from_addr) values ('inbound', 'm6', 'x', 'other_sender', 'a@b.com')"),
    ).toMatch(/emails_unverified_minimal_ck/);
  });
});
