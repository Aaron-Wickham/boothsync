import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Slider } from "./Slider";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const range = () => screen.getByRole<HTMLInputElement>("slider", { name: "Punch" });
/** a step of a drag, and the browser's own change once it is let go */
const step = (v: number) => fireEvent.input(range(), { target: { value: String(v) } });
const letGo = () => act(() => void range().dispatchEvent(new Event("change", { bubbles: true })));

it("a drag shows every step and saves once, when it is let go", () => {
  const save = vi.fn();
  render(<Slider label="Punch" max={30} step={0.5} value={4} text="4%" fill onCommit={save} />);
  expect(range()).toHaveAttribute("aria-valuetext", "4%");
  fireEvent.pointerDown(range());
  step(8);
  step(12);
  expect(range().value).toBe("12");
  expect(save).not.toHaveBeenCalled();
  letGo();
  expect(save).toHaveBeenCalledExactlyOnceWith(12);
});

it("arrow keys are one save once they settle, and never reach the timeline", () => {
  const save = vi.fn();
  const outer = vi.fn();
  render(
    <div onKeyDown={outer}>
      <Slider label="Punch" max={30} value={4} onCommit={save} />
    </div>,
  );
  for (const v of [5, 6, 7]) {
    fireEvent.keyDown(range(), { key: "ArrowRight" });
    step(v);
    letGo();
  }
  expect(save).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(400));
  expect(save).toHaveBeenCalledExactlyOnceWith(7);
  expect(outer).not.toHaveBeenCalled();
});

it("a change still settling is saved when the focus or the slider goes; one back where it began saves nothing", () => {
  const save = vi.fn();
  const { unmount } = render(<Slider label="Punch" max={30} value={4} onCommit={save} />);
  fireEvent.keyDown(range(), { key: "ArrowRight" });
  step(5);
  letGo();
  step(4);
  letGo();
  fireEvent.blur(range());
  expect(save).not.toHaveBeenCalled();
  step(9);
  letGo();
  unmount();
  expect(save).toHaveBeenCalledExactlyOnceWith(9);
});

it("without onCommit it is live (the timeline's zoom)", () => {
  const live = vi.fn();
  render(<Slider label="Punch" max={1} value={0.2} onChange={live} />);
  step(0.6);
  expect(live).toHaveBeenCalledWith(0.6);
});

it.each([["Esc", () => fireEvent.keyDown(window, { key: "Escape" })], ["a window that loses focus", () => (fireEvent.blur(range()), fireEvent.blur(window))]])("%s puts a drag back where it began: nothing after it counts", (_, takeAway) => {
  const save = vi.fn();
  const live = vi.fn();
  render(<Slider label="Punch" max={30} value={4} onChange={live} onCommit={save} />);
  fireEvent.pointerDown(range());
  step(12);
  takeAway();
  expect(live).toHaveBeenLastCalledWith(4);
  expect(range().value).toBe("4");
  step(20); // the browser goes on with the drag until the button is up
  expect(range().value).toBe("4");
  letGo();
  fireEvent.pointerUp(range());
  expect(save).not.toHaveBeenCalled();
  expect(live).toHaveBeenLastCalledWith(4);
  // the next one is a drag again
  fireEvent.pointerDown(range());
  step(9);
  letGo();
  expect(save).toHaveBeenCalledExactlyOnceWith(9);
});
