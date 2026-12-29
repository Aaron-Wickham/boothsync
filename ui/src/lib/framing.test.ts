// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DjSeen } from "../api/types";
import { clampX, djAt, fit, followPath, offsetPx, type Track } from "./framing";
import paths from "./framing.paths.json";

// engine/tests/test_clips_framing.py holds the same numbers
const W = 5312;
const H = 2988; // GoPro 5.3K 16:9
const RATE = 4;
const at = (x: number | null): DjSeen | null => (x === null ? null : [x, 0.4, x, 0.6, 0.2, 0.6]);
const track = (xs: (number | null)[]): Track => xs.map(at);

describe("the fit, the clamp and the offset", () => {
  it("covers the 9:16 frame", () => {
    expect(fit(5312, 2988)).toBeCloseTo(0.642570281, 8);
    expect(fit(3840, 2160)).toBeCloseTo(0.888888889, 8);
    expect(fit(5312, 4648)).toBeCloseTo(0.413080895, 8);
  });
  it("keeps the window inside the picture", () => {
    expect(clampX(0, W, H, 1)).toBeCloseTo(0.158203125, 9);
    expect(clampX(1, W, H, 1)).toBeCloseTo(1 - 0.158203125, 9);
    expect(clampX(0, W, H, 1.12)).toBeLessThan(0.158203125);
    expect(clampX(0.4, W, H, 1)).toBe(0.4);
    expect(clampX(0.1, 1080, 1920, 1)).toBe(0.5);
  });
  it("offsets in sequence px", () => {
    const scaled = 5312 * fit(W, H);
    expect(offsetPx(0.5, W, H, 1)).toBe(0);
    expect(offsetPx(0.3, W, H, 1)).toBeCloseTo(0.2 * scaled, 6);
    expect(offsetPx(0, W, H, 1)).toBeCloseTo(scaled / 2 - 540, 6);
  });
});

describe("followPath", () => {
  it.each(paths)("draws the engine's path: $name", (c) => {
    const got = followPath(track(c.heads), RATE, c.t0, c.t1, c.startX, W, H, (t) => c.zoom[0] + c.zoom[1] * t, "frame" in c ? (c.frame as [number, number]) : undefined);
    expect(got).toHaveLength(c.path.length);
    got.forEach(([t, x], i) => {
      expect(t).toBeCloseTo(c.path[i][0], 6);
      expect(x).toBeCloseTo(c.path[i][1], 6);
    });
  });
});

describe("djAt", () => {
  it("goes straight between samples, and is null while the DJ isn't seen", () => {
    const seen = track([0.6, 0.7, null, null, 0.2]);
    expect(djAt(seen, RATE, 0)![0]).toBe(0.6);
    expect(djAt(seen, RATE, 0.125)![0]).toBeCloseTo(0.65, 9);
    expect(djAt(seen, RATE, 0.3)![0]).toBe(0.7);
    expect(djAt(seen, RATE, 0.5)).toBeNull();
    expect(djAt(seen, RATE, 0.95)![0]).toBe(0.2);
    expect(djAt(seen, RATE, 99)).toBeNull();
  });
});
