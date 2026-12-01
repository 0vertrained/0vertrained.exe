import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import { AccountDeletion } from "../DeleteAccountForm";
import { Tutorial } from "../Tutorial";
import { readSetupDraft, writeSetupDraft } from "../onboardingDraft";
import { ThemeProvider } from "../theme";
import { cleanDeletedDevice, clearLoggedOutDevice, clearSignedOutCaches, markDeletedForCleanup } from "../accountDeletion";
import { writePendingSaves, readPendingSaves } from "../pendingSavesStore";
import { readCache, writeCache } from "../appDataCache";
import { readWearableSnapshot, writeWearableSnapshot } from "../wearableSnapshotCache";
import { getAlertHistoryKey } from "../oura/alerts";
import { entitlementCache } from "../billing/subscription";

beforeEach(() => { localStorage.clear(); });
afterEach(cleanup);

describe("account removal", () => {
  it("lets the athlete cancel safely and retry a failed password", async () => {
    const remove = vi.fn().mockRejectedValue(new Error("Current password did not match."));
    render(<AccountDeletion onDelete={remove} />);
    const opener = screen.getByRole("button", { name: "Delete my account" });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: /permanently delete/i }));
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "cancelled" } });
    fireEvent.click(screen.getByText("Keep my account"));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete my account" }));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Delete my account"));
    expect(screen.getByLabelText("Current password").value).toBe("");
    fireEvent.change(screen.getByLabelText("Current password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByText("Permanently delete my account"));
    expect((await screen.findByRole("alert")).textContent).toBe("Current password did not match.");
    expect(remove).toHaveBeenCalledWith("wrong");
    expect(screen.getByLabelText("Current password").value).toBe("");
  });

  it("removes only the erased owner's drafts, pending ledger, climb data and paired-device preferences", async () => {
    localStorage.setItem("0vt.watch.legacyOwner.v1", "a");
    localStorage.setItem("ovt-health-saved", '{"private":true}');
    localStorage.setItem("ovt-health-saved.athlete.b", '{"keep":true}');
    for (const owner of ["a", "b"]) {
      writeSetupDraft(owner, { phase: "setup", goal: "strength" });
      writePendingSaves(owner, { "2026-11-28": { notes: owner } });
      localStorage.setItem("ot.climb/" + owner + "/course/test", "{}");
    }
    markDeletedForCleanup("a");
    expect(await cleanDeletedDevice("a")).toBe(true);
    expect(readPendingSaves("a")).toEqual({});
    expect(readPendingSaves("b")["2026-11-28"].notes).toBe("b");
    expect(readSetupDraft("a")).toEqual({});
    expect(readSetupDraft("b").goal).toBe("strength");
    expect(localStorage.getItem("ovt-health-saved")).toBeNull();
    expect(localStorage.getItem("ovt-health-saved.athlete.b")).toBeTruthy();
    expect(localStorage.getItem("ot.climb/a/course/test")).toBeNull();
    expect(localStorage.getItem("ot.climb/b/course/test")).toBeTruthy();
    expect(localStorage.getItem("0vt.watch.legacyOwner.v1")).toBe("a");
    expect(localStorage.getItem("ovt-deleted-cleanup-v1:a")).toBeNull();
  });

  it("removes the erased owner's rehearsal, climb units, Pro entitlement and device theme", async () => {
    const kept = ["0vt.courseMapView.v1.", "0vt.courseDraft.v1.", "0vt.rehearsal.current.v1.", "0vt.climb.units."];
    for (const owner of ["a", "b"]) {
      for (const prefix of kept) localStorage.setItem(prefix + owner, "{}");
      entitlementCache.write(owner, "2027-01-01T00:00:00.000Z");
    }
    localStorage.setItem("ovt-theme-v1", JSON.stringify({ owner: "b", theme: "whitepaperDark" }));
    expect(await cleanDeletedDevice("a")).toBe(true);
    for (const prefix of kept) {
      expect(localStorage.getItem(prefix + "a")).toBeNull();
      expect(localStorage.getItem(prefix + "b")).toBe("{}");
    }
    expect(entitlementCache.read("a")).toBeNull();
    expect(entitlementCache.read("b")).toBe("2027-01-01T00:00:00.000Z");
    // Another athlete's theme stays; the erased athlete's goes.
    expect(localStorage.getItem("ovt-theme-v1")).toBeTruthy();
    localStorage.setItem("ovt-theme-v1", JSON.stringify({ owner: "a", theme: "whitepaperDark" }));
    expect(await cleanDeletedDevice("a")).toBe(true);
    expect(localStorage.getItem("ovt-theme-v1")).toBeNull();
  });
});

describe("signing out", () => {
  const seed = owner => {
    writeCache(owner, { entries: { "2026-11-28": { notes: owner } }, settings: {} });
    writeWearableSnapshot(owner, { recovery: { score: 70 } });
    localStorage.setItem(getAlertHistoryKey(owner), "{}");
    localStorage.setItem("ovt_coach_history_" + owner, '[{"role":"user","content":"private"}]');
    writePendingSaves(owner, { "2026-11-28": { notes: "unsent" } });
    localStorage.setItem("ovt_exercise_notes_v2:" + owner, '{"Bench":"pin 7"}');
    writeSetupDraft(owner, { phase: "setup", goal: "strength" });
  };

  it("removes the account's server copies on any sign-out and keeps the coach chat, unsent days and device-only notes", () => {
    seed("a");
    seed("b");
    clearSignedOutCaches("a");
    expect(readCache("a")).toBeNull();
    expect(readWearableSnapshot("a")).toBeNull();
    expect(localStorage.getItem(getAlertHistoryKey("a"))).toBeNull();
    expect(localStorage.getItem("ovt_coach_history_a")).toBeTruthy();
    expect(readPendingSaves("a")["2026-11-28"].notes).toBe("unsent");
    expect(localStorage.getItem("ovt_exercise_notes_v2:a")).toBeTruthy();
    expect(readSetupDraft("a").goal).toBe("strength");
    expect(readCache("b")).toBeTruthy();
    expect(readWearableSnapshot("b")).toBeTruthy();
  });

  it("also removes the coach chat when the athlete logs out", () => {
    seed("a");
    seed("b");
    clearLoggedOutDevice("a");
    expect(readCache("a")).toBeNull();
    expect(localStorage.getItem("ovt_coach_history_a")).toBeNull();
    expect(readPendingSaves("a")["2026-11-28"].notes).toBe("unsent");
    expect(localStorage.getItem("ovt_exercise_notes_v2:a")).toBeTruthy();
    expect(localStorage.getItem("ovt_coach_history_b")).toBeTruthy();
    expect(() => clearLoggedOutDevice(undefined)).not.toThrow();
  });
});

describe("interrupted setup", () => {
  it("resumes the original athlete's step and choices and starts fresh for another athlete", async () => {
    const renderWizard = owner => <ThemeProvider><Tutorial owner={owner} onComplete={vi.fn()} /></ThemeProvider>;
    const view = render(renderWizard("a"));
    fireEvent.click(screen.getByRole("button", { name: "Skip tour" }));
    fireEvent.click(screen.getByRole("radio", { name: "Strength" }));
    fireEvent.click(screen.getByRole("button", { name: /Next: recovery data/i }));
    await waitFor(() => expect(readSetupDraft("a").step).toBe(1));
    view.rerender(renderWizard("b"));
    expect(screen.getByRole("button", { name: "Skip tour" })).toBeTruthy();
    view.rerender(renderWizard("a"));
    expect(screen.getByText("How will you track recovery?")).toBeTruthy();
    expect(readSetupDraft("a").goal).toBe("strength");
  });
  it("does not store arbitrary secret fields", () => {
    writeSetupDraft("a", { phase: "setup", password: "my-secret", builder: { password: "my-secret" }, targets: { recoveryPhrase: "my-secret" } });
    expect(localStorage.getItem("ovt-setup-v1:a")).not.toContain("my-secret");
  });
});

describe("local cleanup retries", () => {
  it("keeps cleanup pending until the newly installed native bridge can erase the same account", async () => {
    const eraseAccount = vi.fn().mockRejectedValueOnce(new Error("Update required")).mockResolvedValueOnce({});
    window.Capacitor = { isNativePlatform: () => true, Plugins: { OTWatch: { eraseAccount } } };
    try {
      markDeletedForCleanup("old");
      expect(await cleanDeletedDevice("old")).toBe(false);
      expect(localStorage.getItem("ovt-deleted-cleanup-v1:old")).toBe("1");
      expect(await cleanDeletedDevice("old")).toBe(true);
      expect(eraseAccount.mock.calls).toEqual([[{ owner: "old" }], [{ owner: "old" }]]);
      expect(localStorage.getItem("ovt-deleted-cleanup-v1:old")).toBeNull();
    } finally { delete window.Capacitor; }
  });
});
