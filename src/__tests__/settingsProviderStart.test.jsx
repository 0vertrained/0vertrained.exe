// In the iPhone app, Settings opens a connection without a web start: the
// app starts it itself (src/integrations/openProvider.js). When that start
// fails, Settings says the connection couldn't start, not that the athlete
// closed the provider's sign-in.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { DEFAULT_SETTINGS } from "../data";
import { SettingsScreen } from "../SettingsScreen";

vi.mock("../integrations/cloudProvider", async importOriginal => ({
  ...(await importOriginal()),
  currentCloudSession: vi.fn(async () => ({ access_token: "athlete-jwt", user: { id: "athlete-1" } })),
}));

const PROVIDERS = [
  { id: "oura", label: "Oura", card: "Oura", button: "Connect Oura Ring" },
  { id: "whoop", label: "Whoop", card: "Whoop", button: "Connect Whoop" },
  { id: "strava", label: "Strava", card: "Strava", button: "Connect Strava" },
];

let authorizeProvider, fetch;
beforeEach(() => {
  authorizeProvider = vi.fn(async () => { throw new Error("Provider authorization closed."); });
  window.Capacitor = { isNativePlatform: () => true, Plugins: { OTDevice: { authorizeProvider } } };
  // The app's native start answers 502; nothing else here needs the server.
  fetch = vi.fn(async path => String(path).includes("?client=native")
    ? Response.json({ error: "Could not start" }, { status: 502 })
    : Response.json({}, { status: 404 }));
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => { cleanup(); delete window.Capacitor; vi.unstubAllGlobals(); });

const renderIntegrations = () => render(
  <ThemeProvider>
    <SettingsScreen settings={{ ...DEFAULT_SETTINGS }} onSave={vi.fn()} onClose={vi.fn()} busy={false}
      onThemeChange={vi.fn()} currentTheme="system" initialSection="integrations" />
  </ThemeProvider>,
);
const card = name => within(screen.getByRole("heading", { level: 2, name }).closest("section"));

describe("connecting a wearable in the iPhone app", () => {
  it.each(PROVIDERS)("says $label couldn't start when the app's start fails", async ({ id, label, card: heading, button }) => {
    renderIntegrations();
    fireEvent.click(await card(heading).findByRole("button", { name: button }));
    expect(await card(heading).findByText(`Could not start ${label} connection.`)).toBeTruthy();
    expect(fetch.mock.calls.map(([path]) => path)).toContain(`/api/${id}/auth?client=native`);
    expect(authorizeProvider).not.toHaveBeenCalled();
    expect(screen.queryByText("Connection closed. You can try again.")).toBeNull();
  });

  // The app's sign-in can also fail before it opens (DevicePlugin.swift).
  // Older app builds reject with the same messages but no code.
  const nativeStartFailures = [
    ["the address is refused", { code: "start_failed", message: "The provider authorization address is invalid." }],
    ["the session can't open", { code: "start_failed", message: "Could not open the provider authorization session." }],
    ["another sign-in is still open", { code: "busy", message: "Return to the app before starting another connection." }],
    ["the session fails to show", { code: "session_failed", message: "The provider authorization session failed." }],
    ["an older app can't open the session", { message: "Could not open the provider authorization session." }],
    ["an older app refuses the address", { message: "The provider authorization address is invalid." }],
    ["an older app can't build the address", { message: "Could not start authorization." }],
  ];
  describe.each(PROVIDERS)("$label", ({ id, label, card: heading, button }) => {
    it.each(nativeStartFailures)("says it couldn't start when %s", async (_case, failure) => {
      fetch.mockImplementation(async path => String(path).includes("?client=native")
        ? Response.json({ url: `https://provider.example/authorize?state=native-${id}` })
        : Response.json({}, { status: 404 }));
      authorizeProvider.mockImplementation(async () => { throw Object.assign(new Error(failure.message), failure); });
      renderIntegrations();
      fireEvent.click(await card(heading).findByRole("button", { name: button }));
      expect(await card(heading).findByText(`Could not start ${label} connection.`)).toBeTruthy();
      expect(authorizeProvider).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Connection closed. You can try again.")).toBeNull();
    });
  });

  it.each(PROVIDERS)("says the $label sign-in was closed when the athlete closes it", async ({ id, card: heading, button }) => {
    fetch.mockImplementation(async path => String(path).includes("?client=native")
      ? Response.json({ url: `https://provider.example/authorize?state=native-${id}` })
      : Response.json({}, { status: 404 }));
    renderIntegrations();
    fireEvent.click(await card(heading).findByRole("button", { name: button }));
    expect(await card(heading).findByText("Connection closed. You can try again.")).toBeTruthy();
    expect(authorizeProvider).toHaveBeenCalledWith({ url: `https://provider.example/authorize?state=native-${id}`, provider: id });
  });
});
