// @vitest-environment node
import { describe, expect, it } from "vitest";
import { inShape, movedArea, moveTo, newArea, placeOf, sizeTo, turnTo, weight } from "./areas";
import { hueCurveAt, movePoint, NO_HUES, addPoint, removePoint } from "./gradeCurve";
import { NEW_GRADE, resetTool, used } from "./grading";

const oval = { ...newArea("oval"), x: 0.35, y: 0.4, w: 0.5, h: 0.6, angle: 20 };

describe("areas", () => {
  it("weigh as the engine's do", () => {
    // engine: areas.weight(Area(...), x, y, 16 / 9)
    const box = { ...newArea("rectangle"), x: 0.6, y: 0.5, w: 0.5, h: 0.5, soft: 30, outside: true };
    const sky = { ...newArea("gradient"), y: 0.3, h: 0.5, angle: -15 };
    const at = [[0.2, 0.3], [0.55, 0.6], [0.7, 0.25], [0.05, 0.9]] as const;
    const ENGINE = [[0.946082, 0.600985, 0.0, 0.0], [1.0, 0.0, 0.5, 1.0], [0.872028, 0.0, 0.370153, 0.0]];
    for (const [i, a] of [oval, box, sky].entries()) at.forEach(([x, y], k) => expect(weight(placeOf(a), x, y, 16 / 9)).toBeCloseTo(ENGINE[i][k], 5));
  });

  it("only one that went somewhere else can be moved without the engine", () => {
    const from = { ...NEW_GRADE, areas: [newArea("oval"), oval] };
    const to = { ...from, areas: [from.areas[0], moveTo(oval, 0.5, 0.5)] };
    expect(movedArea(from, to)).toEqual([oval, to.areas[1]]);
    expect(movedArea(from, { ...to, areas: [to.areas[0], { ...to.areas[1], exposure: 1 }] })).toBeNull();
    expect(movedArea(from, { ...to, contrast: 5 })).toBeNull();
    expect(movedArea(from, { ...from, areas: [oval] })).toBeNull();
  });

  it("stay within reach, and turn round", () => {
    expect(moveTo(oval, 9, -9)).toMatchObject({ x: 1.125, y: -0.125 }); // some of it stays on the picture
    expect(sizeTo(oval, 0, 9)).toMatchObject({ w: 0.02, h: 3 });
    expect([turnTo(oval, 190).angle, turnTo(oval, -181).angle]).toEqual([-170, 179]);
    // a quarter turn: a step right on the screen goes up the shape
    const [across, down] = inShape({ ...oval, x: 0.5, y: 0.5, angle: 90 }, { w: 100, h: 100 }, 60, 50);
    expect([across, down].map((v) => Math.round(v) + 0)).toEqual([0, -10]);
  });
});

describe("a curve over the hues", () => {
  const up = movePoint(NO_HUES, 0, 0, 1, true);
  it("goes round without a seam", () => {
    expect(hueCurveAt(up, 0)).toBe(1);
    expect(hueCurveAt(up, 1)).toBeCloseTo(1, 6);
    expect(hueCurveAt(up, 0.05)).toBeCloseTo(hueCurveAt(up, 0.95), 6);
    expect(hueCurveAt(up, 0.5)).toBe(0.5);
  });
  it("keeps its points apart across the ends, and keeps two", () => {
    expect(movePoint(NO_HUES, 5, 1, 0.5, true)[5][0]).toBeCloseTo(0.98, 6);
    expect(addPoint(NO_HUES, 0.99, 0.5, true)).toBeNull();
    let p = NO_HUES;
    for (let i = 0; i < 9; i++) p = removePoint(p, 0, true);
    expect(p).toHaveLength(2);
  });
  it("belongs to the Curves tool", () => {
    const g = { ...NEW_GRADE, hues: { shade: up as [number, number][] } };
    expect(used(g, "curves")).toBe(true);
    expect(resetTool(g, "curves")).toEqual(NEW_GRADE);
  });
});
