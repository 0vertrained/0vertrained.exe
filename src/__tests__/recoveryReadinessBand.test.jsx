// Recovery opened before Today this session still reads the day's readiness
// from the band Today last showed for it, so the two screens agree at a cut
// point instead of each settling on its own side of it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { RecoveryDashboard } from "../RecoveryDashboard";
import { buildDecisionContext } from "../decisionEngine";
import { rememberReadiness } from "../todayDecision";

vi.mock("../recoveryLoad", () => ({ loadRecoveryData: vi.fn(async () => ({ connected: false, whoopConnected: false })) }));
vi.mock("../wearables/snapshot", () => ({ fetchServerSnapshot: vi.fn(async () => ({ hasSnapshot: false })) }));
vi.mock("../whoop", async (importOriginal) => ({ ...(await importOriginal()),
  getWhoopTokenStatus: vi.fn(async () => null), loadWhoopData: vi.fn(async () => ({})), getWhoopSyncEvents: vi.fn(async () => ({ events: [] })) }));
vi.mock("../strava/dataLoading", async (importOriginal) => ({ ...(await importOriginal()),
  isStravaConnected: vi.fn(async () => false), loadStravaActivities: vi.fn(async () => []) }));
vi.mock("../decisionEngine", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, buildDecisionContext: vi.fn(actual.buildDecisionContext) };
});

const todayKey = "2026-11-30";
const yesterdayKey = "2026-11-29";
const data = { [todayKey]: { body: { sleep: "7", energy: "6", soreness: "4", motivation: "6" } } };

function mountRecovery(props = {}) {
  return render(
    <ThemeProvider>
      <RecoveryDashboard data={data} settings={{}} yesterdayKey={yesterdayKey} todayKey={todayKey} appLoaded userId="athlete" {...props} />
    </ThemeProvider>,
  );
}

const readinessAsked = () => buildDecisionContext.mock.calls.map(([context]) => context.previousReadiness);

beforeEach(() => { localStorage.clear(); buildDecisionContext.mockClear(); });
afterEach(cleanup);

describe("Recovery's readiness band", () => {
  it("starts from the band Today last showed for the day when Today hasn't answered", async () => {
    rememberReadiness("athlete", todayKey, "moderate");
    mountRecovery();
    await waitFor(() => expect(readinessAsked()).toContain("moderate"));
  });

  it("keeps another athlete's or another day's band out", async () => {
    rememberReadiness("someone-else", todayKey, "push");
    rememberReadiness("athlete", yesterdayKey, "rest");
    mountRecovery({ userId: "reader" });
    await waitFor(() => expect(buildDecisionContext).toHaveBeenCalled());
    expect(readinessAsked().every((band) => band == null)).toBe(true);
  });

  it("prefers the band Today just reported", async () => {
    rememberReadiness("athlete", todayKey, "moderate");
    mountRecovery({ todayCall: { readiness: "normal", wearableScore: -1, manualScore: -1, call: "train" } });
    await waitFor(() => expect(readinessAsked()).toContain("normal"));
    expect(readinessAsked()).not.toContain("moderate");
  });
});
