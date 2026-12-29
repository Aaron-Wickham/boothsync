// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { MotionCatalogue } from "../api/types";
import engine from "../test/motionEngine.json";
import { DROP_BEAT, motionFrame, motionFrames, motionPath } from "./motionTile";
import { presetNumbers } from "./motionNumbers";

const presets = (engine.catalogue as unknown as MotionCatalogue).presets;
const frames = (id: string) => {
  const p = presets.find((x) => x.id === id)!;
  return motionFrames(presetNumbers(p), p.setting.on);
};

describe("the picture on a preset's tile", () => {
  it("Still holds still; every other one moves, each its own way", () => {
    expect(frames("still").every((f) => f.scale === 1 && f.x === 0 && f.y === 0 && f.flash === 0)).toBe(true);
    const lines = presets.map((p) => motionPath(frames(p.id), 128, 40));
    expect(new Set(lines).size).toBe(presets.length);
  });
  it("Club hits on the drop, Hype flashes there, Strobe flashes no more than once a beat", () => {
    const at = (id: string, beat: number) => {
      const p = presets.find((x) => x.id === id)!;
      return motionFrame(presetNumbers(p), true, beat);
    };
    expect(at("club", DROP_BEAT).scale - at("club", DROP_BEAT + 1).scale).toBeGreaterThan(0.05);
    expect(at("hype", DROP_BEAT).flash).toBe(1);
    const lit = [8, 8.6, 9, 9.6, 10].map((b) => at("strobe", b).flash > 0);
    expect(lit).toEqual([true, false, true, false, true]);
  });
});
