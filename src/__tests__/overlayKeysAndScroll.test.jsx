// A confirmation over a full-screen flow or a sheet answers Esc itself, and
// the page behind an open sheet or dialog does not scroll.
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Flow, Sheet } from "../ui/ledger";
import { ConfirmDialog, useConfirm } from "../ui/ConfirmDialog";

afterEach(() => {
  cleanup();
  document.documentElement.style.overflow = "";
  document.documentElement.scrollTop = 0;
});

function FlowWithConfirm({ onClose, onAnswer }) {
  const { confirm, confirmDialog } = useConfirm();
  return (
    <Flow label="Session" onClose={onClose}>
      <button type="button" onClick={async () => onAnswer(await confirm({ message: "End the session?", confirmLabel: "End" }))}>End session</button>
      {confirmDialog}
    </Flow>
  );
}

describe("Esc with a confirmation open", () => {
  it("cancels the confirmation and leaves the flow open", async () => {
    const onClose = vi.fn();
    const onAnswer = vi.fn();
    render(<FlowWithConfirm onClose={onClose} onAnswer={onAnswer} />);
    fireEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(screen.getByText("End the session?")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "End" }), { key: "Escape" });
    await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledWith(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByText("End the session?")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes only the confirmation when it sits over a sheet", () => {
    const onSheetClose = vi.fn();
    const onCancel = vi.fn();
    render(<Sheet open title="Edit set" onClose={onSheetClose}><ConfirmDialog message="Remove this set?" onConfirm={vi.fn()} onCancel={onCancel} /></Sheet>);
    fireEvent.keyDown(screen.getByRole("button", { name: "Confirm" }), { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onSheetClose).not.toHaveBeenCalled();
  });
});

describe("scroll lock behind overlays", () => {
  function Page() {
    const [open, setOpen] = useState(false);
    const [asking, setAsking] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>Open sheet</button>
        <Sheet open={open} title="Details" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setAsking(true)}>Ask</button>
          {asking && <ConfirmDialog message="Sure?" onConfirm={() => setAsking(false)} onCancel={() => setAsking(false)} />}
        </Sheet>
      </>
    );
  }

  it("holds the page still while a sheet or dialog is open and restores its place", () => {
    render(<Page />);
    const root = document.documentElement;
    root.scrollTop = 640;
    fireEvent.click(screen.getByRole("button", { name: "Open sheet" }));
    expect(root.style.overflow).toBe("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    // The sheet is still open, so the page stays locked.
    expect(root.style.overflow).toBe("hidden");
    root.scrollTop = 0;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(root.style.overflow).toBe("");
    expect(root.scrollTop).toBe(640);
  });

  it("locks a full-screen flow's own scroller for a sheet inside it", () => {
    render(<Flow label="Runner"><Sheet open title="Queue" onClose={vi.fn()}><p>Next up</p></Sheet></Flow>);
    expect(document.querySelector(".flow-screen").style.overflow).toBe("hidden");
  });
});
