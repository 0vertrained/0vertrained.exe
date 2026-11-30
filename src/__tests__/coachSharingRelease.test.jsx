import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Coach } from "../Coach";
import { buildSlice, COACH_SHARING_VERSION } from "../coachSharing";
import handle from "../../netlify/functions/coach.js";

vi.mock("../supabaseClient", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "test", user: { id: "test-owner" } } } }) } } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); localStorage.clear(); });
const todayKey = "2026-11-29";
const props = { todayKey, userId: "test-owner", open: true, onClose() {},
  data: { [todayKey]: { body: { sleep: 7.8 }, workout: { cardio: { miles: 99, source: "Strava" },
    exercises: { Squat: { sets: [{ done: true, reps: "5", weight: 100 }, { done: false, reps: 20 }] } } }, nutrition: { protein: 72 } } },
  settings: { goals: { protein: 140 }, coachingSystem: { clinicianGuardrails: { enabled: true, stopRules: "private rule" } } },
};
describe("invitation-only Coach release", () => {
  it("requires in-context consent and shares only selected fields", async () => {
    const send = vi.fn(async () => Response.json({ reply: "Received" }));
    vi.stubGlobal("fetch", send);
    localStorage.setItem("ovt_coach_history_test-owner", JSON.stringify([{ role: "coach", text: "old imported score" }]));
    render(<Coach {...props} />);
    fireEvent.change(screen.getByLabelText("Ask the coach"), { target: { value: "What about squats?" } });
    expect(screen.getByRole("button", { name: "Send" }).disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Allow sending/));
    fireEvent.click(screen.getByLabelText(/Include recent logged lifting/));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const msg = JSON.parse(send.mock.calls[0][1].body);
    expect(msg.attachments).toEqual({ strength: [{ day: todayKey, exercise: "Squat", sets: [{ reps: 5, weightLb: 100 }] }] });
    expect(JSON.stringify(msg)).not.toMatch(/old imported score|private rule|Strava/);
    await screen.findByText("Received");
  });
  it("can attach nutrition and clinician instructions independently and defaults to no context", () => {
    expect(buildSlice(props)).toEqual({});
    expect(buildSlice({ ...props, sharing: { restrictions: true } })).toEqual({ restrictions: { stopRules: "private rule" } });
    expect(buildSlice({ ...props, sharing: { nutrition: true } })).toEqual({ nutrition: { today: { protein: 72 }, goals: { protein: 140 } } });
  });
  it("rejects stale clients before invoking AI and drops unapproved attachments at the server", async () => {
    for (const [key, val] of Object.entries({ SUPABASE_URL: "https://example.test", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "", COACH_ALLOWED_USER_ID: "owner", OLLAMA_API_KEY: "fake", COACH_ENABLED: "true" })) vi.stubEnv(key, val);
    const upstream = vi.fn(async url => String(url).includes("ollama.com") ? Response.json({ message: { content: "OK" } }) : Response.json({ id: "owner" }));
    vi.stubGlobal("fetch", upstream);
    const req = body => new Request("https://example.test/api/coach", { method: "POST", headers: { authorization: "Bearer fake" }, body: JSON.stringify(body) });
    expect((await handle(req({ question: "Hi", slice: { wearableSummary: "PRIVATE" } }))).status).toBe(400);
    expect(upstream.mock.calls.some(([url]) => String(url).includes("ollama.com"))).toBe(false);
    const res = await handle(req({ question: "How do I run?", sharing: { version: COACH_SHARING_VERSION },
      attachments: { strength: [{ exercise: "PRIVATE" }], nutrition: { today: { protein: 555 } } }, evidencePacket: { evidence: [{ label: "PRIVATE" }] }, conversation: [{ text: "PRIVATE" }] }));
    expect(res.status).toBe(200);
    const call = upstream.mock.calls.find(([url]) => String(url).includes("ollama.com"));
    expect(call[1].body).not.toMatch(/PRIVATE|555/);
  });
});
