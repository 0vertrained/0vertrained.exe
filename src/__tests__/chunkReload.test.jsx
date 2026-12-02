// src/__tests__/chunkReload.test.jsx
// @vitest-environment jsdom
// A lazy chunk a deploy removed: pwa.js reloads onto the new build and lets
// the import reject. In the moment before the new build loads, that rejection
// is neither reported as a crash nor shown as a failure card.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ appApiFetch: vi.fn(async () => ({ ok: true })) }));
vi.mock("../supabaseClient", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));
vi.mock("../appApi", () => ({ appApiFetch: h.appApiFetch }));

import { ErrorBoundary } from "../ErrorBoundary";
import { reportError } from "../errorReporting";
import { reloadOnMissingChunk, reloadingForNewBuild } from "../pwa";

function MissingChunk() {
  throw new TypeError("Failed to fetch dynamically imported module: /assets/Coach-old.js");
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

// React rethrows a render error to the page; jsdom would print it.
const handled = (event) => event.preventDefault();
let quiet;
beforeEach(() => {
  quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  window.addEventListener("error", handled);
});
afterEach(() => {
  cleanup();
  window.removeEventListener("error", handled);
  quiet.mockRestore();
  h.appApiFetch.mockClear();
});

describe("a missing lazy chunk while the page reloads", () => {
  it("reports and shows a crash before any reload is under way", async () => {
    render(<ErrorBoundary label="Coach"><MissingChunk /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toBeTruthy();
    await settle();
    expect(h.appApiFetch).toHaveBeenCalledTimes(1);
  });

  it("shows Updating… instead of the failure card and sends no report once the reload starts", async () => {
    reloadOnMissingChunk(window);
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
    expect(reloadingForNewBuild()).toBe(true);

    render(<ErrorBoundary label="Coach tab"><MissingChunk /></ErrorBoundary>);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Something broke here/)).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Updating…");

    reportError(new Error("unhandled import rejection"), { source: "unhandledrejection" });
    await settle();
    expect(h.appApiFetch).not.toHaveBeenCalled();
  });
});
