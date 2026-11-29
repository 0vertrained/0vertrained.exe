import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import FreeLiftLibrary from "../watch/FreeLiftLibrary";
import { APP_FOREGROUND_EVENT } from "../integrations/appForeground";

afterEach(() => { cleanup(); delete window.Capacitor; });

const alpha = "athlete-a";
const workout = { id: "ticket1", templateID: "first-full-body-lift", ready: false };
const empty = { revision: 0, items: [] };
function bridge(freeLiftQueue) {
  let changed;
  const remove = vi.fn();
  window.Capacitor = { isNativePlatform: () => true, Plugins: { OTWatch: {
    freeLiftQueue,
    addListener(event, callback) { if (event === "freeLiftQueueChanged") changed = callback; return { remove }; },
  } } };
  return { changed: () => act(async () => { await changed(); }), remove };
}

it("queues an inspected prescription, waits for the durable Watch receipt, and removes only the selected request", async () => {
  let state = empty;
  const plugin = vi.fn(async request => {
    if (request.templateID) state = { revision: 1, items: [workout] };
    if (request.removeID) state = { revision: 3, items: [] };
    return state;
  });
  const native = bridge(plugin);
  render(<FreeLiftLibrary owner={alpha} />);
  fireEvent.click(screen.getByRole("button", { name: /First full-body lift/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Queue on Watch" }));
  const queue = await screen.findByRole("region", { name: "Watch queue" });
  expect(within(queue).getByText("Queued on iPhone · waiting for Watch")).toBeTruthy();
  expect(plugin).toHaveBeenCalledWith({ owner: alpha, templateID: workout.templateID });
  expect(screen.queryByText("Ready on Watch")).toBeNull();
  expect(screen.getByRole("button", { name: "In Watch queue" }).disabled).toBe(true);
  state = { revision: 2, items: [{ ...workout, ready: true }] };
  await native.changed();
  expect(within(queue).getByText("Ready on Watch")).toBeTruthy();
  fireEvent.click(within(queue).getByRole("button", { name: "Remove First full-body lift from queue" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Watch queue" })).toBeNull());
  expect(plugin).toHaveBeenCalledWith({ owner: alpha, removeID: workout.id });
});

it("restores queued workouts on open, ignores stale status responses, and retires a workout started offline", async () => {
  let revision = 2;
  const deferred = [];
  const plugin = vi.fn(() => revision === 1 ? new Promise(resolve => deferred.push(resolve)) :
    Promise.resolve({ revision, items: revision < 4 ? [{ ...workout, ready: true }] : [] }));
  const native = bridge(plugin);
  const view = render(<FreeLiftLibrary owner={alpha} />);
  await screen.findByText("Ready on Watch");
  revision = 1;
  act(() => window.dispatchEvent(new Event(APP_FOREGROUND_EVENT)));
  revision = 4;
  await native.changed();
  await act(async () => deferred[0]({ revision: 1, items: [workout] }));
  expect(screen.queryByRole("region", { name: "Watch queue" })).toBeNull();
  view.unmount();
  await waitFor(() => expect(native.remove).toHaveBeenCalled());
});

it("keeps a failed queue save visible and retryable without reporting a Watch delivery", async () => {
  const native = vi.fn().mockResolvedValueOnce(empty).mockRejectedValueOnce(new Error("write failed")).mockResolvedValue({ revision: 1, items: [workout] });
  bridge(native);
  render(<FreeLiftLibrary owner={alpha} />);
  fireEvent.click(screen.getByRole("button", { name: /First full-body lift/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Queue on Watch" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.queryByText("Ready on Watch")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Queue on Watch" }));
  await screen.findByText("Queued on iPhone · waiting for Watch");
  expect(screen.queryByRole("alert")).toBeNull();
});
