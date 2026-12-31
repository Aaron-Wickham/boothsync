import { describe, expect, it } from "vitest";
import { cam, media, project, rec } from "../test/fixtures";
import { AHEAD, anglesOf, cameraName, canBe360, dragged, is360, lookAt, nudged, outline, placeOn, realCameras, stillKey, viewKey, widthOf, seenFrom360, withWidth, zoomed } from "./sphere";
import { playsOriginal } from "./originalPlayer";

// worked out by the engine (media/sphere.py look_at, a 1920 × 1080 frame): both must look the same way
const ENGINE: [[number, number, number, number], number, number, [number, number]][] = [
  [[0, 0, 0, 95], 0.1, 0.1, [-41.122, 20.301]],
  [[0, 0, 0, 95], 0.9, 0.2, [41.122, 15.507]],
  [[70, 20, 0, 70], 0.5, 0.5, [70, 20]],
  [[70, 20, 0, 70], 0.1, 0.1, [36.046, 32.466]],
  [[170, -40, 0, 70], 0.9, 0.2, [-158.607, -23.238]],
  [[-120, 30, -25, 110], 0.1, 0.1, [-178.017, 20.829]],
  [[-120, 30, -25, 110], 0.9, 0.2, [-56.028, 54.474]],
];
const v = (yaw: number, pitch = 0, fov = 95, roll = 0) => ({ yaw, pitch, roll, fov });
const lens = (id: string, over = {}) => rec(id, { media: [{ ...media(`/x/${id}.mp4`), sphere: [7680, 3840] as [number, number] }], ...over });

describe("a view of a sphere", () => {
  it.each(ENGINE)("%j at %d, %d looks where the engine says", ([yaw, pitch, roll, fov], x, y, [lon, lat]) => {
    const [a, b] = lookAt({ yaw, pitch, roll, fov }, 16 / 9, x, y);
    expect(a).toBeCloseTo(lon, 1);
    expect(b).toBeCloseTo(lat, 1);
  });

  it("dragged to the right it looks left, and what was under the pointer comes along", () => {
    const to = dragged(AHEAD, 16 / 9, 0.25, 0);
    expect(to.yaw).toBeLessThan(0);
    const [lon] = lookAt(to, 16 / 9, 0.75, 0.5);
    expect(Math.abs(lon)).toBeLessThan(4);
  });

  it("turns on past the seam behind it, and never over the top", () => {
    expect(nudged(v(178), 5, 0).yaw).toBe(-177);
    expect(nudged(v(0, 80), 0, 50).pitch).toBe(85);
  });

  it("Width goes one step at a time and stops at the ends", () => {
    expect(widthOf(v(0, 0, 95))).toBe("wide");
    expect(widthOf(zoomed(v(0, 0, 95), -1))).toBe("medium");
    expect(widthOf(zoomed(v(0, 0, 45), -1))).toBe("close");
    expect(widthOf(zoomed(v(0, 0, 120), 1))).toBe("extra");
    expect(withWidth(v(30, 10), "close")).toEqual(v(30, 10, 45));
  });

  it("its frame on the strip is drawn on both sides when it crosses the seam", () => {
    const xs = [...outline(v(180), 16 / 9).matchAll(/[ML](-?[\d.]+) /g)].map((m) => Number(m[1]));
    expect(xs.some((x) => x > 0 && x < 45)).toBe(true);
    expect(xs.some((x) => x > 315 && x < 360)).toBe(true);
    expect(outline(v(0, 85), 16 / 9)).not.toContain("NaN");
  });
});

describe("which cameras are angles", () => {
  const lead = { ...cam("DJ", [lens("a")], "c1"), source: "Insta360" };
  const other = { ...cam("Crowd", [lens("b", { angle_of: "a", view: v(180) })], "c2"), angle_of: "c1" };
  const flat = cam("Booth", [rec("r")], "c3");
  const p = project({ cameras: [lead, other, flat] });

  it("counts a 360 camera once, under its own name", () => {
    expect(realCameras(p).map((c) => cameraName(c))).toEqual(["Insta360", "Booth"]);
    expect(anglesOf(p.cameras, "c1").map((c) => c.label)).toEqual(["DJ", "Crowd"]);
    const without = project({ cameras: [flat] });
    expect(realCameras(without)).toBe(without.cameras);
  });

  it("knows a 360 one, and files that could be", () => {
    expect([is360(lead), is360(flat)]).toEqual([true, false]);
    const wide = cam("Wide", [rec("w", { media: [{ ...media("/x/w.mp4"), width: 5760, height: 2880 }] })]);
    expect([canBe360(wide), canBe360(flat), canBe360(cam("New", []))]).toEqual([true, false, false]);
    // a 360 camera's own file is never anything else, and has nothing to show before its preview
    const lens = { xi: null, fx: 0.7, fy: 0.7, cx: 0.5, cy: 0.5, k: [0, 0, 0, 0, 0], p: [0, 0], turn: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
    const own = rec("i", { proxy_path: null, media: [{ ...media("/x/i.insv"), sphere: [7680, 3840], lenses: { kind: "tracks", order: [1, 0], side: 3840, pair: [lens, lens] } }] });
    expect([canBe360(cam("Insta360", [own])), seenFrom360(own), playsOriginal(own)]).toEqual([false, false, false]);
  });

  it("a still's address changes with where the angle looks, and not for a flat camera", () => {
    expect(stillKey(other.recordings[0], "warm")).toBe(`warm@${viewKey(v(180))}`);
    expect(stillKey(flat.recordings[0], "warm")).toBe("warm");
    expect(stillKey(flat.recordings[0], null)).toBeNull();
  });
});

it("placeOn is lookAt the other way", () => {
  const view = { yaw: 170, pitch: -20, roll: 12, fov: 95 };
  for (const [x, y] of [[0.5, 0.5], [0.1, 0.9], [0.95, 0.2]]) {
    const at = placeOn(view, 16 / 9, ...lookAt(view, 16 / 9, x, y))!;
    expect(at[0]).toBeCloseTo(x, 6);
    expect(at[1]).toBeCloseTo(y, 6);
  }
  expect(placeOn(view, 16 / 9, -10, 20)).toBeNull();
});
