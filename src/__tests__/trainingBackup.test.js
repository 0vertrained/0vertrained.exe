import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PROGRAM, PROGRAM_PRESETS } from "../constants";
import { createTrainingBackup, readTrainingBackup } from "../trainingBackup";
import { restoreTrainingBackup, setCachedUserId } from "../data";
import { supabase } from "../supabaseClient";

vi.mock("../supabaseClient", () => ({ supabase: { rpc: vi.fn() } }));
const sample = (overrides = {}) => createTrainingBackup({
  entries: { "2026-11-26": { workout: { exercises: { Bench: { sets: [{ weight: "220.462262", reps: "8" }] } } } } },
  program: { ...DEFAULT_PROGRAM, __raceBuild: { title: "Trail 50K", startDate: "2026-11-25" } },
  settings: { weightUnit: "kg", goals: { protein: 180 }, savedFoods: [{ name: "Oats" }], ouraConnected: true, username: "private" },
  complete: true, ...overrides,
});

describe("portable training backups", () => {
  it("round-trips every supplied program, race overlay, and AM/PM session with no unit conversion", () => {
    for (const preset of Object.values(PROGRAM_PRESETS)) {
      const program = { ...(preset.program || DEFAULT_PROGRAM), __raceBuild: { id: "trail", startDate: "2026-11-25" } };
      const raw = sample({ program });
      const backup = readTrainingBackup(JSON.parse(JSON.stringify(raw)));
      expect(backup.error, preset.name).toBeUndefined();
      expect(backup.program).toEqual(program);
      expect(backup.entries).toEqual(raw.entries);
      expect(backup.preferences).toEqual({ weightUnit: "kg", goals: { protein: 180 }, savedFoods: [{ name: "Oats" }] });
    }
  });
  it("supports new accounts, partial exports, and sparse legacy date maps", () => {
    expect(readTrainingBackup(sample({ entries: {}, complete: false }))).toMatchObject({ entries: {}, partial: true });
    expect(readTrainingBackup({ "2025-01-01": { workout: { exercises: { A: { sets: [null, { reps: 8 }] } } } } }))
      .toMatchObject({ legacy: true, program: null, preferences: {}, entries: { "2025-01-01": { workout: { exercises: { A: { sets: [{ done: false }, { reps: 8 }] } } } } } });
  });
  it("rejects damaged programs, unsupported versions and account-bound preferences before any write", () => {
    for (const change of [{ version: 2 }, { entries: { Monday: {} } }, { program: { ...DEFAULT_PROGRAM, Friday: { lifting: "bad" } } },
      { preferences: { ouraConnected: true } }, { preferences: { weightUnit: "oz" } },
      JSON.parse('{"preferences":{"goals":{"__proto__":{}}}}')]) {
      expect(readTrainingBackup({ ...sample(), ...change }).error).toBeTruthy();
    }
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
  it("binds one all-or-nothing request to the owner and surfaces errors so the same file can be retried", async () => {
    const backup = readTrainingBackup(sample());
    setCachedUserId("athlete");
    expect((await restoreTrainingBackup(backup, "other")).error).toBeTruthy();
    expect(supabase.rpc).not.toHaveBeenCalled();
    supabase.rpc.mockResolvedValueOnce({ error: { message: "failed" } }).mockResolvedValueOnce({ error: null });
    expect((await restoreTrainingBackup(backup, "athlete")).error).toMatch(/retry/);
    expect(await restoreTrainingBackup(backup, "athlete")).toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenLastCalledWith("restore_training_backup_v1", {
      expected_owner: "athlete", days: backup.entries, weekly_program: backup.program, preferences: backup.preferences,
    });
  });
});
