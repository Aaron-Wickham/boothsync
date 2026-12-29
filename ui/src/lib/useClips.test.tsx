import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipsResult, EngineEvent } from "../api/types";

const h = vi.hoisted(() => ({ handler: null as null | ((e: unknown) => void) }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.handler = fn) }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, patchClipAudio: vi.fn(), api: { getClips: vi.fn(), patchClips: vi.fn(), patchClipCrowd: vi.fn() } };
});
import { api, ApiError, patchClipAudio } from "../api/client";
import { undoSide } from "./history";
import { nextStamp } from "./stamp";
import { useClips } from "./useClips";
import { FX } from "./fxFixture";

const mocked = api as unknown as Record<"getClips" | "patchClips" | "patchClipCrowd", ReturnType<typeof vi.fn>>;

const clip = (id: string, o: Partial<Clip> = {}): Clip => ({
  id, start: 10, end: 50, name: "Set · Drop 1", auto_name: true, source: "drop", song_id: "s1", song_label: "Set",
  drop_n: 1, bars: 24, drop_missing: false, drop_t: 20, created_at: "2026-01-01T00:00:00Z",
  seconds: 40, in_range: true, stale: false, has_edit: false, export_state: "never", fade_out_s: 2,
  edit_settings: null, effect_settings: null, last_export: null, ...o,
});
const result = (clips: Clip[], added: ClipsResult["added"] = null, existing: string | null = null): ClipsResult => ({ clips, added, existing });

async function mount(initial: Clip[]) {
  mocked.getClips.mockResolvedValue({ clips: initial });
  const hook = renderHook(() => useClips("p1"));
  await waitFor(() => expect(hook.result.current.clips).toEqual(initial));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  h.handler = null;
});

describe("useClips", () => {
  it("fetches on mount and refetches on project_changed (own project) and reconnect", async () => {
    await mount([clip("a")]);
    expect(mocked.getClips).toHaveBeenCalledTimes(1);
    const send = (e: EngineEvent) => act(async () => void h.handler!(e));
    await send({ type: "project_changed", project_id: "other" });
    expect(mocked.getClips).toHaveBeenCalledTimes(1);
    await send({ type: "project_changed", project_id: "p1" });
    await send({ type: "reconnected" });
    expect(mocked.getClips).toHaveBeenCalledTimes(3);
  });

  it("add keeps the engine's answer and reports added; undo restores the previous bank, redo the new one", async () => {
    const a = clip("a");
    const b = clip("b", { start: 100, end: 140, drop_t: 110 });
    const { result } = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a, b], "b"));
    await act(async () => void (await result.current.add({ op: "add_drop", t: 110 })));
    expect(result.current.clips.map((c) => c.id)).toEqual(["a", "b"]);
    expect(result.current.lastAdded).toBe("b");
    expect(result.current.undoLabel).toBe("Add clip");

    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchClips.mock.calls[1][1]).toEqual([
      {
        op: "restore",
        clips: [{
          id: "a", start: 10, end: 50, name: null, source: "drop", drop_t: 20, created_at: "2026-01-01T00:00:00Z", fade_out_s: 2,
          edit_settings: null, effect_settings: null, last_export: null,
        }],
      },
    ]);
    expect(result.current.clips.map((c) => c.id)).toEqual(["a"]);
    expect(result.current.canRedo).toBe(true);

    mocked.patchClips.mockResolvedValueOnce(result_([a, b]));
    await act(async () => void (await result.current.redo()));
    expect(mocked.patchClips.mock.calls[2][1][0].clips.map((c: { id: string }) => c.id)).toEqual(["a", "b"]);
    expect(result.current.clips).toHaveLength(2);
    expect(result.current.canUndo).toBe(true);
  });

  it("adding a drop that already has a clip adds nothing: existing is set, no undo step", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a], null, "a"));
    await act(async () => void (await result.current.add({ op: "add_drop", t: 20 })));
    expect(result.current.lastExisting).toBe("a");
    expect(result.current.lastAdded).toBeNull();
    expect(result.current.canUndo).toBe(false);
  });

  it("rename is drawn before the engine answers; remove drops the clip", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    let release!: (r: ClipsResult) => void;
    mocked.patchClips.mockReturnValueOnce(new Promise((res) => (release = res)));
    let p!: Promise<boolean>;
    act(() => void (p = result.current.rename("a", "Peak")));
    await waitFor(() => expect(result.current.clips[0].name).toBe("Peak")); // before the engine answers
    await act(async () => {
      release(result_([clip("a", { name: "Peak", auto_name: false })]));
      await p;
    });
    expect(result.current.undoLabel).toBe("Rename clip");

    mocked.patchClips.mockResolvedValueOnce(result_([clip("a", { name: "Peak", auto_name: false })]));
    await act(async () => void (await result.current.remove("a")));
    expect(result.current.clips).toHaveLength(1);
    mocked.patchClips.mockResolvedValueOnce(result_([]));
    await act(async () => void (await result.current.remove("a")));
    expect(result.current.clips).toHaveLength(0);
  });

  it("rolls back and says why on a 400, and the failed change is not an undo step", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    mocked.patchClips.mockRejectedValueOnce(new ApiError(400, "invalid_op", "Use a name of 1 to 80 characters."));
    let ok = true;
    await act(async () => void (ok = await result.current.rename("a", "x".repeat(81))));
    expect(ok).toBe(false);
    expect(result.current.clips).toEqual([a]);
    expect(result.current.error).toMatchObject({ status: 400, code: "invalid_op" });
    expect(result.current.canUndo).toBe(false);
    mocked.patchClips.mockResolvedValueOnce(result_([clip("a", { name: "ok", auto_name: false })]));
    await act(async () => void (await result.current.rename("a", "ok")));
    expect(result.current.error).toBeNull();
  });

  it("a 409 no_analysis refetches and keeps the reason", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    mocked.patchClips.mockRejectedValueOnce(new ApiError(409, "no_analysis", "Wait for the music analysis to finish, then try again."));
    await act(async () => void (await result.current.add({ op: "add_drop", t: 5 })));
    expect(result.current.error?.code).toBe("no_analysis");
    expect(mocked.getClips).toHaveBeenCalledTimes(2);
  });

  it("its steps interleave with the edit's in time order (one history)", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a], "a"));
    await act(async () => void (await result.current.add({ op: "add_span", start: 1, end: 9 })));
    const clipsAt = result.current.undoAt!;
    const tops = (editUndo: number | null) => ({ mapUndo: null, mapRedo: null, editUndo, editRedo: null, clipsUndo: result.current.undoAt, clipsRedo: result.current.redoAt });
    // a counter, not the clock (U9): a step made after it is stamped greater, one made before it smaller
    expect(undoSide(tops(nextStamp()))).toBe("edit"); // an edit change after the clip: undo the edit first
    expect(undoSide(tops(clipsAt - 1))).toBe("clips");
    mocked.patchClips.mockResolvedValueOnce(result_([]));
    await act(async () => void (await result.current.undo()));
    expect(result.current.undoAt).toBeNull();
    expect(result.current.redoAt).toBe(clipsAt);
    expect(undoSide(tops(nextStamp()))).toBe("edit");
    expect(undoSide(tops(null))).toBeNull();
  });
});

describe("useClips: every drop and the fade out", () => {
  it("addEveryDrop is one op and one undo step; undo restores the bank before it", async () => {
    const a = clip("a");
    const b = clip("b", { start: 100, end: 140, drop_t: 110 });
    const c = clip("c", { start: 200, end: 240, drop_t: 210 });
    const { result } = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a, b, c], ["b", "c"]));
    let ok = false;
    await act(async () => void (ok = await result.current.addEveryDrop()));
    expect(ok).toBe(true);
    expect(mocked.patchClips).toHaveBeenCalledWith("p1", [{ op: "add_every_drop" }]);
    expect(result.current.clips.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(result.current.lastOutcome().added).toEqual(["b", "c"]);
    expect(result.current.lastAdded).toBeNull(); // several were added: none is the one to select
    expect(result.current.undoLabel).toBe("Add a clip for every drop");

    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchClips.mock.calls[1][1][0].clips.map((x: { id: string }) => x.id)).toEqual(["a"]);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.redoLabel).toBe("Add a clip for every drop");
  });

  it("addEveryDrop with every drop already saved adds nothing and is no undo step", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a], []));
    await act(async () => void (await result.current.addEveryDrop()));
    expect(result.current.canUndo).toBe(false);
  });

  it("setFadeOut is drawn at once and one undo step; undo sends the earlier fade out back", async () => {
    const a = clip("a");
    const { result } = await mount([a]);
    let release!: (r: ClipsResult) => void;
    mocked.patchClips.mockReturnValueOnce(new Promise((res) => (release = res)));
    let p!: Promise<boolean>;
    act(() => void (p = result.current.setFadeOut("a", 3.5)));
    await waitFor(() => expect(result.current.clips[0].fade_out_s).toBe(3.5));
    expect(mocked.patchClips).toHaveBeenCalledWith("p1", [{ op: "set_fade_out", id: "a", seconds: 3.5 }]);
    await act(async () => {
      release(result_([clip("a", { fade_out_s: 3.5 })]));
      await p;
    });
    expect(result.current.undoLabel).toBe("Change the fade out");
    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchClips.mock.calls[1][1][0].clips[0].fade_out_s).toBe(2);
  });
});

describe("useClips: undo keeps each clip's own settings and export state", () => {
  it("undo of a rename sends a restore record carrying edit_settings, effect_settings and last_export unchanged", async () => {
    const own = {
      edit_settings: { energy: 2 as const, ratios: { c1: 60 }, part_overrides: [], kind_overrides: {}, song_overrides: [] },
      effect_settings: FX,
      last_export: { path: "/x/exports/a.xml", at: "2026-01-02T00:00:00Z", fingerprint: "ffff" },
    };
    const a = clip("a", { ...own, fade_out_s: 3.5, export_state: "current" });
    const b = clip("b", { start: 100, end: 140, drop_t: 110 });
    const { result } = await mount([a, b]);
    mocked.patchClips.mockResolvedValueOnce(result_([{ ...a, name: "Peak", auto_name: false }, b]));
    await act(async () => void (await result.current.rename("a", "Peak")));
    mocked.patchClips.mockResolvedValueOnce(result_([a, b]));
    await act(async () => void (await result.current.undo()));
    const [rec, other] = mocked.patchClips.mock.calls[1][1][0].clips;
    expect(rec).toMatchObject({ id: "a", name: null, fade_out_s: 3.5, ...own });
    expect(other).toMatchObject({ id: "b", edit_settings: null, effect_settings: null, last_export: null });

    // redo sends the renamed bank with the same settings
    mocked.patchClips.mockResolvedValueOnce(result_([{ ...a, name: "Peak", auto_name: false }, b]));
    await act(async () => void (await result.current.redo()));
    expect(mocked.patchClips.mock.calls[2][1][0].clips[0]).toMatchObject({ id: "a", name: "Peak", ...own });
  });
});

describe("useClips lastAdded / lastExisting", () => {
  const a = clip("a");
  const b = clip("b", { start: 100, end: 140, drop_t: 110 });

  async function added() {
    const hook = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce(result_([a, b], "b"));
    await act(async () => void (await hook.result.current.add({ op: "add_drop", t: 110 })));
    expect(hook.result.current.lastAdded).toBe("b");
    return hook;
  }

  it("reset after rename and after remove", async () => {
    const hook = await added();
    mocked.patchClips.mockResolvedValueOnce(result_([a, b]));
    await act(async () => void (await hook.result.current.rename("a", "Peak")));
    expect(hook.result.current.lastAdded).toBeNull();

    const h2 = await added();
    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await h2.result.current.remove("b")));
    expect(h2.result.current.lastAdded).toBeNull();
  });

  it("reset after undo and after redo, existing included", async () => {
    const hook = await added();
    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await hook.result.current.undo()));
    expect(hook.result.current.lastAdded).toBeNull();
    mocked.patchClips.mockResolvedValueOnce(result_([a, b], null, "b"));
    await act(async () => void (await hook.result.current.add({ op: "add_drop", t: 110 })));
    expect(hook.result.current.lastExisting).toBe("b");
    mocked.patchClips.mockResolvedValueOnce(result_([a, b]));
    await act(async () => void (await hook.result.current.redo()));
    expect(hook.result.current.lastExisting).toBeNull();
    expect(hook.result.current.lastAdded).toBeNull();
  });

  it("a 409 in undo or redo refetches", async () => {
    const hook = await added();
    const gets = mocked.getClips.mock.calls.length;
    mocked.patchClips.mockRejectedValueOnce(new ApiError(409, "no_analysis", "Wait for the music analysis to finish, then try again."));
    await act(async () => void (await hook.result.current.undo()));
    await waitFor(() => expect(mocked.getClips.mock.calls.length).toBe(gets + 1));
    expect(hook.result.current.error?.status).toBe(409);
    expect(hook.result.current.canUndo).toBe(true);
    mocked.patchClips.mockResolvedValueOnce(result_([a]));
    await act(async () => void (await hook.result.current.undo()));
    const gets2 = mocked.getClips.mock.calls.length;
    mocked.patchClips.mockRejectedValueOnce(new ApiError(409, "no_analysis", "x"));
    await act(async () => void (await hook.result.current.redo()));
    await waitFor(() => expect(mocked.getClips.mock.calls.length).toBe(gets2 + 1));
  });
});

// keeps the object literal in `mockResolvedValueOnce` calls short
function result_(clips: Clip[], added: ClipsResult["added"] = null, existing: string | null = null): ClipsResult {
  return result(clips, added, existing);
}

describe("useClips: the clips' crowd sound", () => {
  it("sends the sound (PA, ride, loudness) to the clip-audio route and the camera and level to the crowd route", async () => {
    mocked.getClips.mockResolvedValue({ clips: [], crowd: { camera_id: null, level: "low", custom_db: -15 } });
    const hook = renderHook(() => useClips("p1"));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    vi.mocked(patchClipAudio).mockResolvedValue({ camera_id: null, level: "low", custom_db: -15, ride: false, loudness: "youtube" });
    await act(async () => {
      expect(await hook.result.current.setCrowd({ ride: false, loudness: "youtube" })).toBe(true);
    });
    expect(patchClipAudio).toHaveBeenCalledWith("p1", { ride: false, loudness: "youtube" });
    expect(mocked.patchClipCrowd).not.toHaveBeenCalled();
    expect(hook.result.current.crowd.ride).toBe(false);
    mocked.patchClipCrowd.mockResolvedValue({ camera_id: "c1", level: "low", custom_db: -15 });
    vi.mocked(patchClipAudio).mockResolvedValue({ camera_id: "c1", level: "low", custom_db: -15, remove_pa: false });
    await act(async () => {
      await hook.result.current.setCrowd({ camera_id: "c1", remove_pa: false });
    });
    expect(mocked.patchClipCrowd).toHaveBeenLastCalledWith("p1", { camera_id: "c1" });
    expect(patchClipAudio).toHaveBeenLastCalledWith("p1", { remove_pa: false });
    expect(hook.result.current.crowd).toMatchObject({ camera_id: "c1", remove_pa: false });
  });

  it("reads it with the clips, draws a change at once and keeps the engine's answer", async () => {
    mocked.getClips.mockResolvedValue({ clips: [], crowd: { camera_id: null, level: "low", custom_db: -15 } });
    const hook = renderHook(() => useClips("p1"));
    await waitFor(() => expect(hook.result.current.crowd.level).toBe("low"));
    mocked.patchClipCrowd.mockResolvedValue({ camera_id: "c1", level: "high", custom_db: -15 });
    await act(async () => {
      expect(await hook.result.current.setCrowd({ level: "high", camera_id: "c1" })).toBe(true);
    });
    expect(mocked.patchClipCrowd).toHaveBeenCalledWith("p1", { level: "high", camera_id: "c1" });
    expect(hook.result.current.crowd).toEqual({ camera_id: "c1", level: "high", custom_db: -15 });
  });

  it("rolls back and keeps the error when the engine refuses", async () => {
    mocked.getClips.mockResolvedValue({ clips: [], crowd: { camera_id: null, level: "off", custom_db: -15 } });
    const hook = renderHook(() => useClips("p1"));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    mocked.patchClipCrowd.mockRejectedValue(new ApiError(400, "invalid_body", "Phone has no sound."));
    await act(async () => {
      expect(await hook.result.current.setCrowd({ camera_id: "c3" })).toBe(false);
    });
    expect(hook.result.current.crowd).toEqual({ camera_id: null, level: "off", custom_db: -15 });
    expect(hook.result.current.error?.code).toBe("invalid_body");
  });
});

describe("useClips crowd sound order (U13)", () => {
  it("sends crowd changes one at a time, in order, and an older answer never replaces a newer setting", async () => {
    mocked.getClips.mockResolvedValue({ clips: [], crowd: { camera_id: null, level: "off", custom_db: -15 } });
    const hook = renderHook(() => useClips("p1"));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    const release: Array<(v: unknown) => void> = [];
    mocked.patchClipCrowd.mockImplementation(() => new Promise((r) => release.push(r)));
    let a!: Promise<boolean>;
    let b!: Promise<boolean>;
    act(() => {
      a = hook.result.current.setCrowd({ level: "low" });
      b = hook.result.current.setCrowd({ level: "high" });
    });
    expect(hook.result.current.crowd.level).toBe("high");
    // one at a time: the second waits for the first
    await waitFor(() => expect(mocked.patchClipCrowd).toHaveBeenCalledTimes(1));
    expect(mocked.patchClipCrowd.mock.calls[0][1]).toEqual({ level: "low" });
    await act(async () => {
      release[0]({ camera_id: null, level: "low", custom_db: -15 });
      await a;
    });
    // the first answer is older than what is drawn: it doesn't show
    expect(hook.result.current.crowd.level).toBe("high");
    await waitFor(() => expect(mocked.patchClipCrowd).toHaveBeenCalledTimes(2));
    await act(async () => {
      release[1]({ camera_id: null, level: "high", custom_db: -15 });
      expect(await b).toBe(true);
    });
    expect(hook.result.current.crowd.level).toBe("high");
  });

  it("when the newest crowd change fails, the last setting the engine confirmed is shown", async () => {
    mocked.getClips.mockResolvedValue({ clips: [], crowd: { camera_id: null, level: "off", custom_db: -15 } });
    const hook = renderHook(() => useClips("p1"));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    mocked.patchClipCrowd.mockResolvedValueOnce({ camera_id: null, level: "low", custom_db: -15 });
    mocked.patchClipCrowd.mockRejectedValueOnce(new ApiError(0, "timeout", "change"));
    await act(async () => {
      const a = hook.result.current.setCrowd({ level: "low" });
      const b = hook.result.current.setCrowd({ level: "high" });
      expect(await a).toBe(true);
      expect(await b).toBe(false);
    });
    expect(hook.result.current.crowd.level).toBe("low");
    expect(hook.result.current.error?.code).toBe("timeout");
  });
});

describe("useClips and its own echo (U3)", () => {
  it("doesn't fetch the bank again for the project_changed its own change caused", async () => {
    const a = clip("a");
    const hook = await mount([a]);
    mocked.patchClips.mockResolvedValueOnce({ clips: [{ ...a, name: "New" }], added: null, existing: null });
    await act(async () => void (await hook.result.current.rename("a", "New")));
    await act(async () => void h.handler!({ type: "project_changed", project_id: "p1" }));
    expect(mocked.getClips).toHaveBeenCalledTimes(1);
    await act(async () => void h.handler!({ type: "project_changed", project_id: "p1" }));
    expect(mocked.getClips).toHaveBeenCalledTimes(2);
  });

  it("a read that arrives during an undo is asked for again after it", async () => {
    const { result } = await mount([clip("a")]);
    mocked.patchClips.mockResolvedValueOnce(result_([clip("a", { name: "x" })]));
    await act(async () => void (await result.current.rename("a", "x")));
    let answer!: (r: ClipsResult) => void;
    mocked.patchClips.mockReturnValueOnce(new Promise<ClipsResult>((r) => (answer = r)));
    let undone!: Promise<boolean>;
    act(() => void (undone = result.current.undo()));
    await act(async () => void (await result.current.refetch()));
    const n = mocked.getClips.mock.calls.length;
    await act(async () => {
      answer(result_([clip("a")]));
      await undone;
    });
    expect(mocked.getClips).toHaveBeenCalledTimes(n + 1);
  });

  it("crowd: when the second request fails, what the first one saved stays on screen", async () => {
    const { result } = await mount([clip("a")]);
    mocked.patchClipCrowd.mockResolvedValueOnce({ camera_id: "c1", level: "low", custom_db: -15 });
    vi.mocked(patchClipAudio).mockRejectedValueOnce(new ApiError(500, "io", "The drive is full."));
    await act(async () => void expect(await result.current.setCrowd({ camera_id: "c1", level: "low", ride: true })).toBe(false));
    expect(result.current.crowd).toMatchObject({ camera_id: "c1", level: "low" });
    expect(result.current.crowd.ride).toBeUndefined();
  });
});

it("a read asked before a crowd change doesn't put the old level back", async () => {
  const crowd = (level: string) => ({ camera_id: null, level, custom_db: -15 });
  mocked.getClips.mockResolvedValue({ clips: [], crowd: crowd("off") });
  const { result } = renderHook(() => useClips("p1"));
  await waitFor(() => expect(result.current.status).toBe("ready"));
  let late!: (r: unknown) => void;
  mocked.getClips.mockReturnValueOnce(new Promise((r) => (late = r)));
  act(() => void result.current.refetch());
  await act(async () => {});
  mocked.patchClipCrowd.mockResolvedValueOnce(crowd("high"));
  await act(async () => void (await result.current.setCrowd({ level: "high" })));
  await act(async () => late({ clips: [clip("a")], crowd: crowd("off") }));
  expect(result.current.clips).toHaveLength(1); // the clips it read are taken
  expect(result.current.crowd.level).toBe("high");
  // and a later refusal goes back to what the engine took, not to the old read
  mocked.patchClipCrowd.mockRejectedValueOnce(new ApiError(500, "io", ""));
  await act(async () => void (await result.current.setCrowd({ level: "low" })));
  expect(result.current.crowd.level).toBe("high");
});
