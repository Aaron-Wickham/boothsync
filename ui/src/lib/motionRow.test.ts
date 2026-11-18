import { describe, expect, it } from "vitest";
import type { Shot, ShotEffect } from "../api/types";
import { motionWedges } from "./motionRow";

const ev = (over: Partial<ShotEffect> & Pick<ShotEffect, "kind" | "start" | "end">): ShotEffect => ({ amount: 0.06, scale_from: null, scale_to: null, decay_s: null, ...over });
const shot = (start: number, end: number, effects: ShotEffect[]): Shot => ({
  start, end, camera_id: "c1", recording_id: "r", locked: false, part_id: null, cut: "beat", alive: 1, flags: [], effects,
});

describe("motionWedges", () => {
  const view = { start: 0, end: 100 };
  it("one wedge per shot with Motion, its height the zoom amount over the biggest, its direction in or out", () => {
    const shots = [
      shot(0, 10, [ev({ kind: "motion", start: 0, end: 10, amount: 0.1, scale_from: 1, scale_to: 1.1 })]),
      shot(10, 20, [ev({ kind: "motion", start: 10, end: 20, amount: 0.05, scale_from: 1.05, scale_to: 1 }), ev({ kind: "flash", start: 10, end: 10.5, amount: 1 })]),
      shot(20, 30, [ev({ kind: "flash", start: 20, end: 20.5, amount: 1 })]),
    ];
    expect(motionWedges(shots, view, 1000)).toEqual([
      { key: "0", left: 0, width: 100, height: 1, dir: "in" },
      { key: "10", left: 100, width: 100, height: 0.5, dir: "out" },
    ]);
  });

  it("skips shots out of view; one at the edge keeps its whole shape (the row clips it)", () => {
    const shots = [shot(-10, 5, [ev({ kind: "motion", start: -10, end: 5, scale_from: 1, scale_to: 1.06 })]), shot(200, 210, [ev({ kind: "motion", start: 200, end: 210, scale_from: 1, scale_to: 1.06 })])];
    const w = motionWedges(shots, view, 1000);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ left: -100, width: 150 });
  });
});
