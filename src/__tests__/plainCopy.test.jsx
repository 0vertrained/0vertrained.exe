// What the app says matches what it does: no beta wording, one plain line
// when new accounts can't be made, and Coach preferences described as saved
// for later rather than as changing the coach's replies.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { TodayTab } from "../TodayTab";
import LandingPage from "../landing/LandingPage";
import { ProfileScreen } from "../ProfileScreen";
import { DAYS, defaultDay, getDayName, getTodayKey } from "../constants";
import { DEFAULT_SETTINGS } from "../data";

vi.mock("../oura", async (importOriginal) => ({ ...(await importOriginal()), isOuraConnected: vi.fn(async () => false), loadOuraData: vi.fn(async () => ({})) }));
vi.mock("../whoop", () => ({ isWhoopConnected: vi.fn(async () => false), loadWhoopData: vi.fn(async () => ({})) }));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("Today's app feedback note", () => {
  it("says the feedback note was copied", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    const showToast = vi.fn();
    const todayKey = getTodayKey();
    const rest = { type: "Rest", lifting: [], cardio: null };
    const program = Object.fromEntries(DAYS.map((day) => [day, rest]));
    render(
      <ThemeProvider>
        <TodayTab owner="athlete" todayName={getDayName(new Date())} todayData={defaultDay()} updateToday={vi.fn()} showToast={showToast} loaded
          program={program} baseProgram={program} settings={{ ...DEFAULT_SETTINGS, onboarded: true }} allData={{ [todayKey]: defaultDay() }}
          logDate={null} setLogDate={vi.fn()} ouraRecovery={null} setTab={vi.fn()} />
      </ThemeProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Write an app feedback note" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy app feedback note" }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith("Feedback note copied"));
    expect(showToast.mock.calls.flat().join(" ")).not.toMatch(/beta/i);
  });
});

describe("the home page while sign-up is closed", () => {
  it.each(["paused", "closed"])("says new accounts are paused when sign-up is %s", (capacity) => {
    const { container } = render(<ThemeProvider><LandingPage capacity={capacity} /></ThemeProvider>);
    const notes = within(container).getAllByText("New accounts are paused right now.");
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((note) => note.getAttribute("role") === "status")).toBe(true);
    expect(within(container).queryByRole("link", { name: "Create an account" })).toBeNull();
    expect(container.textContent).not.toMatch(/Registration is full/);
  });

  it("still offers an account while sign-up is open", () => {
    const { container } = render(<ThemeProvider><LandingPage capacity="open" /></ThemeProvider>);
    expect(within(container).getByRole("link", { name: "Create an account" })).toBeTruthy();
  });
});

describe("Coach preferences", () => {
  it("are described as saved for future coaching, not as changing replies", () => {
    const { container } = render(
      <ThemeProvider>
        <ProfileScreen view="coach" onView={vi.fn()} settings={{}} allData={{}} showToast={vi.fn()} onSettings={vi.fn()} onLogout={vi.fn()}
          exportJSON={vi.fn()} exportCSV={vi.fn()} fileRef={{ current: null }} onPasteImport={vi.fn()} onSaveCoachPreferences={vi.fn()} onSaveCoachingSettings={vi.fn()} />
      </ThemeProvider>,
    );
    expect(container.textContent).toContain("These are saved with your account for future coaching. Coach replies don’t use them yet.");
    expect(container.textContent).toContain("Keep the preferences below for coaching");
    expect(container.textContent).not.toMatch(/talks to you|what it weighs|Let the coach use/);
  });
});
