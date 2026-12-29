/** The Export step's and an open clip's Start and End handles: a drag that is taken away saves nothing. */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExportLimits } from "../api/types";
import { EdgeDragContext } from "../lib/edgeDrag";
import type { FadePlan } from "../lib/exportFades";
import ClipHandles from "./clips/ClipHandles";
import { quiet } from "../test/quiet";
import ExportHandles from "./ExportHandles";

const onChange = vi.fn();
const report = vi.fn();
const screenKey = vi.fn();
const view = { start: 0, end: 100 };
const beats = Array.from({ length: 201 }, (_, i) => i / 2);
const plan = { start: 10, end: 90, musicStart: 20, musicEnd: 80, picture: 1, room: 1, cross: 1 } as FadePlan;
const limits = { lead_min: 0, lead_max: 20, tail_min: 0, tail_max: 20 } as ExportLimits;

beforeEach(() => {
  vi.clearAllMocks();
  window.addEventListener("keydown", screenKey);
});
afterEach(() => window.removeEventListener("keydown", screenKey));

describe.each([
  ["Export's Start handle", <ExportHandles view={view} widthPx={1000} plan={plan} limits={limits} onChange={onChange} />, /^Video starts|^Start/, 100],
  ["a clip's Start handle", <ClipHandles view={view} widthPx={1000} span={{ start: 30, end: 60 }} beats={beats} downbeats={[]} drops={[]} onChange={onChange} />, /^Start of the clip/, 300],
])("%s", (_, ui, name, at) => {
  const start = () => {
    render(<EdgeDragContext.Provider value={report}>{ui}</EdgeDragContext.Provider>);
    const el = screen.getByRole("button", { name });
    fireEvent.pointerDown(el, { button: 0, clientX: at, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: at + 50, pointerId: 1 });
    expect(report.mock.calls.at(-1)![0]).toBe(at / 10 + 5);
    return el;
  };
  const left = (el: HTMLElement) => el.parentElement!.style.left;

  it.each([["Esc", () => fireEvent.keyDown(document.body, { key: "Escape" })], ["a window that loses focus", () => fireEvent.blur(window)]])("%s puts it back, and the playhead with it", (_how, takeAway) => {
    const el = start();
    expect(left(el)).toBe(`${at + 50}px`);
    takeAway();
    expect(left(el)).toBe(`${at}px`);
    expect(report).toHaveBeenLastCalledWith(null, true);
    fireEvent.pointerUp(window, { clientX: at + 50, pointerId: 1 });
    expect(onChange).not.toHaveBeenCalled();
    expect(screenKey).not.toHaveBeenCalled(); // an Esc here would have closed the clip
  });

  it("let go, it saves once", async () => {
    start();
    fireEvent.pointerUp(window, { clientX: at + 50, pointerId: 1 });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith(null, false);
    await quiet();
  });
});
