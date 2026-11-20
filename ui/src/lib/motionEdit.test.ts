import { describe, expect, it } from "vitest";
import type { AnalysisData, EffectiveDrop, EffectivePart, EffectiveSong, EffectSettings, PartKind, Shot } from "../api/types";
import { effectiveMotion, motionAt, motionBeneath, type Level } from "./ladder";
import {
  clearMotionIn,
  cutMotionOp,
  kindMotionChange,
  motionQuestion,
  motionValue,
  rangeMotionChange,
  sectionMotionChange,
  setMotionChange,
  songMotionChange,
  withKindMotion,
  withPartMotion,
  withSongMotion,
  type MotionChange,
} from "./motionEdit";

const song = (id: string, start: number, end: number): EffectiveSong => ({ id, start, end, bpm: 128, name: null });
const part = (id: string, kind: PartKind, start: number, end: number, song_id: string): EffectivePart => ({ id, kind, start, end, song_id, name: null });
const drop = (t: number) => ({ t, visible: true }) as EffectiveDrop;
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

const ON = (intensity: number) => ({ on: true, intensity });
const OFF = (intensity = 50) => ({ on: false, intensity });
const fxs = (over: Partial<EffectSettings> = {}): EffectSettings => ({ motion: ON(50), parts: [], kinds: {}, songs: [], ...over });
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
// Cut 2 (in Song 1's drop) and Cut 7 (in Song 2's drop) have their own Motion
const EDIT = {
  shots: [
    shot(0, 20),
    shot(20, 35, { motion: ON(70), locked: true }),
    shot(35, 50),
    shot(50, 100),
    shot(100, 120),
    shot(120, 140),
    shot(140, 160, { motion: ON(20), locked: true }),
    shot(160, 200),
  ],
};
const FULL = fxs({ kinds: { drop: ON(40) }, songs: [{ t: 150, motion: ON(80) }], parts: [{ t: 140, effects: { motion: ON(30) } }] });

/** Apply a change the way the panel will: the settings patch, then the cuts' set_motion null ops. */
const apply = (fx: EffectSettings, edit: { shots: Shot[] }, c: MotionChange) => {
  const shots = edit.shots.map((s) => (c.cuts.some((t) => t >= s.start && t < s.end) ? { ...s, motion: null } : s));
  return { fx: { ...fx, ...c.patch }, edit: { shots } };
};

const SET: Level = { kind: "set" };
const DROPS: Level = { kind: "kind", part: "drop" };
const SONG2: Level = { kind: "song", songId: "s2" };
const DROP2: Level = { kind: "section", partId: "d2" };

describe("keys: a new song or section override sits at its midpoint; an existing one keeps its t", () => {
  it("withPartMotion", () => {
    expect(withPartMotion([], { start: 20, end: 50 }, ON(30))).toEqual([{ t: 35, effects: { motion: ON(30) } }]);
    const cur = [{ t: 22, effects: { motion: ON(30) } }];
    expect(withPartMotion(cur, { start: 20, end: 50 }, OFF(30))).toEqual([{ t: 22, effects: { motion: OFF(30) } }]);
    expect(withPartMotion(cur, { start: 20, end: 50 }, null)).toEqual([]);
    // several inside one section merge into one (the last one's value wins, as in the engine); others stay
    const two = [{ t: 22, effects: { motion: ON(30) } }, { t: 140, effects: { motion: ON(5) } }, { t: 40, effects: { motion: ON(60) } }];
    expect(withPartMotion(two, { start: 20, end: 50 }, ON(10))).toEqual([
      { t: 22, effects: { motion: ON(10) } },
      { t: 140, effects: { motion: ON(5) } },
    ]);
  });

  it("withSongMotion", () => {
    expect(withSongMotion([], { start: 100, end: 200 }, ON(80))).toEqual([{ t: 150, motion: ON(80) }]);
    const cur = [{ t: 10, motion: ON(70) }, { t: 101, motion: ON(80) }];
    expect(withSongMotion(cur, { start: 100, end: 200 }, ON(20))).toEqual([{ t: 10, motion: ON(70) }, { t: 101, motion: ON(20) }]);
    expect(withSongMotion(cur, { start: 100, end: 200 }, null)).toEqual([{ t: 10, motion: ON(70) }]);
  });

  it("a song's Motion stays with the song when its start moves later", () => {
    const fx = fxs(songMotionChange(fxs(), DATA, EDIT, "s2", ON(80), false).patch);
    const moved = { ...DATA, songs: [song("s1", 0, 104), song("s2", 104, 200)] } as unknown as AnalysisData;
    expect(effectiveMotion(SONG2, fx, moved, EDIT).setting).toEqual(ON(80));
    expect(effectiveMotion({ kind: "song", songId: "s1" }, fx, moved, EDIT).own).toBe(false);
  });

  it("withKindMotion sets or clears one kind", () => {
    expect(withKindMotion({ build: ON(5) }, "drop", ON(40))).toEqual({ build: ON(5), drop: ON(40) });
    expect(withKindMotion({ build: ON(5), drop: ON(40) }, "drop", null)).toEqual({ build: ON(5) });
  });
});

describe("clearMotionIn and cut ops", () => {
  it("takes Motion off the section overrides inside and lists the cuts inside (their midpoints)", () => {
    expect(clearMotionIn(FULL, EDIT, [{ start: 100, end: 200 }])).toEqual({ parts: [], cuts: [150] });
    expect(clearMotionIn(FULL, EDIT, [{ start: 0, end: 100 }])).toEqual({ parts: FULL.parts, cuts: [27.5] });
    expect(clearMotionIn(FULL, EDIT, null)).toEqual({ parts: [], cuts: [27.5, 150] });
    expect(clearMotionIn(FULL, null, null).cuts).toEqual([]);
  });
  it("a cut op sets or clears one cut's Motion", () => {
    expect(cutMotionOp(150, ON(10))).toEqual({ op: "set_motion", t: 150, motion: ON(10) });
    expect(cutMotionOp(150, null)).toEqual({ op: "set_motion", t: 150, motion: null });
  });
});

describe("changes at each level: Keep theirs sends the broad value only; Change them too clears beneath", () => {
  it("whole set", () => {
    expect(setMotionChange(FULL, DATA, EDIT, ON(70), false)).toEqual({ patch: { motion: ON(70) }, cuts: [] });
    const c = setMotionChange(FULL, DATA, EDIT, ON(70), true);
    expect(c).toEqual({ patch: { motion: ON(70), kinds: {}, songs: [], parts: [] }, cuts: [27.5, 150] });
    const after = apply(FULL, EDIT, c);
    expect(motionBeneath(SET, after.fx, DATA, after.edit)).toEqual([]);
    expect(motionAt(shot(140, 160), after.fx, DATA)).toEqual({ setting: ON(70), factor: 1, level: "set" });
  });

  it("a kind: its sections and cuts", () => {
    expect(kindMotionChange(FULL, DATA, EDIT, "drop", ON(60), false)).toEqual({ patch: { kinds: { drop: ON(60) } }, cuts: [] });
    const c = kindMotionChange(FULL, DATA, EDIT, "drop", ON(60), true);
    expect(c).toEqual({ patch: { kinds: { drop: ON(60) }, parts: [] }, cuts: [27.5, 150] });
    const after = apply(FULL, EDIT, c);
    expect(motionBeneath(DROPS, after.fx, DATA, after.edit)).toEqual([]);
    // ↺ Reset clears the kind only
    expect(kindMotionChange(FULL, DATA, EDIT, "drop", null, true)).toEqual({ patch: { kinds: {} }, cuts: [] });
  });

  it("a kind's change leaves other kinds' sections and cuts", () => {
    const fx = fxs({ parts: [{ t: 60, effects: { motion: ON(5) } }] });
    expect(kindMotionChange(fx, DATA, EDIT, "drop", ON(60), true).patch.parts).toEqual(fx.parts);
  });

  it("a song: its sections and cuts, and the section types it holds (in every song)", () => {
    const fx = { ...FULL, kinds: { drop: ON(40), groove: ON(10), build: ON(15) } };
    expect(songMotionChange(fx, DATA, EDIT, "s2", ON(90), false)).toEqual({ patch: { songs: [{ t: 150, motion: ON(90) }] }, cuts: [] });
    const c = songMotionChange(fx, DATA, EDIT, "s2", ON(90), true);
    expect(c).toEqual({ patch: { songs: [{ t: 150, motion: ON(90) }], parts: [], kinds: { groove: ON(10) } }, cuts: [150] });
    const after = apply(fx, EDIT, c);
    expect(motionBeneath(SONG2, after.fx, DATA, after.edit)).toEqual([]);
    expect(songMotionChange(fx, DATA, EDIT, "s2", null, true)).toEqual({ patch: { songs: [] }, cuts: [] });
    expect(songMotionChange(fx, DATA, EDIT, "nope", ON(1), true)).toEqual({ patch: {}, cuts: [] });
  });

  it("a section: its cuts; a range: every section it covers and their cuts", () => {
    expect(sectionMotionChange(FULL, DATA, EDIT, "d2", ON(10), false)).toEqual({ patch: { parts: [{ t: 140, effects: { motion: ON(10) } }] }, cuts: [] });
    expect(sectionMotionChange(FULL, DATA, EDIT, "d2", ON(10), true).cuts).toEqual([150]);
    expect(sectionMotionChange(FULL, DATA, EDIT, "d2", null, true)).toEqual({ patch: { parts: [] }, cuts: [] });
    const r = rangeMotionChange(FULL, DATA, EDIT, { start: 170, end: 30 }, OFF(50), true);
    expect(r.patch.parts).toEqual([
      { t: 35, effects: { motion: OFF(50) } },
      { t: 75, effects: { motion: OFF(50) } },
      { t: 110, effects: { motion: OFF(50) } },
      { t: 140, effects: { motion: OFF(50) } },
      { t: 180, effects: { motion: OFF(50) } },
    ]);
    expect(r.cuts).toEqual([27.5, 150]);
  });
});

describe("motionQuestion: the inline question", () => {
  it("none beneath: no question", () => {
    expect(motionQuestion([])).toBeNull();
  });

  it("one item: names it and its value; Change it too / Keep X's", () => {
    expect(motionQuestion(motionBeneath(DROP2, FULL, DATA, EDIT), DROP2)).toEqual({
      text: "Cut 7 has its own Motion (custom), which wins over this.",
      change: "Change it too",
      keep: "Keep Cut 7's",
    });
    const one = fxs({ parts: [{ t: 140, effects: { motion: OFF(30) } }] });
    expect(motionQuestion(motionBeneath(DROPS, one, DATA, null), DROPS)).toEqual({
      text: "Drop 1 · Song 2 has its own Motion (off), which wins over this.",
      change: "Change it too",
      keep: "Keep Drop 1 · Song 2's",
    });
  });

  it("several of one kind: sections / cuts / songs / section types", () => {
    const cuts = { shots: [shot(120, 130, { motion: ON(5) }), shot(130, 160, { motion: ON(5) })] };
    expect(motionQuestion(motionBeneath(DROP2, fxs(), DATA, cuts), DROP2)).toEqual({ text: "2 cuts have their own Motion.", change: "Change them too", keep: "Keep theirs" });
    const secs = fxs({ parts: [{ t: 30, effects: { motion: ON(5) } }, { t: 140, effects: { motion: ON(5) } }] });
    expect(motionQuestion(motionBeneath(DROPS, secs, DATA, null), DROPS)?.text).toBe("2 sections have their own Motion.");
    const songs = fxs({ songs: [{ t: 50, motion: ON(5) }, { t: 150, motion: ON(5) }] });
    expect(motionQuestion(motionBeneath(SET, songs, DATA, null), SET)?.text).toBe("2 songs have their own Motion.");
    const kinds = fxs({ kinds: { drop: ON(5), mix: ON(5) } });
    expect(motionQuestion(motionBeneath(SET, kinds, DATA, null), SET)?.text).toBe("2 section types have their own Motion.");
  });

  it("mixed: settings below", () => {
    expect(motionQuestion(motionBeneath(SET, FULL, DATA, EDIT), SET)).toEqual({ text: "5 settings below have their own Motion.", change: "Change them too", keep: "Keep theirs" });
  });

  it("under a song a section type wins and is shared by every song: the question says so", () => {
    const kindOnly = fxs({ kinds: { drop: ON(40) } });
    expect(motionQuestion(motionBeneath(SONG2, kindOnly, DATA, null), SONG2)).toEqual({
      text: "All drops has its own Motion (custom), which wins over a song's setting.",
      change: "Change All drops too — every song",
      keep: "Keep All drops'",
    });
    expect(motionQuestion(motionBeneath(SONG2, FULL, DATA, EDIT), SONG2)).toEqual({
      text: "3 settings below have their own Motion. Section types win over a song's setting.",
      change: "Change them too — section types in every song",
      keep: "Keep theirs",
    });
  });

  it("motionValue: the preset's name, or off", () => {
    expect(motionValue(ON(25))).toBe("low");
    expect(motionValue(ON(50))).toBe("medium");
    expect(motionValue(ON(30))).toBe("custom");
    expect(motionValue(OFF(30))).toBe("off");
    expect(motionValue(ON(0))).toBe("off"); // on at 0 zooms nothing
  });
});
