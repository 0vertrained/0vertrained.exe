// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { offlineSessionOwner } from "../offlineSession";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

it("opens only this project's cached identity offline, without needing renewal credentials", () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const url = "https://myproject.supabase.co";
  const key = "sb-myproject-auth-token";
  const session = { user: { id: "athlete" }, access_token: "expired", expires_at: 1000 };
  localStorage.setItem("sb-unrelated-auth-token", JSON.stringify(session));
  expect(offlineSessionOwner(url)).toBeNull();
  localStorage.setItem(key, JSON.stringify({ user: session.user }));
  expect(offlineSessionOwner(url)).toBeNull();
  localStorage.setItem(key, JSON.stringify(session));
  expect(offlineSessionOwner(url)).toBe("athlete");
  online.mockReturnValue(true);
  expect(offlineSessionOwner(url)).toBeNull();
});
