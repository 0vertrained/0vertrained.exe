// Today offers to resume a Race the Climb workout or a phone race rehearsal
// left open on this device, and keeps a day's readiness band when it is
// opened again.
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { TodayTab } from "../TodayTab";
import { DAYS, defaultDay, getDayName, getTodayKey } from "../constants";
import { DEFAULT_SETTINGS } from "../data";
import { rememberedReadiness, rememberReadiness } from "../todayDecision";
import { buildCourse } from "../rehearsal/course";
import { openRehearsalKey } from "../rehearsal/attempts";

vi.mock("../oura", async (importOriginal) => ({ ...(await importOriginal()), isOuraConnected: vi.fn(async () => false), loadOuraData: vi.fn(async () => ({})) }));
vi.mock("../whoop", () => ({ isWhoopConnected: vi.fn(async () => false), loadWhoopData: vi.fn(async () => ({})) }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const todayKey = getTodayKey();
const todayName = getDayName(new Date());
const rest = { type: "Rest", lifting: [], cardio: null };
const program = { ...Object.fromEntries(DAYS.map((day) => [day, rest])), [todayName]: { type: "Run day", lifting: [], cardio: { type: "Easy Run", miles: 3, effort: "Easy" } } };

function mountToday({ owner = "athlete", onOpenClimb = vi.fn(), onOpenRehearsal, onCall = vi.fn() } = {}) {
  function Harness() {
    const [day] = useState(defaultDay());
    return (
      <ThemeProvider>
        <TodayTab owner={owner} onOpenClimb={onOpenClimb} onOpenRehearsal={onOpenRehearsal} onCall={onCall}
          todayName={todayName} todayData={day} updateToday={vi.fn()} showToast={vi.fn()} loaded
          program={program} baseProgram={program} settings={{ ...DEFAULT_SETTINGS, onboarded: true }} allData={{ [todayKey]: day }}
          logDate={null} setLogDate={vi.fn()} ouraRecovery={null} setTab={vi.fn()} />
      </ThemeProvider>
    );
  }
  return render(<Harness />);
}

describe("Resume climb on Today", () => {
  it("opens Race the Climb when a climb is still open on this device", async () => {
    localStorage.setItem("ot.climb/athlete/active", JSON.stringify({ revision: "r1", dateKey: todayKey, run: { owner: "athlete", name: "Switchback Ridge", status: "active" } }));
    const onOpenClimb = vi.fn();
    mountToday({ onOpenClimb });
    fireEvent.click(await screen.findByRole("button", { name: /^Resume climb/ }));
    expect(onOpenClimb).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Switchback Ridge")).toBeTruthy();
  });

  it("stays away without an open climb or another athlete's climb", async () => {
    localStorage.setItem("ot.climb/someone-else/active", JSON.stringify({ revision: "r1", dateKey: todayKey, run: { owner: "someone-else", name: "Ridge" } }));
    mountToday();
    await screen.findByRole("heading", { name: "Today’s plan" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("button", { name: /^Resume climb/ })).toBeNull();
  });
});

describe("Resume rehearsal on Today", () => {
  const course = buildCourse({ id: "mesa", name: "Mesa loop", date: todayKey, points: [40, 40.01].map(lat => ({ lat, lon: -105 })) });
  const open = (owner, attempt = {}) => localStorage.setItem(openRehearsalKey(owner), JSON.stringify({ course, dateKey: todayKey,
    attempt: { id: "attempt-1", courseId: "mesa", name: "Mesa loop", startedAt: new Date().toISOString(), endedAt: null, distanceMeters: 0, marks: [], ...attempt } }));

  it("opens the race rehearsal still open on this device", async () => {
    open("athlete");
    const onOpenRehearsal = vi.fn();
    mountToday({ onOpenRehearsal });
    fireEvent.click(await screen.findByRole("button", { name: /^Resume rehearsal/ }));
    expect(onOpenRehearsal).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Mesa loop")).toBeTruthy();
  });

  it("stays away without an open rehearsal, for another athlete's or an unreadable one", async () => {
    open("someone-else");
    const view = mountToday({ onOpenRehearsal: vi.fn() });
    await screen.findByRole("heading", { name: "Today’s plan" });
    expect(screen.queryByRole("button", { name: /^Resume rehearsal/ })).toBeNull();
    view.unmount();
    open("athlete", { courseId: "other-course" });
    mountToday({ onOpenRehearsal: vi.fn() });
    await screen.findByRole("heading", { name: "Today’s plan" });
    expect(screen.queryByRole("button", { name: /^Resume rehearsal/ })).toBeNull();
  });
});

describe("the run card", () => {
  it("keeps the time hint short enough for a phone-width field", () => {
    mountToday();
    expect(screen.getAllByLabelText("Time")[0].placeholder).toBe("mm:ss");
  });
});

describe("readiness memory", () => {
  it("is kept per athlete and day", () => {
    rememberReadiness("a", "2026-12-01", "moderate");
    rememberReadiness("a", "2026-12-02", "push");
    expect(rememberedReadiness("a", "2026-12-01")).toBe("moderate");
    expect(rememberedReadiness("a", "2026-12-02")).toBe("push");
    expect(rememberedReadiness("b", "2026-12-01")).toBeNull();
    rememberReadiness("a", "2026-12-01", null);
    expect(rememberedReadiness("a", "2026-12-01")).toBe("moderate");
  });

  it("gives the same band when Today is opened again for the same day", async () => {
    const first = vi.fn();
    const view = mountToday({ owner: "reader", onCall: first });
    await waitFor(() => expect(first).toHaveBeenCalled());
    const band = first.mock.calls.at(-1)[0].readiness;
    expect(rememberedReadiness("reader", todayKey)).toBe(band);
    view.unmount();
    const second = vi.fn();
    mountToday({ owner: "reader", onCall: second });
    await waitFor(() => expect(second).toHaveBeenCalled());
    expect(second.mock.calls.at(-1)[0].readiness).toBe(band);
  });
});
