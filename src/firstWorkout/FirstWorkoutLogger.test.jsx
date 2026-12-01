import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FirstWorkoutLogger from "./FirstWorkoutLogger";

afterEach(cleanup);
const todayKey = "2026-11-29";
const click = name => fireEvent.click(screen.getByRole("button", { name }));
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("first workout flow", () => {
  it("logs offline, corrects one set, and explicitly adds a second set", async () => {
    const days = {};
    const onSave = vi.fn((date, updateDay) => { days[date] = updateDay(days[date]); return true; });
    render(<FirstWorkoutLogger todayKey={todayKey} unit="kg" onSave={onSave} isOnline={false} />);
    fill("When", "yesterday");
    fill("Exercise", "Back Squat");
    fill("Reps", "6");
    fill("Weight (kg)", "80");
    click("Save set");
    await screen.findByRole("heading", { name: "Workout saved" });
    expect(screen.getByRole("status").textContent).toMatch(/saved on this device/i);
    click("Edit log"); fill("Reps", "5"); click("Save changes");
    await screen.findByRole("heading", { name: "Workout saved" });
    click("Add another set"); fill("Reps", "8"); click("Save set");
    await screen.findByRole("heading", { name: "Workout saved" });
    expect(days["2026-11-28"].workout.exercises["Back Squat"].sets.map(set => set.reps)).toEqual(["5", "8"]);
  });

  it("requires a confirmed save, retains failed input and then shows real cardio detail", async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce({ ok: true });
    render(<FirstWorkoutLogger todayKey={todayKey} initialKind="cardio" onSave={onSave} />);
    click("Save cardio");
    expect((await screen.findByRole("alert")).textContent).toMatch(/duration or distance/);
    expect(onSave).not.toHaveBeenCalled();
    fill("Activity", "walk"); fill("Duration (minutes)", "23");
    click("Save cardio");
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn’t save/i);
    expect(screen.getByLabelText("Duration (minutes)").value).toBe("23");
    click("Save cardio");
    await screen.findByRole("heading", { name: "Workout saved" });
    expect(screen.getByText("Walk")).toBeTruthy();
    expect(screen.getByText("23:00")).toBeTruthy();
  });

  it("offers the most recent movement and fills its previous values only after an explicit tap", () => {
    const entries = { "2026-11-25": { workout: { exercises: { "Bench Press": { sets: [{ reps: "7", weight: "100", done: true }] } } } } };
    render(<FirstWorkoutLogger todayKey={todayKey} entries={entries} />);
    expect(screen.getByRole("button", { name: /repeat bench press/i })).toBeTruthy();
    fill("Exercise", "Bench Press");
    expect(screen.getByLabelText("Reps").value).toBe("");
    click(/use last set/i);
    expect(screen.getByLabelText("Reps").value).toBe("7");
    expect(screen.getByLabelText("Weight (lb)").value).toBe("100");
  });

  it("starts another date from yesterday, so it saves without picking a date", async () => {
    const days = {};
    render(<FirstWorkoutLogger todayKey={todayKey} onSave={(date, update) => { days[date] = update(days[date]); return true; }} />);
    fill("When", "earlier");
    expect(screen.getByLabelText("Workout date").value).toBe("2026-11-28");
    fill("Workout date", "2026-11-20");
    fill("Exercise", "Bench Press"); fill("Reps", "6"); fill("Weight (lb)", "135");
    click("Save set");
    await screen.findByRole("heading", { name: "Workout saved" });
    expect(days["2026-11-20"].workout.exercises["Bench Press"].sets[0].reps).toBe("6");
  });

  it("ignores a Done tap that lands as the saved view appears", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const onClose = vi.fn();
      render(<FirstWorkoutLogger todayKey={todayKey} onClose={onClose} onSave={() => true} />);
      fill("Exercise", "Bench Press"); fill("Reps", "6"); fill("Weight (lb)", "135");
      click("Save set");
      await screen.findByRole("heading", { name: "Workout saved" });
      now.mockReturnValue(1_000_200);
      click("Done");
      expect(onClose).not.toHaveBeenCalled();
      now.mockReturnValue(1_000_600);
      click("Done");
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });

  it("switches a typed lb load to kg without rounding away its stored value", async () => {
    let day;
    render(<FirstWorkoutLogger todayKey={todayKey} onSave={(date, update) => { day = update(day); return true; }} />);
    fill("Exercise", "Bench Press"); fill("Reps", "6"); fill("Weight (lb)", "100");
    click("kg");
    expect(screen.getByLabelText("Weight (kg)").value).toBe("45.36");
    click("Save set");
    await screen.findByRole("heading", { name: "Workout saved" });
    expect(day.workout.exercises["Bench Press"].sets[0].weight).toBe("100");
  });
});
