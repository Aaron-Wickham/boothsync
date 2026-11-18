import { describe, expect, it } from "vitest";
import type { AnalysisData, EditSettings, EffectiveDrop, EffectivePart, EffectiveSong, PartKind, Shot } from "../api/types";
import { dropName } from "./songMap";
import {
  crumbs,
  customMarks,
  cutLabel,
  effectiveMix,
  effectiveRate,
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
    expect(labels({ kind: "kind", part: "calm" })).toEqual(["Whole set", "All calm"]);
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
    expect(effectiveRate(DROP2, settings(), DATA)).toEqual({ beats: 8, from: "set", text: "Cut every 8 beats · from whole set · Normal energy" });
    expect(effectiveRate(DROPS, settings({ energy: 2 }), DATA).text).toBe("Cut every 4 beats · from whole set · Faster energy");
    expect(effectiveRate(BUILD2, settings(), DATA)).toEqual({
      beats: "ramp",
      ramp: [16, 2],
      from: "set",
      text: "Speed up into the drop: 16 → 2 beats · from whole set · Normal energy",
    });
    expect(effectiveRate(BUILDS, settings({ energy: 0.5 }), DATA).text).toBe("Speed up into the drop: 32 → 4 beats · from whole set · Calmer energy");
  });
  it("Review Focus 1: set at every level, the most specific wins", () => {
    const all = settings({
      energy: 2,
      kind_overrides: { drop: { rate: 16 } },
      song_overrides: [{ t: 130, rate: 32 }],
      part_overrides: [{ t: 125, rate: 2 }],
    });
    expect(effectiveRate(DROP2, all, DATA).text).toBe("Custom for Drop 1 · All drops: 8 beats · ↺ Reset");
    expect(effectiveRate(DROP2, all, DATA).beats).toBe(2);
    expect(effectiveRate({ kind: "cut", t: 125 }, all, DATA)).toEqual({ beats: 2, from: "section", text: "Cut every 2 beats · from Drop 1" });
    // section reset: the kind (Energy-scaled 16 / 2)
    const noSection = { ...all, part_overrides: [] };
    expect(effectiveRate({ kind: "cut", t: 125 }, noSection, DATA).text).toBe("Cut every 8 beats · from all drops");
    expect(effectiveRate(DROPS, noSection, DATA).text).toBe("Custom for all drops · Whole set: 4 beats · ↺ Reset");
    // kind reset: the song
    const songOnly = { ...noSection, kind_overrides: {} };
    expect(effectiveRate({ kind: "cut", t: 125 }, songOnly, DATA).text).toBe("Cut every 16 beats · from Song 2");
    expect(effectiveRate(SONG2, songOnly, DATA).text).toBe("Custom for Song 2 · Whole set: by section type · ↺ Reset");
    // song reset: the whole set
    expect(effectiveRate({ kind: "cut", t: 125 }, settings({ energy: 2 }), DATA).text).toBe("Cut every 4 beats · from whole set · Faster energy");
    // the song still applies where the kind isn't set
    expect(effectiveRate({ kind: "section", partId: "m1" }, all, DATA).text).toBe("Cut every 16 beats · from Song 2");
  });
  it("a section's custom value falls back to the song when its kind isn't set", () => {
    const s = settings({ song_overrides: [{ t: 130, rate: 4 }], part_overrides: [{ t: 120, rate: 16 }] });
    expect(effectiveRate(DROP2, s, DATA).text).toBe("Custom for Drop 1 · Song 2: 4 beats · ↺ Reset");
    const plain = settings({ part_overrides: [{ t: 120, rate: 16 }] });
    expect(effectiveRate(DROP2, plain, DATA).text).toBe("Custom for Drop 1 · Whole set: 8 beats · ↺ Reset");
  });
  it("builds: a kind ramp, a kind rate replacing the ramp, a section rate beating both", () => {
    const ramp = settings({ kind_overrides: { build: { ramp: [8, 2] } } });
    expect(effectiveRate(BUILD2, ramp, DATA).text).toBe("Speed up into the drop: 8 → 2 beats · from all builds");
    expect(effectiveRate(BUILDS, ramp, DATA)).toMatchObject({ beats: "ramp", ramp: [8, 2], from: "kind", text: "Custom for all builds · Whole set: 16 → 2 beats · ↺ Reset" });
    const fixed = settings({ kind_overrides: { build: { rate: 4, ramp: [8, 2] } } });
    expect(effectiveRate(BUILD2, fixed, DATA).text).toBe("Cut every 4 beats · from all builds");
    const section = settings({ kind_overrides: { build: { ramp: [8, 2] } }, part_overrides: [{ t: 110, rate: 32 }] });
    expect(effectiveRate(BUILD2, section, DATA).text).toBe("Custom for Build 1 · All builds: 8 → 2 beats · ↺ Reset");
    // a song rate replaces the default ramp, never a kind ramp
    expect(effectiveRate(BUILD2, settings({ song_overrides: [{ t: 101, rate: 8 }] }), DATA).text).toBe("Cut every 8 beats · from Song 2");
    expect(effectiveRate(BUILD2, settings({ ...ramp, song_overrides: [{ t: 101, rate: 8 }] }), DATA).text).toBe(
      "Speed up into the drop: 8 → 2 beats · from all builds",
    );
  });
  it("a section rate is never scaled by Energy", () => {
    expect(effectiveRate(DROP2, settings({ energy: 2, part_overrides: [{ t: 125, rate: 16 }] }), DATA).beats).toBe(16);
  });
  it("a mix-only override doesn't set a rate", () => {
    const s = settings({ kind_overrides: { drop: { ratios: { a: 100 } } }, part_overrides: [{ t: 125, ratios: { a: 50 } }] });
    expect(effectiveRate(DROP2, s, DATA).text).toBe("Cut every 8 beats · from whole set · Normal energy");
  });
  it("a song without its own rate follows the section types", () => {
    expect(effectiveRate(SONG2, settings(), DATA)).toMatchObject({ beats: "kinds", from: "set", text: "Each section type has its own rate · Normal energy" });
  });
  it("ranges report their sections' value, or Mixed", () => {
    expect(effectiveRate({ kind: "range", start: 125, end: 155 }, settings(), DATA).text).toBe("Cut every 8 beats · from whole set · Normal energy");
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
    const s = settings({ song_overrides: [{ t: 150, rate: 4, ratios: { a: 1 } }] });
    expect(effectiveRate(DROPS, s, DATA)).toEqual({ beats: "mixed", from: "song", text: "Mixed", note: "Some songs set their own rate" });
    expect(effectiveMix(DROPS, s, DATA)).toEqual({ ratios: "mixed", from: "song", text: "Mixed", note: "Some songs set their own camera mix" });
    expect(effectiveRate({ kind: "kind", part: "groove" }, s, DATA).text).toBe("Cut every 8 beats · from whole set · Normal energy");
    // a kind's own value beats the songs
    expect(effectiveRate(DROPS, { ...s, kind_overrides: { drop: { rate: 16 } } }, DATA).text).toBe("Custom for all drops · Whole set: 8 beats · ↺ Reset");
  });
  it("an override exactly at a section's or song's end belongs to the next one (the engine's rule)", () => {
    const s = settings({ part_overrides: [{ t: 50, rate: 2 }], song_overrides: [{ t: 100, rate: 4 }] });
    expect(effectiveRate({ kind: "section", partId: "d1" }, s, DATA).text).toBe("Cut every 8 beats · from whole set · Normal energy");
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
    expect(effectiveMix(DROP2, mix, DATA).text).toBe("Custom for Drop 1 · All drops: 100 / 0 · ↺ Reset");
    expect(effectiveMix({ kind: "section", partId: "d1" }, mix, DATA).text).toBe("Camera mix · from all drops");
    expect(effectiveMix({ kind: "section", partId: "m1" }, mix, DATA).text).toBe("Camera mix · from Song 2");
    expect(effectiveMix({ kind: "section", partId: "g1" }, mix, DATA).text).toBe("Camera mix · from whole set");
    expect(effectiveMix(DROPS, mix, DATA).text).toBe("Custom for all drops · Whole set: 60 / 40 · ↺ Reset");
    expect(effectiveMix(SONG2, mix, DATA).text).toBe("Custom for Song 2 · Whole set: 60 / 40 · ↺ Reset");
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
    expect(whyText(shot(4, 8, { cut: "kick", rate: null, level: null }), DATA)).toBe("On a kick (beat unsure)");
    expect(whyText(shot(4, 8, { rate: 8, level: "section", part_id: "gone" }), DATA)).toBe("On the beat");
  });
});

describe("customMarks: where the amber dots go", () => {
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
