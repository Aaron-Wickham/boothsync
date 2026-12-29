// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ExportView } from "../api/types";
import {
  CROSSFADE_CURVE,
  fadePlan,
  fadeRamps,
  handleChip,
  handleLabel,
  masterGain,
  moveBy,
  pictureOpacity,
  previewView,
  riseCurve,
  roomGain,
  secondsFromTime,
  type FadePlan,
} from "./exportFades";

/** The engine's test_outro_mirrors_intro: music 0.4 .. 1884.33, 15 s each side, fades 1 / 1 / 2 s. */
const plan: FadePlan = { start: -14.6, end: 1899.33, musicStart: 0.4, musicEnd: 1884.33, picture: 1, room: 1, cross: 2 };
const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);

const view = (o: Partial<ExportView> = {}): ExportView => ({
  status: "ready",
  blocked_reason: null,
  settings: { lead_s: 15, tail_s: 15, room_camera_id: null, crowd_level: "off", crowd_custom_db: -15, picture_fade_s: 1, room_fade_s: 1, crossfade_s: 2 },
  effective: { lead_s: 15, tail_s: 15, start: -14.6, end: 1899.33, lead_clamped: false, tail_clamped: false },
  limits: { lead_min: 1, lead_max: 40, tail_min: 1, tail_max: 30 },
  music: [0.4, 1884.33],
  cameras: [],
  room_camera_id: null,
  last_export: null,
  chapters: null,
  done: false,
  crowd: null,
  colour: { on: false, reference_id: null, cameras: [] },
  ...o,
});

describe("the fade curves (engine/src/boothsync/export/fades.py)", () => {
  it("rise runs 0 -> 1, clamped, rising; equal power keeps the power, equal gain the gain", () => {
    expect(CROSSFADE_CURVE).toBe("equal_power");
    for (const c of ["equal_power", "equal_gain"] as const) {
      close(riseCurve(0, c), 0);
      close(riseCurve(1, c), 1);
      expect(riseCurve(-1, c)).toBe(0);
      expect(riseCurve(2, c)).toBe(1);
      for (let i = 1; i <= 10; i++) expect(riseCurve(i / 10, c)).toBeGreaterThan(riseCurve((i - 1) / 10, c));
    }
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      close(riseCurve(u, "equal_power") ** 2 + riseCurve(1 - u, "equal_power") ** 2, 1);
      close(riseCurve(u, "equal_gain") + riseCurve(1 - u, "equal_gain"), 1);
    }
    close(riseCurve(0.5, "equal_power"), Math.SQRT1_2);
  });

  it("the outro mirrors the intro (test_outro_mirrors_intro: S = -14.6, M0 = 0.4, M1 = 1884.33, E = 1899.33)", () => {
    for (let d = 0; d <= 3.001; d += 0.25) {
      close(roomGain(plan.start + d, plan), roomGain(plan.end - d, plan));
      close(pictureOpacity(plan.start + d, plan), pictureOpacity(plan.end - d, plan));
      close(masterGain(plan.musicStart + d, plan), masterGain(plan.musicEnd - d, plan));
    }
  });

  it("room full until the music, master silent before it; nothing outside the handles", () => {
    close(roomGain(plan.musicStart - 0.01, plan), 1);
    close(masterGain(plan.musicStart, plan), 0);
    expect(masterGain(plan.musicStart - 5, plan)).toBe(0);
    expect(roomGain(plan.start - 1, plan)).toBe(0);
    expect(pictureOpacity(plan.start - 1, plan)).toBe(0);
    expect(pictureOpacity(plan.end + 1, plan)).toBe(0);
    close(pictureOpacity(plan.start + 0.5, plan), Math.SQRT1_2);
    close(pictureOpacity(1000, plan), 1);
  });

  it("the sum of power stays 1 through both crossfades", () => {
    for (let i = 0; i <= 40; i++) {
      const a = plan.musicStart + (plan.cross * i) / 40;
      close(roomGain(a, plan) ** 2 + masterGain(a, plan) ** 2, 1);
      const b = plan.musicEnd - plan.cross + (plan.cross * i) / 40;
      close(roomGain(b, plan) ** 2 + masterGain(b, plan) ** 2, 1);
    }
  });

  it("unequal fades use their own lengths", () => {
    const p: FadePlan = { start: 85, end: 415, musicStart: 100, musicEnd: 400, picture: 2, room: 1, cross: 3 };
    close(pictureOpacity(87, p), 1);
    expect(pictureOpacity(86, p)).toBeLessThan(1);
    close(roomGain(86, p), 1);
    close(masterGain(103, p), 1);
    expect(masterGain(102, p)).toBeLessThan(1);
  });
});

describe("the plan and its ramps", () => {
  it("is made from the view's effective start and end, the music and the fade lengths", () => {
    expect(fadePlan(view())).toEqual(plan);
    expect(fadePlan(view({ effective: null }))).toBeNull();
    expect(fadePlan(view({ music: null }))).toBeNull();
    expect(fadePlan(null)).toBeNull();
  });

  it("ramps: where the picture and the master rise and fall", () => {
    const r = fadeRamps(plan);
    const same = (got: [number, number][], want: [number, number][]) => {
      expect(got).toHaveLength(want.length);
      got.forEach(([a, b], i) => {
        close(a, want[i][0]);
        close(b, want[i][1]);
      });
    };
    same(r.picture, [
      [-14.6, -13.6],
      [1898.33, 1899.33],
    ]);
    expect(Object.keys(r).sort()).toEqual(["master", "picture"]); // the room's ramps sit on these: nothing more to draw
    same(r.master, [
      [0.4, 2.4],
      [1882.33, 1884.33],
    ]);
  });

  it("Show the start / Show the end: [S - 10, M0 + 20] and [M1 - 20, E + 10]", () => {
    const start = previewView("intro", plan);
    close(start.start, -24.6);
    close(start.end, 20.4);
    const end = previewView("outro", plan);
    close(end.start, 1864.33);
    close(end.end, 1909.33);
  });
});

describe("the handles' words and steps", () => {
  it("names a handle from the music", () => {
    expect(handleLabel("start", 15)).toBe("Start: 15 s before the music. Use arrow keys to move.");
    expect(handleLabel("end", 1)).toBe("End: 1 s after the music. Use arrow keys to move.");
    expect(handleChip("start", 15)).toBe("Start · 15 s before");
    expect(handleChip("end", 12)).toBe("End · 12 s after");
  });

  it("a dragged time snaps to whole seconds from the music, within the limits", () => {
    const lim = view().limits!;
    expect(secondsFromTime("start", -9.7, plan, lim)).toBe(10); // 0.4 - -9.7 = 10.1
    expect(secondsFromTime("start", -100, plan, lim)).toBe(40);
    expect(secondsFromTime("start", 5, plan, lim)).toBe(1);
    expect(secondsFromTime("end", 1884.33 + 7.6, plan, lim)).toBe(8);
    expect(secondsFromTime("end", 3000, plan, lim)).toBe(30);
  });

  it("keys: the start moves left for more lead; clamped to the limits", () => {
    const lim = view().limits!;
    expect(moveBy("start", 15, -1, lim)).toBe(16); // ← on Start: one second earlier
    expect(moveBy("start", 15, 5, lim)).toBe(10); // ⇧→ on Start
    expect(moveBy("end", 15, 1, lim)).toBe(16); // → on End
    expect(moveBy("end", 15, -5, lim)).toBe(10);
    expect(moveBy("start", 38, -5, lim)).toBe(40);
    expect(moveBy("end", 3, -5, lim)).toBe(1);
  });
});
