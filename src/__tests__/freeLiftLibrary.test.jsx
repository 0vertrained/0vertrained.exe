import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { DEFAULT_PROGRAM } from "../constants";
import { TrainTab } from "../TrainTab";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";

afterEach(cleanup);

async function openLibrary() {
  const onSaveProgram = vi.fn();
  render(<ThemeProvider><ShellProvider>
    <TrainTab program={DEFAULT_PROGRAM} liveProgram={DEFAULT_PROGRAM} entries={{}} settings={{}}
      onStartToday={vi.fn()} onOpenDay={vi.fn()} onSaveProgram={onSaveProgram} />
  </ShellProvider></ThemeProvider>);
  fireEvent.click(screen.getByRole("button", { name: /Free lifting library/ }));
  await screen.findByRole("searchbox", { name: "Search workouts" });
  return onSaveProgram;
}

describe("Train free lifting library", () => {
  it("previews ordered prescriptions by name or exercise and leaves the plan untouched", async () => {
    const save = await openLibrary();
    expect(screen.getByText("Start empty")).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "Search workouts" });
    fireEvent.change(search, { target: { value: "RDL" } });
    expect(screen.queryByRole("button", { name: /^Full-body barbell A/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Posterior chain/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: "full body barbell a" } });
    fireEvent.click(screen.getByRole("button", { name: /^Full-body barbell A/ }));
    const list = screen.getByRole("list", { name: "Full-body barbell A exercises" });
    expect(within(list).getAllByRole("listitem").map(row => row.textContent)).toEqual([
      "Back Squat3 sets · 5 reps", "Barbell Bench Press3 sets · 5 reps", "Barbell Row3 sets · 8 reps", "Plank2 sets · 30 seconds",
    ]);
    expect(save).not.toHaveBeenCalled();
  });

  it("searches all movements, including rows outside the initial page, and combines an equipment filter", async () => {
    await openLibrary();
    fireEvent.click(screen.getByRole("radio", { name: "Movements" }));
    expect(screen.queryByText("Zercher Squat")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more movements" }));
    expect(screen.getByText("Dumbbell Curl")).toBeTruthy();
    const search = screen.getByRole("searchbox", { name: "Search movements" });
    const equipment = screen.getByRole("combobox", { name: "Equipment" });
    fireEvent.change(search, { target: { value: "RDL" } });
    fireEvent.change(equipment, { target: { value: "Barbell" } });
    expect(screen.getByText("Romanian Deadlift")).toBeTruthy();
    expect(screen.queryByText("DB Romanian Deadlift")).toBeNull();
    fireEvent.change(search, { target: { value: "Zercher" } });
    expect(screen.getByText("Zercher Squat")).toBeTruthy();
    fireEvent.change(equipment, { target: { value: "Machine" } });
    expect(screen.getByRole("status").textContent).toBe("0 movements");
    fireEvent.change(search, { target: { value: "assisted pull" } });
    expect(screen.getByText("Assisted Pull-Up")).toBeTruthy();
    expect(screen.getByText("Assistance and reps · Manual entry")).toBeTruthy();
  });
});
