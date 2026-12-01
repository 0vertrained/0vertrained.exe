// Train, tapped again while it shows: back to its first screen, asking first
// when the week editor has unsaved changes.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "../theme";
import { ShellProvider } from "../ui/shell";
import { TrainTab } from "../TrainTab";
import { DEFAULT_PROGRAM } from "../constants";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T12:00:00"));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function mountTrain() {
  const ui = (homeRequest) => (
    <ThemeProvider>
      <ShellProvider>
        <TrainTab homeRequest={homeRequest} program={DEFAULT_PROGRAM} liveProgram={DEFAULT_PROGRAM} entries={{}} settings={{}}
          onSaveProgram={vi.fn(async () => true)} onApplyGeneratedProgram={vi.fn()} onStartToday={vi.fn()} onOpenDay={vi.fn()} />
      </ShellProvider>
    </ThemeProvider>
  );
  const view = render(ui(0));
  return { request: (n) => act(async () => { view.rerender(ui(n)); }) };
}

const onHome = () => screen.queryByRole("heading", { name: "This week" });

it("goes back to Train's first screen from a screen below it", async () => {
  const train = mountTrain();
  expect(onHome()).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /^Program/ }));
  expect(await screen.findByRole("button", { name: "Edit the week" })).toBeTruthy();
  expect(onHome()).toBeNull();
  await train.request(1);
  expect(onHome()).toBeTruthy();
});

it("asks before dropping unsaved changes to the week, and stays when told to", async () => {
  const train = mountTrain();
  fireEvent.click(screen.getByRole("button", { name: /^Program/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit the week" }));
  const name = await screen.findByLabelText(/’s session name$/);
  fireEvent.change(name, { target: { value: "Changed day" } });

  await train.request(1);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await act(async () => {});
  expect(onHome()).toBeNull();
  expect(screen.getByLabelText(/’s session name$/).value).toBe("Changed day");

  await train.request(2);
  fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
  await act(async () => {});
  expect(onHome()).toBeTruthy();
});
