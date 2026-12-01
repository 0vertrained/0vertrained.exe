import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProgramEditor, SessionList } from "../ProgramScreen";
import { ThemeProvider } from "../theme";

afterEach(cleanup);

const bench = { name: "Bench Press", sets: 3, reps: 8 };

function openEditor(program, initialDay = "Monday") {
  const onSave = vi.fn(async () => true);
  render(<ThemeProvider><ProgramEditor program={program} initialDay={initialDay} onSaveProgram={onSave} /></ThemeProvider>);
  return onSave;
}

describe("a lift as written in the week", () => {
  it("shows reps in reserve without a rest time, and never a stray 0", () => {
    const { container } = render(<SessionList session={{ id: "am", lifting: [{ ...bench, rir: 2, restSeconds: 0 }] }} />);
    expect(container.querySelector("small").textContent).toBe("2 reps in reserve");
    expect(container.textContent).not.toMatch(/Bench Press0/);
    cleanup();
    const rested = render(<SessionList session={{ id: "am", lifting: [{ ...bench, restSeconds: 90 }] }} />);
    expect(rested.container.querySelector("small").textContent).toBe("90 s rest");
  });
});

describe("saving the week", () => {
  it("needs a name and at least one set for every lift", () => {
    const onSave = openEditor({ Monday: { type: "Push", lifting: [bench] } });
    fireEvent.change(screen.getByLabelText("Exercise 1"), { target: { value: " " } });
    fireEvent.change(screen.getByLabelText("Sets"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save program" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/Name each exercise and give it at least 1 set/);
    expect(screen.getByText("Name this exercise.")).toBeTruthy();
    expect(screen.getByText("Use at least 1 set.")).toBeTruthy();
    expect(screen.getByLabelText("Exercise 1").getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(screen.getByLabelText("Exercise 1"), { target: { value: "Incline Press" } });
    fireEvent.blur(screen.getByLabelText("Sets"));
    expect(screen.getByLabelText("Sets").value).toBe("1");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save program" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("opens the day that needs a fix", () => {
    openEditor({ Monday: { type: "Push", lifting: [bench] }, Wednesday: { type: "Pull", lifting: [{ name: "", sets: 3, reps: 8 }] } });
    fireEvent.change(screen.getByLabelText("Sets"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save program" }));
    expect(screen.getByLabelText("Wednesday’s session name").value).toBe("Pull");
    expect(screen.getByText("Name this exercise.")).toBeTruthy();
  });
});
