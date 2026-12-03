import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PROGRAM, PROGRAM_PRESETS } from "../constants";
import { createTrainingBackup, readTrainingBackup } from "../trainingBackup";
import { restoreTrainingBackup, setCachedUserId } from "../data";
import { supabase } from "../supabaseClient";

vi.mock("../supabaseClient", () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
const sample = (overrides = {}) => createTrainingBackup({
  entries: { "2026-11-26": { workout: { exercises: { Bench: { sets: [{ weight: "220.462262", reps: "8" }] } } } } },
  program: { ...DEFAULT_PROGRAM, __raceBuild: { title: "Trail 50K", startDate: "2026-11-25" } },
  settings: { weightUnit: "kg", goals: { protein: 180 }, savedFoods: [{ name: "Oats" }], ouraConnected: true, username: "private" },
  complete: true, ...overrides,
});
// The account's stored program, as loadProgramChecked reads it.
const storedProgram = (answer) => {
  const query = { select: () => query, eq: () => query, single: async () => answer };
  supabase.from.mockReturnValue(query);
};

describe("portable training backups", () => {
  it("round-trips every supplied program, race overlay, and AM/PM session with no unit conversion", () => {
    for (const preset of Object.values(PROGRAM_PRESETS)) {
      const program = { ...(preset.program || DEFAULT_PROGRAM), __raceBuild: { id: "trail", startDate: "2026-11-25" } };
      const raw = sample({ program });
      const backup = readTrainingBackup(JSON.parse(JSON.stringify(raw)));
      expect(backup.error, preset.name).toBeUndefined();
      expect(backup.program).toEqual(program);
      expect(backup.programNotice).toBeNull();
      expect(backup.entries).toEqual(raw.entries);
      expect(backup.preferences).toEqual({ weightUnit: "kg", goals: { protein: 180 }, savedFoods: [{ name: "Oats" }] });
    }
  });
  it("supports new accounts, partial exports, and sparse legacy date maps", () => {
    expect(readTrainingBackup(sample({ entries: {}, complete: false }))).toMatchObject({ entries: {}, partial: true });
    expect(readTrainingBackup({ "2025-01-01": { workout: { exercises: { A: { sets: [null, { reps: 8 }] } } } } }))
      .toMatchObject({ legacy: true, program: null, preferences: {}, entries: { "2025-01-01": { workout: { exercises: { A: { sets: [{ done: false }, { reps: 8 }] } } } } } });
  });
  it("rejects unsupported versions, damaged logs and account-bound preferences before any write", () => {
    for (const change of [{ version: 2 }, { entries: { Monday: {} } },
      { preferences: { ouraConnected: true } }, { preferences: { weightUnit: "oz" } },
      JSON.parse('{"preferences":{"goals":{"__proto__":{}}}}')]) {
      expect(readTrainingBackup({ ...sample(), ...change }).error).toBeTruthy();
    }
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
  it("restores a program saved with unnamed exercises or no sets, and says what changed", () => {
    const program = { ...DEFAULT_PROGRAM,
      Monday: { ...DEFAULT_PROGRAM.Monday, lifting: [{ name: "Bench", sets: 0, reps: 5 }, { name: "  ", sets: 3, reps: 8 }, { name: "Row", sets: "4", reps: 8 }] },
      Tuesday: { ...DEFAULT_PROGRAM.Tuesday, sessions: [{ id: "am", lifting: [{ name: "Squat", sets: 250, reps: 3 }, { name: "", sets: 2 }] }] },
    };
    const backup = readTrainingBackup(JSON.parse(JSON.stringify(sample({ program }))));
    expect(backup.error).toBeUndefined();
    expect(backup.program.Monday.lifting).toEqual([{ name: "Bench", sets: 1, reps: 5 }, { name: "Row", sets: "4", reps: 8 }]);
    expect(backup.program.Tuesday.sessions[0].lifting).toEqual([{ name: "Squat", sets: 100, reps: 3 }]);
    expect(backup.program.Wednesday).toEqual(DEFAULT_PROGRAM.Wednesday);
    expect(backup.programNotice).toBe("2 exercises without a name will be left out of the program. Set counts on 2 exercises will be corrected to between 1 and 100.");
    expect(backup.entries).toEqual(sample().entries);
  });
  it("keeps the daily logs and preferences when the program can't be read", () => {
    for (const program of [{ ...DEFAULT_PROGRAM, Friday: { lifting: "bad" } }, null, { Monday: DEFAULT_PROGRAM.Monday },
      { ...DEFAULT_PROGRAM, Sunday: { ...DEFAULT_PROGRAM.Sunday, sessions: [{ lifting: [] }] } }]) {
      const backup = readTrainingBackup(sample({ program }));
      expect(backup.error).toBeUndefined();
      expect(backup).toMatchObject({ legacy: false, program: null, entries: sample().entries, preferences: { weightUnit: "kg" } });
      expect(backup.programNotice).toBe("The weekly program in this file can’t be read, so your current program stays. Daily logs and preferences will be restored.");
    }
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
  it("restores the logs of a backup without a readable program over the account's current program", async () => {
    const backup = readTrainingBackup(sample({ program: { ...DEFAULT_PROGRAM, Friday: { lifting: "bad" } } }));
    setCachedUserId("athlete");
    const current = { ...DEFAULT_PROGRAM, Monday: { ...DEFAULT_PROGRAM.Monday, type: "Mine" } };
    supabase.rpc.mockClear();
    storedProgram({ data: null, error: { message: "offline" } });
    expect((await restoreTrainingBackup(backup, "athlete")).error).toMatch(/retry/);
    expect(supabase.rpc).not.toHaveBeenCalled();
    storedProgram({ data: { payload: current }, error: null });
    supabase.rpc.mockResolvedValueOnce({ error: null });
    expect(await restoreTrainingBackup(backup, "athlete")).toEqual({ ok: true });
    expect(supabase.rpc).toHaveBeenLastCalledWith("restore_training_backup_v1", {
      expected_owner: "athlete", days: backup.entries, weekly_program: current, preferences: backup.preferences,
    });
    // No program saved yet: the one the app shows.
    storedProgram({ data: null, error: { code: "PGRST116" } });
    supabase.rpc.mockResolvedValueOnce({ error: null });
    expect(await restoreTrainingBackup(backup, "athlete")).toEqual({ ok: true });
    expect(supabase.rpc.mock.lastCall[1].weekly_program).toEqual(DEFAULT_PROGRAM);
  });
});
