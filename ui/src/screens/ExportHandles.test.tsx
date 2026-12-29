import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useLayer } from "../ui/layers";
import type { ExportLimits } from "../api/types";
import ExportHandles from "../components/ExportHandles";
import { quiet } from "../test/quiet";
import type { FadePlan } from "../lib/exportFades";

/** music 0.4 .. 40.4, 15 s each side: S = -14.6, E = 55.4. View -30 .. 70 over 1000 px: 10 px a second. */
const plan: FadePlan = { start: -14.6, end: 55.4, musicStart: 0.4, musicEnd: 40.4, picture: 1, room: 1, cross: 2 };
const limits: ExportLimits = { lead_min: 1, lead_max: 20, tail_min: 1, tail_max: 16 };
const view = { start: -30, end: 70 };

function OpenLayer() {
  useLayer(true, () => {});
  return null;
}

function setup(over: { plan?: FadePlan; onChange?: (edge: "start" | "end", s: number) => void | Promise<unknown>; layer?: boolean; view?: { start: number; end: number } } = {}) {
  const onChange = vi.fn(over.onChange ?? (() => Promise.resolve()));
  const onReveal = vi.fn();
  const parentDown = vi.fn();
  const r = render(
    <div onPointerDown={parentDown}>
      <ExportHandles view={over.view ?? view} widthPx={1000} plan={over.plan ?? plan} limits={limits} onChange={onChange} onReveal={onReveal} />
      {over.layer && <OpenLayer />}
    </div>,
  );
  return { ...r, onChange, onReveal, parentDown };
}
const startHandle = () => screen.getByRole("button", { name: /^Start: / });
const endHandle = () => screen.getByRole("button", { name: /^End: / });
const px = (el: Element | null, prop: "left" | "width") => Number.parseFloat((el as HTMLElement).style[prop]);

describe("ExportHandles", () => {
  it("two handles named from the music, greyed outside them, placed from start and end", () => {
    const { container } = setup();
    expect(startHandle()).toHaveAccessibleName("Start: 15 s before the music. Use arrow keys to move.");
    expect(endHandle()).toHaveAccessibleName("End: 15 s after the music. Use arrow keys to move.");
    expect(screen.getByText("Start · 15 s before")).toBeInTheDocument();
    expect(screen.getByText("End · 15 s after")).toBeInTheDocument();
    const [before, after] = container.querySelectorAll(".export-outside");
    expect(px(before, "left")).toBe(0);
    expect(px(before, "width")).toBeCloseTo(154, 6);
    expect(px(after, "left")).toBeCloseTo(854, 6);
    expect(px(after, "width")).toBeCloseTo(146, 6);
    expect(px(container.querySelector(".export-edge.start"), "left")).toBeCloseTo(154, 6);
    expect(px(container.querySelector(".export-edge.end"), "left")).toBeCloseTo(854, 6);
  });

  it("the fades as soft ramps (picture in and out, the crossfades) and where the music starts and ends", () => {
    const { container } = setup();
    const pic = container.querySelectorAll(".export-ramp.picture");
    expect(pic).toHaveLength(2);
    expect(px(pic[0], "left")).toBeCloseTo(154, 6);
    expect(px(pic[0], "width")).toBeCloseTo(10, 6);
    expect(pic[1]).toHaveClass("out");
    expect(px(pic[1], "left")).toBeCloseTo(844, 6);
    const cross = container.querySelectorAll(".export-ramp.cross");
    expect(cross).toHaveLength(2);
    expect(px(cross[0], "left")).toBeCloseTo(304, 6);
    expect(px(cross[0], "width")).toBeCloseTo(20, 6);
    expect(px(cross[1], "left")).toBeCloseTo(684, 6);
    expect(px(container.querySelectorAll(".export-music")[0], "left")).toBeCloseTo(304, 6);
    expect(px(container.querySelectorAll(".export-music")[1], "left")).toBeCloseTo(704, 6);
    // the words sit in the ruler, never over a song or section name
    const starts = screen.getByText("Music starts");
    expect(starts.closest(".export-flags")).not.toBeNull();
    expect(px(starts, "left")).toBeCloseTo(304, 6);
    expect(px(screen.getByText("Music ends"), "left")).toBeCloseTo(704, 6);
  });

  it("nothing greyed on a side whose handle is off screen; that handle isn't drawn", () => {
    const { container } = setup({ plan: { ...plan, start: -40.6, end: 80.4 } });
    expect(container.querySelectorAll(".export-outside")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /^Start: / })).toBeNull();
    expect(px(container.querySelector(".export-tour-mark"), "left")).toBe(0); // the tour points at the view's edge instead
  });

  it("← → move a handle one second, ⇧ five; Start's ← is more time before the music; clamped to the limits", async () => {
    const { onChange } = setup();
    fireEvent.keyDown(startHandle(), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("start", 16);
    await act(async () => {});
    fireEvent.keyDown(startHandle(), { key: "ArrowRight", shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith("start", 10);
    await act(async () => {});
    fireEvent.keyDown(endHandle(), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("end", 16);
    await act(async () => {});
    onChange.mockClear();
    fireEvent.keyDown(endHandle(), { key: "ArrowRight", shiftKey: true }); // 15 + 5 > 16: to the limit
    expect(onChange).toHaveBeenLastCalledWith("end", 16);
    await quiet();
  });

  it("presses before the engine answers build on each other; a press at the limit sends nothing", () => {
    const { onChange } = setup({ onChange: () => new Promise(() => {}) });
    for (let i = 0; i < 7; i++) fireEvent.keyDown(startHandle(), { key: "ArrowLeft" });
    expect(onChange.mock.calls.map((c) => c[1])).toEqual([16, 17, 18, 19, 20]);
    expect(startHandle()).toHaveAccessibleName("Start: 20 s before the music. Use arrow keys to move.");
  });

  it("a key that moves a handle past the view's edge asks to bring it into view", async () => {
    const { onReveal, onChange } = setup({ view: { start: -15, end: 85 } }); // S = -14.6 at 4 px
    fireEvent.keyDown(startHandle(), { key: "ArrowRight" }); // in view: nothing to do
    expect(onReveal).not.toHaveBeenCalled();
    fireEvent.keyDown(startHandle(), { key: "ArrowLeft", shiftKey: true }); // 14 -> 19 s before: -18.6, off the left edge
    expect(onChange).toHaveBeenLastCalledWith("start", 19);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(onReveal.mock.lastCall![0]).toBeCloseTo(-18.6, 6);
    await quiet();
  });

  it("with a menu or dialog open, a handle's keys do nothing", () => {
    const { onChange } = setup({ layer: true });
    fireEvent.keyDown(startHandle(), { key: "ArrowLeft" });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("arrow keys on a handle stay on the handle (the timeline's frame step doesn't see them)", async () => {
    setup();
    const seen = vi.fn();
    window.addEventListener("keydown", seen);
    fireEvent.keyDown(startHandle(), { key: "ArrowLeft" });
    window.removeEventListener("keydown", seen);
    expect(seen).not.toHaveBeenCalled();
    await quiet();
  });

  it("a drag snaps to whole seconds from the music and sends one change when it's let go; the timeline doesn't scrub", async () => {
    const { onChange, parentDown } = setup();
    fireEvent.pointerDown(startHandle(), { clientX: 154, pointerId: 1, button: 0 });
    expect(parentDown).not.toHaveBeenCalled();
    fireEvent.pointerMove(window, { clientX: 100, pointerId: 1 }); // -20 s: 20.4 before the music
    expect(screen.getByText("Start · 20 s before")).toBeInTheDocument();
    fireEvent.pointerMove(window, { clientX: 0, pointerId: 1 }); // past the limit
    expect(screen.getByText("Start · 20 s before")).toBeInTheDocument();
    fireEvent.pointerMove(window, { clientX: 190, pointerId: 1 }); // -11 s: 11.4
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 190, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("start", 11);
    await quiet();
  });

  it("a drag that ends where it began sends nothing", () => {
    const { onChange } = setup();
    fireEvent.pointerDown(endHandle(), { clientX: 854, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: 856, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 856, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
  });
});
