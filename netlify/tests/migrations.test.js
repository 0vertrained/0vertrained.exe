// Static checks on the v40 and v41 migrations. Their behaviour was exercised
// against PostgreSQL 16 when they were written; these pin the clauses it rests on.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = path => readFileSync(path, "utf8").replace(/\s+/g, " ");

describe("migration_v40_store_subscription_takeover", () => {
  const sql = read("supabase/migration_v40_store_subscription_takeover.sql");
  it("records the purchase date the row follows and keeps older callers working", () => {
    expect(sql).toContain("add column if not exists purchased_at timestamptz");
    expect(sql).toContain("drop function if exists public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz);");
    expect(sql).toContain("p_purchased_at timestamptz default null");
  });
  it("lets the same athlete update in check order and another athlete take over only with a newer purchase", () => {
    expect(sql).toContain("where (s.user_id = excluded.user_id and s.checked_at <= excluded.checked_at) or (s.user_id <> excluded.user_id and excluded.purchased_at > coalesce(s.purchased_at, '-infinity'::timestamptz))");
    expect(sql).toContain("user_id = excluded.user_id");
  });
  it("stays callable only by the service role", () => {
    expect(sql).toContain("revoke all on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;");
    expect(sql).toContain("grant execute on function public.apply_store_status(text, text, uuid, text, timestamptz, timestamptz, timestamptz) to service_role;");
  });
});

describe("migration_v41_profile_required_writes", () => {
  const profileCheck = "exists (select 1 from public.profiles p where p.id = auth.uid())";
  it.each(["supabase/migration_v41_profile_required_writes.sql", "supabase/schema.sql"])("%s requires a profile to insert or update entries", path => {
    const sql = read(path);
    for (const policy of ["entries_insert_own", "entries_update_own"]) {
      const definition = sql.split(`create policy "${policy}"`)[1].split(";")[0];
      expect(definition).toContain("auth.uid() = user_id");
      expect(definition).toContain(profileCheck);
    }
  });
  it("defines the schema's entry write policies after the profiles table they reference", () => {
    const sql = read("supabase/schema.sql");
    expect(sql.indexOf('create policy "entries_insert_own"')).toBeGreaterThan(sql.indexOf("create table if not exists public.profiles"));
    expect(sql.match(/create policy "entries_insert_own"/g)).toHaveLength(1);
  });
});
