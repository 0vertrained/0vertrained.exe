import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { DEFAULT_SETTINGS } from "../data";
import { disconnectOura } from "../oura";
import { SettingsScreen } from "../SettingsScreen";
import { setWhoopBluetoothOwner } from "../whoop/bluetooth";

vi.mock("../oura", () => ({
  getOuraAuthUrl: vi.fn(async () => "/api/oura/auth"),
  disconnectOura: vi.fn(async () => ({ ok: true })),
  getOuraSyncEvents: vi.fn(async () => ({ events: [] })),
  getOuraTokenStatus: vi.fn(async () => ({ connected: true, isExpired: false, lastSynced: null })),
  getOuraSyncCounts: vi.fn(async () => ({ sleep: 1, readiness: 1, activity: 1, heartrate: 1, spo2: 1, latestDate: "2026-07-09" })),
  syncOuraNow: vi.fn(async (days) => ({ ok: true, synced: 5, stored: 5, days, counts: {} })),
}));

vi.mock("../whoop", () => ({
  getWhoopAuthUrl: vi.fn(async () => "/api/whoop/auth"),
  getWhoopTokenStatus: vi.fn(async () => ({ connected: false })),
  syncWhoopNow: vi.fn(async (days) => ({ ok: true, synced: 1, days, counts: {} })),
  disconnectWhoop: vi.fn(async () => ({ ok: true })),
  getWhoopSyncCounts: vi.fn(async () => ({})),
  getWhoopSyncEvents: vi.fn(async () => ({ events: [] })),
}));

afterEach(cleanup);

const renderSettings = (settings = {}) => render(
  <ThemeProvider>
    <SettingsScreen
      settings={{ ...DEFAULT_SETTINGS, ...settings }}
      onSave={vi.fn()}
      onClose={vi.fn()}
      busy={false}
      onThemeChange={vi.fn()}
      currentTheme="system"
    />
  </ThemeProvider>
);

describe("Settings integrations parity", () => {
  it("shows Oura sync controls when the server says Oura is connected, even before local settings flag catches up", async () => {
    renderSettings({ ouraConnected: false, whoopConnected: false });

    fireEvent.click(screen.getByRole("button", { name: /^Integrations/ }));

    const oura = within(screen.getByRole("heading", { level: 2, name: "Oura" }).closest("section"));
    expect(await oura.findByText(/^Connected · /)).toBeTruthy();
    expect(oura.getByRole("button", { name: "Sync now" })).toBeTruthy();
    expect(oura.getByRole("button", { name: "Sync last 30 days" })).toBeTruthy();
    expect(oura.queryByRole("button", { name: "Connect Oura Ring" })).toBeNull();
  });
});

// Coming back from a wearable's OAuth screen lands on Integrations
// with the result, and confirming the connection no longer closes Settings.
describe("V19.4 Integrations landing", () => {
  const renderLanding = (props = {}) => {
    const onSave = vi.fn();
    const onPatch = vi.fn();
    render(
      <ThemeProvider>
        <SettingsScreen
          settings={{ ...DEFAULT_SETTINGS, ouraConnected: false, whoopConnected: false }}
          onSave={onSave}
          onPatch={onPatch}
          onClose={vi.fn()}
          busy={false}
          onThemeChange={vi.fn()}
          currentTheme="system"
          initialSection="integrations"
          {...props}
        />
      </ThemeProvider>
    );
    return { onSave, onPatch };
  };

  it("opens straight on Integrations with the status line", async () => {
    renderLanding({ notice: { tone: "ok", text: "Oura connected. Connecting also syncs your last 14 days; the result is below." } });
    const notice = screen.getByTestId("integrations-notice");
    expect(notice.textContent).toMatch(/^Oura connected\./);
    expect(notice.getAttribute("role")).toBe("status");
    const oura = within(screen.getByRole("heading", { level: 2, name: "Oura" }).closest("section"));
    expect(await oura.findByText(/^Connected · /)).toBeTruthy();
  });

  it("keeps the connection visible and offers a retry when unlinking fails", async () => {
    disconnectOura.mockResolvedValueOnce({ error: "temporarily unavailable" });
    const { onPatch } = renderLanding({ settings: { ...DEFAULT_SETTINGS, ouraConnected: true } });
    const oura = within(screen.getByRole("region", { name: "Oura" }));
    await oura.findByText(/^Connected · /);
    fireEvent.click(oura.getByRole("button", { name: "Disconnect" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Confirm" })).getByRole("button", { name: "Disconnect" }));
    expect(await oura.findByText(/Couldn’t finish disconnecting Oura/)).toBeTruthy();
    expect(oura.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    expect(onPatch).not.toHaveBeenCalledWith({ ouraConnected: false });
  });

  it("persists the confirmed connection through the quiet patch, not the closing Save", async () => {
    const { onSave, onPatch } = renderLanding();
    await waitFor(() => expect(onPatch).toHaveBeenCalledWith({ ouraConnected: true }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("falls back to Save when no patch handler is passed", async () => {
    const { onSave } = renderLanding({ onPatch: null });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ ouraConnected: true })));
  });

  it("ignores a section it doesn't know and opens on Settings itself", () => {
    renderLanding({ initialSection: "nope", notice: { tone: "ok", text: "Oura connected." } });
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    expect(screen.getByLabelText("Calories (kcal)")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "Oura" })).toBeNull();
    expect(screen.queryByTestId("integrations-notice")).toBeNull();
  });
});

// Inside the iPhone app, Apple Watch runs lead the page, but only in a build
// of the app that has them; an older build doesn't show a card it can't use.
describe("Apple Watch on Integrations", () => {
  afterEach(() => { delete window.Capacitor; });

  const openIntegrations = () => {
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Integrations/ }));
  };
  const appleWatch = () => screen.queryByRole("heading", { level: 2, name: "Apple Watch" });

  it("isn't there in a browser", () => {
    openIntegrations();
    expect(appleWatch()).toBeNull();
  });

  it("isn't there in an app build without runs", () => {
    window.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    openIntegrations();
    expect(appleWatch()).toBeNull();
  });

  it("comes first in an app build with runs", async () => {
    window.Capacitor = {
      isNativePlatform: () => true,
      Plugins: { OTRuns: { status: vi.fn(async () => ({ supported: true, scheduling: "notDetermined", health: true })) } },
    };
    openIntegrations();
    const headings = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(headings[0]).toBe("Apple Watch");
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
  });
});

describe("Bluetooth heart rate on Integrations", () => {
  afterEach(async () => { await setWhoopBluetoothOwner(null); delete window.Capacitor; });

  it("offers strap discovery alongside the separate account connection in the iPhone app", async () => {
    const scan = vi.fn();
    window.Capacitor = { isNativePlatform: () => true, Plugins: { WhoopBluetooth: {
      getCapabilities: vi.fn(async () => ({ personalSync: false })),
      setOwner: vi.fn(async () => {}),
      getState: vi.fn(async () => ({ owner: "athlete", status: "idle", devices: [] })),
      addListener: vi.fn(async () => ({ remove() {} })),
      scan,
    } } };
    await setWhoopBluetoothOwner("athlete");
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Integrations/ }));
    const strap = await screen.findByRole("region", { name: "Bluetooth heart rate" });
    expect(within(strap).getByRole("button", { name: "Find monitor" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Connect Whoop" })).toBeTruthy();
    expect(scan).not.toHaveBeenCalled();
  });

  it("keeps account sync available in an iPhone build without the Bluetooth plugin", async () => {
    window.Capacitor = { isNativePlatform: () => true, Plugins: {} };
    await setWhoopBluetoothOwner("athlete");
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Integrations/ }));
    expect(await screen.findByRole("button", { name: "Connect Whoop" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "WHOOP Bluetooth" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Bluetooth heart rate" })).toBeNull();
  });

  it("explains the update in a legacy iPhone shell without asking it to reconnect", async () => {
    const setOwner = vi.fn();
    window.Capacitor = { isNativePlatform: () => true, Plugins: { WhoopBluetooth: { setOwner } } };
    await setWhoopBluetoothOwner("athlete");
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: /^Integrations/ }));
    expect(await screen.findByText(/Update the iPhone app to connect a heart-rate monitor/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find monitor" })).toBeNull();
    expect(setOwner).not.toHaveBeenCalled();
  });
});
