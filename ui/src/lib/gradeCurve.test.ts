// @vitest-environment node
import { describe, expect, it } from "vitest";
import { addPoint, curveAt, isStraight, movePoint, removePoint, STRAIGHT, type Point } from "./gradeCurve";

describe("a color curve", () => {
  it("is the engine's own", () => {
    // boothsync.grade_tools.curve_at at 0, 0.1 … 1
    for (const [points, want] of ENGINE) want.forEach((y, i) => expect(curveAt(points, i / 10)).toBeCloseTo(y, 6));
  });
  it("takes, moves and loses points without crossing them", () => {
    expect(isStraight(STRAIGHT) && isStraight(undefined)).toBe(true);
    const one = addPoint(STRAIGHT, 0.5, 0.7)!;
    expect(one).toEqual({ points: [[0, 0], [0.5, 0.7], [1, 1]], at: 1 });
    expect(addPoint(one.points, 0.505)).toBeNull();
    expect(movePoint(one.points, 1, 1.4, 2)[1]).toEqual([0.98, 1]);
    expect(movePoint(one.points, 0, -1, 0.2)[0]).toEqual([0, 0.2]);
    expect(removePoint(one.points, 1)).toEqual(STRAIGHT);
    expect(removePoint(one.points, 0)).toEqual(one.points);
  });
});

const ENGINE: [Point[], number[]][] = [
  [[[0.0, 0.0], [1.0, 1.0]],[0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]],
  [[[0.0, 0.0], [0.5, 0.7], [1.0, 1.0]],[0.0, 0.17456, 0.33568, 0.47952, 0.60224, 0.7, 0.78176, 0.85648, 0.92032, 0.96944, 1.0]],
  [[[0.0, 0.05], [0.25, 0.2], [0.4, 0.8], [0.75, 0.7], [1.0, 1.0]],[0.05, 0.07611274, 0.14881699, 0.38026598, 0.8, 0.78017493, 0.7393586, 0.70553936, 0.71664762, 0.82891429, 1.0]],
  [[[0.1, 0.9], [0.3, 0.2], [0.9, 0.25]],[0.9, 0.9, 0.44010417, 0.2, 0.20023148, 0.20185185, 0.20625, 0.21481481, 0.22893519, 0.25, 0.25]],
];
