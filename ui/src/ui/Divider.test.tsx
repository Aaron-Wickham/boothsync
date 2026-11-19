import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Divider } from "./Divider";

describe("Divider", () => {
  it("is a separator with its value and range", () => {
    render(<Divider orientation="vertical" label="Panel width" value={320} min={240} max={560} onChange={vi.fn()} />);
    const d = screen.getByRole("separator", { name: "Panel width" });
    expect(d).toHaveAttribute("aria-orientation", "vertical");
    expect(d).toHaveAttribute("aria-valuenow", "320");
    expect(d).toHaveAttribute("aria-valuemin", "240");
    expect(d).toHaveAttribute("aria-valuemax", "560");
    expect(d).toHaveAttribute("tabindex", "0");
  });

  it("arrow keys move 16 px, the sign says which way grows, and stay in range", () => {
    const onChange = vi.fn();
    const { rerender } = render(<Divider orientation="vertical" label="W" value={320} min={240} max={560} sign={-1} onChange={onChange} />);
    const d = screen.getByRole("separator");
    fireEvent.keyDown(d, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith(336);
    fireEvent.keyDown(d, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(304);
    rerender(<Divider orientation="vertical" label="W" value={556} min={240} max={560} onChange={onChange} />);
    fireEvent.keyDown(d, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith(560);
  });

  it("a horizontal one takes ↑ ↓ and ignores ← →; its keys never reach the screen", () => {
    const onChange = vi.fn();
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Divider orientation="horizontal" label="H" value={300} min={140} max={600} onChange={onChange} />
      </div>,
    );
    const d = screen.getByRole("separator");
    fireEvent.keyDown(d, { key: "ArrowDown" });
    expect(onChange).toHaveBeenLastCalledWith(316);
    expect(outer).not.toHaveBeenCalled();
    fireEvent.keyDown(d, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("dragging follows the pointer; a double-click resets", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    render(<Divider orientation="vertical" label="W" value={320} min={240} max={560} sign={-1} onChange={onChange} onReset={onReset} />);
    const d = screen.getByRole("separator");
    fireEvent.pointerDown(d, { button: 0, clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(d, { clientX: 450, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(370);
    fireEvent.pointerUp(d, { clientX: 450, pointerId: 1 });
    fireEvent.pointerMove(d, { clientX: 300, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.doubleClick(d);
    expect(onReset).toHaveBeenCalled();
  });
});
