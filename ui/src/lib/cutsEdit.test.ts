// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AnalysisData, EditSettings, EffectiveDrop, EffectivePart, EffectiveSong, PartKind } from "../api/types";
import { beneathQuestion, energyPatch, kindPatch, partsPatch, rangePatch, reachable, reachReason, setMixPatch, songPatch, storedRate } from "./cutsEdit";
import { effectiveMix, effectiveRate, overridesBeneath } from "./ladder";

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
const settings = (over: Partial<EditSettings> = {}): EditSettings => ({ energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [], ...over });
const apply = (s: EditSettings, p: Partial<EditSettings>): EditSettings => ({ ...s, ...p });

describe("new song and section overrides are keyed inside the item, not at its start", () => {
  it("a song's rate stays with the song when its start boundary moves later", () => {
    const s = settings();
    const set = apply(s, songPatch(s, DATA, "s2", { rate: 16 }, false));
    expect(set.song_overrides).toEqual([{ t: 150, rate: 16 }]);
    // the Drops step moves the Song 1/2 boundary 4s later
    const moved = { ...DATA, songs: [song("s1", 0, 104), song("s2", 104, 200)] } as unknown as AnalysisData;
    expect(effectiveRate({ kind: "song", songId: "s2" }, set, moved).beats).toBe(16);
    expect(effectiveRate({ kind: "song", songId: "s1" }, set, moved).beats).not.toBe(16);
  });

  it("a section's override is keyed at its midpoint", () => {
    expect(partsPatch(settings(), [{ start: 20, end: 50 }], { rate: 4 }).part_overrides).toEqual([{ t: 35, rate: 4 }]);
  });
});

describe("storedRate and what Energy can reach", () => {
  it("undoes Energy so the kind shows the beats picked", () => {
    expect(storedRate(8, 1)).toBe(8);
    expect(storedRate(4, 2)).toBe(8);
    expect(storedRate(8, 0.5)).toBe(4);
  });

  it("Faster reaches 2–16, Calmer 4–32, each with the reason the panel shows", () => {
    expect(reachable(2)).toEqual({ min: 2, max: 16 });
    expect(reachable(0.5)).toEqual({ min: 4, max: 32 });
    expect(reachable(1)).toEqual({ min: 2, max: 32 });
    expect(reachReason(2)).toBe("Faster energy tops out at every 16 beats. Set Energy to Normal for 32.");
    expect(reachReason(0.5)).toBe("Calmer energy starts at every 4 beats. Set Energy to Normal for 2.");
    expect(reachReason(1)).toBeNull();
  });
});

describe("kind patches", () => {
  it("sets a kind's rate; Keep theirs leaves the sections; Change them too clears them", () => {
    const s = settings({ part_overrides: [{ t: 20, rate: 4 }, { t: 120, ratios: { a: 1 } }] });
    const keep = kindPatch(s, DATA, "drop", { rate: 16 }, false);
    expect(keep).toEqual({ kind_overrides: { drop: { rate: 16 } } });
    const cover = kindPatch(s, DATA, "drop", { rate: 16 }, true);
    expect(cover.kind_overrides).toEqual({ drop: { rate: 16 } });
    expect(cover.part_overrides).toEqual([{ t: 120, ratios: { a: 1 } }]);
    // every drop now follows the kind
    const after = apply(s, cover);
    expect(effectiveRate({ kind: "section", partId: "d1" }, after, DATA).beats).toBe(16);
  });

  it("a build ramp replaces a rate; Reset clears both and drops the entry", () => {
    const s = settings({ kind_overrides: { build: { rate: 8 } } });
    expect(kindPatch(s, DATA, "build", { ramp: [8, 2] }, false).kind_overrides).toEqual({ build: { ramp: [8, 2] } });
    expect(kindPatch(s, DATA, "build", { rate: null, ramp: null }, false).kind_overrides).toEqual({});
  });

  it("stores the picked beats divided back by Energy", () => {
    const s = settings({ energy: 2 });
    expect(kindPatch(s, DATA, "drop", { rate: 4 }, false).kind_overrides).toEqual({ drop: { rate: 8 } });
    expect(effectiveRate({ kind: "kind", part: "drop" }, apply(s, kindPatch(s, DATA, "drop", { rate: 4 }, false)), DATA).beats).toBe(4);
  });
});

describe("song patches", () => {
  it("sets a song's rate; Change them too clears its sections and the section types in it, in every song", () => {
    const s = settings({ kind_overrides: { drop: { rate: 4, ratios: { a: 1 } }, breakdown: { rate: 32 } }, part_overrides: [{ t: 100, rate: 2 }, { t: 20, rate: 2 }] });
    const keep = songPatch(s, DATA, "s2", { rate: 16 }, false);
    expect(keep).toEqual({ song_overrides: [{ t: 150, rate: 16 }] });
    const p = songPatch(s, DATA, "s2", { rate: 16 }, true);
    // no pins: the drop kind's rate goes (its mix stays), breakdown isn't in Song 2; Song 2's build loses its own rate
    expect(p.kind_overrides).toEqual({ drop: { ratios: { a: 1 } }, breakdown: { rate: 32 } });
    expect(p.part_overrides).toEqual([{ t: 20, rate: 2 }]);
    const cover = apply(s, p);
    expect(effectiveRate({ kind: "section", partId: "b2" }, cover, DATA).beats).toBe(16);
    expect(effectiveRate({ kind: "section", partId: "d2" }, cover, DATA).beats).toBe(16);
    expect(effectiveRate({ kind: "section", partId: "d1" }, cover, DATA).beats).toBe(2);
  });

  it("Auto clears the song's rate", () => {
    const s = settings({ song_overrides: [{ t: 100, rate: 16, ratios: { a: 1 } }] });
    expect(songPatch(s, DATA, "s2", { rate: null }, false)).toEqual({ song_overrides: [{ t: 100, ratios: { a: 1 } }] });
  });
});

describe("whole set patches", () => {
  it("camera mix: Change them too clears every kind, song and section mix", () => {
    const s = settings({ kind_overrides: { drop: { rate: 4, ratios: { a: 1 } } }, song_overrides: [{ t: 0, ratios: { a: 2 } }], part_overrides: [{ t: 50, ratios: { a: 3 } }] });
    const p = setMixPatch(s, DATA, { a: 60, b: 40 }, true);
    expect(p).toEqual({ ratios: { a: 60, b: 40 }, kind_overrides: { drop: { rate: 4 } }, song_overrides: [], part_overrides: [] });
    expect(effectiveMix({ kind: "section", partId: "g1" }, apply(s, p), DATA).ratios).toEqual({ a: 60, b: 40 });
    expect(setMixPatch(s, DATA, { a: 60 }, false)).toEqual({ ratios: { a: 60 } });
  });

  it("Energy: Change them too clears the sections' own rates (kinds and songs follow Energy)", () => {
    const s = settings({ part_overrides: [{ t: 20, rate: 4, ratios: { a: 1 } }] });
    expect(energyPatch(s, DATA, 2, true)).toEqual({ energy: 2, part_overrides: [{ t: 20, ratios: { a: 1 } }] });
    expect(energyPatch(s, DATA, 2, false)).toEqual({ energy: 2 });
  });
});

describe("range patches", () => {
  it("writes to every covered section in one patch", () => {
    const s = settings({ part_overrides: [{ t: 25, ratios: { a: 1 } }] });
    const p = rangePatch(s, DATA, { start: 30, end: 110 }, { rate: 4 });
    expect(p.part_overrides).toEqual([{ t: 25, rate: 4, ratios: { a: 1 } }, { t: 75, rate: 4 }, { t: 110, rate: 4 }]);
    expect(rangePatch(apply(s, p), DATA, { start: 30, end: 110 }, { rate: null }).part_overrides).toEqual([{ t: 25, ratios: { a: 1 } }]);
  });
});

describe("beneathQuestion", () => {
  it("one: names it, its value and Keep {name}'s; several: counts them", () => {
    const s = settings({ part_overrides: [{ t: 120, rate: 4 }] });
    const one = beneathQuestion(overridesBeneath({ kind: "kind", part: "drop" }, s, DATA, "rate"), s, DATA, "rate");
    expect(one).toEqual({ text: "Drop 1 · Song 2 has its own setting (every 4 beats).", change: "Change it too", keep: "Keep Drop 1 · Song 2's" });
    const s2 = settings({ part_overrides: [{ t: 120, rate: 4 }, { t: 20, rate: 2 }] });
    const many = beneathQuestion(overridesBeneath({ kind: "kind", part: "drop" }, s2, DATA, "rate"), s2, DATA, "rate");
    expect(many).toEqual({ text: "2 sections have their own setting.", change: "Change them too", keep: "Keep theirs" });
  });

  it("a kind beneath a song says it wins and that changing it changes every song", () => {
    const s = settings({ kind_overrides: { drop: { ratios: { a: 60, b: 40 } } } });
    const at = { kind: "song" as const, songId: "s1" };
    const q = beneathQuestion(overridesBeneath(at, s, DATA, "ratios"), s, DATA, "ratios", at);
    expect(q).toEqual({ text: "All drops have their own setting (60 / 40), which wins over a song's setting.", change: "Change all drops too, in every song", keep: "Keep theirs" });
  });
});
