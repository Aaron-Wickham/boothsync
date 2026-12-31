import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { Aim, Shot } from "../api/types";
import { cam, media, rec, sync } from "../test/fixtures";
import { PlayheadStore } from "./playhead";
import { useCutAim } from "./useCutAim";

const { followDj, getFraming, patchFraming } = vi.hoisted(() => ({ followDj: vi.fn(), getFraming: vi.fn(), patchFraming: vi.fn() }));
vi.mock("../api/client", () => ({ api: { followDj, getFraming, patchFraming }, ApiError: class extends Error {} }));
vi.mock("./engine", () => ({ useEngineEvents: () => {} }));

const V = (yaw: number, pitch = 0, fov = 95) => ({ yaw, pitch, roll: 0, fov });
const a = cam("A", [rec("r-a", { media: [{ ...media("/x/a.mp4"), sphere: [7680, 3840] }], view: V(10) })]);
const project = { cameras: [a, cam("B", [rec("r-b")])], sync: { "r-a": sync("synced" as never), "r-b": sync("synced" as never) } };
const shot = (start: number, end: number, camera_id: string, aim?: Aim): Shot => ({ start, end, camera_id, recording_id: `r-${camera_id}`, cut: "beat", locked: false, alive: 0, flags: [], effects: [], motion: null, aim }) as unknown as Shot;

function setup(first: Shot[]) {
  const playhead = new PlayheadStore(5);
  const spies = { setAim: vi.fn(), seekTo: vi.fn((t: number) => playhead.set(t)), pause: vi.fn(), onPick: vi.fn() };
  const r = renderHook(
    ({ shots, blocked = null, edit = "" }: { shots: Shot[]; blocked?: string | null; edit?: string }) =>
      useCutAim({ projectId: "p1", project, shots, edit, program: true, aspect: 16 / 9, playhead, frame: 0.04, actions: { setAim: spies.setAim, blocked, opFail: null, saveFail: null }, seekTo: spies.seekTo, pause: spies.pause, onPick: spies.onPick, save: (_l, apply) => apply() }),
    { initialProps: { shots: first } as { shots: Shot[]; blocked?: string | null; edit?: string } },
  );
  const of = (s: Shot, all = false) => r.result.current.of(s, all)!;
  return { ...r, ...spies, playhead, of };
}
beforeEach(() => {
  vi.useRealTimers();
  followDj.mockReset().mockResolvedValue({ status: "found", progress: 1, path: { yaw: [[0, 0], [10, 40]], pitch: [[0, 0]], middle: [20, 0] } });
});

it("a drag gives the cut its own aim, saved once when the hand lets go", () => {
  const shots = [shot(0, 8, "a"), shot(8, 12, "b")];
  const t = setup(shots);
  act(() => expect(t.result.current.grab(t.of(shots[0]), true)).toEqual(V(10)));
  expect(t.pause).toHaveBeenCalled();
  expect(t.onPick).toHaveBeenCalledWith(shots[0]);
  act(() => t.result.current.show(V(30)));
  act(() => t.result.current.show(V(35)));
  expect(t.setAim).not.toHaveBeenCalled();
  expect(t.of(shots[0]).own).toEqual({ mode: "hold", view: V(35) });
  act(() => t.result.current.commit());
  expect(t.setAim.mock.calls).toEqual([[shots[0], { mode: "hold", view: V(35) }, false]]);
  // drawn until the cuts say so themselves
  const after = [shot(0, 8, "a", { mode: "hold", view: V(35) }), shots[1]];
  t.rerender({ shots: after });
  expect(t.of(after[0]).own?.view.yaw).toBe(35);
  t.rerender({ shots });
  expect(t.of(shots[0]).own).toBeNull();
});

it("a click changes nothing, and Esc puts it back", () => {
  const shots = [shot(0, 8, "a")];
  const t = setup(shots);
  act(() => void t.result.current.grab(t.of(shots[0])));
  act(() => t.result.current.commit());
  act(() => void t.result.current.grab(t.of(shots[0])));
  act(() => t.result.current.show(V(30)));
  act(() => t.result.current.cancel());
  expect(t.of(shots[0]).own).toBeNull();
  expect(t.setAim).not.toHaveBeenCalled();
});

it("a move starts where it looks now, and its end is taken in hand", () => {
  const shots = [shot(0, 8, "a")];
  const t = setup(shots);
  act(() => t.result.current.setMode(t.of(shots[0]), "move"));
  expect(t.setAim).toHaveBeenLastCalledWith(shots[0], { mode: "move", view: V(10), end: V(10) }, false);
  expect(t.playhead.get()).toBeCloseTo(7.94);
  expect(t.of(shots[0]).end).toBe("end");
  act(() => void t.result.current.grab(t.of(shots[0])));
  act(() => t.result.current.show(V(60)));
  act(() => t.result.current.commit());
  expect(t.setAim).toHaveBeenLastCalledWith(shots[0], { mode: "move", view: V(10), end: V(60) }, false);
  act(() => t.result.current.setEnd(t.of(shots[0]), "start"));
  expect(t.playhead.get()).toBe(0);
});

it("holding still again keeps what is on screen", async () => {
  const shots = [shot(0, 10, "a", { mode: "follow", view: V(20) })];
  const t = setup(shots);
  await act(async () => {});
  expect(t.of(shots[0]).follow).toBe("found");
  act(() => t.result.current.setMode(t.of(shots[0]), "hold"));
  expect(t.setAim).toHaveBeenLastCalledWith(shots[0], { mode: "hold", view: V(20) }, false);
  t.playhead.set(10);
});

it("the wheel saves once it rests, as one change", () => {
  vi.useFakeTimers();
  const shots = [shot(0, 8, "a")];
  const t = setup(shots);
  for (const fov of [70, 45]) act(() => t.result.current.step(t.of(shots[0]), (v) => ({ ...v, fov })));
  expect(t.setAim).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(500));
  expect(t.setAim.mock.calls).toEqual([[shots[0], { mode: "hold", view: V(10, 0, 45) }, false]]);
});

it("in a clip every cut of the angle goes together, and says when they differ", () => {
  const shots = [shot(0, 4, "a", { mode: "hold", view: V(50) }), shot(4, 8, "a")];
  const t = setup(shots);
  expect(t.of(shots[0], true).mixed).toBe(true);
  expect(t.of(shots[0], false).mixed).toBe(false);
  act(() => t.result.current.setOwn(t.of(shots[0], true), false));
  expect(t.setAim).toHaveBeenLastCalledWith(shots[0], null, true);
  expect(t.of(shots[0], true)).toMatchObject({ own: null, mixed: false });
});

it("nothing for a flat camera or a held frame, and nothing while the cuts can't change", () => {
  const shots = [shot(0, 4, "b"), { ...shot(4, 8, "a"), hold: 2 }, shot(8, 9, "a")];
  const t = setup(shots);
  expect(t.result.current.of(shots[0], false)).toBeNull();
  expect(t.result.current.of(shots[1], false)).toBeNull();
  expect(t.result.current.of(null, false)).toBeNull();
  t.rerender({ shots, blocked: "Reconnecting…" });
  act(() => expect(t.result.current.grab(t.of(shots[2]))).toBeNull());
  act(() => t.result.current.setOwn(t.of(shots[2]), true));
  expect(t.setAim).not.toHaveBeenCalled();
});

it("the DJ is picked on the picture, kept as a place in the whole one, and looked for again", async () => {
  getFraming.mockResolvedValue({ framing: { a: { mode: "fixed", x: 0.5, dj: [{ rec_id: "other", t: 1, x: 0, y: 0 }] } }, people: {} });
  patchFraming.mockReset().mockResolvedValue({});
  const shots = [shot(0, 8, "a", { mode: "follow", view: V(20) })];
  const t = setup(shots);
  await act(async () => {});
  expect(t.of(shots[0]).picking).toBe(false);
  act(() => t.result.current.setPicking(t.of(shots[0]), true));
  expect(t.pause).toHaveBeenCalled();
  expect(t.of(shots[0]).picking).toBe(true);
  const asked = followDj.mock.calls.length;
  await act(async () => t.result.current.pickAt(t.of(shots[0]), { x: 0.5, y: 0.5 }));
  // at 5 s they are at yaw 20, the middle of the picture then
  expect(patchFraming.mock.calls).toEqual([["p1", { a: { dj: [{ rec_id: "other", t: 1, x: 0, y: 0 }, { rec_id: "r-a@360", t: 5, x: 0.5556, y: 0.5 }] } }]]);
  expect(followDj.mock.calls.length).toBe(asked + 1);
  expect(t.of(shots[0]).picking).toBe(false);
});

it("a pick that couldn't be kept is said", async () => {
  getFraming.mockResolvedValue({ framing: {}, people: {} });
  patchFraming.mockReset().mockRejectedValue(new Error("x"));
  const shots = [shot(0, 8, "a", { mode: "follow", view: V(20) })];
  const t = setup(shots);
  await act(async () => {});
  await act(async () => t.result.current.pickAt(t.of(shots[0]), { x: 0.5, y: 0.5 }));
  expect(t.of(shots[0]).pickFail).toBeTruthy();
});

it("keys still resting are saved by the next press, and never into another edit", () => {
  vi.useFakeTimers();
  const shots = [shot(0, 8, "a")];
  const t = setup(shots);
  t.rerender({ shots, edit: "clip" });
  const nudge = () => act(() => t.result.current.step(t.of(shots[0], true), (v) => ({ ...v, yaw: v.yaw + 2 })));
  nudge();
  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" })));
  expect(t.setAim).not.toHaveBeenCalled(); // still aiming
  act(() => void window.dispatchEvent(new Event("pointerdown")));
  expect(t.setAim).toHaveBeenCalledTimes(1);
  t.rerender({ shots: [...shots], edit: "clip" });
  nudge();
  t.rerender({ shots: [shot(0, 80, "a")], edit: "" }); // the clip went by itself
  act(() => void vi.advanceTimersByTime(1000));
  expect(t.setAim).toHaveBeenCalledTimes(1);
});
