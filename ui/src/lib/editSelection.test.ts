// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Shot } from "../api/types";
import { cutTarget, extendBy, extendTo, rangeSelection, selectedShots, shotSelection } from "./editSelection";

const sh = (start: number, end: number): Shot => ({
  start, end, camera_id: "a", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const shots = [sh(0, 10), sh(10, 20), sh(20, 30), sh(30, 40)];

describe("edit selection", () => {
  it("snaps a drag to whole shots in either direction", () => {
    const sel = rangeSelection(shots, 25, 12)!;
    expect(sel).toMatchObject({ kind: "range", start: 10, end: 30, anchor: 20 });
    expect(selectedShots(shots, sel)).toHaveLength(2);
    expect(rangeSelection(shots, 3, 7)).toMatchObject({ kind: "shot", start: 0, end: 10 });
    expect(rangeSelection([], 0, 1)).toBeNull();
  });
  it("⇧-click grows from the anchor and can pass back over it", () => {
    const one = shotSelection(shots[1]);
    const grown = extendTo(shots, one, 35)!;
    expect(grown).toMatchObject({ kind: "range", start: 10, end: 40, anchor: 10 });
    expect(extendTo(shots, grown, 3)).toMatchObject({ start: 0, end: 20, anchor: 10 });
    expect(extendTo(shots, null, 22)).toMatchObject({ kind: "shot", start: 20 });
  });
  it("⇧, and ⇧. move only the free end, clamped to the edit", () => {
    const a = extendBy(shots, shotSelection(shots[1]), 0, 1)!;
    expect(a).toMatchObject({ start: 10, end: 30, anchor: 10 });
    const b = extendBy(shots, a, 0, -1)!;
    expect(b).toMatchObject({ kind: "shot", start: 10, end: 20 });
    expect(extendBy(shots, shotSelection(shots[1]), 0, -1)).toMatchObject({ start: 0, end: 20, anchor: 10 });
    expect(extendBy(shots, shotSelection(shots[3]), 0, 1)).toMatchObject({ kind: "shot", start: 30 });
    expect(extendBy(shots, null, 12, 1)).toMatchObject({ start: 10, end: 30, anchor: 10 });
  });
  it("finds the next and previous cut", () => {
    expect(cutTarget(shots, 12, 1)?.start).toBe(20);
    expect(cutTarget(shots, 12, -1)?.start).toBe(10);
    expect(cutTarget(shots, 10, -1)?.start).toBe(0);
    expect(cutTarget(shots, 5, -1)?.start).toBe(0);
    expect(cutTarget(shots, 35, 1)).toBeNull();
    expect(cutTarget(shots, 0, -1)).toBeNull();
  });
});

describe("a shot over two files of its camera (a \"continue\" record) is selected whole", () => {
  const cont = (start: number, end: number): Shot => ({ ...sh(start, end), cut: "continue", recording_id: "r2" });
  // cut 2 runs 10-30 over two files; cut 3 is 30-40
  const run = [sh(0, 10), sh(10, 20), cont(20, 30), sh(30, 40)];
  it("selecting the first piece selects both", () => {
    const sel = shotSelection(run[1], run);
    expect(sel).toMatchObject({ kind: "shot", start: 10, end: 30 });
    expect(selectedShots(run, sel)).toEqual([run[1], run[2]]);
  });
  it("clicking the continued piece selects the whole shot", () => {
    expect(rangeSelection(run, 25, 25)).toMatchObject({ kind: "shot", start: 10, end: 30, anchor: 10 });
    expect(shotSelection(run[2], run)).toMatchObject({ kind: "shot", start: 10, end: 30 });
  });
  it("a range and ⇧, ⇧. move by whole shots", () => {
    expect(rangeSelection(run, 5, 22)).toMatchObject({ kind: "range", start: 0, end: 30 });
    expect(extendBy(run, shotSelection(run[1], run), 0, 1)).toMatchObject({ kind: "range", start: 10, end: 40 });
    expect(extendBy(run, shotSelection(run[3], run), 0, -1)).toMatchObject({ kind: "range", start: 10, end: 40, anchor: 30 });
  });
});
