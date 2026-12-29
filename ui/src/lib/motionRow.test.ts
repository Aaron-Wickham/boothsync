// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AnalysisData, EffectivePart, EffectiveSong, PartKind, Shot, ShotEffect } from "../api/types";
import { FX } from "./fxFixture";
import { motionWedges } from "./motionRow";

const ev = (over: Partial<ShotEffect> & Pick<ShotEffect, "kind" | "start" | "end">): ShotEffect => ({ amount: 0.06, scale_from: null, scale_to: null, ...over });
const shot = (start: number, end: number, effects: ShotEffect[] = [], over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id: "c1", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects, ...over,
});
const song = (id: string, start: number, end: number): EffectiveSong => ({ id, start, end, bpm: 128, name: null });
const part = (id: string, kind: PartKind, start: number, end: number, song_id: string): EffectivePart => ({ id, kind, start, end, song_id, name: null });
// Song 1: Drop 1 0–50, Breakdown 1 50–100
const DATA = { drops: [], songs: [song("s1", 0, 100)], parts: [part("d1", "drop", 0, 50, "s1"), part("c1", "breakdown", 50, 100, "s1")] } as unknown as AnalysisData;

describe("motionWedges", () => {
  const view = { start: 0, end: 100 };

  it("one wedge per cut in view: height is the zoom over the biggest a preset reaches (High on a drop, 9%), direction in or out from the engine", () => {
    const shots = [
      shot(0, 10, [ev({ kind: "motion", start: 0, end: 10, scale_from: 1, scale_to: 1.06 })]),
      shot(50, 60, [ev({ kind: "motion", start: 50, end: 60, scale_from: 1.024, scale_to: 1 })]),
    ];
    const w = motionWedges(shots, view, 1000, FX, DATA, { shots });
    expect(w.map(({ key, left, width, height, dir }) => ({ key, left, width, height, dir }))).toEqual([
      { key: "0", left: 0, width: 100, height: 0.667, dir: "in" }, // Medium on a drop: 6% of 9%
      { key: "50", left: 500, width: 100, height: 0.267, dir: "out" }, // breakdown × 0.4: 2.4%
    ]);
  });

  it("a camera Keep sharp holds is drawn no taller than it goes, and one it holds still says so", () => {
    const shots = [shot(0, 10), shot(10, 20, [], { camera_id: "c2" })];
    const w = motionWedges(shots, view, 1000, FX, DATA, { shots }, null, { c1: 0.03, c2: 0 });
    expect(w.map((x) => x.height)).toEqual([0.333, 0]);
    expect(w[1].text).toBe("Stays still · Keep sharp");
  });

  it("says what each cut zooms and where that comes from (the ladder's words)", () => {
    const shots = [shot(0, 10), shot(10, 20, [], { motion: { on: true, intensity: 20 }, locked: true }), shot(50, 60)];
    const fx = { ...FX, kinds: { breakdown: { on: false, intensity: 50 } } };
    const w = motionWedges(shots, view, 1000, fx, DATA, { shots });
    expect(w.map((x) => [x.label, x.text, x.own])).toEqual([
      ["Cut 1", "Zoom in 6% · from Whole set", false],
      ["Cut 2", "Zoom in 2% · this cut's own", true],
      ["Cut 3", "Motion off · from All breakdowns", false],
    ]);
    expect(w[2].height).toBe(0);
  });

  it("a cut that zooms out says Zoom out; a zoom that rounds to nothing says under 1%", () => {
    const out = shot(50, 60, [ev({ kind: "motion", start: 50, end: 60, scale_from: 1.024, scale_to: 1 })]);
    expect(motionWedges([out], view, 1000, FX, DATA, { shots: [out] })[0].text).toBe("Zoom out 2% · from Whole set");
    const tiny = { ...FX, motion: { on: true, intensity: 4 } };
    expect(motionWedges([shot(0, 10)], view, 1000, tiny, DATA, { shots: [shot(0, 10)] })[0].text).toBe("Zoom in under 1% · from Whole set");
  });

  it("a section's own Motion is named as the section", () => {
    const shots = [shot(0, 10)];
    const fx = { ...FX, parts: [{ t: 25, effects: { motion: { on: true, intensity: 40 } } }] };
    expect(motionWedges(shots, view, 1000, fx, DATA, { shots })[0].text).toBe("Zoom in 5% · from Drop 1");
  });

  it("a cut with no camera has no Motion", () => {
    const shots = [shot(0, 10, [], { camera_id: null })];
    expect(motionWedges(shots, view, 1000, FX, DATA, { shots })[0]).toMatchObject({ height: 0, text: "No Motion · no camera" });
  });

  it("without the song map, heights come from the engine's Motion and there are no words", () => {
    const shots = [shot(0, 10, [ev({ kind: "motion", start: 0, end: 10, amount: 0.03, scale_from: 1, scale_to: 1.03 })]), shot(10, 20)];
    const w = motionWedges(shots, view, 1000, FX, null, { shots });
    expect(w.map((x) => [x.height, x.text])).toEqual([
      [0.333, ""],
      [0, ""],
    ]);
  });

  it("High on a drop fills the row", () => {
    const shots = [shot(0, 10)];
    expect(motionWedges(shots, view, 1000, { ...FX, motion: { on: true, intensity: 75 } }, DATA, { shots })[0].height).toBe(1);
  });

  it("each camera's zoom: Half halves the wedge, Off empties it and says so", () => {
    const shots = [shot(0, 10), shot(10, 20, [], { camera_id: "c2" })];
    const w = motionWedges(shots, view, 1000, FX, DATA, { shots }, { c1: 0.5, c2: 0 });
    expect(w.map((x) => [x.height, x.text])).toEqual([
      [0.333, "Zoom in 3% · from Whole set"],
      [0, "No zoom · camera set to Off"],
    ]);
  });

  it("a cut holding a drop past its start draws each stretch: its own zoom, then the pull-back from the drop", () => {
    const s = shot(0, 40, [
      ev({ kind: "motion", start: 0, end: 30, amount: 0.051, scale_from: 1.051, scale_to: 1 }),
      ev({ kind: "motion", start: 30, end: 40, amount: 0.06, scale_from: 1.06, scale_to: 1 }),
    ]);
    const w = motionWedges([s], view, 1000, FX, DATA, { shots: [s] })[0];
    expect(w.pieces).toEqual([
      { left: 0, width: 0.75, height: 0.567, dir: "out" },
      { left: 0.75, width: 0.25, height: 0.667, dir: "out" },
    ]);
    expect(w.text).toMatch(/ · out from the drop$/);
    expect(motionWedges([shot(0, 10)], view, 1000, FX, DATA, null)[0].pieces).toEqual([]);
  });

  it("skips cuts out of view; one at the edge keeps its whole shape (the row clips it)", () => {
    const shots = [shot(-10, 5), shot(200, 210)];
    const w = motionWedges(shots, view, 1000, FX, DATA, { shots });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ left: -100, width: 150 });
  });

  it("nothing when the track has no width", () => {
    expect(motionWedges([shot(0, 10)], view, 0, FX, DATA, null)).toEqual([]);
  });
});
