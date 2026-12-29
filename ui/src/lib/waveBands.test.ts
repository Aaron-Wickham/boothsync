// @vitest-environment node
import { describe, expect, it } from "vitest";
import { bandHeights, usableBands } from "./waveBands";

describe("usableBands", () => {
  it("takes bands only when every band has one value per bucket", () => {
    const bands = { low: [1, 0.5], mid: [0.2, 0.1], high: [0, 0] };
    expect(usableBands({ peaks: [0, 1, 0, 1], bands })).toBe(bands);
    expect(usableBands({ peaks: [0, 1, 0, 1] })).toBeNull();
    expect(usableBands({ peaks: [0, 1, 0, 1], bands: { low: [1], mid: [0.2], high: [0] } })).toBeNull();
    expect(usableBands(null)).toBeNull();
  });
});

describe("bandHeights", () => {
  it("stacks low at the centre, then mid, then high, scaled so the loudest bucket fills the half height", () => {
    const bands = { low: [0.5, 0.25], mid: [0.25, 0], high: [0.25, 0] };
    // the loudest stack is 1.0 (bucket 0): it fills 20 px
    expect(bandHeights(bands, 0, 20)).toEqual({ low: 10, mid: 15, high: 20 });
    expect(bandHeights(bands, 1, 20)).toEqual({ low: 5, mid: 5, high: 5 });
  });

  it("silence draws flat, never NaN", () => {
    const z = { low: [0], mid: [0], high: [0] };
    expect(bandHeights(z, 0, 20)).toEqual({ low: 0, mid: 0, high: 0 });
  });
});
