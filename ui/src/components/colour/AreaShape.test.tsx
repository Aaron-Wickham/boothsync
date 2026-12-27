/** An area moved on the picture by hand. The picture is 200 x 100 at (10, 20) on the page. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newArea } from "../../lib/areas";
import { AreaShape } from "./AreaShape";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, x: left, y: top, right: left + width, bottom: top + height }) as DOMRect;
let page: HTMLElement;
beforeEach(() => {
  page = document.createElement("div");
  page.innerHTML = '<div class="video-grid program"><div class="tile on-air"><video></video><canvas class="colour-canvas" data-draft="r1:preview"></canvas></div></div>';
  document.body.append(page);
  const video = page.querySelector("video")!;
  Object.defineProperties(video, { videoWidth: { value: 1920 }, videoHeight: { value: 960 } });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.classList.contains("area-layer") ? rect(0, 0, 400, 300) : rect(10, 20, 200, 100);
  });
});
afterEach(() => (page.remove(), vi.restoreAllMocks()));

const area = newArea("oval"); // in the middle, 80 x 40 on the screen
const show = async (a = area) => {
  const [onDrag, onCommit] = [vi.fn(), vi.fn()];
  render(<AreaShape area={a} onDrag={onDrag} onCommit={onCommit} />);
  await screen.findByRole("slider", { name: "Move the area" });
  return { onDrag, onCommit };
};
const pull = (el: Element, from: [number, number], to: [number, number]) => {
  const at = ([clientX, clientY]: [number, number]) => ({ clientX, clientY, button: 0, pointerId: 1 });
  fireEvent.pointerDown(el, at(from));
  fireEvent.pointerMove(el, at(to));
  fireEvent.pointerUp(el, at(to));
};

it("is dragged from where it was taken, saved once when let go", async () => {
  const { onDrag, onCommit } = await show();
  pull(screen.getByRole("slider", { name: "Move the area" }), [100, 60], [120, 50]);
  expect(onDrag).toHaveBeenCalledTimes(1);
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit.mock.calls[0][0]).toEqual({ ...area, x: 0.6, y: 0.4 });
});

it("its edges size it both ways from the middle, and the knob turns it", async () => {
  const { onCommit } = await show();
  pull(screen.getByRole("slider", { name: "Width" }), [150, 70], [170, 70]);
  expect(onCommit.mock.calls.at(-1)![0]).toEqual({ ...area, w: 0.6 });
  pull(screen.getByRole("slider", { name: "Turn the area" }), [110, 24], [160, 70]);
  expect(onCommit.mock.calls.at(-1)![0]).toEqual({ ...area, angle: 90 });
});

it("an oval's corner is on its line: taken and let go where it is, nothing changes", async () => {
  const { onDrag } = await show();
  const k = Math.SQRT1_2;
  const corner = [...document.querySelectorAll('.area-knob[aria-hidden]')][2]; // after the two far sides
  pull(corner, [110 + 40 * k, 70 + 20 * k], [110 + 40 * k, 70 + 20 * k]);
  expect(onDrag.mock.calls.at(-1)![0]).toMatchObject({ w: 0.4, h: 0.4 });
  pull(corner, [110 + 40 * k, 70 + 20 * k], [110 + 50 * k, 70 + 30 * k]);
  expect(onDrag.mock.calls.at(-1)![0]).toMatchObject({ w: 0.5, h: 0.6 });
});

it("goes by the keys, a held one saved once", async () => {
  const { onCommit } = await show();
  vi.useFakeTimers();
  const body = screen.getByRole("slider", { name: "Move the area" });
  fireEvent.keyDown(body, { key: "ArrowRight", shiftKey: true });
  fireEvent.keyDown(body, { key: "ArrowUp" });
  act(() => void vi.advanceTimersByTime(500));
  vi.useRealTimers();
  expect(onCommit).toHaveBeenCalledTimes(1);
  expect(onCommit.mock.calls[0][0]).toEqual({ ...area, x: 0.55, y: 0.49 });
});
