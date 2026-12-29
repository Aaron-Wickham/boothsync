/** The Light row: its stretches, a change that is dragged, moved by the arrow keys or joined, and what it asks the engine. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { LightSpan } from "../api/types";
import LightLane from "./LightLane";

const at = (...starts: number[]): LightSpan[] => starts.map((start, i) => ({ start, end: starts[i + 1] ?? null, cameras: {} }));
const onMove = vi.fn(async () => undefined);
const onEdgeDrag = vi.fn();
const show = (lights = at(0, 50), over: object = {}) =>
  render(<LightLane lights={lights} view={{ start: 0, end: 100 }} widthPx={1000} end={100} disabled={false} onMove={onMove} onEdgeDrag={onEdgeDrag} {...over} />);
const edge = () => screen.getByRole("button", { name: /The light changes at/ });
const pointer = (type: string, clientX: number) => act(() => void window.dispatchEvent(Object.assign(new MouseEvent(type, { clientX }), { pointerId: 1 })));
const press = () => fireEvent.pointerDown(edge(), { button: 0, clientX: 500, pointerId: 1 });

beforeEach(() => vi.clearAllMocks());

it("has nothing to say while the light stays the same", () => {
  expect(show(at(0)).container).toBeEmptyDOMElement();
});

it("names each stretch, and joins one with the one before it", () => {
  show(at(0, 30, 60));
  expect(["Light 1", "Light 2", "Light 3"].every((n) => screen.getByText(n))).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Join with Light 2" }));
  expect(onMove).toHaveBeenCalledWith(60, null);
  expect(within(screen.getByTestId("light-lane")).queryByRole("button", { name: "Join with Light 0" })).toBeNull();
});

it("a drag moves the change, shows where, and saves once when let go", () => {
  show();
  press();
  pointer("pointermove", 700);
  expect(onEdgeDrag).toHaveBeenLastCalledWith(70);
  expect(onMove).not.toHaveBeenCalled();
  pointer("pointermove", 990); // no nearer the end than a stretch may be
  expect(onEdgeDrag).toHaveBeenLastCalledWith(95);
  pointer("pointerup", 990);
  expect(onMove).toHaveBeenCalledTimes(1);
  expect(onMove).toHaveBeenCalledWith(50, 95);
  expect(onEdgeDrag).toHaveBeenLastCalledWith(null, false);
});

it("goes no nearer the first cut than a stretch may be, however late that is", () => {
  show(at(20, 50));
  press();
  pointer("pointermove", 100);
  expect(onEdgeDrag).toHaveBeenLastCalledWith(25);
  pointer("pointerup", 100);
});

it("a click on a change, and a drag taken away, save nothing", () => {
  show();
  press();
  pointer("pointerup", 500);
  press();
  pointer("pointermove", 700);
  pointer("pointercancel", 700);
  expect(onMove).not.toHaveBeenCalled();
  expect(edge()).toHaveStyle({ left: "500px" });
  press();
  pointer("pointermove", 700);
  fireEvent.keyDown(window, { key: "Escape" });
  pointer("pointerup", 700);
  expect(onMove).not.toHaveBeenCalled();
  expect(onEdgeDrag).toHaveBeenLastCalledWith(null, true); // taken away: the playhead goes back
});

it("the arrow keys move it, Delete joins", () => {
  show();
  fireEvent.keyDown(edge(), { key: "ArrowRight" });
  expect(onMove).toHaveBeenLastCalledWith(50, 51);
  fireEvent.keyDown(edge(), { key: "ArrowLeft", shiftKey: true });
  expect(onMove).toHaveBeenLastCalledWith(50, 40);
  fireEvent.keyDown(edge(), { key: "Delete" });
  expect(onMove).toHaveBeenLastCalledWith(50, null);
});

it("stays as it is while nothing can be changed", () => {
  show(at(0, 50), { disabled: true });
  press();
  pointer("pointermove", 700);
  pointer("pointerup", 700);
  fireEvent.keyDown(edge(), { key: "Delete" });
  expect(onMove).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Join with Light 1" })).toBeDisabled();
});

it("shows only the part in view, and no name that doesn't fit", () => {
  show(at(0, 50), { view: { start: 49.8, end: 149.8 } });
  expect(screen.queryByText("Light 1")).toBeNull();
  expect(screen.getByText("Light 2")).toBeInTheDocument();
});
