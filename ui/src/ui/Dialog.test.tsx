import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
