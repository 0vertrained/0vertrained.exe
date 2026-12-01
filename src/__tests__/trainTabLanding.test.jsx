// Train opened from Today or Progress: Race the Climb reads distances in the
// athlete's units.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";
import { TrainTab } from "../TrainTab";
import { DEFAULT_PROGRAM } from "../constants";

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); localStorage.clear(); });

function mountTrain({ initialView, settings = {}, program = DEFAULT_PROGRAM }) {
  return render(
    <ThemeProvider>
      <ShellProvider>
        <TrainTab owner="athlete" initialView={initialView} program={program} liveProgram={program} entries={{}} settings={settings}
          onSaveProgram={vi.fn(async () => true)} onApplyGeneratedProgram={vi.fn()} onStartToday={vi.fn()} onOpenDay={vi.fn()}
          onSaveRehearsalAttempt={vi.fn(async () => true)} onSaveClimbAttempt={vi.fn(async () => true)} />
      </ShellProvider>
    </ThemeProvider>,
  );
}

it("reads Race the Climb distances in kilometres for a kilogram athlete", async () => {
  mountTrain({ initialView: "climb", settings: { weightUnit: "kg" } });
  expect((await screen.findByLabelText("Distance units")).value).toBe("km");
});

it("keeps miles for a pound athlete", async () => {
  mountTrain({ initialView: "climb", settings: { weightUnit: "lb" } });
  expect((await screen.findByLabelText("Distance units")).value).toBe("mi");
});
