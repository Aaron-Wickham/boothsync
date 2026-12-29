import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CurveBox } from "./CurveBox";
import { spotIn } from "./Stage";
import { onWheel, Wheel, wheelWords } from "./Wheel";

afterEach(() => vi.useRealTimers());

describe("a color wheel", () => {
  const plain = { x: 0, y: 0, level: 0 };
  it("a drag draws as it goes and saves once, when let go", () => {
    const onDrag = vi.fn();
    const onCommit = vi.fn();
    render(<Wheel label="Shadows" value={plain} onDrag={onDrag} onCommit={onCommit} />);
    const disc = screen.getByRole("slider", { name: "Shadows, color" });
    Object.defineProperty(disc, "clientWidth", { value: 100 });
    fireEvent.pointerDown(disc, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(disc, { clientX: 20, clientY: 10 });
    fireEvent.pointerMove(disc, { clientX: 35, clientY: 10 });
    expect(onDrag).toHaveBeenCalledTimes(2);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.pointerUp(disc);
    expect(onCommit.mock.calls).toEqual([[{ x: 0.5, y: 0, level: 0 }]]);
  });
  it("a press alone changes nothing; double-click takes the color off", () => {
    const onCommit = vi.fn();
    render(<Wheel label="Shadows" value={{ x: 0.4, y: 0, level: 7 }} onCommit={onCommit} />);
    const disc = screen.getByRole("slider", { name: "Shadows, color" });
    fireEvent.pointerDown(disc, { button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerUp(disc);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.doubleClick(disc);
    expect(onCommit).toHaveBeenCalledWith({ x: 0, y: 0, level: 7 });
  });
  it("held arrow keys are one change", () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    render(<Wheel label="Shadows" value={plain} onCommit={onCommit} />);
    const disc = screen.getByRole("slider", { name: "Shadows, color" });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(disc, { key: "ArrowUp" });
    act(() => void vi.advanceTimersByTime(500));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit.mock.calls[0][0].y).toBeCloseTo(0.06);
  });
  it("stays on the wheel and says where it is", () => {
    expect(onWheel(3, 4)).toEqual({ x: 0.6, y: 0.8 });
    expect(wheelWords(0, 0)).toBe("No color");
    expect(wheelWords(0.5, 0)).toBe("Toward red, 50%");
    expect(wheelWords(-0.12, -0.21)).toBe("Toward blue, 24%");
  });
  it("does nothing when it is off", () => {
    const onDrag = vi.fn();
    render(<Wheel label="Shadows" value={plain} disabled onDrag={onDrag} onCommit={vi.fn()} />);
    const disc = screen.getByRole("slider", { name: "Shadows, color" });
    fireEvent.pointerDown(disc, { button: 0 });
    fireEvent.pointerMove(disc, { clientX: 50 });
    fireEvent.keyDown(disc, { key: "ArrowUp" });
    expect(onDrag).not.toHaveBeenCalled();
  });
});

describe("a curve", () => {
  const box = () => {
    const el = screen.getByRole("group", { name: "Light curve" });
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 332, height: 240 }) as DOMRect;
    return el;
  };
  it("a press on the line makes a point, dragged and saved in one go", () => {
    const onCommit = vi.fn();
    render(<CurveBox name="light" label="Light" value={undefined} onCommit={onCommit} />);
    const el = box();
    fireEvent.pointerDown(el, { button: 0, clientX: 166, clientY: 120 });
    fireEvent.pointerMove(el, { clientX: 166, clientY: 96 });
    fireEvent.pointerUp(el);
    expect(onCommit).toHaveBeenCalledTimes(1);
    const [, mid] = onCommit.mock.calls[0][0];
    expect(mid[0]).toBeCloseTo(0.5);
    expect(mid[1]).toBeCloseTo(0.6);
  });
  it("double-click or Delete takes a point away; the ends stay", () => {
    const onCommit = vi.fn();
    render(<CurveBox name="light" label="Light" value={[[0, 0], [0.5, 0.7], [1, 1]]} onCommit={onCommit} />);
    fireEvent.keyDown(screen.getByRole("slider", { name: "Point 1 of 3" }), { key: "Delete" });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("slider", { name: "Point 2 of 3" }), { key: "Delete" });
    expect(onCommit).toHaveBeenCalledWith([[0, 0], [1, 1]]);
  });
  it("Enter adds a point halfway to the next, from the last one halfway back", () => {
    const onCommit = vi.fn();
    const { rerender } = render(<CurveBox key={1} name="light" label="Light" value={undefined} onCommit={onCommit} />);
    fireEvent.keyDown(screen.getByRole("slider", { name: "Point 1 of 2" }), { key: "Enter" });
    expect(screen.getByRole("slider", { name: "Point 2 of 3" })).toHaveAttribute("aria-valuetext", "50% to 50%");
    rerender(<CurveBox key={2} name="light" label="Light" value={[[0, 0], [0.5, 0.7], [1, 1]]} onCommit={onCommit} />);
    fireEvent.keyDown(screen.getByRole("slider", { name: "Point 3 of 3" }), { key: "Enter" });
    expect(screen.getByRole("slider", { name: "Point 3 of 4" }).getAttribute("aria-valuetext")).toMatch(/^75% to/);
  });
});

describe("a spot in the picture", () => {
  const box = { left: 10, top: 20, width: 400, height: 400 };
  it("is found inside a picture with bars above and below it, and nowhere on the bars", () => {
    const [x, y] = spotIn(box, { w: 1920, h: 1080 }, 210, 220)!;
    expect([x, y]).toEqual([0.5, 0.5]);
    expect(spotIn(box, { w: 1920, h: 1080 }, 210, 60)).toBeNull();
  });
});

describe.each([["Esc", () => fireEvent.keyDown(window, { key: "Escape" })], ["a window that loses focus", (el: Element) => (fireEvent.blur(el), fireEvent.blur(window))]])("%s during a drag", (_, takeAway) => {
  it("puts a wheel back and saves nothing; the next drag counts", () => {
    const [onDrag, onCommit] = [vi.fn(), vi.fn()];
    const value = { x: 0, y: 0, level: 3 };
    render(<Wheel label="Shadows" value={value} onDrag={onDrag} onCommit={onCommit} />);
    const disc = screen.getByRole("slider", { name: "Shadows, color" });
    Object.defineProperty(disc, "clientWidth", { value: 100 });
    const pull = () => {
      fireEvent.pointerDown(disc, { button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(disc, { clientX: 20, clientY: 10 });
    };
    pull();
    takeAway(disc);
    expect(onDrag).toHaveBeenLastCalledWith(value);
    fireEvent.pointerMove(disc, { clientX: 40, clientY: 10 });
    fireEvent.pointerUp(disc);
    expect(onDrag).toHaveBeenLastCalledWith(value);
    expect(onCommit).not.toHaveBeenCalled();
    pull();
    fireEvent.pointerUp(disc);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });
  it("takes back a curve's new point", () => {
    const onCommit = vi.fn();
    render(<CurveBox name="light" label="Light" value={undefined} onCommit={onCommit} />);
    const el = screen.getByRole("group", { name: "Light curve" });
    el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 332, height: 240 }) as DOMRect;
    fireEvent.pointerDown(el, { button: 0, clientX: 166, clientY: 120 });
    fireEvent.pointerMove(el, { clientX: 166, clientY: 96 });
    expect(screen.getAllByRole("slider")).toHaveLength(3);
    takeAway(screen.getAllByRole("slider")[1]);
    expect(screen.getAllByRole("slider")).toHaveLength(2);
    fireEvent.pointerUp(el);
    expect(onCommit).not.toHaveBeenCalled();
  });
});
