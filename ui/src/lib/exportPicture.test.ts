import { describe, expect, it } from "vitest";
import type { Shot } from "../api/types";
import type { FadePlan } from "./exportFades";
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
  it("the first cut's own recording is held back to the start, the last's on to the end", () => {
    const out = exportShots(SHOTS, [block("r1", "c1", 80, 1100), block("r2", "c2", 50, 600)], plan);
    expect(extra(out)).toEqual([
      [85, 100, "c1", "r1"],
      [550, 580, "c2", "r2"],
    ]);
    expect(out.slice(1, 4)).toEqual(SHOTS);
    const lead = out[0];
    expect(lead).toMatchObject({ effects: [], flags: [], locked: false });
  });

  it("where it has no picture: the same camera's other recordings first, then the camera with picture there, chained", () => {
    const blocks = [block("r1", "c1", 95, 1100), block("r1b", "c1", 0, 90), block("r2", "c2", 50, 560), block("r9", "c3", 400, 2000)];
    expect(extra(exportShots(SHOTS, blocks, plan))).toEqual([
      [85, 90, "c1", "r1b"], // GOPRO 1's earlier recording, though c2 runs on longer
      [90, 95, "c2", "r2"],
      [95, 100, "c1", "r1"],
      [550, 560, "c2", "r2"],
      [560, 580, "c3", "r9"], // the longest-running of what's left
    ]);
  });

  it("a stretch with no picture anywhere stays empty", () => {
    const blocks = [block("r1", "c1", 100, 1100), block("r5", "c3", 92, 99)];
    const shots = [shot(100, 300, "c1", "r1"), shot(300, 550, "c1", "r1")];
    expect(extra2(exportShots(shots, blocks, { ...plan, start: 40 }), shots)).toEqual([
      [92, 99, "c3", "r5"],
      [550, 580, "c1", "r1"],
    ]);
  });

  it("a first or last cut with no footage gets no stretch (black in Premiere)", () => {
    const shots = [shot(100, 300, "c1", null, { flags: ["no_footage"] }), shot(300, 550, null, null, { flags: ["no_footage"] })];
    expect(exportShots(shots, [block("r2", "c2", 0, 2000)], plan)).toEqual(shots);
  });

  it("no plan or no shots: the edit as it is", () => {
    expect(exportShots(SHOTS, [], null)).toBe(SHOTS);
    expect(exportShots([], [block("r2", "c2", 0, 2000)], plan)).toEqual([]);
  });
});
