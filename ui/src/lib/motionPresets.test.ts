// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import type { EffectSetting, EffectSettings, Shot } from "../api/types";
import { effectFrame, flashAt, motionEvents } from "./effects";
import { cutMotionLine, effectiveMotion, motionZoom } from "./ladder";
import { learnPresets, motionChoice, motionPick, presetName } from "./motionPresets";

const own: EffectSetting = { on: true, intensity: 50, params: { zoom: { drop: 12 }, ease: "snap" } };

describe("a zoom given in %", () => {
  it("shows as Custom, and picking it changes nothing", () => {
    const c = motionChoice(own);
    expect(c.options.find((o) => o.value === c.value)?.label).toBe("Custom");
    expect(presetName(own)).toBe("Custom");
    expect(motionPick(own, c.value)).toBe(own);
  });
  it("gives way to a strength, which leaves the other numbers", () => {
    expect(motionPick(own, 25)).toEqual({ on: true, intensity: 25, params: { ease: "snap" } });
    expect(motionPick({ on: false, intensity: 50 }, 75)).toEqual({ on: true, intensity: 75 });
    expect(motionPick(own, 0)).toEqual({ ...own, on: false });
  });
});

it("a light flashes the picture; a light and a color split never zoom it", () => {
  const base = { kind: "motion" as const, start: 0, end: 1, scale_from: null, scale_to: null };
  const s = { effects: [{ ...base, amount: 0.6, style: "light" }, { ...base, amount: 1, style: "split" }] } as unknown as Shot;
  expect(flashAt(s, 0.5)).toBeCloseTo(0.3);
  expect(motionEvents(s)).toEqual([]);
  expect(effectFrame(s, 0)).toEqual({ scale: 1, flash: 0.6 });
});

describe("the words for a zoom given in %", () => {
  const data = { parts: [{ id: "p1", kind: "drop", start: 0, end: 20 }], songs: [] } as unknown as Parameters<typeof effectiveMotion>[2];
  const fx = (over: Partial<EffectSettings>): EffectSettings => ({ motion: own, parts: [], kinds: {}, songs: [], ...over });
  const cut = { start: 0, end: 10, motion: null, camera_id: "a" };
  it("say the %, not the strength", () => {
    expect(effectiveMotion({ kind: "set" }, fx({}), data, null)).toMatchObject({ zoomPct: 12, zoom: "In and out · up to 12% on drops" });
    expect(cutMotionLine(cut, fx({}), data)).toBe("Zoom in 12% · from Whole set");
    expect(cutMotionLine(cut, fx({}), data, "in", { a: 0.5 })).toBe("Zoom in 6% · from Whole set");
    expect(motionZoom(cut, fx({}), data)).toBeCloseTo(0.12);
  });
  it("come from the level that has a zoom, past one that only sets other numbers", () => {
    const shaky = fx({ kinds: { drop: { on: true, intensity: 50, inherit_zoom: true, params: { shake: 40 } } } });
    expect(motionZoom(cut, shaky, data)).toBeCloseTo(0.12);
    expect(effectiveMotion({ kind: "kind", part: "drop" }, shaky, data, null).zoomPct).toBe(12);
  });
  it("say No zoom when Motion only shakes", () => {
    expect(cutMotionLine(cut, fx({ motion: { on: true, intensity: 50, params: { zoom_pct: 0, shake: 40 } } }), data)).toBe("No zoom · from Whole set");
  });
});

describe("once the engine's presets are read", () => {
  afterEach(() => learnPresets(null));
  it("no motion is the Still tile, never Off", () => {
    learnPresets(() => null);
    expect(presetName({ on: false, intensity: 50 })).toBe("Still");
  });
});
