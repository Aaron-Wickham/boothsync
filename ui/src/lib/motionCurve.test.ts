// @vitest-environment node
/**
 * Motion everywhere follows one even-speed curve, the one Premiere draws between the export's Scale keys:
 * the program monitor (effectFrame), a clip's follow path (verticalWindow.motionOf / zoomAtFrame), and each
 * camera's zoom (Full / Half / Off) as the engine applies it.
 */
import { describe, expect, it } from "vitest";
import type { Shot, ShotEffect } from "../api/types";
import { cameraZoom, cameraZoomMap } from "./cameraZoom";
import { effectFrame } from "./effects";
import { motionOf, zoomAtFrame } from "./verticalWindow";

const ev = (start: number, end: number, from: number, to: number): ShotEffect => ({ kind: "motion", start, end, amount: Math.abs(to - from), scale_from: from, scale_to: to });
const shot = (effects: ShotEffect[], start = 0, end = 10): Shot => ({ start, end, camera_id: "c", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects });

describe("one curve: the monitor matches the export's keys", () => {
  it("a plain cut: the frame halfway between the keys is halfway in both", () => {
    const s = shot([ev(0, 10, 1, 1.06)]);
    const fps = 25;
    const frame = (t: number) => Math.round(t * fps);
    const m = motionOf(s, 0, 250, frame);
    expect(m).toEqual([[0, 250, 1, 1.06]]);
    // keys sit on frames 0 and 249; the app runs over 0..10 s: both are straight lines through the same ends
    expect(zoomAtFrame(m, 0)).toBeCloseTo(effectFrame(s, 0).scale, 9);
    expect(zoomAtFrame(m, 124.5)).toBeCloseTo(1.03, 9);
    expect(effectFrame(s, 5).scale).toBeCloseTo(1.03, 9);
  });

  it("a cut split at a drop: two segments meeting at the drop's frame, each straight", () => {
    const s = shot([ev(0, 6, 1.051, 1), ev(6, 10, 1.06, 1)]);
    const m = motionOf(s, 0, 250, (t) => Math.round(t * 25));
    expect(m).toEqual([
      [0, 150, 1.051, 1],
      [150, 250, 1.06, 1],
    ]);
    expect(zoomAtFrame(m, 149)).toBeCloseTo(1, 9);
    expect(zoomAtFrame(m, 150)).toBeCloseTo(1.06, 9);
    expect(effectFrame(s, 6).scale).toBeCloseTo(1.06, 9);
    expect(effectFrame(s, 8).scale).toBeCloseTo(1.03, 9);
  });

  it("no zoom: null, and the scale holds at 1", () => {
    expect(motionOf(shot([]), 0, 250, (t) => t)).toBeNull();
    expect(zoomAtFrame(null, 10)).toBe(1);
  });
});

describe("camera zoom", () => {
  it("follows the mount until the user picks one; a pick stays when the mount changes", () => {
    expect(cameraZoom({ motion: "fixed" })).toBe("full");
    expect(cameraZoom({ motion: "gimbal" })).toBe("half");
    expect(cameraZoom({ motion: "mobile" })).toBe("off");
    expect(cameraZoom({ motion: "mobile", zoom: "full" })).toBe("full");
    expect(cameraZoom({ motion: "gimbal", zoom: null })).toBe("half");
    expect(cameraZoomMap([{ id: "a", motion: "fixed" }, { id: "b", motion: "gimbal" }, { id: "c", motion: "fixed", zoom: "off" }])).toEqual({ a: 1, b: 0.5, c: 0 });
  });
});
