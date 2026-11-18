import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineEvent, FramingState } from "../api/types";

const h = vi.hoisted(() => ({ handler: null as null | ((e: unknown) => void) }));
vi.mock("./engine", () => ({ useEngineEvents: (fn: (e: unknown) => void) => void (h.handler = fn) }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return { ...real, api: { getFraming: vi.fn(), patchFraming: vi.fn(), findPeople: vi.fn() } };
});
import { api, ApiError } from "../api/client";
import { useFraming } from "./useFraming";

const mocked = api as unknown as Record<"getFraming" | "patchFraming" | "findPeople", ReturnType<typeof vi.fn>>;

const state = (o: Partial<FramingState["framing"]> = {}, people: FramingState["people"] = { c1: "none", c2: "done" }): FramingState => ({
  framing: { c1: { mode: "fixed", x: 0.5 }, c2: { mode: "fixed", x: 0.5 }, ...o } as FramingState["framing"],
  people,
});

async function mount(initial: FramingState) {
  mocked.getFraming.mockResolvedValue(initial);
  const hook = renderHook(() => useFraming("p1"));
  await waitFor(() => expect(hook.result.current.framing).toEqual(initial.framing));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.handler = null;
});

describe("useFraming", () => {
  it("fetches on mount and refetches on project_changed, reconnect and each people job state", async () => {
    const { result } = await mount(state());
    expect(result.current.people).toEqual({ c1: "none", c2: "done" });
    const send = (e: EngineEvent) => act(async () => void h.handler!(e));
    await send({ type: "project_changed", project_id: "other" });
    expect(mocked.getFraming).toHaveBeenCalledTimes(1);
    await send({ type: "project_changed", project_id: "p1" });
    await send({ type: "reconnected" });
    expect(mocked.getFraming).toHaveBeenCalledTimes(3);
    const job = (status: string, kind = "people") => ({ type: "job", job: { id: "j1", kind, status, project_id: "p1" } }) as unknown as EngineEvent;
    await send(job("running", "video"));
    expect(mocked.getFraming).toHaveBeenCalledTimes(3);
    await send(job("running"));
    await send(job("running")); // a progress tick: same state
    await send(job("done"));
    expect(mocked.getFraming).toHaveBeenCalledTimes(5);
  });

  it("set is drawn at once and one undo step; undo puts back the earlier mode and x, redo the later", async () => {
    const { result } = await mount(state({ c1: { mode: "fixed", x: 0.3 } }));
    let release!: (s: FramingState) => void;
    mocked.patchFraming.mockReturnValueOnce(new Promise((r) => (release = r)));
    let p!: Promise<boolean>;
    act(() => void (p = result.current.set("c1", { mode: "follow", x: 0.62 })));
    await waitFor(() => expect(result.current.framing.c1).toEqual({ mode: "follow", x: 0.62 }));
    expect(mocked.patchFraming).toHaveBeenCalledWith("p1", { c1: { mode: "follow", x: 0.62 } });
    await act(async () => {
      release(state({ c1: { mode: "follow", x: 0.62 } }));
      await p;
    });
    expect(result.current.undoLabel).toBe("Change framing");
    expect(typeof result.current.undoAt).toBe("number");

    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "fixed", x: 0.3 } }));
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchFraming).toHaveBeenLastCalledWith("p1", { c1: { mode: "fixed", x: 0.3 } });
    expect(result.current.framing.c1).toEqual({ mode: "fixed", x: 0.3 });
    expect(result.current.undoLabel).toBeNull();
    expect(result.current.redoLabel).toBe("Change framing");

    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "follow", x: 0.62 } }));
    await act(async () => void (await result.current.redo()));
    expect(mocked.patchFraming).toHaveBeenLastCalledWith("p1", { c1: { mode: "follow", x: 0.62 } });
    expect(result.current.framing.c1).toEqual({ mode: "follow", x: 0.62 });
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);
  });

  it("a refused change rolls back, says why and is no undo step; a label names the step", async () => {
    const { result } = await mount(state());
    mocked.patchFraming.mockRejectedValueOnce(new ApiError(400, "invalid_framing", "x out of range"));
    let ok = true;
    await act(async () => void (ok = await result.current.set("c1", { x: 2 })));
    expect(ok).toBe(false);
    expect(result.current.framing.c1).toEqual({ mode: "fixed", x: 0.5 });
    expect(result.current.error?.code).toBe("invalid_framing");
    expect(result.current.canUndo).toBe(false);

    mocked.patchFraming.mockResolvedValueOnce(state({ c2: { mode: "follow", x: 0.5 } }));
    await act(async () => void (await result.current.set("c2", { mode: "follow" }, "Follow the DJ")));
    expect(result.current.error).toBeNull();
    expect(result.current.undoLabel).toBe("Follow the DJ");
  });

  it("two un-awaited undos put back two different steps, newest first", async () => {
    const { result } = await mount(state());
    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "fixed", x: 0.4 } }));
    await act(async () => void (await result.current.set("c1", { x: 0.4 })));
    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "fixed", x: 0.4 }, c2: { mode: "follow", x: 0.5 } }));
    await act(async () => void (await result.current.set("c2", { mode: "follow" })));
    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "fixed", x: 0.4 } }));
    mocked.patchFraming.mockResolvedValueOnce(state());
    await act(async () => void (await Promise.all([result.current.undo(), result.current.undo()])));
    expect(mocked.patchFraming.mock.calls.slice(2).map((c) => c[1])).toEqual([{ c2: { mode: "fixed", x: 0.5 } }, { c1: { mode: "fixed", x: 0.5 } }]);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.framing).toEqual(state().framing);
  });

  it("clearRedo drops the redo steps", async () => {
    const { result } = await mount(state());
    mocked.patchFraming.mockResolvedValueOnce(state({ c1: { mode: "fixed", x: 0.4 } }));
    await act(async () => void (await result.current.set("c1", { x: 0.4 })));
    mocked.patchFraming.mockResolvedValueOnce(state());
    await act(async () => void (await result.current.undo()));
    expect(result.current.canRedo).toBe(true);
    act(() => result.current.clearRedo());
    expect(result.current.canRedo).toBe(false);
  });

  it("findPeople queues the job and reads the state again (the camera is running)", async () => {
    const { result } = await mount(state());
    mocked.findPeople.mockResolvedValueOnce({ jobs: [] });
    mocked.getFraming.mockResolvedValue(state({}, { c1: "running", c2: "done" }));
    let ok = false;
    await act(async () => void (ok = await result.current.findPeople("c1")));
    expect(ok).toBe(true);
    expect(mocked.findPeople).toHaveBeenCalledWith("p1", "c1");
    await waitFor(() => expect(result.current.people.c1).toBe("running"));
    expect(result.current.canUndo).toBe(false);
    expect(result.current.noProxy).toEqual({ c1: [] });

    mocked.findPeople.mockResolvedValueOnce({ jobs: [], no_proxy: ["r2"] });
    await act(async () => void (await result.current.findPeople("c1")));
    expect(result.current.noProxy).toEqual({ c1: ["r2"] }); // said in the Framing section: framed Fixed

    mocked.findPeople.mockRejectedValueOnce(new ApiError(404, "unknown_camera"));
    await act(async () => void (ok = await result.current.findPeople("zz")));
    expect(ok).toBe(false);
    expect(result.current.error?.code).toBe("unknown_camera");
  });
});

describe("useFraming while no clip is open", () => {
  it("asks for nothing and ignores events until it is active, then reads the framing", async () => {
    mocked.getFraming.mockResolvedValue(state());
    const hook = renderHook(({ on }) => useFraming("p1", on), { initialProps: { on: false } });
    await act(async () => void h.handler?.({ type: "project_changed", project_id: "p1" }));
    expect(mocked.getFraming).not.toHaveBeenCalled();
    hook.rerender({ on: true });
    await waitFor(() => expect(hook.result.current.framing).toEqual(state().framing));
    expect(mocked.getFraming).toHaveBeenCalledTimes(1);
  });

  it("a change before the first read answers undoes to the default framing (fixed, 0.5)", async () => {
    mocked.getFraming.mockReturnValue(new Promise(() => {})); // never answers
    const after = state({ c1: { mode: "fixed", x: 0.3 } });
    mocked.patchFraming.mockResolvedValueOnce(after).mockResolvedValueOnce(state());
    const { result } = renderHook(() => useFraming("p1"));
    await act(async () => void (await result.current.set("c1", { x: 0.3 })));
    expect(result.current.canUndo).toBe(true);
    await act(async () => void (await result.current.undo()));
    expect(mocked.patchFraming).toHaveBeenLastCalledWith("p1", { c1: { mode: "fixed", x: 0.5 } });
  });
});
