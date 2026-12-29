// @vitest-environment node
import { describe, expect, it } from "vitest";
import { clipMasterGain, loopTime } from "./clipPlayback";
import { riseCurve } from "./exportFades";

const clip = { start: 100, end: 130, fade_out_s: 2 };
const F = 1 / 30;

describe("clipMasterGain", () => {
  it("rises from silence over the first 2 frames", () => {
    expect(clipMasterGain(100, clip, F)).toBe(0);
    expect(clipMasterGain(100 + F, clip, F)).toBeCloseTo(0.5, 9);
    expect(clipMasterGain(100 + 2 * F, clip, F)).toBeCloseTo(1, 9);
    expect(clipMasterGain(100 + 3 * F, clip, F)).toBe(1);
  });

  it("is full in the middle", () => {
    expect(clipMasterGain(115, clip, F)).toBe(1);
  });

  it("falls on the equal-power curve over the fade out, silent on the last frame as the export keys it", () => {
    expect(clipMasterGain(128 - F, clip, F)).toBe(1);
    expect(clipMasterGain(129 - F, clip, F)).toBeCloseTo(riseCurve(0.5, "equal_power"), 9);
    expect(clipMasterGain(129 - F, clip, F)).toBeCloseTo(Math.SQRT1_2, 9);
    expect(clipMasterGain(130 - F, clip, F)).toBeCloseTo(0, 9);
    expect(clipMasterGain(130 - F / 2, clip, F)).toBe(0);
    expect(clipMasterGain(130, clip, F)).toBe(0);
  });

  it("is silent outside the clip and has no fade with fade_out_s 0", () => {
    expect(clipMasterGain(99, clip, F)).toBe(0);
    expect(clipMasterGain(131, clip, F)).toBe(0);
    expect(clipMasterGain(129.99, { ...clip, fade_out_s: 0 }, F)).toBe(1);
  });
});

describe("loopTime", () => {
  it("jumps back to the start once playback passes the end", () => {
    expect(loopTime(129.9, clip)).toBeNull();
    expect(loopTime(130, clip)).toBe(100);
    expect(loopTime(131.2, clip)).toBe(100);
  });

  it("brings a playhead sought before the start back to it, not a hair's rounding", () => {
    expect(loopTime(90, clip)).toBe(100);
    expect(loopTime(99.9, clip)).toBe(100);
    expect(loopTime(100 - 1e-6, clip)).toBeNull();
    expect(loopTime(100, clip)).toBeNull();
  });
});
