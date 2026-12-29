// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EffectKind, Shot, ShotEffect } from "../api/types";
import { effectFrame, effectLabels, effectsAt, motionDirection } from "./effects";

const ev = (kind: EffectKind, start: number, end: number, o: Partial<ShotEffect> = {}): ShotEffect => ({
  kind, start, end, amount: 0.5, scale_from: null, scale_to: null, ...o,
});
const motion = (start: number, end: number, dir: "in" | "out", z = 0.06): ShotEffect =>
  ev("motion", start, end, dir === "in" ? { scale_from: 1, scale_to: 1 + z } : { scale_from: 1 + z, scale_to: 1 });
const shot = (effects: ShotEffect[], start = 0, end = 100): Shot => ({
  start, end, camera_id: "c", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects,
});

describe("effectFrame: Motion", () => {
  it("an in shot goes 1 at its start, 1 + z/2 at the midpoint, 1 + z at its end", () => {
    const s = shot([motion(10, 14, "in")], 10, 14);
    expect(effectFrame(s, 10).scale).toBe(1);
    expect(effectFrame(s, 12).scale).toBeCloseTo(1.03);
    expect(effectFrame(s, 14).scale).toBeCloseTo(1.06);
  });

  it("holds 1 + z just past the end (the clamp that keeps a cut aligned)", () => {
    const s = shot([motion(10, 14, "in")], 10, 14);
    expect(effectFrame(s, 14.01).scale).toBeCloseTo(1.06);
    expect(effectFrame(s, 99).scale).toBeCloseTo(1.06);
  });

  it("holds the start scale before the start", () => {
    expect(effectFrame(shot([motion(10, 14, "in")], 10, 14), 9.99).scale).toBe(1);
    expect(effectFrame(shot([motion(10, 14, "out")], 10, 14), 9.99).scale).toBeCloseTo(1.06);
  });

  it("an out shot is the reverse", () => {
    const s = shot([motion(10, 14, "out")], 10, 14);
    expect(effectFrame(s, 10).scale).toBeCloseTo(1.06);
    expect(effectFrame(s, 12).scale).toBeCloseTo(1.03);
    expect(effectFrame(s, 14).scale).toBe(1);
    expect(effectFrame(s, 14.01).scale).toBe(1);
  });

  it("runs at an even speed (as Premiere's two Scale keys do): a quarter of the way is a quarter of the zoom", () => {
    const s = shot([motion(0, 4, "in", 0.1)], 0, 4);
    expect(effectFrame(s, 1).scale).toBeCloseTo(1 + 0.1 * 0.25, 6);
    expect(effectFrame(s, 2).scale).toBeCloseTo(1 + 0.1 * 0.5, 6);
    expect(effectFrame(s, 3).scale).toBeCloseTo(1 + 0.1 * 0.75, 6);
    const out = shot([motion(0, 4, "out", 0.1)], 0, 4);
    expect(effectFrame(out, 1).scale).toBeCloseTo(1 + 0.1 * 0.75, 6);
  });

  it("a cut split at a drop follows the stretch holding t: its own zoom before, the pull-back from the drop", () => {
    const s = shot([motion(0, 6, "in", 0.05), motion(6, 10, "out", 0.06)], 0, 10);
    expect(effectFrame(s, 3).scale).toBeCloseTo(1.025, 6);
    expect(effectFrame(s, 5.999).scale).toBeCloseTo(1.05, 3);
    expect(effectFrame(s, 6).scale).toBeCloseTo(1.06, 6);
    expect(effectFrame(s, 8).scale).toBeCloseTo(1.03, 6);
    expect(effectFrame(s, 10.5).scale).toBe(1); // past the end: holds the last stretch's end
    expect(effectFrame(s, -1).scale).toBe(1); // before the start: the first stretch's start
  });
});

describe("effectFrame: the cap", () => {
  it("the scale product is capped at 1.35", () => {
    const s = shot([motion(0, 10, "in", 0.5), motion(0, 10, "in", 0.5)], 0, 10);
    expect(effectFrame(s, 10).scale).toBe(1.35);
  });

  it("no shot, no effects: scale 1", () => {
    expect(effectFrame(null, 10)).toEqual({ scale: 1 });
    expect(effectFrame(shot([]), 10)).toEqual({ scale: 1 });
  });
});

describe("effect names", () => {
  it("lists Motion once, with the zoom direction", () => {
    const s = shot([motion(0, 9, "in"), motion(9, 12, "out")]);
    expect(effectsAt(s)).toEqual(["motion"]);
    expect(effectsAt(null)).toEqual([]);
    expect(effectLabels(shot([motion(0, 9, "in")]))).toEqual(["Motion (zoom in)"]);
    expect(effectLabels(s)).toEqual(["Motion (zoom in, out from the drop)"]);
    expect(effectLabels(shot([motion(0, 9, "out")]))).toEqual(["Motion (zoom out)"]);
    expect(motionDirection(shot([]))).toBeNull();
  });
});

// ---- Motion styles: keys, an old style, the flash ----
import { flashAt, keyAt, motionEvents, motionStyles } from "./effects";

describe("effectFrame: Motion styles", () => {
  const keyed = (start: number, end: number, keys: { t: number; scale: number; x: number; y: number }[], style: ShotEffect["style"] = "aim"): ShotEffect =>
    ev("motion", start, end, { scale_from: keys[0].scale, scale_to: keys[keys.length - 1].scale, style, keys });

  it("keys: scale and the window's centre run in straight lines between them", () => {
    const s = shot([keyed(0, 10, [{ t: 0, scale: 1.1, x: 0.5, y: 0.5 }, { t: 4, scale: 1.2, x: 0.4, y: 0.45 }, { t: 10, scale: 1.2, x: 0.55, y: 0.45 }])], 0, 10);
    expect(effectFrame(s, 2).scale).toBeCloseTo(1.15, 9);
    expect(effectFrame(s, 2).x).toBeCloseTo(0.45, 9);
    expect(effectFrame(s, 2).y).toBeCloseTo(0.475, 9);
    expect(effectFrame(s, 7).x).toBeCloseTo(0.475, 9);
    expect(effectFrame(s, 12).x).toBeCloseTo(0.55, 9); // past the last key: held
    expect(keyAt([{ t: 1, scale: 1, x: 0.5, y: 0.5 }], 0).scale).toBe(1);
  });

  it("the window is kept inside the picture at its scale", () => {
    const s = shot([keyed(0, 10, [{ t: 0, scale: 1.25, x: 0.1, y: 0.95 }, { t: 10, scale: 1.25, x: 0.1, y: 0.95 }])], 0, 10);
    expect(effectFrame(s, 5).x).toBeCloseTo(0.4, 9);
    expect(effectFrame(s, 5).y).toBeCloseTo(0.6, 9);
  });

  it("a whip may go past the plain zoom's cap (the engine keeps its window inside)", () => {
    const s = shot([keyed(0, 1, [{ t: 0, scale: 1, x: 0.5, y: 0.5 }, { t: 1, scale: 1.5, x: 0.66, y: 0.5 }], "whip")], 0, 1);
    expect(effectFrame(s, 1).scale).toBeCloseTo(1.5, 9);
  });

  it("an old edit's \"punch\" event is a plain zoom, and named as one", () => {
    const old = { ...motion(0, 10, "in"), style: "punch" } as unknown as ShotEffect;
    const s = shot([old], 0, 10);
    expect(effectFrame(s, 5).scale).toBeCloseTo(effectFrame(shot([motion(0, 10, "in")], 0, 10), 5).scale, 9);
    expect(motionStyles(s)).toEqual([]);
    expect(effectLabels(s)).toEqual(["Motion (zoom in)"]);
  });

  it("a flash is a white fade from its peak at the drop to nothing, never a zoom", () => {
    const flash = ev("motion", 10, 10.25, { amount: 1, style: "flash" });
    const s = shot([motion(10, 20, "in"), flash], 10, 20);
    expect(motionEvents(s)).toHaveLength(1);
    expect(flashAt(s, 10)).toBeCloseTo(1, 9);
    expect(flashAt(s, 10.125)).toBeCloseTo(0.5, 9);
    expect(flashAt(s, 10.25)).toBe(0);
    expect(effectFrame(s, 10.125).flash).toBeCloseTo(0.5, 9);
    expect(effectFrame(s, 10.125).scale).toBeGreaterThan(1); // the zoom carries on under it
    expect(effectFrame(s, 15).flash).toBeUndefined();
  });

  it("names each style once, the drop-in last; a pan at one scale zooms neither way", () => {
    const s = shot([keyed(0, 5, [{ t: 0, scale: 1.2, x: 0.5, y: 0.5 }, { t: 5, scale: 1.2, x: 0.4, y: 0.5 }], "aim"), ev("motion", 0, 0.2, { style: "flash", amount: 1 })]);
    expect(motionStyles(s)).toEqual(["aim", "flash"]);
    expect(effectLabels(s)).toEqual(["Motion (aimed at the DJ, flash)"]);
    expect(effectLabels(shot([motion(0, 9, "in")]))).toEqual(["Motion (zoom in)"]);
  });
});
