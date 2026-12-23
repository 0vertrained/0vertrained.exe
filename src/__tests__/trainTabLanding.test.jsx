// Train opened from Today or Progress: Race the Climb reads distances in the
// athlete's units, and an open phone rehearsal opens where it was left.
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";
import { TrainTab } from "../TrainTab";
import { DEFAULT_PROGRAM } from "../constants";
import { buildCourse } from "../rehearsal/course";
import { openRehearsalKey, readOpenRehearsal } from "../rehearsal/attempts";

vi.mock("../rehearsal/CourseMap", () => ({ default: () => <div aria-label="Test course map" /> }));

// Both screens load when they are opened. They are loaded here first, so a
// busy machine can't spend a test's whole wait on the import.
beforeAll(() => Promise.all([import("../climb/ClimbHub"), import("../rehearsal/RaceRehearsal")]));
beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); localStorage.clear(); });

const course = buildCourse({ id: "mesa", name: "Mesa loop", date: "2026-11-29", points: [40, 40.01, 40.02].map(lat => ({ lat, lon: -105 })),
  checkpoints: [{ id: "water", pointIndex: 1, kind: "water", name: "Creek", targetSeconds: 60 }] });
const openSession = (attempt = {}) => ({ course, dateKey: "2026-11-29", attempt: { id: "attempt-1", courseId: "mesa", name: "Mesa loop",
  startedAt: "2026-11-29T12:00:00.000Z", endedAt: null, distanceMeters: 0, marks: [], ...attempt } });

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

it("opens the race rehearsal in progress", async () => {
  localStorage.setItem(openRehearsalKey("athlete"), JSON.stringify(openSession()));
  mountTrain({ initialView: "rehearsal", program: { ...DEFAULT_PROGRAM, __rehearsal: course } });
  expect(await screen.findByRole("region", { name: "Rehearsal in progress" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Creek" })).toBeTruthy();
});

it("reads only a rehearsal that matches its course", () => {
  expect(readOpenRehearsal("athlete")).toBeNull();
  localStorage.setItem(openRehearsalKey("athlete"), JSON.stringify(openSession()));
  expect(readOpenRehearsal("athlete")).toMatchObject({ dateKey: "2026-11-29", attempt: { name: "Mesa loop", endedAt: null } });
  expect(readOpenRehearsal("someone-else")).toBeNull();
  expect(readOpenRehearsal(null)).toBeNull();
  localStorage.setItem(openRehearsalKey("athlete"), JSON.stringify(openSession({ courseId: "other" })));
  expect(readOpenRehearsal("athlete")).toBeNull();
  localStorage.setItem(openRehearsalKey("athlete"), "{not json");
  expect(readOpenRehearsal("athlete")).toBeNull();
});
