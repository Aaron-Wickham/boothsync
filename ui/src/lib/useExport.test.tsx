import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, ExportSettings, ExportView } from "../api/types";
import { EXPORT_SETTINGS, EXPORT_VIEW } from "../test/fixtures";

const h = vi.hoisted(() => ({ handler: null as null | ((e: unknown) => void) }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.handler = fn) }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { getExport: vi.fn(), patchExport: vi.fn(), exportPremiere: vi.fn(), patchColour: vi.fn(), revealExport: vi.fn() } };
});
import { api, ApiError } from "../api/client";
import { redoSide, undoSide } from "./history";
import { LOAD_TRIES, useExport } from "./useExport";

const mocked = api as unknown as Record<"getExport" | "patchExport" | "exportPremiere" | "patchColour", ReturnType<typeof vi.fn>>;

const settings = (o: Partial<ExportSettings> = {}): ExportSettings => ({
  ...EXPORT_SETTINGS, lead_s: 5, tail_s: 5, room_camera_id: "c1", crowd_level: "off", crowd_custom_db: -15, picture_fade_s: 1, room_fade_s: 2, crossfade_s: 1, ...o,
});
const view = (s: ExportSettings, o: Partial<ExportView> = {}): ExportView => ({
  ...EXPORT_VIEW, status: "ready", blocked_reason: null, settings: s, effective: null, limits: null, music: [10, 200], cameras: [], room_camera_id: s.room_camera_id,
  last_export: null, done: false, chapters: null, crowd: null, colour: { on: false, reference_id: null, cameras: [] }, ...o,
});

async function mount(initial: ExportView) {
  mocked.getExport.mockResolvedValue(initial);
  const hook = renderHook(() => useExport("p1"));
  await waitFor(() => expect(hook.result.current.view).toEqual(initial));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.handler = null;
});

describe("useExport", () => {
  it("fetches on mount and refetches on project_changed (own project) and reconnect", async () => {
    await mount(view(settings()));
    expect(mocked.getExport).toHaveBeenCalledTimes(1);
    const send = (e: EngineEvent) => act(async () => void h.handler!(e));
    await send({ type: "project_changed", project_id: "other" });
    expect(mocked.getExport).toHaveBeenCalledTimes(1);
    await send({ type: "project_changed", project_id: "p1" });
    await send({ type: "reconnected" });
    expect(mocked.getExport).toHaveBeenCalledTimes(3);
  });

  it("a read that runs out of time is asked again quietly, still loading; a real failure is one at once", async () => {
    mocked.getExport.mockRejectedValueOnce(new ApiError(0, "timeout", "")).mockResolvedValue(view(settings()));
    const slow = renderHook(() => useExport("p1"));
    await waitFor(() => expect(slow.result.current.status).toBe("ready"));
    expect(slow.result.current.error).toBeNull();
    expect(mocked.getExport).toHaveBeenCalledTimes(2);
    slow.unmount();
    mocked.getExport.mockReset().mockRejectedValue(new ApiError(500, "http_500", "boom"));
    const broken = renderHook(() => useExport("p1"));
    await waitFor(() => expect(broken.result.current.status).toBe("failed"));
    expect(mocked.getExport).toHaveBeenCalledTimes(1);
    broken.unmount();
    // an engine that never answers is a failure in the end, with Try again
    mocked.getExport.mockReset().mockRejectedValue(new ApiError(0, "timeout", ""));
    const hung = renderHook(() => useExport("p1"));
    await waitFor(() => expect(hung.result.current.status).toBe("failed"));
    expect(mocked.getExport).toHaveBeenCalledTimes(LOAD_TRIES);
  });

  it("off the Export step: fetches once for the ✓, refetches on a change only while that ✓ shows, and again on entering the step", async () => {
    mocked.getExport.mockResolvedValue(view(settings()));
    const hook = renderHook(({ active }) => useExport("p1", active), { initialProps: { active: false } });
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    expect(mocked.getExport).toHaveBeenCalledTimes(1);
    const send = (e: EngineEvent) => act(async () => void h.handler!(e));
    // not done: a change can't make it done off the step (that takes an export), so no rebuild is asked for
    await send({ type: "project_changed", project_id: "p1" });
    await send({ type: "reconnected" });
    expect(mocked.getExport).toHaveBeenCalledTimes(1);
    // entering the step reads it again
    hook.rerender({ active: true });
    await waitFor(() => expect(mocked.getExport).toHaveBeenCalledTimes(2));
    await send({ type: "project_changed", project_id: "p1" });
    expect(mocked.getExport).toHaveBeenCalledTimes(3);
    // leaving it with the ✓ showing: the next change checks whether the export still matches
    mocked.getExport.mockResolvedValue(view(settings(), { done: true, last_export: { path: "/e/a.xml", at: "x", fingerprint: "f" } }));
    await send({ type: "project_changed", project_id: "p1" });
    await waitFor(() => expect(hook.result.current.view?.done).toBe(true));
    hook.rerender({ active: false });
    mocked.getExport.mockResolvedValue(view(settings(), { done: false, last_export: { path: "/e/a.xml", at: "x", fingerprint: "f" } }));
    await send({ type: "project_changed", project_id: "p1" });
    await waitFor(() => expect(hook.result.current.view?.done).toBe(false));
    const n = mocked.getExport.mock.calls.length;
    await send({ type: "project_changed", project_id: "p1" });
    expect(mocked.getExport).toHaveBeenCalledTimes(n);
  });

  it("patch keeps the engine's answer; undo sends the previous settings back, redo the new ones", async () => {
    const a = view(settings());
    const b = view(settings({ lead_s: 12 }));
    const { result } = await mount(a);
    mocked.patchExport.mockResolvedValueOnce(b);
    await act(async () => void (await result.current.patch({ lead_s: 12 })));
    expect(mocked.patchExport).toHaveBeenLastCalledWith("p1", { lead_s: 12 });
    expect(result.current.view).toEqual(b);
    expect(result.current.tops.undoAt).not.toBeNull();
    expect(result.current.tops.redoAt).toBeNull();

    mocked.patchExport.mockResolvedValueOnce(a);
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchExport).toHaveBeenLastCalledWith("p1", settings());
    expect(result.current.view).toEqual(a);
    expect(result.current.tops.undoAt).toBeNull();
    expect(result.current.tops.redoAt).not.toBeNull();

    mocked.patchExport.mockResolvedValueOnce(b);
    await act(async () => void (await result.current.redo()));
    expect(mocked.patchExport).toHaveBeenLastCalledWith("p1", settings({ lead_s: 12 }));
    expect(result.current.view).toEqual(b);
    expect(result.current.tops.redoAt).toBeNull();
  });

  it("steps are stamped for the one history: a later step is undone first, a new patch ends its own redo line", async () => {
    const { result } = await mount(view(settings()));
    mocked.patchExport.mockResolvedValueOnce(view(settings({ lead_s: 6 })));
    await act(async () => void (await result.current.patch({ lead_s: 6 })));
    const first = result.current.tops.undoAt!;
    await new Promise((r) => setTimeout(r, 5));
    mocked.patchExport.mockResolvedValueOnce(view(settings({ lead_s: 6, tail_s: 7 })));
    await act(async () => void (await result.current.patch({ tail_s: 7 })));
    expect(result.current.tops.undoAt!).toBeGreaterThan(first);
    expect(undoSide({ mapUndo: first + 1, mapRedo: null, editUndo: null, editRedo: null, exportUndo: result.current.tops.undoAt, exportRedo: null })).toBe("export");

    mocked.patchExport.mockResolvedValueOnce(view(settings({ lead_s: 6 })));
    await act(async () => void (await result.current.undo()));
    expect(result.current.tops.redoAt).not.toBeNull();
    mocked.patchExport.mockResolvedValueOnce(view(settings({ lead_s: 9 })));
    await act(async () => void (await result.current.patch({ lead_s: 9 })));
    expect(result.current.tops.redoAt).toBeNull();
  });

  it("clearRedo drops the redo steps (a change was made elsewhere)", async () => {
    const { result } = await mount(view(settings()));
    mocked.patchExport.mockResolvedValueOnce(view(settings({ lead_s: 6 })));
    await act(async () => void (await result.current.patch({ lead_s: 6 })));
    mocked.patchExport.mockResolvedValueOnce(view(settings()));
    await act(async () => void (await result.current.undo()));
    expect(redoSide({ mapUndo: null, mapRedo: null, editUndo: null, editRedo: null, exportUndo: null, exportRedo: result.current.tops.redoAt })).toBe("export");
    act(() => result.current.clearRedo());
    expect(result.current.tops.redoAt).toBeNull();
  });

  it("a refused patch keeps the settings, records no step and reports the error", async () => {
    const a = view(settings());
    const { result } = await mount(a);
    mocked.patchExport.mockRejectedValueOnce(new ApiError(400, "no_sound", "no sound"));
    let ok = true;
    await act(async () => void (ok = await result.current.patch({ room_camera_id: "c2" })));
    expect(ok).toBe(false);
    expect(result.current.view).toEqual(a);
    expect(result.current.error?.code).toBe("no_sound");
    expect(result.current.tops.undoAt).toBeNull();
  });

  it("a patch that changes nothing is not an undo step", async () => {
    const a = view(settings());
    const { result } = await mount(a);
    mocked.patchExport.mockResolvedValueOnce(a);
    await act(async () => void (await result.current.patch({ lead_s: 5 })));
    expect(result.current.tops.undoAt).toBeNull();
  });

  it("exportNow resolves with the path and warnings and reads the view again; a refusal rejects", async () => {
    const { result } = await mount(view(settings()));
    mocked.exportPremiere.mockResolvedValueOnce({ path: "/x/a.prproj", warnings: ["w"] });
    mocked.getExport.mockResolvedValue(view(settings(), { done: true }));
    let out: unknown;
    await act(async () => void (out = await result.current.exportNow()));
    expect(out).toEqual({ path: "/x/a.prproj", warnings: ["w"] });
    await waitFor(() => expect(result.current.view?.done).toBe(true));

    mocked.exportPremiere.mockRejectedValueOnce(new ApiError(409, "edit_stale", ""));
    await expect(result.current.exportNow()).rejects.toMatchObject({ code: "edit_stale" });
  });

  it("exportNow waits its turn: a change still saving lands first, then the export is written", async () => {
    const { result } = await mount(view(settings()));
    const order: string[] = [];
    let answer!: (v: ExportView) => void;
    mocked.patchExport.mockImplementationOnce(() => {
      order.push("patch");
      return new Promise<ExportView>((r) => (answer = r));
    });
    mocked.exportPremiere.mockImplementationOnce(async () => {
      order.push("export");
      return { path: "/x/a.xml", warnings: [] };
    });
    let patched!: Promise<boolean>;
    let written!: Promise<unknown>;
    act(() => {
      patched = result.current.patch({ lead_s: 6 });
      written = result.current.exportNow();
    });
    await waitFor(() => expect(order).toEqual(["patch"]));
    expect(result.current.saving).toBe(true);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocked.exportPremiere).not.toHaveBeenCalled(); // the POST waits for the PATCH's answer
    await act(async () => answer(view(settings({ lead_s: 6 }))));
    await act(async () => void (await patched));
    await act(async () => void (await written));
    expect(order).toEqual(["patch", "export"]);
  });
});

it("a read asked before a color change doesn't put the old color back", async () => {
  const { result } = await mount(view(settings()));
  let late = (_: ExportView) => {};
  mocked.getExport.mockImplementationOnce(() => new Promise((done) => (late = done)));
  let read: Promise<unknown> = Promise.resolve();
  act(() => void (read = result.current.refetch()));
  const on = { on: true, reference_id: "c1", cameras: [] };
  mocked.patchColour.mockResolvedValue(view(settings(), { colour: on }));
  await act(async () => void (await result.current.patchColour({ on: true })));
  await act(async () => (late(view(settings())), read));
  expect(result.current.view!.colour).toEqual(on);
});

it("a color change that ran out of time is read again: the engine may have taken it", async () => {
  const { result } = await mount(view(settings()));
  const on = { on: true, reference_id: "c1", cameras: [] };
  mocked.patchColour.mockRejectedValue(new ApiError(0, "timeout", ""));
  mocked.getExport.mockResolvedValue(view(settings(), { colour: on }));
  await act(async () => void expect(await result.current.patchColour({ on: true })).toBe(false));
  await waitFor(() => expect(result.current.view!.colour).toEqual(on));
  expect(result.current.error?.code).toBe("timeout");
});
