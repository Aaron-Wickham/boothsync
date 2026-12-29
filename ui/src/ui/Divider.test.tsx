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

  it("with onDrag, a drag is live and onChange gets the final size once, on release", () => {
    const onChange = vi.fn();
    const onDrag = vi.fn();
    render(<Divider orientation="horizontal" label="Video height" value={300} min={140} max={600} onChange={onChange} onDrag={onDrag} />);
    const d = screen.getByRole("separator");
    fireEvent.pointerDown(d, { button: 0, clientY: 400, pointerId: 1 });
    fireEvent.pointerMove(d, { clientY: 430, pointerId: 1 });
    fireEvent.pointerMove(d, { clientY: 460, pointerId: 1 });
    expect(onDrag.mock.calls.map((c) => c[0])).toEqual([330, 360]);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(d, { pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(360);
  });

  it("a press without a move changes nothing", () => {
    const onChange = vi.fn();
    render(<Divider orientation="vertical" label="W" value={320} min={240} max={560} onChange={onChange} onDrag={vi.fn()} />);
    const d = screen.getByRole("separator");
    fireEvent.pointerDown(d, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerUp(d, { pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("measure gives the real size and limit a drag starts from", () => {
    const onChange = vi.fn();
    // the stored value is only a default (140); on the page the area is 400 tall and may grow to 450
    render(<Divider orientation="horizontal" label="H" value={140} min={140} max={2000} measure={() => ({ value: 400, max: 450 })} onChange={onChange} />);
    const d = screen.getByRole("separator");
    fireEvent.pointerDown(d, { button: 0, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(d, { clientY: 490, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(390);
    fireEvent.pointerMove(d, { clientY: 700, pointerId: 1 });
    expect(onChange).toHaveBeenLastCalledWith(450);
  });

  it.each([["Esc", () => fireEvent.keyDown(window, { key: "Escape" })], ["a window that loses focus", () => fireEvent.blur(window)]])("%s puts the size back and saves nothing", (_, takeAway) => {
    const [onChange, onDrag, onCancel] = [vi.fn(), vi.fn(), vi.fn()];
    render(<Divider orientation="vertical" label="W" value={320} min={240} max={560} onChange={onChange} onDrag={onDrag} onCancel={onCancel} />);
    const d = screen.getByRole("separator");
    fireEvent.pointerDown(d, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(d, { clientX: 150, pointerId: 1 });
    expect(onDrag).toHaveBeenLastCalledWith(370);
    takeAway();
    expect(onDrag).toHaveBeenLastCalledWith(320);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(document.body).not.toHaveClass("ws-dragging-x");
    fireEvent.pointerMove(d, { clientX: 200, pointerId: 1 });
    fireEvent.pointerUp(d, { pointerId: 1 });
    expect(onDrag).toHaveBeenLastCalledWith(320);
    expect(onChange).not.toHaveBeenCalled();
  });
});
