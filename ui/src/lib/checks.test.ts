import { describe, expect, it } from "vitest";
import type { AnalysisData, EditView, EffectiveDrop, EffectiveSong, Project, Shot } from "../api/types";
import { afterAnswer, findChecks, isChecked, placeFlags, type Check, type CheckSources } from "./checks";
import type { LaneInfo } from "./timeline";

const drop = (t: number, over: Partial<EffectiveDrop> = {}) => ({ id: "d", t, anchor_t: t, bar: 1, confidence: "high", kind: "full", visible: true, source: "auto", promoted: false, confirmed: false, off_downbeat: false, ...over }) as EffectiveDrop;
const song = (start: number, end: number, name: string | null = null) => ({ id: "s", start, end, name, bpm: 120 }) as EffectiveSong;
const map = (drops: EffectiveDrop[], songs: EffectiveSong[] = [song(0, 600, "A")]) => ({ drops, songs, parts: [], overrides: {}, grid: { beats: Array.from({ length: 1200 }, (_, i) => ({ t: i / 2 })), tempo: [[0, 120]] }, grid_stats: { music_start: 10 } }) as unknown as AnalysisData;
const shot = (start: number, end: number, over: Partial<Shot> = {}) => ({ start, end, camera_id: "c1", flags: [], effects: [], locked: false, cut: "beat", ...over }) as unknown as Shot;
const edit = (shots: Shot[], over: object = {}) => ({ edit: { shots }, effects: {}, motion: null, ...over }) as unknown as EditView;
const project = { cameras: [{ id: "c1", label: "GOPRO 1" }, { id: "c2", label: "POCKET 3" }] } as unknown as Project;
const find = (over: Partial<CheckSources>) => findChecks({ project, data: null, edit: null, flat: [], ownFiles: new Set(), lanes: [], ...over });
const said = (over: Partial<CheckSources>) => find(over).map((c) => [c.t, c.text]);

describe("findChecks", () => {
  it("asks about the drops BoothSync isn't sure of, never one the user added or made", () => {
    const a = map([drop(50), drop(100, { confidence: "low" }), drop(200, { confidence: "low", source: "user" }), drop(300, { confidence: "low", promoted: true }), drop(400, { confidence: "low", visible: false })]);
    expect(said({ data: a })).toEqual([[100, "Drop 2 may not be a drop"]]);
  });
  it("asks about a drop right beside another, once", () => {
    expect(said({ data: map([drop(100), drop(102), drop(200)]) })).toEqual([[102, "Drop 2 may not be a drop"]]);
    expect(said({ data: map([drop(100), drop(102, { source: "user" })]) })).toEqual([[100, "Drop 1 may not be a drop"]]);
  });
  it("a short song with no name, and which one it would join", () => {
    const got = find({ data: map([], [song(0, 13), song(13, 200), song(200, 205, "ID"), song(205, 206)]) });
    expect(got.map((c) => [c.text, c.kind === "song" && c.into])).toEqual([["Song 1 has no name and lasts 13 seconds", 1], ["Song 4 has no name and lasts 1 second", 2]]);
    expect(find({ data: map([], [song(0, 13)]) })).toMatchObject([{ into: null }]);
  });
  it("only long cuts held through an unclear beat; a camera's next file is the same cut, a locked one is left alone", () => {
    const held = { flags: ["held_unsure"] as Shot["flags"] };
    const shots = [shot(0, 4, held), shot(4, 12), shot(12, 15, held), shot(15, 19, { cut: "continue" }), shot(19, 30, { ...held, locked: true })];
    expect(find({ edit: edit(shots) })).toMatchObject([{ kind: "cut", t: 12, end: 19 }]);
  });
  it("color by camera, and nothing for a camera that is gone", () => {
    const flat = [{ camera_id: "c1", color: "blue", t: 30 }, { camera_id: "gone", color: "red", t: 1 }];
    expect(find({ flat, ownFiles: new Set(["c1"]) })).toMatchObject([{ text: "GOPRO 1 loses detail in strong blue light", ownFile: true, t: 30 }]);
  });
  it("a soft zoom once a camera, only with Keep the picture sharp off", () => {
    const fx = (to: number) => ({ effects: [{ scale_from: 1, scale_to: to }] }) as Partial<Shot>;
    const shots = [shot(0, 2, fx(1.1)), shot(2, 4, fx(1.3)), shot(4, 6, fx(1.4))];
    const motion = { cameras: [{ id: "c1", motion_pct: 100, sharp_zoom_pct: 4 }] };
    expect(find({ edit: edit(shots, { effects: { keep_sharp: false }, motion }) })).toMatchObject([{ kind: "zoom", t: 2 }]);
    expect(find({ edit: edit(shots, { effects: { keep_sharp: true }, motion }) })).toEqual([]);
  });
  it("a file that found no place: after the one before it, else at the music's start; not while it syncs", () => {
    const rec = (id: string) => ({ id });
    const lane = (recs: string[], blocks: object[], status: Record<string, string>) => ({ camera: { id: "c2", label: "POCKET 3", recordings: recs.map(rec) }, blocks, unsynced: Object.keys(status).map(rec), unsyncedStatus: status }) as unknown as LaneInfo;
    const own = (l: LaneInfo) => ({ ...l, unsynced: l.camera.recordings.filter((r) => r.id in l.unsyncedStatus) });
    expect(said({ data: map([]), lanes: [own(lane(["a", "b"], [{ recId: "a", start: 0, end: 90 }], { b: "manual_required" }))] })).toEqual([[90, "POCKET 3 is not synced from here"]]);
    expect(said({ data: map([]), lanes: [own(lane(["a"], [], { a: "failed" }))] })).toEqual([[10, "POCKET 3 is not synced"]]);
    expect(said({ lanes: [own(lane(["a"], [], { a: "running" }))] })).toEqual([]);
  });
});

describe("an event's set", () => {
  it("leaves its neighbours' minutes alone, and a song that began there shows where the set starts", () => {
    const held = { flags: ["held_unsure"] as Shot["flags"] };
    const data = { ...map([], [song(290, 310), song(310, 600, "A")]), zero_s: 300, music_span: [300, 600] } as AnalysisData;
    const shots = [shot(100, 120, held), shot(290, 300, held), shot(400, 420, held), shot(600, 640, held)];
    expect(find({ data, edit: edit(shots) }).map((c) => [c.kind, c.t])).toEqual([["song", 300], ["cut", 400]]);
    expect(find({ data: { ...data, zero_s: null }, edit: edit(shots) })).toHaveLength(5);
  });
});

describe("the list", () => {
  const c = (t: number, key = `cut:${t}`) => ({ kind: "cut", key, t, text: "x", shot: { start: t, end: t + 6 } }) as Check;
  it("a drop is checked by its yes, the rest by It's fine", () => {
    expect(isChecked({ kind: "drop", key: "k", t: 1, text: "", drop: drop(1, { confirmed: true }) }, new Set())).toBe(true);
    expect(isChecked(c(1), new Set())).toBe(false);
    expect(isChecked(c(1), new Set(["cut:1"]))).toBe(true);
  });
  it("flags near each other are one, ones at the ends stay whole, ones out of view are left out", () => {
    const flags = placeFlags([c(0), c(50), c(51), c(100), c(130)], { start: 0, end: 100 }, 1000);
    expect(flags.map((f) => [f.x, f.items.length])).toEqual([[10, 1], [500, 2], [990, 1]]);
    expect(placeFlags([c(0)], { start: 0, end: 100 }, 0)).toEqual([]);
  });
  it("an answer goes on to the next, at the end to the one before", () => {
    const list = [c(1), c(2), c(3)];
    expect([afterAnswer(list, "cut:1")?.t, afterAnswer(list, "cut:3")?.t, afterAnswer([c(1)], "cut:1"), afterAnswer(list, "no")]).toEqual([2, 2, null, null]);
  });
});
