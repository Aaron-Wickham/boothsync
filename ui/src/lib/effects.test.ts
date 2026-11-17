import { describe, expect, it } from "vitest";
import type { EffectKind, Shot, ShotEffect } from "../api/types";
import { effectFrame, effectsAt } from "./effects";

const B = 0.5; // beat period
const ev = (kind: EffectKind, start: number, end: number, o: Partial<ShotEffect> = {}): ShotEffect => ({
  kind, start, end, amount: 0.5, ramp: null, slice_s: null, decay_s: null, ...o,
});
const shot = (effects: ShotEffect[], start = 0, end = 100): Shot => ({
  start, end, camera_id: "c", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects,
});

describe("effectFrame", () => {
  it("punch-in is 1.125 at the drop (i = 0.5) and 1 at t + 4 beats", () => {
    const s = shot([ev("punch_in", 10, 10 + 4 * B, { decay_s: 4 * B })]);
    expect(effectFrame(s, 10).scale).toBeCloseTo(1.125);
    expect(effectFrame(s, 10 + 4 * B).scale).toBe(1);
    expect(effectFrame(s, 10 + 2 * B).scale).toBeCloseTo(1 + 0.125 * 0.5 ** 3);
  });

  it("a clipped punch-in decays over its unclipped length, not its clipped end", () => {
    const s = shot([ev("punch_in", 10, 10 + 2 * B, { decay_s: 4 * B })]);
    expect(effectFrame(s, 10 + 2 * B - 1e-9).scale).toBeCloseTo(1 + 0.125 * 0.5 ** 3, 4);
    expect(effectFrame(s, 10 + 2 * B).scale).toBe(1); // past end: the event does not apply
  });

  it("pulse peaks at the kick and is back to 1 after 0.5 beat", () => {
    const s = shot([ev("pulse", 5, 5 + 0.5 * B, { decay_s: 0.5 * B })]);
    expect(effectFrame(s, 5).scale).toBeCloseTo(1.03);
    expect(effectFrame(s, 5 + 0.25 * B).scale).toBeCloseTo(1.015);
    expect(effectFrame(s, 5 + 0.5 * B).scale).toBe(1);
  });

  it("push-in is halfway at the build's midpoint, on each shot it spans", () => {
    const ramp: [number, number] = [20, 40];
    const a = shot([ev("push_in", 20, 30, { ramp })], 20, 30);
    const b = shot([ev("push_in", 30, 40, { ramp })], 30, 40);
    expect(effectFrame(b, 30).scale).toBeCloseTo(1.0375, 5); // 1 + 0.15 * 0.5 * 0.5
    expect(effectFrame(a, 30 - 1e-9).scale).toBeCloseTo(1.0375, 5);
    expect(effectFrame(a, 25).scale).toBeCloseTo(1 + 0.075 * 0.25, 5);
    expect(effectFrame(b, 35).scale).toBeCloseTo(1 + 0.075 * 0.75, 5);
    expect(effectFrame(a, 20).scale).toBe(1);
  });

  it("flash fades to 0 by its end", () => {
    const s = shot([ev("flash", 10, 10.25, { amount: 0.8, decay_s: 0.25 })]);
    expect(effectFrame(s, 10).flash).toBeCloseTo(0.72);
    expect(effectFrame(s, 10.125).flash).toBeCloseTo(0.36);
    expect(effectFrame(s, 10.25).flash).toBe(0);
  });

  it("scales multiply and the product is capped at 1.35", () => {
    const s = shot([
      ev("punch_in", 10, 12, { amount: 1, decay_s: 2 }),
      ev("push_in", 0, 20, { amount: 1, ramp: [0, 10] }),
      ev("pulse", 10, 10.5, { amount: 1, decay_s: 0.5 }),
    ]);
    expect(effectFrame(s, 10).scale).toBe(1.35); // 1.25 * 1.15 * 1.06 = 1.52
    const small = shot([ev("punch_in", 10, 12, { amount: 0.5, decay_s: 2 }), ev("push_in", 0, 20, { amount: 0.5, ramp: [0, 20] })]);
    expect(effectFrame(small, 10).scale).toBeCloseTo(1.125 * (1 + 0.075 * 0.5));
  });

  it("outside every event, and with no shot, is {1, 0, null}", () => {
    const s = shot([ev("punch_in", 10, 12, { decay_s: 2 }), ev("flash", 10, 10.2, { decay_s: 0.2 })]);
    for (const t of [0, 9.999, 12, 50]) expect(effectFrame(s, t)).toEqual({ scale: 1, flash: 0, stutter: null });
    expect(effectFrame(null, 10)).toEqual({ scale: 1, flash: 0, stutter: null });
    expect(effectFrame(shot([]), 10)).toEqual({ scale: 1, flash: 0, stutter: null });
  });

  it("stutter returns its event's start and slice", () => {
    const s = shot([ev("stutter", 8, 8.5, { slice_s: 0.125 })]);
    expect(effectFrame(s, 8.3).stutter).toEqual({ start: 8, slice: 0.125 });
    expect(effectFrame(s, 8.5).stutter).toBeNull();
    expect(effectFrame(s, 7.9).stutter).toBeNull();
  });
});

describe("effectsAt", () => {
  it("lists each kind on the shot once, in a stable order", () => {
    const s = shot([ev("pulse", 1, 2), ev("pulse", 3, 4), ev("punch_in", 5, 6), ev("push_in", 0, 9)]);
    expect(effectsAt(s)).toEqual(["push_in", "punch_in", "pulse"]);
    expect(effectsAt(null)).toEqual([]);
  });
});
