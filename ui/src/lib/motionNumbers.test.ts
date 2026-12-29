// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EffectSetting, MotionCatalogue, ZoomKind } from "../api/types";
import engine from "../test/motionEngine.json";
import { differs, hasNeed, lookOf, NO_SWITCHES, numbersAt, presetNumbers, presetOf, savedSetting, snapTo, unitNumbers, withNumber, withoutNumber, withZoom, zoomTable, type MotionUnit } from "./motionNumbers";

const cat = engine.catalogue as unknown as MotionCatalogue;
const cases = engine.cases as unknown as { switches: Parameters<typeof numbersAt>[1]; chain: EffectSetting[]; kind: ZoomKind; on: boolean; zoom: number; values: Record<string, unknown>; preset?: string }[];
const MED: EffectSetting = { on: true, intensity: 50 };
const club = cat.presets.find((p) => p.id === "club")!;
const set = (own: EffectSetting): MotionUnit => ({ own, below: [], kind: null });
const drop = (own: EffectSetting | null, ...below: EffectSetting[]): MotionUnit => ({ own, below, kind: "drop" });

describe("the numbers agree with the engine", () => {
  it.each(cases.map((c, i) => [i, c] as const))("case %i", (_i, c) => {
    const n = numbersAt(c.chain, c.switches);
    const { zoom, ...rest } = n;
    expect(rest).toEqual(c.values);
    expect(zoom[c.kind]).toBe(c.zoom);
    if (c.preset && c.chain.length === 1) expect(presetOf(set(c.chain[0]), c.switches, cat.presets)?.id ?? "custom").toBe(c.preset);
  });
  it("the strengths' zooms round as the engine's do", () => {
    expect(zoomTable(50)).toEqual({ intro: 2.5, verse: 3.5, hook: 4.5, groove: 3.5, build: 5, drop: 6, breakdown: 2.5, outro: 2.5, mix: 3, other: 3 });
  });
});

describe("presets", () => {
  it("every built-in is itself, and the old default is Subtle", () => {
    for (const p of cat.presets) expect(presetOf(set(p.setting), NO_SWITCHES, cat.presets)?.id).toBe(p.id);
    expect(presetOf(set(MED), NO_SWITCHES, cat.presets)?.id).toBe("subtle");
  });
  it("a number that shows nothing doesn't make it Custom; one that shows does", () => {
    expect(presetOf(set(withNumber(set(club.setting), NO_SWITCHES, "shake_speed", 2)), NO_SWITCHES, cat.presets)?.id).toBe("club");
    expect(presetOf(set(withNumber(set(club.setting), NO_SWITCHES, "shake", 10)), NO_SWITCHES, cat.presets)).toBeNull();
  });
  it("saving writes every number down", () => {
    const s = savedSetting(set(MED), { ...NO_SWITCHES, snap_on_drop: true });
    expect(s.params?.punch_pct).toBe(10);
    expect(s.params?.zoom?.drop).toBe(6);
  });
});

describe("one change", () => {
  it("at the whole set: a zoom writes every type, the others as they show", () => {
    const s = withZoom(set(MED), NO_SWITCHES, "drop", 12);
    expect(s).toEqual({ on: true, intensity: 50, params: { zoom: { ...zoomTable(50), drop: 12 } } });
  });
  it("below it: only that number, the zoom still followed", () => {
    expect(withNumber(drop(null, MED), NO_SWITCHES, "shake", 40)).toEqual({ on: true, intensity: 50, inherit_zoom: true, params: { shake: 40 } });
    const u = drop(withNumber(drop(null, MED), NO_SWITCHES, "shake", 40), club.setting);
    expect(unitNumbers(u, NO_SWITCHES).zoom.drop).toBe(10);
    expect(unitNumbers(u, NO_SWITCHES).shake).toBe(40);
    const z = withZoom(u, NO_SWITCHES, "drop", 20);
    expect(z).toEqual({ on: true, intensity: 50, params: { shake: 40, zoom_pct: 20 } });
  });
  it("with Motion off: only what was changed moves", () => {
    const s = withNumber(set({ on: false, intensity: 50 }), NO_SWITCHES, "punch_pct", 12);
    const n = unitNumbers(set(s), NO_SWITCHES);
    expect(s.on).toBe(true);
    expect(n.punch_pct).toBe(12);
    expect([...Object.values(n.zoom), n.pan_pct, n.shake]).toEqual(Array(12).fill(0));
  });
  it("a pulse turned up in a groove pulses in grooves", () => {
    const s = withNumber({ own: null, below: [MED], kind: "groove" }, NO_SWITCHES, "pulse_pct", 4);
    expect(s.params).toEqual({ pulse_pct: 4, pulse_kinds: ["drop", "groove"] });
  });
  it("a reset takes the number and what needs it; the last one takes the setting", () => {
    const own: EffectSetting = { on: true, intensity: 50, inherit_zoom: true, params: { punch_pct: 20, punch_beats: 2, shake: 10 } };
    expect(differs(drop(own, MED), NO_SWITCHES, "punch_pct")).toBe(true);
    expect(differs(drop(own, MED), NO_SWITCHES, "zoom")).toBe(false);
    const less = withoutNumber(drop(own, MED), NO_SWITCHES, "punch_pct", cat.fields);
    expect(less).toEqual({ on: true, intensity: 50, inherit_zoom: true, params: { shake: 10 } });
    expect(withoutNumber(drop(less, MED), NO_SWITCHES, "shake", cat.fields)).toBeNull();
  });
  it("a reset over Motion that is off goes to rest, not to a number further down", () => {
    const off: EffectSetting = { on: false, intensity: 50 };
    const own = withNumber(drop(null, off, club.setting), NO_SWITCHES, "shake", 30);
    const two = withNumber(drop(own, off, club.setting), NO_SWITCHES, "punch_pct", 9);
    const back = withoutNumber(drop(two, off, club.setting), NO_SWITCHES, "punch_pct", cat.fields)!;
    expect(unitNumbers(drop(back, off, club.setting), NO_SWITCHES).punch_pct).toBe(0);
    expect(withoutNumber(drop(back, off, club.setting), NO_SWITCHES, "shake", cat.fields)).toBeNull();
  });
});

it("what a number needs, and its steps", () => {
  const f = (k: string) => cat.fields.find((x) => x.key === k)!;
  const n = presetNumbers(club);
  expect(hasNeed(n, f("punch_beats"))).toBe(true);
  expect(hasNeed(n, f("drop_in_s"))).toBe(false);
  expect(hasNeed(n, f("light_pct"))).toBe(false);
  expect(snapTo(7.3, f("punch_pct"))).toBe(7.5);
  expect(snapTo(99, f("punch_pct"))).toBe(30);
  expect(snapTo(1.1, f("punch_beats"))).toBe(1);
  expect(lookOf(false, n)).toBe("still");
});
