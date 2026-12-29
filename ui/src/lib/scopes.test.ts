// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chroma, clipped, drawVector, drawWave, EDGE, histogram, SKIN, vectorAt } from "./scopes";

const flat = (r: number, g: number, b: number, n = 64) => new Uint8ClampedArray(Array.from({ length: n }, () => [r, g, b, 255]).flat());
const lit = (out: Uint8ClampedArray, w: number) => {
  const rows = new Set<number>();
  for (let i = 0; i < out.length; i += 4) if (out[i] + out[i + 1] + out[i + 2]) rows.add(Math.floor(i / 4 / w));
  return [...rows];
};

describe("scopes", () => {
  it("put black at the bottom line and white at the top", () => {
    for (const parade of [false, true])
      for (const [v, row] of [[0, 99 - EDGE], [255, EDGE]]) {
        const out = new Uint8ClampedArray(60 * 100 * 4);
        drawWave(flat(v, v, v), 8, 8, out, 60, 100, parade);
        expect(lit(out, 60)).toEqual([row]);
      }
  });
  it("put grey in the middle of the color scope, red up, blue right, and skin along its line", () => {
    expect(vectorAt(90, 90, 90, 100, 100).map((x) => +x.toFixed(6))).toEqual([50, 50]);
    expect(vectorAt(255, 0, 0, 100, 100)[1]).toBeLessThan(10);
    expect(vectorAt(0, 0, 255, 100, 100)[0]).toBeGreaterThan(90);
    for (const [r, g, b] of [[224, 172, 140], [141, 85, 60], [90, 56, 40]]) {
      const [cb, cr] = chroma(r, g, b);
      expect((cb * SKIN[0] + cr * SKIN[1]) / Math.hypot(cb, cr)).toBeGreaterThan(0.97);
    }
    const out = new Uint8ClampedArray(100 * 100 * 4);
    drawVector(flat(90, 90, 90), 8, 8, out, 100, 100);
    expect(lit(out, 100)).toEqual([50]);
  });
  it("count levels and what is cut off", () => {
    const px = new Uint8ClampedArray([...flat(0, 0, 0, 2), ...flat(255, 10, 10, 1), ...flat(120, 120, 120, 1)]);
    expect(clipped(px)).toEqual({ black: 0.5, white: 0 }); // a red light at its top still has its color: no stripes on it, so not counted
    expect(clipped(new Uint8ClampedArray([...flat(255, 255, 255, 1), ...flat(255, 10, 10, 1)]))).toEqual({ black: 0, white: 0.5 });
    expect(histogram(px, 16).map((h) => h[7])).toEqual([1, 1, 1]);
  });
});
