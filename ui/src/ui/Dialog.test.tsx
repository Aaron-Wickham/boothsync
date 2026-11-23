import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Dialog } from "./Dialog";

describe("Dialog", () => {
  it("is a labelled modal dialog", () => {
    render(
      <Dialog title="Rename" onClose={() => {}} actions={<button type="button">OK</button>}>
        <p>Body</p>
      </Dialog>,
    );
    const d = screen.getByRole("dialog", { name: "Rename" });
    expect(d).toHaveAttribute("aria-modal", "true");
    expect(d).toHaveClass("dialog");
    expect(d.closest(".overlay")).not.toBeNull();
    expect(screen.getByRole("button", { name: "OK" })).toHaveFocus();
  });

  it("is drawn on <body>, out of any panel's stacking, so the layout's drag grips can't sit over its scrim", () => {
    const { container } = render(
      <div className="tl-side" style={{ position: "relative", zIndex: 1, opacity: 0.9 }}>
        <Dialog title="Shuffle" onClose={() => {}}>
          <p>Choices</p>
        </Dialog>
      </div>,
    );
    const overlay = screen.getByRole("dialog", { name: "Shuffle" }).closest(".overlay")!;
    expect(overlay.parentElement).toBe(document.body);
    expect(container.contains(overlay)).toBe(false);
  });

  it("a dialog taller than the viewport scrolls its body and keeps its actions visible", () => {
    render(
      <Dialog title="Long" onClose={() => {}} actions={<button type="button">Done</button>}>
        {Array.from({ length: 80 }, (_, i) => (
          <p key={i}>Line {i}</p>
        ))}
      </Dialog>,
    );
    const body = screen.getByText("Line 0").parentElement!;
    expect(body).toHaveClass("dialog-body");
    const done = screen.getByRole("button", { name: "Done" });
    expect(body.contains(done)).toBe(false);
    expect(done.closest(".dialog-actions")).not.toBeNull();
  });

  it("a scrim click closes it only when dismissible", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog title="A" onClose={onClose} dismissible={false}>
        <p>x</p>
      </Dialog>,
    );
    const scrim = screen.getByRole("dialog").parentElement!;
    fireEvent.mouseDown(scrim);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    rerender(
      <Dialog title="A" onClose={onClose}>
        <p>x</p>
      </Dialog>,
    );
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closing a Dialog returns focus to the element that opened it", async () => {
    function Demo() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open
          </button>
          {open && (
            <Dialog title="D" onClose={() => setOpen(false)} actions={<button type="button" onClick={() => setOpen(false)}>Close</button>}>
              <p>x</p>
            </Dialog>
          )}
        </>
      );
    }
    render(<Demo />);
    const opener = screen.getByRole("button", { name: "Open" });
    await userEvent.click(opener);
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
    await userEvent.click(opener);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(opener).toHaveFocus();
  });

  it("initialFocus picks the focused element", async () => {
    function Demo() {
      return (
        <Dialog title="F" onClose={() => {}} initialFocus="[data-start]" actions={<><button type="button">One</button><button type="button" data-start>Two</button></>}>
          <p>x</p>
        </Dialog>
      );
    }
    render(<Demo />);
    expect(screen.getByRole("button", { name: "Two" })).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole("button", { name: "One" })).toHaveFocus();
  });
});
