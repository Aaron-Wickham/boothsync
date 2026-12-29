// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AnalysisData, EditSettings, EffectiveDrop, EffectivePart, EffectiveSong, EffectSettings, PartKind, Shot } from "../api/types";
import { dropName } from "./songMap";
import {
  crumbs,
  customMarks,
  cutLabel,
  effectiveMix,
  effectiveMotion,
  effectiveRate,
  MOTION_MAX,
  motionAt,
  scopeWords,
  motionBeneath,
  motionMarks,
  motionZoom,
  OUTSIDE_FACTOR,
  PART_FACTOR,
  overridesBeneath,
  rangeTargets,
  sectionName,
  whyText,
  type Level,
} from "./ladder";

const song = (id: string, start: number, end: number, name: string | null = null): EffectiveSong => ({ id, start, end, bpm: 128, name });
const part = (id: string, kind: PartKind, start: number, end: number, song_id: string, name: string | null = null): EffectivePart => ({
  id,
  kind,
  start,
  end,
  song_id,
  name,
});
const drop = (t: number) => ({ t, visible: true }) as EffectiveDrop;
// Song 1: Build 1, Drop 1, Groove 1 · Song 2: Build 1, Drop 1, Mix 1 (numbered within the song, like the drop flags)
const DATA = {
  drops: [drop(20), drop(120)],
  songs: [song("s1", 0, 100), song("s2", 100, 200)],
  parts: [
    part("b1", "build", 0, 20, "s1"),
    part("d1", "drop", 20, 50, "s1"),
    part("g1", "groove", 50, 100, "s1"),
    part("b2", "build", 100, 120, "s2"),
    part("d2", "drop", 120, 160, "s2"),
    part("m1", "mix", 160, 200, "s2"),
  ],
} as unknown as AnalysisData;

const settings = (over: Partial<EditSettings> = {}): EditSettings => ({
  energy: 1,
  ratios: {},
  part_overrides: [],
  kind_overrides: {},
  song_overrides: [],
  ...over,
});

const shot = (start: number, end: number, over: Partial<Shot> = {}): Shot => ({
  start,
  end,
  camera_id: "a",
  recording_id: null,
  locked: false,
  part_id: null,
  cut: "beat",
  alive: 0.5,
  flags: [],
  effects: [],
  ...over,
});
const EDIT = { shots: [shot(0, 10), shot(10, 20), shot(20, 30, { part_id: "d1", cut: "drop" }), shot(120, 124, { part_id: "d2" }), shot(124, 130, { part_id: "d2" })] };

const SET: Level = { kind: "set" };
const DROPS: Level = { kind: "kind", part: "drop" };
const BUILDS: Level = { kind: "kind", part: "build" };
const SONG2: Level = { kind: "song", songId: "s2" };
const DROP2: Level = { kind: "section", partId: "d2" };
const BUILD2: Level = { kind: "section", partId: "b2" };

describe("names", () => {
  it("numbers a section among its kind in the set, a user name wins", () => {
    expect(sectionName(DATA.parts[4], DATA)).toBe("Drop 1");
    expect(sectionName(DATA.parts[3], DATA)).toBe("Build 1");
    expect(sectionName(DATA.parts[5], DATA)).toBe("Mix 1");
    expect(sectionName({ ...DATA.parts[4], name: "The big one" }, DATA)).toBe("The big one");
  });
  it("adds the song where it isn't clear from context", () => {
    expect(sectionName(DATA.parts[4], DATA, true)).toBe("Drop 1 · Song 2");
    expect(sectionName({ ...DATA.parts[4], name: "The big one" }, DATA, true)).toBe("The big one · Song 2");
  });
  it("a drop section is named like its drop flag", () => {
    const data = { ...DATA, drops: [drop(20), drop(110), drop(120)] } as AnalysisData;
    expect(sectionName(DATA.parts[4], data, true)).toBe("Drop 2 · Song 2");
    expect(sectionName(DATA.parts[4], data, true)).toBe(dropName(data, data.drops[2]));
    expect(sectionName(DATA.parts[1], DATA, true)).toBe(dropName(DATA, DATA.drops[0]));
  });
  it("without a flag, counts the kind within the song; a section it can't place reads the kind word", () => {
    const noFlags = { ...DATA, drops: [] } as unknown as AnalysisData;
    expect(sectionName(DATA.parts[4], noFlags)).toBe("Drop 1");
    expect(sectionName(part("x", "groove", 300, 310, "nowhere"), noFlags)).toBe("Groove");
  });
  it("calls a cut by its 1-based place in the edit", () => {
    expect(cutLabel(EDIT.shots[3], EDIT)).toBe("Cut 4");
    expect(cutLabel(shot(20, 30), EDIT)).toBe("Cut 3");
  });
});

describe("crumbs", () => {
  const labels = (l: Level) => crumbs(l, DATA, EDIT).map((c) => c.label);
  it("walks from the whole set down to the level", () => {
    expect(labels(SET)).toEqual(["Whole set"]);
    expect(labels(DROPS)).toEqual(["Whole set", "All drops"]);
    expect(labels({ kind: "kind", part: "breakdown" })).toEqual(["Whole set", "All breakdowns"]);
    expect(labels(SONG2)).toEqual(["Whole set", "Song 2"]);
    expect(labels(DROP2)).toEqual(["Whole set", "All drops", "Drop 1 · Song 2"]);
    expect(labels({ kind: "cut", t: 125 })).toEqual(["Whole set", "All drops", "Drop 1 · Song 2", "Cut 5"]);
    expect(labels({ kind: "range", start: 10, end: 60 })).toEqual(["Whole set", "3 sections"]);
    expect(labels({ kind: "range", start: 22, end: 30 })).toEqual(["Whole set", "1 section"]);
  });
  it("gives each crumb the level it moves the panel to", () => {
    const c = crumbs({ kind: "cut", t: 125 }, DATA, EDIT);
    expect(c.map((x) => x.level)).toEqual([SET, DROPS, DROP2, { kind: "cut", t: 125 }]);
  });
  it("names a cut outside any section under the whole set", () => {
    const data = { ...DATA, parts: [] } as AnalysisData;
    expect(crumbs({ kind: "cut", t: 5 }, data, EDIT).map((c) => c.label)).toEqual(["Whole set", "Cut 1"]);
  });
});

describe("rangeTargets", () => {
  it("lists the sections a range covers", () => {
    expect(rangeTargets({ start: 10, end: 60 }, DATA).map((p) => p.id)).toEqual(["b1", "d1", "g1"]);
    expect(rangeTargets({ start: 20, end: 50 }, DATA).map((p) => p.id)).toEqual(["d1"]);
    expect(rangeTargets({ start: 60, end: 40 }, DATA).map((p) => p.id)).toEqual(["d1", "g1"]);
  });
});

describe("effectiveRate: the value and where it comes from", () => {
  it("whole set: Energy, each section type its own rate", () => {
    expect(effectiveRate(SET, settings(), DATA)).toMatchObject({ beats: "kinds", from: "set", text: "Each section type has its own rate · Normal energy" });
    expect(effectiveRate(SET, settings({ energy: 0.5 }), DATA).text).toBe("Each section type has its own rate · Calmer energy");
  });
  it("defaults read from the whole set with Energy applied", () => {
    expect(effectiveRate(DROP2, settings(), DATA)).toEqual({ beats: 4, from: "set", text: "Cut every 4 beats · from whole set · Normal energy" });
    expect(effectiveRate(DROPS, settings({ energy: 2 }), DATA).text).toBe("Cut every 2 beats · from whole set · Faster energy");
    expect(effectiveRate(BUILD2, settings(), DATA)).toEqual({
      beats: "ramp",
      ramp: [16, 2],
      from: "set",
      text: "Speed up into the drop: 16 to 2 beats · from whole set · Normal energy",
    });
    expect(effectiveRate(BUILDS, settings({ energy: 0.5 }), DATA).text).toBe("Speed up into the drop: 32 to 4 beats · from whole set · Calmer energy");
  });
  it("Review Focus 1: set at every level, the most specific wins", () => {
    const all = settings({
      energy: 2,
      kind_overrides: { drop: { rate: 16 } },
      song_overrides: [{ t: 130, rate: 32 }],
      part_overrides: [{ t: 125, rate: 4 }],
    });
    expect(effectiveRate(DROP2, all, DATA).text).toBe("Custom for Drop 1 · All drops: 8 beats · Reset");
    expect(effectiveRate(DROP2, all, DATA).beats).toBe(4);
    expect(effectiveRate({ kind: "cut", t: 125 }, all, DATA)).toEqual({ beats: 4, from: "section", text: "Cut every 4 beats · from Drop 1" });
    // section reset: the kind (Energy-scaled 16 / 2)
    const noSection = { ...all, part_overrides: [] };
    expect(effectiveRate({ kind: "cut", t: 125 }, noSection, DATA).text).toBe("Cut every 8 beats · from all drops");
    expect(effectiveRate(DROPS, noSection, DATA).text).toBe("Custom for all drops · Whole set: 2 beats · Reset");
    // kind reset: the song
    const songOnly = { ...noSection, kind_overrides: {} };
    expect(effectiveRate({ kind: "cut", t: 125 }, songOnly, DATA).text).toBe("Cut every 16 beats · from Song 2");
    expect(effectiveRate(SONG2, songOnly, DATA).text).toBe("Custom for Song 2 · Whole set: by section type · Reset");
    // song reset: the whole set
    expect(effectiveRate({ kind: "cut", t: 125 }, settings({ energy: 2 }), DATA).text).toBe("Cut every 2 beats · from whole set · Faster energy");
    // the song still applies where the kind isn't set
    expect(effectiveRate({ kind: "section", partId: "m1" }, all, DATA).text).toBe("Cut every 16 beats · from Song 2");
  });
  it("a section's custom value falls back to the song when its kind isn't set", () => {
    const s = settings({ song_overrides: [{ t: 130, rate: 8 }], part_overrides: [{ t: 120, rate: 16 }] });
    expect(effectiveRate(DROP2, s, DATA).text).toBe("Custom for Drop 1 · Song 2: 8 beats · Reset");
    const plain = settings({ part_overrides: [{ t: 120, rate: 16 }] });
    expect(effectiveRate(DROP2, plain, DATA).text).toBe("Custom for Drop 1 · Whole set: 4 beats · Reset");
  });
  it("builds: a kind ramp, a kind rate replacing the ramp, a section rate beating both", () => {
    const ramp = settings({ kind_overrides: { build: { ramp: [8, 2] } } });
    expect(effectiveRate(BUILD2, ramp, DATA).text).toBe("Speed up into the drop: 8 to 2 beats · from all builds");
    expect(effectiveRate(BUILDS, ramp, DATA)).toMatchObject({ beats: "ramp", ramp: [8, 2], from: "kind", text: "Custom for all builds · Whole set: 16 to 2 beats · Reset" });
    const fixed = settings({ kind_overrides: { build: { rate: 4, ramp: [8, 2] } } });
    expect(effectiveRate(BUILD2, fixed, DATA).text).toBe("Cut every 4 beats · from all builds");
    const section = settings({ kind_overrides: { build: { ramp: [8, 2] } }, part_overrides: [{ t: 110, rate: 32 }] });
    expect(effectiveRate(BUILD2, section, DATA).text).toBe("Custom for Build 1 · All builds: 8 to 2 beats · Reset");
    // a song rate replaces the default ramp, never a kind ramp
    expect(effectiveRate(BUILD2, settings({ song_overrides: [{ t: 101, rate: 8 }] }), DATA).text).toBe("Cut every 8 beats · from Song 2");
    expect(effectiveRate(BUILD2, settings({ ...ramp, song_overrides: [{ t: 101, rate: 8 }] }), DATA).text).toBe(
      "Speed up into the drop: 8 to 2 beats · from all builds",
    );
  });
  it("a section rate is never scaled by Energy", () => {
    expect(effectiveRate(DROP2, settings({ energy: 2, part_overrides: [{ t: 125, rate: 16 }] }), DATA).beats).toBe(16);
  });
  it("a mix-only override doesn't set a rate", () => {
    const s = settings({ kind_overrides: { drop: { ratios: { a: 100 } } }, part_overrides: [{ t: 125, ratios: { a: 50 } }] });
    expect(effectiveRate(DROP2, s, DATA).text).toBe("Cut every 4 beats · from whole set · Normal energy");
  });
  it("a song without its own rate follows the section types", () => {
    expect(effectiveRate(SONG2, settings(), DATA)).toMatchObject({ beats: "kinds", from: "set", text: "Each section type has its own rate · Normal energy" });
  });
  it("ranges report their sections' value, or Mixed", () => {
    expect(effectiveRate({ kind: "range", start: 125, end: 155 }, settings(), DATA).text).toBe("Cut every 4 beats · from whole set · Normal energy");
    expect(effectiveRate({ kind: "range", start: 20, end: 160 }, settings(), DATA)).toEqual({ beats: "mixed", from: "section", text: "Mixed" });
    const both = settings({ part_overrides: [{ t: 20, rate: 4 }, { t: 120, rate: 4 }] });
    expect(effectiveRate({ kind: "range", start: 20, end: 160 }, { ...both, part_overrides: [...both.part_overrides, { t: 60, rate: 4 }, { t: 100, rate: 4 }] }, DATA).text).toBe(
      "Cut every 4 beats · from several levels",
    );
    expect(effectiveRate({ kind: "range", start: 20, end: 50 }, both, DATA).text).toBe("Cut every 4 beats · from Drop 1");
  });
  it("a range with one value from different levels says so", () => {
    const s = settings({ kind_overrides: { drop: { rate: 4 } }, part_overrides: [{ t: 60, rate: 4 }] });
    expect(effectiveRate({ kind: "range", start: 20, end: 100 }, s, DATA)).toEqual({ beats: 4, from: "section", text: "Cut every 4 beats · from several levels" });
    const m = settings({ kind_overrides: { drop: { ratios: { a: 70 } } }, part_overrides: [{ t: 60, ratios: { a: 70 } }] });
    expect(effectiveMix({ kind: "range", start: 20, end: 100 }, m, DATA)).toEqual({ ratios: { a: 70 }, from: "section", text: "Camera mix · from several levels" });
  });
  it("a kind with no value of its own reads Mixed when a song holding it sets its own", () => {
    const s = settings({ song_overrides: [{ t: 150, rate: 2, ratios: { a: 1 } }] });
    expect(effectiveRate(DROPS, s, DATA)).toEqual({ beats: "mixed", from: "song", text: "Mixed", note: "Some songs set their own rate" });
    expect(effectiveMix(DROPS, s, DATA)).toEqual({ ratios: "mixed", from: "song", text: "Mixed", note: "Some songs set their own camera mix" });
    expect(effectiveRate({ kind: "kind", part: "groove" }, s, DATA).text).toBe("Cut every 8 beats · from whole set · Normal energy");
    // a kind's own value beats the songs
    expect(effectiveRate(DROPS, { ...s, kind_overrides: { drop: { rate: 16 } } }, DATA).text).toBe("Custom for all drops · Whole set: 4 beats · Reset");
  });
  it("an override exactly at a section's or song's end belongs to the next one (the engine's rule)", () => {
    const s = settings({ part_overrides: [{ t: 50, rate: 2 }], song_overrides: [{ t: 100, rate: 4 }] });
    expect(effectiveRate({ kind: "section", partId: "d1" }, s, DATA).text).toBe("Cut every 4 beats · from whole set · Normal energy");
    expect(effectiveRate({ kind: "section", partId: "g1" }, s, DATA).beats).toBe(2);
    expect(effectiveRate({ kind: "section", partId: "m1" }, s, DATA).text).toBe("Cut every 4 beats · from Song 2");
    const end = settings({ part_overrides: [{ t: 200, rate: 2 }], song_overrides: [{ t: 200, rate: 4 }] });
    expect(customMarks(end, null, DATA)).toEqual([]);
    expect(effectiveRate({ kind: "section", partId: "m1" }, end, DATA).text).toBe("Cut every 16 beats · from whole set · Normal energy");
  });
  it("outside any section: the song, else the whole set's 16", () => {
    const data = { ...DATA, parts: [] } as AnalysisData;
    expect(effectiveRate({ kind: "cut", t: 5 }, settings(), data).text).toBe("Cut every 16 beats · from whole set · Normal energy");
    expect(effectiveRate({ kind: "cut", t: 5 }, settings({ song_overrides: [{ t: 1, rate: 4 }] }), data).text).toBe("Cut every 4 beats · from Song 1");
  });
});

describe("effectiveMix", () => {
  const mix = settings({
    ratios: { a: 60, b: 40 },
    kind_overrides: { drop: { ratios: { a: 100, b: 0 } } },
    song_overrides: [{ t: 150, ratios: { a: 20, b: 80 } }],
    part_overrides: [{ t: 125, ratios: { a: 50, b: 50 } }],
  });
  it("Review Focus 1: section › kind › song › whole set", () => {
    expect(effectiveMix({ kind: "cut", t: 125 }, mix, DATA)).toEqual({ ratios: { a: 50, b: 50 }, from: "section", text: "Camera mix · from Drop 1" });
    expect(effectiveMix(DROP2, mix, DATA).text).toBe("Custom for Drop 1 · All drops: 100 / 0 · Reset");
    expect(effectiveMix({ kind: "section", partId: "d1" }, mix, DATA).text).toBe("Camera mix · from all drops");
    expect(effectiveMix({ kind: "section", partId: "m1" }, mix, DATA).text).toBe("Camera mix · from Song 2");
    expect(effectiveMix({ kind: "section", partId: "g1" }, mix, DATA).text).toBe("Camera mix · from whole set");
    expect(effectiveMix(DROPS, mix, DATA).text).toBe("Custom for all drops · Whole set: 60 / 40 · Reset");
    expect(effectiveMix(SONG2, mix, DATA).text).toBe("Custom for Song 2 · Whole set: 60 / 40 · Reset");
    expect(effectiveMix(SET, mix, DATA)).toEqual({ ratios: { a: 60, b: 40 }, from: "set", text: "Camera mix · from whole set" });
  });
  it("an empty mix is not set: the next level applies", () => {
    const s = settings({ kind_overrides: { drop: { ratios: {} } }, part_overrides: [{ t: 125, ratios: {} }] });
    expect(effectiveMix(DROP2, s, DATA).text).toBe("Camera mix · from whole set");
    expect(effectiveMix(SET, settings(), DATA).ratios).toEqual({});
  });
  it("a range with different mixes is Mixed", () => {
    expect(effectiveMix({ kind: "range", start: 100, end: 200 }, mix, DATA)).toEqual({ ratios: "mixed", from: "section", text: "Mixed" });
  });
});

describe("overridesBeneath: what a change at a level would leave in place", () => {
  const s = settings({
    kind_overrides: { drop: { rate: 4 }, build: { ramp: [8, 2] }, mix: { ratios: { a: 1 } } },
    song_overrides: [{ t: 150, rate: 8 }, { t: 10, ratios: { a: 1 } }],
    part_overrides: [{ t: 125, rate: 2 }, { t: 30, rate: 16 }, { t: 60, ratios: { a: 1 } }],
  });
  it("whole set: every kind, song and section with its own value", () => {
    expect(overridesBeneath(SET, s, DATA, "rate")).toEqual([
      { label: "All builds", t: 0, kind: "kindOf" },
      { label: "All drops", t: 20, kind: "kindOf" },
      { label: "Song 2", t: 100, kind: "song" },
      { label: "Drop 1 · Song 1", t: 20, kind: "section" },
      { label: "Drop 1 · Song 2", t: 120, kind: "section" },
    ]);
    expect(overridesBeneath(SET, s, DATA, "ratios").map((o) => o.label)).toEqual(["All mixes", "Song 1", "Groove 1 · Song 1"]);
  });
  it("all drops: only the drops with their own value", () => {
    expect(overridesBeneath(DROPS, s, DATA, "rate").map((o) => o.label)).toEqual(["Drop 1 · Song 1", "Drop 1 · Song 2"]);
    expect(overridesBeneath({ kind: "kind", part: "groove" }, s, DATA, "rate")).toEqual([]);
    expect(overridesBeneath({ kind: "kind", part: "groove" }, s, DATA, "ratios").map((o) => o.label)).toEqual(["Groove 1 · Song 1"]);
  });
  it("a song: its kinds and sections with their own value", () => {
    expect(overridesBeneath(SONG2, s, DATA, "rate")).toEqual([
      { label: "All builds", t: 100, kind: "kindOf" },
      { label: "All drops", t: 120, kind: "kindOf" },
      { label: "Drop 1", t: 120, kind: "section" },
    ]);
  });
  it("nothing sits beneath a section, a range or a cut", () => {
    expect(overridesBeneath(DROP2, s, DATA, "rate")).toEqual([]);
    expect(overridesBeneath({ kind: "range", start: 0, end: 200 }, s, DATA, "rate")).toEqual([]);
    expect(overridesBeneath({ kind: "cut", t: 125 }, s, DATA, "rate")).toEqual([]);
  });
  it("an empty mix doesn't count", () => {
    expect(overridesBeneath(SET, settings({ part_overrides: [{ t: 60, ratios: {} }] }), DATA, "ratios")).toEqual([]);
  });
});

describe("whyText: why a cut is here", () => {
  it("names forced cuts plainly", () => {
    expect(whyText(shot(20, 30, { cut: "drop", part_id: "d1" }), DATA)).toBe("On the drop");
    expect(whyText(shot(0, 4, { cut: "start" }), DATA)).toBe("Start of the set");
    expect(whyText(shot(0, 4, { cut: "song" }), DATA)).toBe("Start of a song");
    expect(whyText(shot(4, 8, { cut: "lock" }), DATA)).toBe("Next to a cut you set");
    expect(whyText(shot(4, 8, { cut: "hand", locked: true }), DATA)).toBe("Set by hand");
    expect(whyText(shot(4, 8, { cut: "beat", flags: ["held_unsure"], rate: 8, level: "set" }), DATA)).toBe("Held through an unclear beat");
    expect(whyText(shot(4, 8, { cut: "kick", flags: ["held_unsure"] }), DATA)).toBe("Held through an unclear beat");
  });
  it("names the level its rate came from", () => {
    expect(whyText(shot(120, 124, { part_id: "d2", rate: 8, level: "section" }), DATA)).toBe("Every 8 beats in Drop 1");
    expect(whyText(shot(120, 124, { part_id: "d2", rate: 8, level: "kind" }), DATA)).toBe("Every 8 beats · all drops");
    expect(whyText(shot(120, 124, { part_id: "d2", rate: 16, level: "song" }), DATA)).toBe("Every 16 beats in Song 2");
    expect(whyText(shot(120, 124, { part_id: "d2", rate: 8, level: "set" }), DATA)).toBe("Every 8 beats");
  });
  it("Review Focus 5: old edits (no rate) read today's words", () => {
    expect(whyText(shot(4, 8), DATA)).toBe("On the beat");
    expect(whyText(shot(4, 8, { cut: "kick", rate: null, level: null }), DATA)).toBe("On a kick, where the beat is unclear");
    expect(whyText(shot(4, 8, { rate: 8, level: "section", part_id: "gone" }), DATA)).toBe("On the beat");
  });
});

describe("customMarks: where the accent dots go", () => {
  it("marks sections and songs with a custom setting and cuts set by hand", () => {
    const s = settings({
      part_overrides: [{ t: 125, rate: 2 }, { t: 130, ratios: { a: 1 } }, { t: 60, ratios: {} }, { t: 999, rate: 4 }],
      song_overrides: [{ t: 10, ratios: { a: 1 } }],
      kind_overrides: { drop: { rate: 4 } },
    });
    const edit = { shots: [shot(0, 10), shot(10, 20, { locked: true }), shot(20, 30)] };
    expect(customMarks(s, edit, DATA)).toEqual([
      { t: 0, level: "song" },
      { t: 10, level: "cut" },
      { t: 120, level: "section" },
    ]);
    expect(customMarks(settings(), null, DATA)).toEqual([]);
  });
});

// ---- Motion ---------------------------------------------------------------------------------------------

const ON = (intensity: number) => ({ on: true, intensity });
const OFF = (intensity = 50) => ({ on: false, intensity });
const fxs = (over: Partial<EffectSettings> = {}): EffectSettings => ({ motion: ON(50), parts: [], kinds: {}, songs: [], ...over });
// Cut 7 (140–160, in Song 2's drop) has its own Motion
const MEDIT = {
  shots: [
    shot(0, 20),
    shot(20, 35),
    shot(35, 50),
    shot(50, 100),
    shot(100, 120),
    shot(120, 140),
    shot(140, 160, { motion: ON(20), locked: true }),
    shot(160, 200),
  ],
};
const GROOVES: Level = { kind: "kind", part: "groove" };
const MIX1: Level = { kind: "section", partId: "m1" };
const SONG1: Level = { kind: "song", songId: "s1" };

describe("Motion constants mirror the engine (edit/effects.py)", () => {
  it("MOTION_MAX, PART_FACTOR and OUTSIDE_FACTOR", () => {
    expect(MOTION_MAX).toBe(0.12);
    expect(PART_FACTOR).toEqual({ drop: 1, build: 0.85, hook: 0.75, verse: 0.6, groove: 0.6, mix: 0.5, intro: 0.45, breakdown: 0.4, outro: 0.4 });
    expect(OUTSIDE_FACTOR).toBe(0.5);
  });
});

describe("motionAt: the engine's resolution per cut", () => {
  it("Review Focus 1: whole set only, every cut zooms as before (strength × part factor)", () => {
    const fx = fxs();
    const z = (s: number, e: number) => motionZoom(shot(s, e), fx, DATA);
    expect(z(20, 50)).toBeCloseTo(0.5 * 0.12 * 1);
    expect(z(0, 20)).toBeCloseTo(0.5 * 0.12 * 0.85);
    expect(z(50, 100)).toBeCloseTo(0.5 * 0.12 * 0.6);
    expect(z(160, 200)).toBeCloseTo(0.5 * 0.12 * 0.5);
    const outside = { songs: DATA.songs, parts: [], drops: [] } as unknown as AnalysisData;
    expect(motionZoom(shot(0, 20), fx, outside)).toBeCloseTo(0.5 * 0.12 * OUTSIDE_FACTOR);
    expect(motionAt(shot(20, 50), fx, DATA)).toEqual({ setting: ON(50), factor: 1, level: "set" });
  });

  it("Review Focus 2: cut › section › kind › song › whole set; removing a level falls back", () => {
    const sh = shot(120, 140, { motion: ON(10) });
    const all = fxs({ kinds: { drop: ON(40) }, songs: [{ t: 150, motion: ON(80) }], parts: [{ t: 140, effects: { motion: ON(30) } }] });
    expect(motionAt(sh, all, DATA)).toEqual({ setting: ON(10), factor: 1, level: "cut" });
    const noCut = shot(120, 140);
    expect(motionAt(noCut, all, DATA)).toEqual({ setting: ON(30), factor: 1, level: "section" });
    expect(motionAt(noCut, { ...all, parts: [] }, DATA)).toEqual({ setting: ON(40), factor: 1, level: "kind" });
    // song and whole set are scaled by the part factor; in a mix: 0.5
    expect(motionAt(shot(160, 200), { ...all, parts: [], kinds: {} }, DATA)).toEqual({ setting: ON(80), factor: 0.5, level: "song" });
    expect(motionAt(shot(160, 200), fxs(), DATA)).toEqual({ setting: ON(50), factor: 0.5, level: "set" });
    expect(motionZoom(noCut, { ...all, parts: [] }, DATA)).toBeCloseTo(0.4 * 0.12);
  });

  it("Review Focus 2: on/off comes from the same level (a section off beats a kind on)", () => {
    const fx = fxs({ kinds: { drop: ON(40) }, parts: [{ t: 140, effects: { motion: OFF(30) } }] });
    expect(motionAt(shot(120, 140), fx, DATA).setting).toEqual(OFF(30));
    expect(motionZoom(shot(120, 140), fx, DATA)).toBe(0);
    // a kind on beats the whole set off
    expect(motionZoom(shot(120, 140), fxs({ motion: OFF(), kinds: { drop: ON(40) } }), DATA)).toBeCloseTo(0.048);
  });

  it("the last override for a section or a song wins; an override at an end belongs to the next one", () => {
    const fx = fxs({ parts: [{ t: 125, effects: { motion: ON(30) } }, { t: 150, effects: { motion: ON(60) } }, { t: 160, effects: { motion: ON(5) } }] });
    expect(motionAt(shot(120, 140), fx, DATA).setting).toEqual(ON(60));
    expect(motionAt(shot(160, 200), fx, DATA).setting).toEqual(ON(5));
    const songs = fxs({ songs: [{ t: 110, motion: ON(70) }, { t: 190, motion: ON(90) }, { t: 100, motion: ON(1) }] });
    expect(motionAt(shot(120, 140), songs, DATA).setting).toEqual(ON(1));
    expect(motionAt(shot(20, 50), songs, DATA).setting).toEqual(ON(50));
  });
});

describe("effectiveMotion at a cut that zooms out", () => {
  it("the cut level says zoom out; the levels above say in and out", () => {
    const out = { start: 140, end: 160, kind: "motion" as const, amount: 0.06, scale_from: 1.06, scale_to: 1 };
    const edit = { shots: [...MEDIT.shots.slice(0, 6), shot(140, 160, { effects: [out] }), shot(160, 200)] };
    const r = effectiveMotion({ kind: "cut", t: 150 }, fxs(), DATA, edit);
    expect(r.zoom).toBe("Zoom out 6% per 8 beats");
    expect(r.text).toBe("From Whole set: Medium");
    expect(effectiveMotion(SET, fxs(), DATA, edit).zoom).toBe("In and out · up to 6% per 8 beats on drops");
    expect(effectiveMotion(DROPS, fxs(), DATA, edit).zoom).toBe("In and out · 6% per 8 beats");
  });

  it("a cut's camera zoom: Half halves it, Off says so", () => {
    const edit = { shots: [...MEDIT.shots.slice(0, 6), shot(140, 160), shot(160, 200)] };
    const at = (cams: Record<string, number>) => effectiveMotion({ kind: "cut", t: 150 }, fxs(), DATA, edit, cams);
    expect(at({ a: 0.5 })).toMatchObject({ zoomPct: 3, zoom: "Zoom in 3% per 8 beats", setting: ON(50) });
    expect(at({ a: 0 })).toMatchObject({ zoomPct: 0, zoom: "No zoom · camera set to Off", setting: ON(50) });
    expect(motionZoom(shot(140, 160), fxs(), DATA, { a: 0.5 })).toBeCloseTo(0.03);
  });
});

describe("effectiveMotion: the value a level shows and where it comes from", () => {
  it("whole set: its stored preset, in and out up to N% on drops", () => {
    expect(effectiveMotion(SET, fxs(), DATA, MEDIT)).toEqual({
      setting: ON(50),
      zoomPct: 6,
      source: "set",
      own: false,
      zoom: "In and out · up to 6% per 8 beats on drops",
      text: "",
    });
    const off = effectiveMotion(SET, fxs({ motion: OFF() }), DATA, MEDIT);
    expect([off.zoomPct, off.zoom]).toEqual([0, "Motion off"]);
  });

  it("a kind with nothing stored shows the whole set's preset; its zoom is the preset × its factor", () => {
    const fx = fxs();
    const at = (part: PartKind) => effectiveMotion({ kind: "kind", part }, fx, DATA, MEDIT);
    expect(at("drop")).toMatchObject({ setting: ON(50), zoomPct: 6, source: "set", own: false, zoom: "In and out · 6% per 8 beats", text: "From Whole set: Medium" });
    expect(at("build")).toMatchObject({ setting: ON(50), zoomPct: 5, text: "From Whole set: Medium" });
    expect(at("groove")).toMatchObject({ setting: ON(50), zoomPct: 4 });
    expect(at("mix")).toMatchObject({ setting: ON(50), zoomPct: 3 });
    expect(at("breakdown")).toMatchObject({ setting: ON(50), zoomPct: 2 });
    // songs never feed a kind's display; a note says some songs differ
    const songs = fxs({ songs: [{ t: 150, motion: ON(75) }] });
    expect(effectiveMotion(DROPS, songs, DATA, MEDIT)).toMatchObject({ setting: ON(50), note: "Some songs set their own Motion" });
    expect(effectiveMotion(GROOVES, songs, DATA, MEDIT).note).toBeUndefined();
  });

  it("Medium on a section type is Medium on the whole set there (the same zoom)", () => {
    for (const k of ["drop", "build", "groove", "mix"] as PartKind[]) {
      const viaSet = effectiveMotion({ kind: "kind", part: k }, fxs(), DATA, MEDIT);
      const viaKind = effectiveMotion({ kind: "kind", part: k }, fxs({ motion: OFF(), kinds: { [k]: ON(50) } }), DATA, MEDIT);
      expect(viaKind.zoomPct).toBe(viaSet.zoomPct);
      expect(viaKind.setting).toEqual(ON(50));
    }
  });

  it("a kind with its own preset: shown as it is; the custom line names the whole set's preset", () => {
    const fx = fxs({ kinds: { build: ON(25) } });
    expect(effectiveMotion(BUILDS, fx, DATA, MEDIT)).toEqual({
      setting: ON(25),
      zoomPct: 3,
      source: "kind",
      own: true,
      zoom: "In and out · 3% per 8 beats",
      text: "Custom for all builds · Whole set: Medium · Reset",
    });
    expect(effectiveMotion(BUILDS, { ...fx, motion: OFF() }, DATA, MEDIT).text).toBe("Custom for all builds · Whole set: Off · Reset");
    // an older strength that is no preset reads Custom, never its number
    expect(effectiveMotion(DROPS, fxs({ motion: ON(43) }), DATA, MEDIT).text).toBe("From Whole set: Custom");
  });

  it("a song: its stored preset (or the set's), in and out up to N% on drops", () => {
    expect(effectiveMotion(SONG2, fxs(), DATA, MEDIT)).toEqual({
      setting: ON(50),
      zoomPct: 6,
      source: "set",
      own: false,
      zoom: "In and out · up to 6% per 8 beats on drops",
      text: "From Whole set: Medium",
    });
    expect(effectiveMotion(SONG2, fxs({ songs: [{ t: 150, motion: ON(75) }] }), DATA, MEDIT)).toEqual({
      setting: ON(75),
      zoomPct: 9,
      source: "song",
      own: true,
      zoom: "In and out · up to 9% per 8 beats on drops",
      text: "Custom for Song 2 · Whole set: Medium · Reset",
    });
    expect(effectiveMotion(SONG2, fxs({ motion: OFF() }), DATA, MEDIT).text).toBe("From Whole set: Off");
  });

  it("a section: the preset that applies there, from the most specific level", () => {
    const fx = fxs({ songs: [{ t: 150, motion: ON(75) }] });
    expect(effectiveMotion(DROP2, fx, DATA, MEDIT)).toMatchObject({ setting: ON(75), zoomPct: 9, source: "song", own: false, text: "From Song 2: High" });
    expect(effectiveMotion(MIX1, fx, DATA, MEDIT)).toMatchObject({ setting: ON(75), zoomPct: 5, text: "From Song 2: High" });
    const kind = { ...fx, kinds: { drop: ON(25) } };
    expect(effectiveMotion(DROP2, kind, DATA, MEDIT)).toMatchObject({ setting: ON(25), source: "kind", text: "From All drops: Low" });
    const own = { ...kind, parts: [{ t: 140, effects: { motion: ON(75) } }] };
    expect(effectiveMotion(DROP2, own, DATA, MEDIT)).toEqual({
      setting: ON(75),
      zoomPct: 9,
      source: "section",
      own: true,
      zoom: "In and out · 9% per 8 beats",
      text: "Custom for Drop 1 · All drops: Low · Reset",
    });
    // Review Focus 2: a section switched off beats a kind switched on
    const off = { ...kind, parts: [{ t: 140, effects: { motion: OFF(30) } }] };
    expect(effectiveMotion(DROP2, off, DATA, MEDIT)).toMatchObject({ setting: OFF(30), zoomPct: 0, zoom: "Motion off", own: true });
    expect(effectiveMotion(DROP2, fxs({ kinds: { drop: OFF(40) } }), DATA, MEDIT).text).toBe("From All drops: Off");
  });

  it("a cut: its own Motion wins; otherwise what its section resolves to", () => {
    const fx = fxs({ parts: [{ t: 140, effects: { motion: ON(25) } }] });
    expect(effectiveMotion({ kind: "cut", t: 150 }, fx, DATA, MEDIT)).toEqual({
      setting: ON(20),
      zoomPct: 2,
      source: "cut",
      own: true,
      zoom: "Zoom in 2% per 8 beats",
      text: "Custom for Cut 7 · Drop 1: Low · Reset",
    });
    expect(effectiveMotion({ kind: "cut", t: 125 }, fx, DATA, MEDIT)).toMatchObject({ setting: ON(25), source: "section", own: false, text: "From Drop 1: Low" });
    expect(effectiveMotion({ kind: "cut", t: 60 }, fx, DATA, MEDIT)).toMatchObject({ setting: ON(50), zoomPct: 4, text: "From Whole set: Medium" });
    // no edit: the point's section
    expect(effectiveMotion({ kind: "cut", t: 150 }, fx, DATA, null).source).toBe("section");
  });

  it("a range: its sections' value, or Mixed", () => {
    const fx = fxs({ parts: [{ t: 140, effects: { motion: ON(25) } }] });
    expect(effectiveMotion({ kind: "range", start: 55, end: 90 }, fx, DATA, MEDIT)).toMatchObject({ setting: ON(50), zoomPct: 4, zoom: "In and out · 4% per 8 beats", text: "From Whole set: Medium" });
    // one preset over types of different factors: the zoom runs from the smallest to the biggest
    expect(effectiveMotion({ kind: "range", start: 10, end: 60 }, fx, DATA, MEDIT)).toMatchObject({ setting: ON(50), zoomPct: 6, zoom: "In and out · 4–6% per 8 beats", text: "From Whole set: Medium" });
    const d1 = fxs({ parts: [{ t: 30, effects: { motion: ON(25) } }] });
    expect(effectiveMotion({ kind: "range", start: 10, end: 60 }, d1, DATA, MEDIT)).toMatchObject({ mixed: true, zoom: "Mixed", text: "Mixed" });
  });
});

describe("motionBeneath: what a Motion change at a level would leave in place", () => {
  const fx = fxs({ kinds: { drop: ON(40) }, songs: [{ t: 150, motion: ON(80) }], parts: [{ t: 140, effects: { motion: ON(30) } }] });
  it("whole set: kinds, songs, sections and cuts with their own", () => {
    expect(motionBeneath(SET, fx, DATA, MEDIT)).toEqual([
      { label: "All drops", t: 20, kind: "kindOf", value: ON(40) },
      { label: "Song 2", t: 100, kind: "song", value: ON(80) },
      { label: "Drop 1 · Song 2", t: 120, kind: "section", value: ON(30) },
      { label: "Cut 7", t: 140, kind: "cut", value: ON(20) },
    ]);
  });
  it("a kind: its sections and its cuts; a song: its kinds, sections and cuts", () => {
    expect(motionBeneath(DROPS, fx, DATA, MEDIT).map((b) => b.label)).toEqual(["Drop 1 · Song 2", "Cut 7"]);
    expect(motionBeneath(BUILDS, fx, DATA, MEDIT)).toEqual([]);
    expect(motionBeneath(SONG2, fx, DATA, MEDIT).map((b) => b.label)).toEqual(["All drops", "Drop 1", "Cut 7"]);
    expect(motionBeneath(SONG1, fx, DATA, MEDIT).map((b) => b.label)).toEqual(["All drops"]);
  });
  it("a section or a range: its cuts; a cut: nothing", () => {
    expect(motionBeneath(DROP2, fx, DATA, MEDIT)).toEqual([{ label: "Cut 7", t: 140, kind: "cut", value: ON(20) }]);
    expect(motionBeneath(MIX1, fx, DATA, MEDIT)).toEqual([]);
    expect(motionBeneath({ kind: "range", start: 130, end: 170 }, fx, DATA, MEDIT).map((b) => b.label)).toEqual(["Cut 7"]);
    expect(motionBeneath({ kind: "cut", t: 150 }, fx, DATA, MEDIT)).toEqual([]);
    expect(motionBeneath(SET, fxs(), DATA, null)).toEqual([]);
  });
});

describe("motionMarks: accent dots on the Motion step", () => {
  it("songs, sections and cuts with their own Motion (a locked cut without one has none)", () => {
    const fx = fxs({ kinds: { drop: ON(40) }, songs: [{ t: 10, motion: ON(80) }], parts: [{ t: 125, effects: { motion: ON(30) } }, { t: 60, effects: {} }, { t: 999, effects: { motion: ON(5) } }] });
    const edit = { shots: [shot(0, 10, { locked: true }), shot(10, 20, { motion: OFF() }), shot(20, 30, { motion: null })] };
    expect(motionMarks(fx, edit, DATA)).toEqual([
      { t: 0, level: "song" },
      { t: 10, level: "cut" },
      { t: 120, level: "section" },
    ]);
    expect(motionMarks(fxs(), null, DATA)).toEqual([]);
  });
});

describe("Motion: review fixes", () => {
  it("on with strength 0 reads as Motion off (the engine treats it as inactive); the switch still shows on", () => {
    const zero = fxs({ motion: ON(0) });
    expect(effectiveMotion(SET, zero, DATA, MEDIT)).toMatchObject({ setting: ON(0), zoomPct: 0, zoom: "Motion off" });
    expect(effectiveMotion(DROPS, zero, DATA, MEDIT)).toMatchObject({ zoomPct: 0, zoom: "Motion off", text: "From Whole set: Off" });
    expect(effectiveMotion(BUILDS, fxs({ motion: ON(0), kinds: { build: ON(40) } }), DATA, MEDIT).text).toBe("Custom for all builds · Whole set: Off · Reset");
    expect(motionZoom(shot(20, 50), zero, DATA)).toBe(0);
  });

  it("a cut straddling a section or song boundary belongs where its midpoint is", () => {
    // 90–130: midpoint 110, Build 1 of Song 2 (not Groove 1 of Song 1)
    const fx = fxs({ songs: [{ t: 150, motion: ON(80) }], parts: [{ t: 60, effects: { motion: ON(30) } }] });
    expect(motionAt(shot(90, 130), fx, DATA)).toEqual({ setting: ON(80), factor: 0.85, level: "song" });
    // 10–40: midpoint 25, Drop 1's own value, not Build 1's
    const parts = fxs({ parts: [{ t: 10, effects: { motion: ON(5) } }, { t: 30, effects: { motion: ON(70) } }] });
    expect(motionAt(shot(10, 40), parts, DATA)).toEqual({ setting: ON(70), factor: 1, level: "section" });
    expect(motionAt(shot(0, 22), parts, DATA)).toEqual({ setting: ON(5), factor: 0.85, level: "section" });
  });

  it("a midpoint outside every section skips section and section type: song or whole set × 0.5", () => {
    const gap = { ...DATA, parts: DATA.parts.filter((p) => p.end <= 50) } as unknown as AnalysisData;
    const fx = fxs({ kinds: { drop: ON(40), groove: ON(90) }, parts: [{ t: 70, effects: { motion: ON(90) } }] });
    expect(motionAt(shot(60, 80), fx, gap)).toEqual({ setting: ON(50), factor: OUTSIDE_FACTOR, level: "set" });
    expect(motionAt(shot(60, 80), { ...fx, songs: [{ t: 10, motion: ON(80) }] }, gap)).toEqual({ setting: ON(80), factor: OUTSIDE_FACTOR, level: "song" });
  });

  it("a song: a section override in the neighbouring song is not beneath it and does not change it", () => {
    const fx = fxs({ parts: [{ t: 140, effects: { motion: ON(30) } }] });
    expect(motionBeneath(SONG1, fx, DATA, null)).toEqual([]);
    expect(motionBeneath(SONG2, fx, DATA, null)).toEqual([{ label: "Drop 1", t: 120, kind: "section", value: ON(30) }]);
    expect(effectiveMotion(SONG1, fx, DATA, null)).toMatchObject({ setting: ON(50), source: "set", own: false });
  });
});

describe("scopeWords: a clip's ladder", () => {
  const a = { songs: [{ id: "s1", name: "", start: 0, end: 10 }, { id: "s2", name: "Closer", start: 10, end: 20 }], parts: [], drops: [] } as unknown as Pick<AnalysisData, "songs" | "parts" | "drops">;
  it("reads a value from a section type or a song as from the whole clip", () => {
    expect(scopeWords("Cut every 4 beats · from all drops", "clip", a)).toBe("Cut every 4 beats · from whole clip");
    expect(scopeWords("Motion: zoom in 5% · from All drops", "clip", a)).toBe("Motion: zoom in 5% · from whole clip");
    expect(scopeWords("Camera mix · from Song 1", "clip", a)).toBe("Camera mix · from whole clip");
    expect(scopeWords("Cut every 8 beats · from Closer", "clip", a)).toBe("Cut every 8 beats · from whole clip");
    expect(scopeWords("Motion off · from Whole set", "clip", a)).toBe("Motion off · from Whole clip");
    expect(scopeWords("Custom for Drop 2 · All drops: 40 · Reset", "clip", a)).toBe("Custom for Drop 2 · Whole clip: 40 · Reset");
    expect(scopeWords("Cut every 4 beats · from Drop 2", "clip", a)).toBe("Cut every 4 beats · from Drop 2");
    expect(scopeWords("From All drops: Medium", "clip", a)).toBe("From Whole clip: Medium");
  });
  it("leaves the set's words alone", () => {
    expect(scopeWords("Cut every 4 beats · from all drops", "set", a)).toBe("Cut every 4 beats · from all drops");
  });
});
