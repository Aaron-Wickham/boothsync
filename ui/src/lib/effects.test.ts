import { describe, expect, it } from "vitest";
import type { EffectKind, Shot, ShotEffect } from "../api/types";
import { effectFrame, effectLabels, effectsAt, motionDirection } from "./effects";

const ev = (kind: EffectKind, start: number, end: number, o: Partial<ShotEffect> = {}): ShotEffect => ({
  kind, start, end, amount: 0.5, scale_from: null, scale_to: null, decay_s: null, ...o,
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

  it("is smoothstep: a quarter of the way is 0.15625 of the zoom", () => {
    const s = shot([motion(0, 4, "in", 0.1)], 0, 4);
    expect(effectFrame(s, 1).scale).toBeCloseTo(1 + 0.1 * 0.15625, 6);
    expect(effectFrame(s, 3).scale).toBeCloseTo(1 + 0.1 * 0.84375, 6);
  });
});

describe("effectFrame: Flash and the cap", () => {
  it("flash fades to 0 by its end and does not apply outside its event", () => {
    const s = shot([ev("flash", 10, 10.25, { amount: 0.8, decay_s: 0.25 })]);
    expect(effectFrame(s, 10).flash).toBeCloseTo(0.72);
    expect(effectFrame(s, 10.125).flash).toBeCloseTo(0.36);
    expect(effectFrame(s, 10.25).flash).toBe(0);
    expect(effectFrame(s, 9.9).flash).toBe(0);
  });

  it("a clipped flash decays over its unclipped length", () => {
    const s = shot([ev("flash", 10, 10.1, { amount: 1, decay_s: 0.2 })]);
    expect(effectFrame(s, 10.05).flash).toBeCloseTo(0.9 * 0.75, 6);
  });

  it("Flash and Motion multiply into one frame", () => {
    const s = shot([motion(10, 12, "in", 0.1), ev("flash", 10, 10.2, { amount: 1, decay_s: 0.2 })], 10, 12);
    const f = effectFrame(s, 10.1); // p = 0.05: smoothstep 0.00725
    expect(f.scale).toBeCloseTo(1 + 0.1 * 0.00725, 5);
    expect(f.flash).toBeCloseTo(0.45, 5);
    expect(effectFrame(s, 11)).toEqual({ scale: expect.closeTo(1.05, 5), flash: 0 });
  });

  it("the scale product is capped at 1.35", () => {
    const s = shot([motion(0, 10, "in", 0.5), motion(0, 10, "in", 0.5)], 0, 10);
    expect(effectFrame(s, 10).scale).toBe(1.35);
  });

  it("no shot, no effects: {1, 0}", () => {
    expect(effectFrame(null, 10)).toEqual({ scale: 1, flash: 0 });
    expect(effectFrame(shot([]), 10)).toEqual({ scale: 1, flash: 0 });
  });
});

describe("effect names", () => {
  it("lists Motion then Flash, each once, with the zoom direction", () => {
    const s = shot([ev("flash", 1, 2), motion(0, 9, "in")]);
    expect(effectsAt(s)).toEqual(["motion", "flash"]);
    expect(effectsAt(null)).toEqual([]);
    expect(effectLabels(s)).toEqual(["Motion (zoom in)", "Flash"]);
    expect(effectLabels(shot([motion(0, 9, "out")]))).toEqual(["Motion (zoom out)"]);
    expect(motionDirection(shot([ev("flash", 1, 2)]))).toBeNull();
  });
});
