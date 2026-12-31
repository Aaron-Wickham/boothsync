import { describe, expect, it } from "vitest";
import type { Aim, Shot } from "../api/types";
import { cam, media, rec, sync } from "../test/fixtures";
import { aimAt, draftCovers, followBase, followed, followsIn, looksOf, movedView, through, wideOf, withView, type Path360, type Paths } from "./aim";
import { applyOpsOptimistic } from "./edit";
import type { LooksAt } from "./liveColour";
import { lookAt } from "./sphere";

const V = (yaw: number, pitch = 0, fov = 95, roll = 0) => ({ yaw, pitch, roll, fov });
const PATH: Path360 = { yaw: [[0, 150], [10, 190], [20, 170]], pitch: [[0, -5], [20, 5]], middle: [170, 0] };
// worked out by the engine (sphere_follow.py Path360.turned, aim.py moved): both must look the same way
const TURNED: [ReturnType<typeof V>, [number, number][]][] = [
  [V(165, 3), [[145, -2], [165, 0.5], [180, 4.25], [165, 8]]],
  [V(0), [[150, -5], [170, -2.5], [-175, 1.25], [170, 5]]],
  [V(-175, -10, 45), [[150, -5], [170, -2.5], [-175, 1.25], [170, 5]]],
];
const MOVE: Aim = { mode: "move", view: V(170), end: V(-150, 20, 45, 10) };
const apart = (a: number, b: number) => Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

const sphere = { ...media("/x/a.mp4"), sphere: [7680, 3840] as [number, number] };
const lens = (id: string, over = {}) => rec(id, { media: [sphere], view: V(10), ...over });
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot =>
  ({ start, end, camera_id, recording_id: `r-${camera_id}`, cut: "beat", locked: false, alive: 0, flags: [], effects: [], motion: null, ...over }) as Shot;
const none: Paths = () => ({ status: "finding", path: null });

describe("where a cut looks", () => {
  it.each(TURNED)("%j follows as the engine does", (view, want) => {
    [-1, 5, 12.5, 30].forEach((t, i) => {
      const v = followed(PATH, view, t);
      expect(apart(v.yaw, want[i][0])).toBeLessThan(0.001);
      expect(v.pitch).toBeCloseTo(want[i][1], 3);
    });
  });

  it("moves as the engine does, the short way round", () => {
    const want = [[170, 0, 0, 95], [176.25, 3.125, 1.5625, 87.1875], [-170, 10, 5, 70], [-150, 20, 10, 45], [-150, 20, 10, 45]];
    [0, 0.25, 0.5, 1, 2].forEach((u, i) => {
      const v = movedView(MOVE, u);
      [v.yaw, v.pitch, v.roll, v.fov].forEach((x, k) => expect(x).toBeCloseTo(want[i][k], 4));
    });
  });

  it("a picture dragged while it follows shows what the hand left, and keeps the DJ in it", () => {
    const at5 = followed(PATH, V(165, 3), 5);
    const saved = through(PATH, V(165, 3), 5, (v) => ({ ...v, yaw: v.yaw + 10 }));
    expect(apart(followed(PATH, saved, 5).yaw, at5.yaw + 10)).toBeLessThan(0.02);
    const far = followBase(PATH, V(20), 5);
    expect(apart(far.yaw, 170)).toBeLessThan(32);
    // what is saved is what shows: the engine doesn't turn it to the DJ again
    expect(followed(PATH, far, 10).yaw).not.toBeCloseTo(followed(PATH, V(170), 10).yaw, 0);
  });

  it("holds still while nobody was found", () => {
    expect(aimAt({ mode: "follow", view: V(30) }, null, 5, 0, 10)).toEqual(V(30));
  });

  it("a view in an upright clip is the middle of the 16:9 one drawn for it", () => {
    const view = V(40, 10, 95);
    const wide = wideOf(view, 9 / 16);
    const w = (9 / 16) ** 2;
    for (const [x, y] of [[0, 0], [1, 0.5], [0.3, 1]]) {
      const [a, b] = [lookAt(view, 9 / 16, x, y), lookAt(wide, 16 / 9, 0.5 + (x - 0.5) * w, y)];
      expect(a[0]).toBeCloseTo(b[0], 3);
      expect(a[1]).toBeCloseTo(b[1], 3);
    }
  });

  it("changing one end of a move leaves the other", () => {
    expect(withView(MOVE, "end", V(5))).toEqual({ mode: "move", view: V(170), end: V(5) });
    expect(withView(MOVE, "start", V(5))).toEqual({ mode: "move", view: V(5), end: MOVE.end });
    expect(withView({ mode: "hold", view: V(1) }, "end", V(5))).toEqual({ mode: "hold", view: V(5) });
  });
});

describe("the program", () => {
  const a = cam("A", [lens("r-a")]);
  const flat = cam("B", [rec("r-b")]);
  const shots = [shot(0, 4, "a"), shot(4, 8, "a", { aim: MOVE }), shot(8, 12, "b"), shot(12, 16, "a", { aim: { mode: "hold", view: V(77) } })];
  const base = { sync: { "r-a": { ...sync("synced" as never), offset_s: 100 }, "r-b": sync("synced" as never) }, shots, paths: none, aspect: 16 / 9 };

  it("shows each cut its own way and the angle's everywhere else", () => {
    let now = 0;
    const look = looksOf({ ...base, clock: () => now }, a, a.recordings[0]) as LooksAt;
    expect(look(-100).yaw).toBe(10);
    now = 6;
    expect(look(6 - 100).yaw).toBeCloseTo(-170, 4);
    expect(look.cut!()).toBe(shots[1]);
    now = 13;
    expect(look(-87).yaw).toBe(77);
  });

  it("needs nothing for a flat camera, and no clock for an angle that only holds still", () => {
    expect(looksOf({ ...base, clock: null }, flat, flat.recordings[0])).toBeNull();
    expect(looksOf({ ...base, shots: [], clock: null }, a, a.recordings[0])).toEqual(V(10));
  });

  it("shows what is under the hand, all through the cut", () => {
    const look = looksOf({ ...base, clock: () => 5, draft: { shot: shots[1], all: false, aim: MOVE, shows: V(3) } }, a, a.recordings[0]) as LooksAt;
    expect(look(-95).yaw).toBe(3);
  });

  it("a change to every cut of an angle covers no other camera's and no held frame", () => {
    const held = shot(16, 18, "a", { hold: 3 });
    const all = [...shots, held];
    const d = { shot: shots[0], all: true, aim: null };
    expect(all.filter((s) => draftCovers(all, d, s))).toEqual([shots[0], shots[1], shots[3]]);
    expect(all.filter((s) => draftCovers(all, { ...d, all: false }, s))).toEqual([shots[0]]);
  });

  it("asks once for each view that follows", () => {
    const f = { ...a, follow: true };
    const own: Aim = { mode: "follow", view: V(50) };
    expect(followsIn([f, flat], [shot(0, 1, "a", { aim: own }), shot(1, 2, "a", { aim: own }), shot(2, 3, "b", { aim: own })])).toEqual([
      { recId: "r-a", view: V(10) },
      { recId: "r-a", view: V(50) },
    ]);
  });
});

it("an aimed cut is drawn at once: the whole of it, or every cut of the angle", () => {
  const shots = [shot(0, 4, "a"), shot(4, 6, "a", { cut: "continue" }), shot(6, 8, "b"), shot(8, 9, "a")];
  const view = { edit: { shots, settings: {} }, settings: {} } as never;
  const aim: Aim = { mode: "hold", view: V(1) };
  const aims = (all?: boolean, to: Aim | null = aim) => applyOpsOptimistic(view, [{ op: "set_aim", t: 5, aim: to, all }]).edit!.shots.map((s) => !!s.aim && s.locked);
  expect(aims()).toEqual([true, true, false, false]);
  expect(aims(true)).toEqual([true, true, false, true]);
  expect(aims(true, null)).toEqual([false, false, false, false]);
});
