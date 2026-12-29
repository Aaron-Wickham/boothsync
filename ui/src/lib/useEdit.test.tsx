import { FX } from "./fxFixture";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EngineEvent, Shot, ShotOp } from "../api/types";

const h = vi.hoisted(() => ({ handler: null as null | ((e: unknown) => void) }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.handler = fn) }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return {
    ...real,
    // clipEdit is the real one: the clip tests stub fetch and read the URLs it asks for
    api: { getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), clipEdit: real.api.clipEdit },
  };
});
import { api, ApiError } from "../api/client";
import { quiet } from "../test/quiet";
import { useEdit } from "./useEdit";

const mocked = api as unknown as Record<"getEdit" | "generateEdit" | "patchEditSettings" | "patchShots" | "patchEffects", ReturnType<typeof vi.fn>>;

const settings = (energy: 0.5 | 1 | 2 = 1): EditSettings => ({ energy, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] });
const shot = (start: number, end: number, camera_id = "a", locked = false): Shot => ({
  start, end, camera_id, recording_id: `${camera_id}-r`, locked, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const mkEdit = (seed: number, shots: Shot[], s = settings()): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed, inputs_hash: "h", settings: s, shots,
  stats: { alive: 50, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const view = (edit: Edit | null, status: EditView["status"] = "ready"): EditView => ({
  status, edit, settings: edit?.settings ?? settings(), effects: FX, footage: {}, blocked_reason: null, warning: null,
});
const base = () => mkEdit(1, [shot(0, 10), shot(10, 20, "b")]);

async function mount(initial: EditView) {
  mocked.getEdit.mockResolvedValue(initial);
  const hook = renderHook(() => useEdit("p1"));
  await waitFor(() => expect(hook.result.current.view).not.toBeNull());
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.handler = null;
});

describe("useEdit fetching", () => {
  it("fetches on mount and refetches on project_changed, reconnect and video job events", async () => {
    await mount(view(base()));
    expect(mocked.getEdit).toHaveBeenCalledTimes(1);
    const send = (e: EngineEvent) => act(async () => void h.handler!(e));
    await send({ type: "project_changed", project_id: "other" });
    expect(mocked.getEdit).toHaveBeenCalledTimes(1);
    await send({ type: "project_changed", project_id: "p1" });
    expect(mocked.getEdit).toHaveBeenCalledTimes(2);
    await send({ type: "reconnected" });
    expect(mocked.getEdit).toHaveBeenCalledTimes(3);
    const job = (kind: string, status: string, project_id = "p1") => ({ type: "job", job: { id: "j1", kind, status, project_id } }) as unknown as EngineEvent;
    await send(job("sync", "done"));
    await send(job("video", "done", "other"));
    expect(mocked.getEdit).toHaveBeenCalledTimes(3);
    await send(job("video", "running"));
    expect(mocked.getEdit).toHaveBeenCalledTimes(4);
    await send(job("video", "running")); // a progress tick: same state
    expect(mocked.getEdit).toHaveBeenCalledTimes(4);
    await send(job("video", "done"));
    expect(mocked.getEdit).toHaveBeenCalledTimes(5);
  });

  it("keeps the last view and sets error when a GET fails", async () => {
    const hook = await mount(view(base()));
    mocked.getEdit.mockRejectedValue(new ApiError(0, "network"));
    await act(async () => void (await hook.result.current.refetch()));
    expect(hook.result.current.view?.edit?.seed).toBe(1);
    expect(hook.result.current.error?.code).toBe("network");
  });
});

describe("useEdit actions", () => {
  it("applyOps is optimistic, then takes the engine's view, and is one undo step", async () => {
    const hook = await mount(view(base()));
    let resolve!: (v: EditView) => void;
    mocked.patchShots.mockReturnValue(new Promise((r) => (resolve = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await waitFor(() => expect(hook.result.current.view?.edit?.shots[0].locked).toBe(true));
    expect(hook.result.current.view?.edit?.shots[1].locked).toBe(false);
    expect(hook.result.current.saving).toBe(true);
    expect(mocked.patchShots).toHaveBeenCalledWith("p1", [{ op: "lock", start: 0, end: 10 }]);
    const after = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]);
    await act(async () => {
      resolve(view(after));
      await done;
    });
    expect(hook.result.current.saving).toBe(false);
    expect(hook.result.current.view?.edit).toEqual(after);
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.undoLabel).toBe("Lock 1 cut");
    expect(hook.result.current.canRedo).toBe(false);
    expect(typeof hook.result.current.lastChangeAt).toBe("number");
  });

  it("rolls back on a 400 and keeps the undo stack as it was", async () => {
    const hook = await mount(view(base()));
    mocked.patchShots.mockRejectedValue(new ApiError(400, "invalid_op", "set_camera: unknown camera"));
    let ok = true;
    await act(async () => void (ok = await hook.result.current.applyOps([{ op: "set_camera", t: 5, camera_id: "zz" }])));
    expect(ok).toBe(false);
    expect(hook.result.current.view?.edit?.shots[0]).toMatchObject({ camera_id: "a", locked: false });
    expect(hook.result.current.error).toMatchObject({ status: 400, code: "invalid_op" });
    expect(hook.result.current.saving).toBe(false);
    expect(hook.result.current.canUndo).toBe(false);
  });

  it("rolls back on a network error", async () => {
    const hook = await mount(view(base()));
    mocked.patchEditSettings.mockRejectedValue(new ApiError(0, "network", "failed"));
    await act(async () => void (await hook.result.current.setSettings({ energy: 2 })));
    expect(hook.result.current.view?.settings.energy).toBe(1);
    expect(hook.result.current.view?.edit?.settings.energy).toBe(1);
    expect(hook.result.current.error?.code).toBe("network");
    expect(hook.result.current.canUndo).toBe(false);
  });

  it("a 409 no_edit rolls back and refetches", async () => {
    const hook = await mount(view(base()));
    mocked.patchShots.mockRejectedValue(new ApiError(409, "no_edit"));
    await act(async () => void (await hook.result.current.applyOps([{ op: "unlock", start: 0, end: 5 }])));
    expect(hook.result.current.error?.code).toBe("no_edit");
    await waitFor(() => expect(mocked.getEdit).toHaveBeenCalledTimes(2));
  });

  it("undo sends a restore of the earlier snapshot, redo of the later one; a new change clears redo", async () => {
    const e0 = base();
    const e1 = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]);
    const hook = await mount(view(e0));
    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));

    mocked.patchShots.mockResolvedValueOnce(view(e0));
    await act(async () => void (await hook.result.current.undo()));
    const undoOps = mocked.patchShots.mock.calls[1][1];
    expect(undoOps).toHaveLength(1);
    expect(undoOps[0].op).toBe("restore");
    expect(undoOps[0].edit.shots).toEqual(e0.shots);
    expect(undoOps[0].edit.seed).toBe(1);
    expect(undoOps[0].edit.settings).toEqual(e0.settings);
    expect(undoOps[0].edit.rerolls).toEqual([]);
    expect(hook.result.current).toMatchObject({ canUndo: false, canRedo: true, redoLabel: "Lock 1 cut", undoLabel: null });

    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.redo()));
    expect(mocked.patchShots.mock.calls[2][1][0].edit.shots).toEqual(e1.shots);
    expect(hook.result.current).toMatchObject({ canUndo: true, canRedo: false });

    mocked.patchShots.mockResolvedValueOnce(view(e0));
    await act(async () => void (await hook.result.current.undo()));
    mocked.patchShots.mockResolvedValueOnce(view(mkEdit(1, [shot(0, 10, "c"), shot(10, 20, "b")])));
    await act(async () => void (await hook.result.current.applyOps([{ op: "set_camera", t: 1, camera_id: "c" }])));
    expect(hook.result.current).toMatchObject({ canRedo: false, redoLabel: null, undoLabel: "Set camera" });
  });

  it("undoing a re-cut takes its range back too, so the next automatic update doesn't replay it", async () => {
    const e0 = base();
    const e1 = { ...mkEdit(1, [shot(0, 10, "b"), shot(10, 20, "a")]), rerolls: [{ start: 0, end: 20, seed: 7 }] };
    const hook = await mount(view(e0));
    mocked.generateEdit.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.generate({ reroll: { start: 0, end: 20 } })));
    mocked.patchShots.mockResolvedValueOnce(view(e0));
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchShots.mock.calls[0][1][0].edit.rerolls).toEqual([]);
    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.redo()));
    expect(mocked.patchShots.mock.calls[1][1][0].edit.rerolls).toEqual(e1.rerolls);
  });

  it("a failed undo leaves both stacks alone", async () => {
    const e0 = base();
    const hook = await mount(view(e0));
    mocked.patchShots.mockResolvedValueOnce(view(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")])));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    mocked.patchShots.mockRejectedValueOnce(new ApiError(400, "invalid_op", "restore: bad"));
    await act(async () => void (await hook.result.current.undo()));
    expect(hook.result.current).toMatchObject({ canUndo: true, canRedo: false });
    expect(hook.result.current.view?.edit?.shots[0].locked).toBe(true);
  });

  it("generate labels itself, sends the body, and undoes via restore", async () => {
    const e0 = base();
    const hook = await mount(view(e0));
    const e1 = mkEdit(99, [shot(0, 20, "b")]);
    mocked.generateEdit.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.generate({ reroll: "all" })));
    expect(mocked.generateEdit).toHaveBeenCalledWith("p1", { reroll: "all" });
    expect(hook.result.current.undoLabel).toBe("Re-cut all");
    mocked.generateEdit.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.generate({ reroll: { start: 0, end: 15 } })));
    expect(hook.result.current.undoLabel).toBe("Re-cut 1 cut");
    mocked.generateEdit.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.generate({ keepSeed: true })));
    expect(mocked.generateEdit).toHaveBeenLastCalledWith("p1", { keep_seed: true });
    expect(hook.result.current.undoLabel).toBe("Update cuts");

    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchShots.mock.calls[0][1][0].edit.seed).toBe(99);
  });

  it("undo of an Energy change restores the earlier edit's inputs_hash, so it stays ready", async () => {
    const e0 = { ...base(), inputs_hash: "h-energy-1" };
    const hook = await mount(view(e0));
    const e1 = { ...mkEdit(1, base().shots, settings(2)), inputs_hash: "h-energy-2" };
    mocked.patchEditSettings.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.setSettings({ energy: 2 })));
    mocked.patchShots.mockResolvedValueOnce(view(e0));
    await act(async () => void (await hook.result.current.undo()));
    const sent = mocked.patchShots.mock.calls[0][1][0].edit;
    expect(sent.inputs_hash).toBe("h-energy-1");
    expect(sent.settings.energy).toBe(1);
    expect(hook.result.current.view?.status).toBe("ready");
    // redo puts the later hash back
    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.redo()));
    expect(mocked.patchShots.mock.calls[1][1][0].edit.inputs_hash).toBe("h-energy-2");
  });

  it("undo of Update cuts restores the out-of-date edit's inputs_hash, so it is stale again", async () => {
    const old = { ...base(), inputs_hash: "h-before-nudge" };
    const hook = await mount(view(old, "stale"));
    const updated = { ...base(), inputs_hash: "h-after-nudge" };
    mocked.generateEdit.mockResolvedValueOnce(view(updated));
    await act(async () => void (await hook.result.current.generate({ keepSeed: true })));
    expect(hook.result.current.view?.status).toBe("ready");
    mocked.patchShots.mockResolvedValueOnce(view(old, "stale"));
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchShots.mock.calls[0][1][0].edit.inputs_hash).toBe("h-before-nudge");
    expect(hook.result.current.view?.status).toBe("stale");
  });

  it("the first generate (no edit before) is not undoable, and a failure keeps the old edit", async () => {
    const hook = await mount(view(null, "none"));
    mocked.generateEdit.mockResolvedValueOnce(view(base()));
    await act(async () => void (await hook.result.current.generate()));
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.view?.edit?.seed).toBe(1);
    mocked.getEdit.mockResolvedValue(view(base())); // the refetch after a 409
    mocked.generateEdit.mockRejectedValueOnce(new ApiError(409, "no_synced_camera"));
    await act(async () => void (await hook.result.current.generate({ reroll: "all" })));
    expect(hook.result.current.view?.edit?.seed).toBe(1);
    expect(hook.result.current.error?.code).toBe("no_synced_camera");
  });

  it("setSettings merges optimistically, sends immediately, and is labelled by what changed", async () => {
    const hook = await mount(view(base()));
    let resolve!: (v: EditView) => void;
    mocked.patchEditSettings.mockReturnValue(new Promise((r) => (resolve = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.setSettings({ energy: 2 })));
    await waitFor(() => expect(mocked.patchEditSettings).toHaveBeenCalledWith("p1", { energy: 2 }));
    await waitFor(() => expect(hook.result.current.view?.settings.energy).toBe(2));
    await act(async () => {
      resolve(view(mkEdit(1, base().shots, settings(2))));
      await done;
    });
    expect(hook.result.current.undoLabel).toBe("Change Energy");
  });

  it("actions run one at a time", async () => {
    const hook = await mount(view(base()));
    const order: string[] = [];
    let release!: () => void;
    mocked.patchShots.mockImplementationOnce(async () => {
      order.push("a-start");
      await new Promise<void>((r) => (release = r));
      order.push("a-end");
      return view(base());
    });
    mocked.patchShots.mockImplementationOnce(async () => {
      order.push("b-start");
      return view(base());
    });
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    act(() => {
      a = hook.result.current.applyOps([{ op: "lock", start: 0, end: 1 }]);
      b = hook.result.current.applyOps([{ op: "lock", start: 10, end: 11 }]);
    });
    await waitFor(() => expect(order).toEqual(["a-start"]));
    await act(async () => {
      release();
      await Promise.all([a, b]);
    });
    expect(order).toEqual(["a-start", "a-end", "b-start"]);
  });

  it("two un-awaited undos restore two different snapshots and move both steps", async () => {
    const e0 = base();
    const e1 = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]);
    const e2 = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "c", true)]);
    const hook = await mount(view(e0));
    mocked.patchShots.mockResolvedValueOnce(view(e1)).mockResolvedValueOnce(view(e2));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await act(async () => void (await hook.result.current.applyOps([{ op: "set_camera", t: 15, camera_id: "c" }])));
    mocked.patchShots.mockResolvedValueOnce(view(e1)).mockResolvedValueOnce(view(e0));
    await act(async () => {
      const a = hook.result.current.undo();
      const b = hook.result.current.undo();
      expect(await Promise.all([a, b])).toEqual([true, true]);
    });
    expect(mocked.patchShots.mock.calls[2][1][0].edit.shots).toEqual(e1.shots);
    expect(mocked.patchShots.mock.calls[3][1][0].edit.shots).toEqual(e0.shots);
    expect(hook.result.current).toMatchObject({ canUndo: false, canRedo: true, redoLabel: "Lock 1 cut" });
    // a third undo has nothing to restore and sends nothing
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchShots).toHaveBeenCalledTimes(4);
  });

  it("an undo queued behind an applyOps undoes that change, not an older one", async () => {
    const e0 = base();
    const e1 = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]);
    const e2 = mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "c", true)]);
    const hook = await mount(view(e0));
    mocked.patchShots.mockResolvedValueOnce(view(e1));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    let resolve!: (v: EditView) => void;
    mocked.patchShots.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    mocked.patchShots.mockResolvedValueOnce(view(e1));
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    act(() => {
      a = hook.result.current.applyOps([{ op: "set_camera", t: 15, camera_id: "c" }]);
      b = hook.result.current.undo();
    });
    await act(async () => {
      resolve(view(e2));
      await Promise.all([a, b]);
    });
    expect(mocked.patchShots.mock.calls[2][1][0].edit.shots).toEqual(e1.shots);
    expect(hook.result.current).toMatchObject({ canUndo: true, undoLabel: "Lock 1 cut", canRedo: true, redoLabel: "Set camera" });
  });
});

describe("useEdit races", () => {
  it("a GET dropped for a newer answer is asked again once the queue drains", async () => {
    const hook = await mount(view(base()));
    let late!: (v: EditView) => void;
    mocked.getEdit.mockImplementationOnce(() => new Promise((r) => (late = r)));
    mocked.getEdit.mockResolvedValue(view(mkEdit(7, base().shots)));
    await act(async () => void h.handler!({ type: "project_changed", project_id: "p1" }));
    mocked.patchShots.mockResolvedValueOnce(view(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")])));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await act(async () => void late(view(mkEdit(5, base().shots))));
    await waitFor(() => expect(hook.result.current.view?.edit?.seed).toBe(7));
    expect(mocked.getEdit).toHaveBeenCalledTimes(3);
  });

  it("a request still out when the project changes lands nowhere", async () => {
    mocked.getEdit.mockResolvedValue(view(base()));
    const hook = renderHook(({ id }) => useEdit(id), { initialProps: { id: "p1" } });
    await waitFor(() => expect(hook.result.current.view).not.toBeNull());
    let resolve!: (v: EditView) => void;
    mocked.patchShots.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await waitFor(() => expect(mocked.patchShots).toHaveBeenCalled());
    mocked.getEdit.mockResolvedValue(view(mkEdit(42, [shot(0, 5, "z")])));
    hook.rerender({ id: "p2" });
    await act(async () => {
      resolve(view(mkEdit(1, [shot(0, 10, "a", true)])));
      expect(await done).toBe(false);
    });
    await waitFor(() => expect(hook.result.current.view?.edit?.seed).toBe(42));
    expect(hook.result.current.canUndo).toBe(false);
    // a change queued for p1 behind it never runs for p2
    expect(mocked.patchShots).toHaveBeenCalledTimes(1);
  });
});

describe("useEdit effects", () => {
  const withFx = (v: EditView, motion: { on: boolean; intensity: number }): EditView => ({ ...v, effects: { ...v.effects, motion } });

  it("setEffects merges optimistically, sends the partial, and is one undo step that sends the earlier effects", async () => {
    const hook = await mount(view(base()));
    const before = hook.result.current.view!.effects;
    let resolve!: (v: EditView) => void;
    mocked.patchEffects.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.setEffects({ motion: { on: true, intensity: 80 } })));
    await waitFor(() => expect(hook.result.current.view?.effects.motion).toEqual({ on: true, intensity: 80 }));
    expect(mocked.patchEffects).toHaveBeenCalledWith("p1", { motion: { on: true, intensity: 80 } });
    await act(async () => {
      resolve(withFx(view(base()), { on: true, intensity: 80 }));
      await done;
    });
    expect(hook.result.current.undoLabel).toBe("Change motion");
    // undo: only the effects moved, so only an effects patch goes out (no shot restore), with the earlier settings
    mocked.patchEffects.mockResolvedValueOnce(view(base()));
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchEffects).toHaveBeenLastCalledWith("p1", before);
    expect(mocked.patchShots).not.toHaveBeenCalled();
    expect(hook.result.current.view?.effects.motion).toEqual(before.motion);
    expect(hook.result.current.canRedo).toBe(true);
  });

  it("rolls back a refused effects change", async () => {
    const hook = await mount(view(base()));
    mocked.patchEffects.mockRejectedValueOnce(new ApiError(400, "invalid_body", "motion.intensity: too big"));
    await act(async () => void (await hook.result.current.setEffects({ motion: { on: true, intensity: 500 } })));
    expect(hook.result.current.view?.effects.motion.intensity).toBe(50);
    expect(hook.result.current.error?.code).toBe("invalid_body");
    expect(hook.result.current.canUndo).toBe(false);
  });

  it("undo steps send only what moved: a shot change a restore, an effects change an effects patch", async () => {
    const hook = await mount(view(base()));
    mocked.patchEffects.mockResolvedValueOnce(withFx(view(base()), { on: true, intensity: 80 }));
    await act(async () => void (await hook.result.current.setEffects({ motion: { on: true, intensity: 80 } })));
    const locked = withFx(view(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")])), { on: true, intensity: 80 });
    mocked.patchShots.mockResolvedValueOnce(locked);
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    mocked.patchShots.mockClear();
    mocked.patchEffects.mockClear();
    mocked.patchShots.mockResolvedValueOnce(withFx(view(base()), { on: true, intensity: 80 }));
    await act(async () => void (await hook.result.current.undo())); // the lock: effects unchanged -> restore only
    expect(mocked.patchShots).toHaveBeenCalledTimes(1);
    expect(mocked.patchEffects).not.toHaveBeenCalled();
    mocked.patchEffects.mockResolvedValueOnce(view(base()));
    await act(async () => void (await hook.result.current.undo())); // the effects change
    expect(mocked.patchEffects).toHaveBeenCalledTimes(1);
    expect(mocked.patchShots).toHaveBeenCalledTimes(1);
  });
});

describe("useEdit two-call undo steps", () => {
  afterEach(() => mocked.getEdit.mockReset()); // the 500 test sets a persistent getEdit answer
  const fx80 = { on: true, intensity: 80 };
  const locked = () => mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]);
  const withFx = (v: EditView): EditView => ({ ...v, effects: { ...v.effects, motion: fx80 } });

  /** a step whose snapshot differs from the current view in both the effects and the cut */
  async function bothMoved() {
    const hook = await mount(view(base()));
    mocked.patchEffects.mockResolvedValueOnce(withFx(view(locked())));
    await act(async () => void (await hook.result.current.setEffects({ motion: fx80 })));
    expect(hook.result.current.view?.edit?.shots[0].locked).toBe(true);
    mocked.patchEffects.mockClear();
    return hook;
  }

  it("an undo that moves both the effects and the cut sends the effects patch, then the restore", async () => {
    const hook = await bothMoved();
    const order: string[] = [];
    mocked.patchEffects.mockImplementationOnce(async () => (order.push("effects"), view(locked())));
    mocked.patchShots.mockImplementationOnce(async () => (order.push("shots"), view(base())));
    await act(async () => void (await hook.result.current.undo()));
    expect(order).toEqual(["effects", "shots"]);
    expect(mocked.patchEffects.mock.calls[0][1].motion).toEqual({ on: true, intensity: 50 });
    expect(mocked.patchShots.mock.calls[0][1][0].op).toBe("restore");
    expect(hook.result.current.view).toEqual(view(base()));
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.canRedo).toBe(true);
  });

  it("effects patch ok, restore fails with 500: the view is read again and matches the engine; the step stays on the undo stack", async () => {
    const hook = await bothMoved();
    mocked.patchEffects.mockResolvedValueOnce(view(locked()));
    mocked.patchShots.mockRejectedValueOnce(new ApiError(500, "internal", "boom"));
    // what the engine now holds: the earlier effects, the cut as it was
    const engine = view(locked());
    mocked.getEdit.mockResolvedValue(engine);
    const gets = mocked.getEdit.mock.calls.length;
    let ok = true;
    await act(async () => void (ok = await hook.result.current.undo()));
    expect(ok).toBe(false);
    await waitFor(() => expect(mocked.getEdit.mock.calls.length).toBeGreaterThan(gets));
    await waitFor(() => expect(hook.result.current.view).toEqual(engine));
    expect(hook.result.current.error?.status).toBe(500);
    // the step is still there: undoing again only has the cut left to move, so only the restore goes out
    expect(hook.result.current.canUndo).toBe(true);
    mocked.patchEffects.mockClear();
    mocked.patchShots.mockResolvedValueOnce(view(base()));
    await act(async () => void (await hook.result.current.undo()));
    expect(mocked.patchEffects).not.toHaveBeenCalled();
    expect(hook.result.current.view).toEqual(view(base()));
  });
});

describe("useEdit: a change made from the edit as saved", () => {
  it("is built when its turn comes, so three quick ones keep every one, and a failed one is not saved by the next", async () => {
    const hook = await mount(view(base()));
    // the engine: keeps what each patch says, except the second
    let saved = view(base());
    let n = 0;
    mocked.patchEditSettings.mockImplementation(async (_id: string, patch: object) => {
      if (++n === 2) throw new ApiError(500, "io", "The drive is full.");
      saved = { ...saved, settings: { ...saved.settings, ...patch } };
      return saved;
    });
    const add = (t: number) => hook.result.current.setSettings((v) => ({ part_overrides: [...v.settings.part_overrides, { t, rate: 4 }] }), `Change ${t}`);
    await act(async () => void (await Promise.all([add(1), add(2), add(3)])));
    expect(mocked.patchEditSettings.mock.calls.map((c) => (c[1] as { part_overrides: { t: number }[] }).part_overrides.map((o) => o.t))).toEqual([[1], [1, 2], [1, 3]]);
    expect(hook.result.current.undoLabel).toBe("Change 3");
  });
});

describe("useEdit of a clip", () => {
  const clipView = (edit: Edit | null): EditView => ({ ...view(edit), clip: { id: "abc", start: 0, end: 20, seconds: 20, in_range: true } });
  let calls: { method: string; url: string; body: unknown }[] = [];
  const answers: EditView[] = [];

  beforeEach(() => {
    calls = [];
    answers.length = 0;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      const v = answers.length > 1 ? answers.shift()! : answers[0];
      return new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  async function mountClip(initial: EditView, clipId: string | null = "abc") {
    answers.push(initial);
    const hook = renderHook(({ c }) => useEdit("p1", c), { initialProps: { c: clipId } });
    await waitFor(() => expect(hook.result.current.view).not.toBeNull());
    return hook;
  }

  it("reads and changes the clip's own edit at /clips/abc/edit, never the set's", async () => {
    const hook = await mountClip(clipView(base()));
    expect(calls[0]).toMatchObject({ method: "GET", url: "/api/projects/p1/clips/abc/edit" });
    expect(hook.result.current.view?.clip).toEqual({ id: "abc", start: 0, end: 20, seconds: 20, in_range: true });

    answers[0] = clipView(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]));
    await act(async () => void (await hook.result.current.applyOps([{ op: "set_framing", t: 5, framing: { mode: "fixed", x: 0.3 } }])));
    expect(calls[1]).toEqual({
      method: "PATCH", url: "/api/projects/p1/clips/abc/edit/shots",
      body: { ops: [{ op: "set_framing", t: 5, framing: { mode: "fixed", x: 0.3 } }] },
    });
    expect(hook.result.current.undoLabel).toBe("Change Cut 1's framing");

    await act(async () => void (await hook.result.current.generate({ copy: true })));
    expect(calls[2]).toEqual({ method: "POST", url: "/api/projects/p1/clips/abc/edit/generate", body: { copy: true } });
    await act(async () => void (await hook.result.current.setSettings({ energy: 2 })));
    expect(calls[3]).toMatchObject({ method: "PATCH", url: "/api/projects/p1/clips/abc/edit/settings", body: { energy: 2 } });
    await act(async () => void (await hook.result.current.setEffects({ parts: [] })));
    expect(calls[4]).toMatchObject({ method: "PATCH", url: "/api/projects/p1/clips/abc/edit/effects", body: { parts: [] } });

    await act(async () => void (await hook.result.current.undo()));
    expect(calls).toHaveLength(6);
    expect(calls[5]).toMatchObject({ method: "PATCH", url: "/api/projects/p1/clips/abc/edit/shots", body: { ops: [{ op: "restore" }] } });
    expect(calls.every((c) => c.url.startsWith("/api/projects/p1/clips/abc/edit"))).toBe(true);
    expect(mocked.getEdit).not.toHaveBeenCalled();
    expect(mocked.patchShots).not.toHaveBeenCalled();
  });

  it("set_framing is drawn at once: the shot at t takes the framing and is locked; set_span is labelled", async () => {
    const hook = await mountClip(clipView(base()));
    let release!: (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((r) => (release = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.applyOps([{ op: "set_framing", t: 12, framing: { mode: "follow", x: 0.5 } }])));
    await waitFor(() => expect(hook.result.current.view?.edit?.shots[1]).toMatchObject({ framing: { mode: "follow", x: 0.5 }, locked: true }));
    expect(hook.result.current.view?.edit?.shots[0].framing).toBeUndefined();
    await act(async () => {
      release(new Response(JSON.stringify(clipView(base())), { status: 200 }));
      await done;
    });

    answers[0] = clipView(mkEdit(1, [shot(0, 10), shot(10, 30, "b")]));
    await act(async () => void (await hook.result.current.applyOps([{ op: "set_span", start: 0, end: 30 }])));
    expect(hook.result.current.undoLabel).toBe("Change the clip's length");
  });

  it("switching to another clip (or back to the set) starts a new view; the first clip's steps are kept, not open", async () => {
    const hook = await mountClip(clipView(base()));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    expect(hook.result.current.canUndo).toBe(true);
    const at = hook.result.current.undoAt;
    hook.rerender({ c: "def" });
    await waitFor(() => expect(calls.some((c) => c.url === "/api/projects/p1/clips/def/edit")).toBe(true));
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.parked).toEqual([{ clipId: "abc", undoAt: at, redoAt: null, undoLabel: "Lock 1 cut", redoLabel: null }]);
    mocked.getEdit.mockResolvedValue(view(base()));
    hook.rerender({ c: null });
    await waitFor(() => expect(mocked.getEdit).toHaveBeenCalledWith("p1"));
    expect(hook.result.current.parked.map((x) => x.clipId)).toEqual(["abc"]);
    hook.rerender({ c: "abc" }); // open again: its steps are its own again
    expect(hook.result.current.canUndo).toBe(true);
    expect(hook.result.current.undoAt).toBe(at);
    expect(hook.result.current.parked).toEqual([]);
    await quiet();
  });

  it("a closed clip's step reads its edit and restores it through its own routes; a fresh change ends its redo", async () => {
    const hook = await mountClip(clipView(base()));
    answers[0] = clipView(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    hook.rerender({ c: null });
    const n = calls.length;
    let ok: boolean | "half" = false;
    await act(async () => void (ok = await hook.result.current.stepParked("abc", "undo")));
    expect(ok).toBe(true);
    expect(calls.slice(n).map((c) => `${c.method} ${c.url}`)).toEqual(["GET /api/projects/p1/clips/abc/edit", "PATCH /api/projects/p1/clips/abc/edit/shots"]);
    const restore = (calls[calls.length - 1].body as { ops: ShotOp[] }).ops[0];
    expect(restore.op === "restore" && restore.edit.shots).toEqual(base().shots);
    expect(hook.result.current.parked).toEqual([expect.objectContaining({ clipId: "abc", undoAt: null, redoLabel: "Lock 1 cut" })]);
    act(() => hook.result.current.clearRedo()); // a fresh change elsewhere: one history, one redo line
    expect(hook.result.current.parked).toEqual([]);
  });
  describe("a closed clip's step that moves its Motion and its cuts, when the cuts fail", () => {
    const before = clipView(base());
    const after: EditView = { ...clipView(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")])), effects: { ...before.effects, parts: [{ t: 5, motion: null }] as never } };
    const fails = async (cuts: () => Response, putBack: () => Response) => {
      const hook = await mountClip(before);
      answers[0] = after;
      await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
      hook.rerender({ c: null });
      const n = calls.length;
      let effects = 0;
      vi.mocked(fetch).mockImplementation(async (url, init) => {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ method: init?.method ?? "GET", url: String(url), body });
        if (String(url).endsWith("/shots")) return cuts();
        if (String(url).endsWith("/effects") && ++effects === 2) return putBack();
        return new Response(JSON.stringify(after), { status: 200, headers: { "Content-Type": "application/json" } });
      });
      let ok: boolean | "half" = true;
      await act(async () => void (ok = await hook.result.current.stepParked("abc", "undo")));
      expect(hook.result.current.parked).toEqual([expect.objectContaining({ clipId: "abc", undoLabel: "Lock 1 cut" })]); // still there to try again
      return { ok, sent: calls.slice(n).filter((c) => c.method === "PATCH") };
    };
    const no = () => new Response(JSON.stringify({ code: "io", detail: "The drive is full." }), { status: 500, headers: { "Content-Type": "application/json" } });
    const yes = () => new Response(JSON.stringify(after), { status: 200, headers: { "Content-Type": "application/json" } });

    it("puts the Motion settings back: none of it is undone", async () => {
      const { ok, sent } = await fails(no, yes);
      expect(ok).toBe(false);
      expect(sent.map((c) => c.url.split("/").pop())).toEqual(["effects", "shots", "effects"]);
      expect(sent[2].body).toEqual(after.effects);
    });
    it("says half when they can't be put back", async () => {
      expect((await fails(no, no)).ok).toBe("half");
    });
  });

  it("a change queued behind another is still sent, with its undo step, when another clip is opened (U8)", async () => {
    const hook = await mountClip(clipView(base()));
    const locked = clipView(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]));
    const both = clipView(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b", true)]));
    let release!: (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(async (url, init) => {
      calls.push({ method: init?.method ?? "GET", url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Promise<Response>((r) => (release = r));
    });
    let first!: Promise<boolean>;
    let second!: Promise<boolean>;
    act(() => {
      first = hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }]);
      second = hook.result.current.applyOps([{ op: "lock", start: 10, end: 20 }], "Lock the second cut");
    });
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1));

    const other = clipView(mkEdit(9, [shot(0, 4, "z")])); // what the other clip's edit reads as
    const plain = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) =>
      String(url) === "/api/projects/p1/clips/def/edit" ? (calls.push({ method: "GET", url: String(url), body: undefined }), new Response(JSON.stringify(other), { status: 200 })) : plain(url, init),
    );
    hook.rerender({ c: "def" });
    await waitFor(() => expect(hook.result.current.view?.edit?.seed).toBe(9)); // the other clip opens without waiting for the first one's changes
    await waitFor(() => expect(calls.some((c) => c.url === "/api/projects/p1/clips/def/edit")).toBe(true));

    answers[0] = both; // the second change's answer
    await act(async () => {
      release(new Response(JSON.stringify(locked), { status: 200 }));
      expect(await first).toBe(true);
      expect(await second).toBe(true);
    });
    const patches = calls.filter((c) => c.method === "PATCH");
    expect(patches.map((c) => c.url)).toEqual(["/api/projects/p1/clips/abc/edit/shots", "/api/projects/p1/clips/abc/edit/shots"]);
    expect(patches[1].body).toEqual({ ops: [{ op: "lock", start: 10, end: 20 }] });
    // the open clip is untouched: its view and its (empty) history are its own
    expect(hook.result.current.view?.edit?.seed).toBe(9);
    expect(hook.result.current.canUndo).toBe(false);
    // both steps wait in the first clip's history, the later one on top
    expect(hook.result.current.parked).toEqual([expect.objectContaining({ clipId: "abc", undoLabel: "Lock the second cut" })]);
    hook.rerender({ c: "abc" });
    expect(hook.result.current.undoLabel).toBe("Lock the second cut");
    await waitFor(() => expect(hook.result.current.view).not.toBeNull());
    // the second step goes back to the first change's answer, not to the edit before both
    const n = calls.length;
    await act(async () => void (await hook.result.current.undo()));
    const restore = (calls[n].body as { ops: ShotOp[] }).ops[0];
    expect(restore.op === "restore" && restore.edit.shots.map((x) => x.locked)).toEqual([true, false]);
    expect(hook.result.current.undoLabel).toBe("Lock 1 cut");
  });
});

describe("useEdit and requests that run out of time (U6)", () => {
  it("a timed-out change puts the view back, says so, reads the edit again, and lets the next change through", async () => {
    const hook = await mount(view(base()));
    mocked.patchShots.mockRejectedValueOnce(new ApiError(0, "timeout", "change"));
    const after = view(mkEdit(1, [shot(0, 10), shot(10, 20, "b", true)]));
    mocked.patchShots.mockResolvedValueOnce(after);
    const gets = mocked.getEdit.mock.calls.length;
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    await act(async () => {
      a = hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }]);
      b = hook.result.current.applyOps([{ op: "lock", start: 10, end: 20 }]);
      expect(await a).toBe(false);
      expect(await b).toBe(true);
    });
    await waitFor(() => expect(hook.result.current.saving).toBe(false));
    expect(mocked.patchShots).toHaveBeenCalledTimes(2);
    expect(mocked.getEdit.mock.calls.length).toBeGreaterThan(gets); // the engine may have taken it after all
    expect(hook.result.current.undoLabel).toBe("Lock 1 cut"); // one step: the change that was saved
  });

  it("the error of a timed-out change is the one the screen shows as not saved", async () => {
    const hook = await mount(view(base()));
    mocked.patchShots.mockRejectedValueOnce(new ApiError(0, "timeout", "change"));
    mocked.getEdit.mockRejectedValue(new ApiError(0, "timeout", "read"));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    expect(hook.result.current.error).toMatchObject({ code: "timeout", detail: "change" });
    expect(hook.result.current.errorKind).toBe("change");
    expect(hook.result.current.view?.edit?.shots[0].locked).toBe(false);
  });
});

describe("useEdit and its own echo (U3)", () => {
  const changed = { type: "project_changed", project_id: "p1" } as EngineEvent;

  it("the project_changed its own change causes is not fetched again, before or after the answer", async () => {
    const hook = await mount(view(base()));
    const after = view(mkEdit(1, [shot(0, 10, "a", true), shot(10, 20, "b")]));
    // the event after the answer
    mocked.patchShots.mockResolvedValueOnce(after);
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await act(async () => void h.handler!(changed));
    expect(mocked.getEdit).toHaveBeenCalledTimes(1);
    // the event while the change is still out
    let resolve!: (v: EditView) => void;
    mocked.patchShots.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    let done!: Promise<boolean>;
    act(() => void (done = hook.result.current.applyOps([{ op: "unlock", start: 0, end: 10 }])));
    await waitFor(() => expect(mocked.patchShots).toHaveBeenCalledTimes(2));
    await act(async () => void h.handler!(changed));
    await act(async () => {
      resolve(view(base()));
      await done;
    });
    expect(mocked.getEdit).toHaveBeenCalledTimes(1);
    // a second event is someone else's change
    await act(async () => void h.handler!(changed));
    expect(mocked.getEdit).toHaveBeenCalledTimes(2);
  });

  it("a refused change owes no echo: the next project_changed is fetched", async () => {
    const hook = await mount(view(base()));
    mocked.patchShots.mockRejectedValueOnce(new ApiError(400, "invalid_op", "no"));
    await act(async () => void (await hook.result.current.applyOps([{ op: "lock", start: 0, end: 10 }])));
    await act(async () => void h.handler!(changed));
    expect(mocked.getEdit).toHaveBeenCalledTimes(2);
  });
});
