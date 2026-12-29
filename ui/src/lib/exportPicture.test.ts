// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Shot } from "../api/types";
import type { FadePlan } from "./exportFades";
import { effectFrame } from "./effects";
import { exportShots, type PictureBlock } from "./exportPicture";

const shot = (start: number, end: number, camera_id: string | null, recording_id: string | null, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id, locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
const block = (recId: string, cameraId: string, start: number, end: number): PictureBlock => ({ recId, cameraId, start, end });
const plan: FadePlan = { start: 85, end: 580, musicStart: 100, musicEnd: 565, picture: 1, room: 1, cross: 2 };
const SHOTS = [shot(100, 300, "c1", "r1"), shot(300, 500, "c2", "r2"), shot(500, 550, "c2", "r2")];
/** what the stretched parts show: [start, end, camera, recording] */
const extra2 = (out: Shot[], given: Shot[]) => out.filter((s) => !given.includes(s)).map((s) => [s.start, s.end, s.camera_id, s.recording_id]);
const extra = (out: Shot[]) => extra2(out, SHOTS);

describe("exportShots: the picture Premiere gets before the first cut and after the last (engine full_set.py)", () => {
  it("the first cut itself is stretched back to the start on its own recording, the last on to the end", () => {
    const out = exportShots(SHOTS, [block("r1", "c1", 80, 1100), block("r2", "c2", 50, 600)], plan);
    expect(out).toHaveLength(3);
    expect(out[0]).toEqual({ ...SHOTS[0], start: 85 });
    expect(out[1]).toBe(SHOTS[1]);
    expect(out[2]).toEqual({ ...SHOTS[2], end: 580 });
  });

  it("a stretched cut keeps its Motion over the whole stretch: the same sizes as the engine's Scale keys", () => {
    // engine test_stretched_first_and_last_cut_motion_ramps_from_their_own_picture, same numbers:
    // GOPRO 1 has picture [92, 405]; GOPRO 2 stands in for [85, 92] and [405, 415]
    const zoomIn = { kind: "motion" as const, start: 100, end: 200, amount: 0.12, scale_from: 1, scale_to: 1.12 };
    const zoomOut = { kind: "motion" as const, start: 200, end: 400, amount: 0.1, scale_from: 1.1, scale_to: 1 };
    const shots = [shot(100, 200, "c1", "r1", { effects: [zoomIn] }), shot(200, 400, "c1", "r1", { effects: [zoomOut] })];
    const out = exportShots(shots, [block("r1", "c1", 92, 405), block("r2", "c2", 0, 1000)], { ...plan, start: 85, end: 415 });
    expect(out.map((s) => [s.start, s.end, s.recording_id])).toEqual([
      [85, 92, "r2"],
      [92, 200, "r1"],
      [200, 405, "r1"],
      [405, 415, "r2"],
    ]);
    expect(out[0].effects).toEqual([]);
    expect(out[3].effects).toEqual([]);
    expect(out[1].effects).toEqual([{ ...zoomIn, start: 92 }]);
    expect(out[2].effects).toEqual([{ ...zoomOut, end: 405 }]);
    // the engine's keys: 100 % at 92 and 112 % at 200's last frame, 110 % at 200 and 100 % at 405's;
    // Premiere's straight line meets the app's eased curve at both ends and half way
    const scale = (i: number, t: number) => effectFrame(out[i], t).scale;
    expect(scale(1, 92)).toBeCloseTo(1, 6);
    expect(scale(1, 146)).toBeCloseTo(1.06, 6);
    expect(scale(1, 200)).toBeCloseTo(1.12, 6);
    expect(scale(2, 200)).toBeCloseTo(1.1, 6);
    expect(scale(2, 302.5)).toBeCloseTo(1.05, 6);
    expect(scale(2, 405)).toBeCloseTo(1, 6);
  });

  it("where it has no picture: the same camera's other recordings first, then the camera with picture there, chained", () => {
    const blocks = [block("r1", "c1", 95, 1100), block("r1b", "c1", 0, 90), block("r2", "c2", 50, 560), block("r9", "c3", 400, 2000)];
    expect(extra(exportShots(SHOTS, blocks, plan))).toEqual([
      [85, 90, "c1", "r1b"], // GOPRO 1's earlier recording, though c2 runs on longer
      [90, 95, "c2", "r2"],
      [95, 300, "c1", "r1"], // the first cut, from where its own recording has picture
      [500, 560, "c2", "r2"],
      [560, 580, "c3", "r9"], // the longest-running of what's left
    ]);
  });

  it("a stretch with no picture anywhere stays empty", () => {
    const blocks = [block("r1", "c1", 100, 1100), block("r5", "c3", 92, 99)];
    const shots = [shot(100, 300, "c1", "r1"), shot(300, 550, "c1", "r1")];
    expect(extra2(exportShots(shots, blocks, { ...plan, start: 40 }), shots)).toEqual([
      [92, 99, "c3", "r5"],
      [300, 580, "c1", "r1"],
    ]);
  });

  it("a first or last cut with no footage stays black; another camera with picture takes the stretch (engine too)", () => {
    const shots = [shot(100, 300, "c1", null, { flags: ["no_footage"] }), shot(300, 550, null, null, { flags: ["no_footage"] })];
    const out = exportShots(shots, [block("r2", "c2", 0, 2000)], plan);
    expect(out.slice(1, 3)).toEqual(shots);
    expect(extra2(out, shots)).toEqual([
      [85, 100, "c2", "r2"],
      [550, 580, "c2", "r2"],
    ]);
  });

  it("no plan or no shots: the edit as it is", () => {
    expect(exportShots(SHOTS, [], null)).toBe(SHOTS);
    expect(exportShots([], [block("r2", "c2", 0, 2000)], plan)).toEqual([]);
  });
});
