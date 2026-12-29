// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Shot } from "../api/types";
import { cam, media, project, rec, sync } from "../test/fixtures";
import { cropAt, onAir, previewRecordings, previewShots, proxyTime } from "./clipPreview";

const shot = (start: number, end: number, r: string): Shot => ({ start, end, camera_id: r === "r1" ? "c1" : "c2", recording_id: r, locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [] });
const withProxy = (id: string) => rec(id, { proxy_path: `/x/${id}.mp4`, media: [{ ...media(`/x/${id}.mov`), duration_s: 900, width: 1920, height: 1080 }] });
const p = project({
  cameras: [cam("Cam 1", [withProxy("r1")], "c1"), cam("Cam 2", [withProxy("r2"), rec("r3", { proxy_path: null })], "c2")],
  sync: { r1: { ...sync("ok", 0.97), offset_s: 100 }, r2: { ...sync("ok", 0.97), offset_s: 0 } },
});
const clip = { start: 200, end: 240 };
const cuts = [shot(100, 210, "r1"), shot(215, 230, "r2"), shot(230, 300, "r1")];

describe("a clip playing on its card", () => {
  it("plays the cuts inside it that have a preview file", () => {
    expect(previewShots(p, [...cuts, shot(210, 215, "r3"), shot(400, 500, "r1")], clip)).toEqual(cuts);
    expect(previewRecordings(cuts)).toEqual(["r1", "r2"]);
  });
  it("skips a gap, and starts again at the end", () => {
    expect(onAir(cuts, clip, 205)).toEqual({ shot: cuts[0], t: 205 });
    expect(onAir(cuts, clip, 212)).toEqual({ shot: cuts[1], t: 215 });
    expect(onAir(cuts, clip, 240)).toEqual({ shot: cuts[0], t: 200 });
    expect(onAir([], clip, 200)).toBeNull();
  });
  it("reads the file at the master time less where the recording sits", () => {
    expect(proxyTime(p, cuts[0], 205)).toBeCloseTo(105);
  });
  it("crops where the camera's framing says, 0 to 1 across", () => {
    const at = (x: number) => cropAt({ project: p, shot: cuts[0], clip, fps: 30, t: 205, framing: { c1: { mode: "fixed", x } }, people: null });
    expect(at(0.5)).toBeCloseTo(0.5);
    expect(at(0)).toBe(0);
    expect(at(1)).toBe(1);
  });
});
