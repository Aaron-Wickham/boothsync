import { describe, expect, it } from "vitest";
import { barsBetween, clipBounds, dragHandle, dropAtLabel, lengthLabel, moveHandle, snapToBeat, stopNote, tenths } from "./clipHandles";

// a beat every 0.5 s from 0 to 200 s (120 bpm: a bar is 2 s)
const beats = Array.from({ length: 401 }, (_, i) => i * 0.5);

describe("snapToBeat", () => {
  it("lands on the nearest beat, the earlier one on a tie", () => {
    expect(snapToBeat(10.2, beats)).toBe(10);
    expect(snapToBeat(10.3, beats)).toBe(10.5);
    expect(snapToBeat(10.25, beats)).toBe(10);
    expect(snapToBeat(-3, beats)).toBe(0);
    expect(snapToBeat(999, beats)).toBe(200);
    expect(snapToBeat(7.3, [])).toBe(7.3);
  });
});

describe("moveHandle", () => {
  const span = { start: 100, end: 130 };
  it("moves one beat, or a bar with four", () => {
    expect(moveHandle("start", span, beats, -1)).toEqual({ start: 99.5, end: 130, stopped: null });
    expect(moveHandle("end", span, beats, 4)).toEqual({ start: 100, end: 132, stopped: null });
    expect(moveHandle("end", span, beats, -4)).toEqual({ start: 100, end: 128, stopped: null });
  });
  it("puts an edge that is off the grid on its beat first", () => {
    expect(moveHandle("start", { start: 100.1, end: 130 }, beats, 1)).toEqual({ start: 100.5, end: 130, stopped: null });
  });
  it("stops at 60 s", () => {
    expect(moveHandle("end", { start: 100, end: 159.5 }, beats, 4)).toEqual({ start: 100, end: 160, stopped: "max" });
    expect(moveHandle("end", { start: 100, end: 160 }, beats, 1)).toEqual({ start: 100, end: 160, stopped: "max" });
    expect(moveHandle("start", { start: 100, end: 160 }, beats, -1)).toEqual({ start: 100, end: 160, stopped: "max" });
  });
  it("stops at 15 s", () => {
    expect(moveHandle("start", { start: 100, end: 115.5 }, beats, 4)).toEqual({ start: 100.5, end: 115.5, stopped: "min" });
    expect(moveHandle("end", { start: 100, end: 115 }, beats, -1)).toEqual({ start: 100, end: 115, stopped: "min" });
  });
  it("lets a clip already outside the range move toward it", () => {
    expect(moveHandle("end", { start: 100, end: 184 }, beats, -1)).toEqual({ start: 100, end: 183.5, stopped: null });
    expect(moveHandle("end", { start: 100, end: 184 }, beats, 1)).toEqual({ start: 100, end: 184, stopped: "max" });
  });
  it("does nothing without a grid", () => {
    expect(moveHandle("end", span, [], 1)).toEqual({ ...span, stopped: null });
  });
});

describe("dragHandle", () => {
  const span = { start: 100, end: 130 };
  it("snaps to the beats it is given (the downbeats for whole bars)", () => {
    expect(dragHandle("end", span, beats, 140.2)).toEqual({ start: 100, end: 140, stopped: null });
    const bars = beats.filter((_, i) => i % 4 === 0);
    expect(dragHandle("end", span, bars, 141.2)).toEqual({ start: 100, end: 142, stopped: null });
  });
  it("stops at the limit nearest where it was dragged", () => {
    expect(dragHandle("end", span, beats, 190)).toEqual({ start: 100, end: 160, stopped: "max" });
    expect(dragHandle("start", span, beats, 125)).toEqual({ start: 115, end: 130, stopped: "min" });
  });
});

describe("words", () => {
  it("the length, the stop note, where the drop lands, a handle's time", () => {
    expect(lengthLabel(42, 24)).toBe("0:42 · 24 bars");
    expect(lengthLabel(42, null)).toBe("0:42");
    expect(stopNote("max")).toBe("A Reel is 60 s at most");
    expect(stopNote("min")).toBe("A Reel is at least 15 s");
    expect(stopNote(null)).toBeNull();
    expect(dropAtLabel(203, 200)).toBe("Drop at 0:03");
    expect(tenths(202.14)).toBe("3:22.1");
  });
  it("counts bars as the engine does: beats between / 4", () => {
    expect(barsBetween(beats, 100, 148)).toBe(24);
    expect(barsBetween(beats, 100, 100.5)).toBe(0.25);
    expect(barsBetween([], 0, 10)).toBeNull();
  });
});

describe("clipBounds", () => {
  const set = { start: 0, end: 1000 };
  it("is the clip and a little of the set either side: a share of its length, 3 to 8 s", () => {
    expect(clipBounds({ start: 100, end: 140 }, set)).toEqual({ start: 94, end: 146 });
    expect(clipBounds({ start: 100, end: 115 }, set)).toEqual({ start: 97, end: 118 });
    expect(clipBounds({ start: 100, end: 180 }, set)).toEqual({ start: 92, end: 188 });
  });
  it("never leaves the set", () => {
    expect(clipBounds({ start: 1, end: 41 }, { start: 0, end: 43 })).toEqual({ start: 0, end: 43 });
  });
});
