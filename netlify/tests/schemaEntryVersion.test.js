// Re-running supabase/schema.sql after migration_v42_entry_versions must keep
// the strictly ordered entry versions ovt_save_entry relies on, not put back
// the generic now() trigger.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = path => readFileSync(path, "utf8").replace(/\s+/g, " ");
const functionBody = (sql, name) => sql.split(`create or replace function public.${name}()`)[1].split("$$")[1];
const entriesTrigger = sql => sql.split("create trigger entries_touch")[1].split(";")[0];

describe("the entries version trigger", () => {
  const schema = read("supabase/schema.sql");
  const v42 = read("supabase/migration_v42_entry_versions.sql");

  it("is the v42 trigger in the base schema", () => {
    expect(entriesTrigger(schema)).toBe(entriesTrigger(v42));
    expect(entriesTrigger(schema)).toContain("execute function public.touch_entry_version()");
  });

  it("defines the same version function as v42", () => {
    expect(functionBody(schema, "touch_entry_version")).toBe(functionBody(v42, "touch_entry_version"));
    expect(schema).toContain("revoke all on function public.touch_entry_version() from public;");
  });

  it("keeps the generic function for the other tables' triggers", () => {
    expect(schema).toContain("create or replace function public.touch_updated_at()");
    expect(schema.match(/create trigger entries_touch/g)).toHaveLength(1);
  });
});
