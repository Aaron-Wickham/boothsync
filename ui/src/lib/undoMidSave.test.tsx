/**
 * Undo and redo pressed while the change before them is still saving, against a slow fake engine that keeps
 * its own state. The screen presses undo the way TimelineScreen does: only when a hook names a next step.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Clip, ClipOp, Edit, EditSettings, EditView, EffectSettings, ExportSettings, ExportView, Framing, FramingState, Shot, ShotOp } from "../api/types";
import { FX } from "./fxFixture";

vi.mock("./engine", () => ({ useEngineEvents: () => {} }));
vi.mock("../api/client", async (orig) => {
  const real = await orig<typeof import("../api/client")>();
  return {
    ...real,
    api: {
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), clipEdit: real.api.clipEdit,
      getFraming: vi.fn(), patchFraming: vi.fn(), getExport: vi.fn(), patchExport: vi.fn(), getClips: vi.fn(), patchClips: vi.fn(),
    },
  };
});
import { api, ApiError } from "../api/client";
import { projectSteps } from "./queuedSteps";
import { useClips } from "./useClips";
import { useEdit } from "./useEdit";
import { useExport } from "./useExport";
import { useFraming } from "./useFraming";

const mocked = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, locked = false): Shot => ({
  start, end, camera_id: "a", recording_id: "a-r", locked, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [],
});
const fx = (intensity: number): EffectSettings => ({ ...FX, motion: { on: true, intensity } });

/** An engine whose every change waits until `land()` (or `refuse()`), one at a time, and then answers with what it holds. */
function slowEngine() {
  const state = { effects: fx(50), shots: [shot(0, 10), shot(10, 20)] };
  const view = (): EditView => {
    const edit: Edit = {
      schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots: state.shots,
      stats: { alive: 50, shots: 2, median_shot_beats: 8, shares: [] }, notes: [],
    };
    return structuredClone({ status: "ready", edit, settings, effects: state.effects, footage: {}, blocked_reason: null, warning: null });
  };
  const out: { land: () => void; refuse: () => void }[] = [];
  const slow = (apply: () => void) =>
    new Promise<EditView>((resolve, reject) => out.push({ land: () => (apply(), resolve(view())), refuse: () => reject(new ApiError(500, "internal", "no")) }));
  mocked.getEdit.mockImplementation(async () => view());
  mocked.patchEffects.mockImplementation((_p: string, patch: Partial<EffectSettings>) => slow(() => (state.effects = { ...state.effects, ...patch })));
  mocked.patchShots.mockImplementation((_p: string, ops: ShotOp[]) =>
    slow(() => {
      for (const o of ops) {
        if (o.op === "lock") state.shots = state.shots.map((s) => (s.start >= o.start && s.end <= o.end ? { ...s, locked: true } : s));
        if (o.op === "restore") state.shots = o.edit.shots;
      }
    }),
  );
  const settle = (how: "land" | "refuse") =>
    act(async () => {
      out.shift()![how]();
      await new Promise((r) => setTimeout(r));
    });
  return { state, waiting: () => out.length, land: () => settle("land"), refuse: () => settle("refuse") };
}

async function mount() {
  const engine = slowEngine();
  const { result } = renderHook(() => useEdit("p1"));
  await waitFor(() => expect(result.current.view).not.toBeNull());
  /** ⌘Z / ⇧⌘Z: nothing happens unless there is a step to name (TimelineScreen's keys, menu and buttons) */
  const press = (dir: "undo" | "redo") =>
    act(async () => {
      if (dir === "undo" ? result.current.undoAt === null : result.current.redoAt === null) return;
      void result.current[dir]();
    });
  const make = (n: number, label?: string) => act(async () => void result.current.setEffects({ motion: { on: true, intensity: n } }, label));
  return { engine, result, press, make };
}

beforeEach(() => vi.clearAllMocks());

describe("undo while a change is saving", () => {
  it("queues behind the change and takes it back when it lands", async () => {
    const { engine, result, press, make } = await mount();
    await make(80, "Change Motion");
    expect(result.current.saving).toBe(true);
    expect(result.current.undoLabel).toBe("Change Motion"); // named at once, so the key, the menu and the button all work
    await press("undo");
    expect(result.current.undoLabel).toBeNull();
    expect(result.current.redoLabel).toBe("Change Motion");
    expect(engine.waiting()).toBe(1); // one at a time
    await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(80);
    await engine.land(); // the undo
    expect(engine.state.effects.motion.intensity).toBe(50);
    expect(result.current.view?.effects.motion.intensity).toBe(50);
    expect(result.current.saving).toBe(false);
    expect([result.current.canUndo, result.current.redoLabel]).toEqual([false, "Change Motion"]);
  });

  it("two changes and two undos, all pressed during the first save, end where they started", async () => {
    const { engine, result, press, make } = await mount();
    await make(60, "First");
    await act(async () => void result.current.applyOps([{ op: "lock", start: 0, end: 10 }], "Second"));
    expect(result.current.undoLabel).toBe("Second");
    await press("undo");
    expect(result.current.undoLabel).toBe("First");
    await press("undo");
    while (engine.waiting()) await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(50);
    expect(engine.state.shots.map((s) => s.locked)).toEqual([false, false]);
    expect(result.current.redoLabel).toBe("First");
  });

  it("redo pressed while the undo is saving puts the change back; undo, redo, undo keep their order", async () => {
    const { engine, result, press, make } = await mount();
    await make(80);
    await engine.land();
    await press("undo");
    await press("redo");
    await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(50);
    await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(80);
    await press("undo");
    await press("redo");
    await press("undo");
    while (engine.waiting()) await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(50);
    expect(result.current.canRedo).toBe(true);
  });

  it("a new change while an undo is saving ends the redo line", async () => {
    const { engine, result, press, make } = await mount();
    await make(80);
    await engine.land();
    await press("undo");
    await make(20, "New");
    expect([result.current.undoLabel, result.current.canRedo]).toEqual(["New", false]);
    while (engine.waiting()) await engine.land();
    expect([result.current.undoLabel, result.current.canRedo]).toEqual(["New", false]);
    await press("undo");
    await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(50);
  });

  it("when the change it was for is refused, an older step is left alone", async () => {
    const { engine, result, press, make } = await mount();
    await make(60, "Older");
    await engine.land();
    await make(90, "Refused");
    await press("undo");
    await engine.refuse();
    expect(engine.waiting()).toBe(0); // nothing sent: there was nothing to take back
    expect(engine.state.effects.motion.intensity).toBe(60);
    expect(result.current.undoLabel).toBe("Older");
    await press("undo");
    await engine.land();
    expect(engine.state.effects.motion.intensity).toBe(50);
  });

  it("when an undo fails, the ones queued behind it wait for another press", async () => {
    const { engine, result, press, make } = await mount();
    await make(60, "One");
    await engine.land();
    await make(70, "Two");
    await engine.land();
    await press("undo");
    await press("undo");
    await engine.refuse();
    expect(engine.waiting()).toBe(0);
    expect(engine.state.effects.motion.intensity).toBe(70);
    expect(result.current.undoLabel).toBe("Two");
  });
});

describe("the other histories do the same", () => {
  it("framing", async () => {
    const st: FramingState = { framing: { c1: { mode: "fixed", x: 0.3 } }, people: {} };
    mocked.getFraming.mockResolvedValue(st);
    const out: (() => void)[] = [];
    mocked.patchFraming.mockImplementation((_p: string, patch: Record<string, Framing>) => new Promise((r) => out.push(() => r({ framing: { c1: patch.c1 }, people: {} }))));
    const { result } = renderHook(() => useFraming("p1"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => void result.current.set("c1", { mode: "fixed", x: 0.7 }));
    expect(result.current.undoAt).not.toBeNull();
    await act(async () => void result.current.undo());
    for (let i = 0; i < 2; i++) await act(async () => (out[i](), void (await new Promise((r) => setTimeout(r)))));
    expect(mocked.patchFraming.mock.calls[1][1]).toEqual({ c1: { mode: "fixed", x: 0.3 } });
    expect([result.current.canUndo, result.current.canRedo, result.current.framing.c1.x]).toEqual([false, true, 0.3]);
  });

  it("export settings", async () => {
    const s = { lead_s: 5, tail_s: 5 } as ExportSettings;
    const v = (x: ExportSettings) => ({ settings: x, done: false }) as ExportView;
    mocked.getExport.mockResolvedValue(v(s));
    const out: (() => void)[] = [];
    let held = s;
    mocked.patchExport.mockImplementation((_p: string, patch: Partial<ExportSettings>) => new Promise((r) => out.push(() => ((held = { ...held, ...patch }), r(v(held))))));
    const { result } = renderHook(() => useExport("p1"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => void result.current.patch({ lead_s: 5 })); // what is there already: no step to name
    expect(result.current.tops.undoAt).toBeNull();
    await act(async () => out[0]());
    await act(async () => void result.current.patch({ lead_s: 9 }));
    expect(result.current.tops.undoLabel).toBe("Change the start");
    await act(async () => void result.current.undo());
    for (let i = 1; i < 3; i++) await act(async () => (out[i](), void (await new Promise((r) => setTimeout(r)))));
    expect(held).toEqual(s);
    expect(result.current.tops).toMatchObject({ undoAt: null, redoLabel: "Change the start" });
  });

  it("the clip bank; an add that finds the clip there already leaves the older step alone", async () => {
    const clip = { id: "a", start: 0, end: 10, name: "A", auto_name: true } as Clip;
    mocked.getClips.mockResolvedValue({ clips: [clip] });
    const out: ((existing?: string) => void)[] = [];
    mocked.patchClips.mockImplementation((_p: string, ops: ClipOp[]) => new Promise((r) => out.push((existing) => r({ clips: ops[0].op === "remove" ? [] : [clip], added: null, existing: existing ?? null }))));
    const { result } = renderHook(() => useClips("p1"));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    const settle = (i: number, existing?: string) => act(async () => (out[i](existing), void (await new Promise((r) => setTimeout(r)))));
    await act(async () => void result.current.remove("a"));
    await act(async () => void result.current.undo());
    await settle(0);
    await settle(1);
    expect(mocked.patchClips.mock.calls[1][1][0].op).toBe("restore");
    expect(result.current.clips.map((c) => c.id)).toEqual(["a"]);
    await act(async () => void result.current.redo());
    await settle(2);
    await act(async () => void result.current.add({ op: "add_drop", t: 1 }));
    await act(async () => void result.current.undo());
    await settle(3, "a");
    expect(out).toHaveLength(4); // the undo was for the add, which added nothing
    expect(result.current.canUndo).toBe(true);
  });
});

describe("projectSteps", () => {
  const s = (label: string, at: number) => ({ label, at });
  it("counts what is queued, and a queued step that has landed changes nothing", () => {
    const change = { ...s("B", 2), kind: "change" as const, scope: "p" };
    const undo = { ...change, kind: "undo" as const };
    expect(projectSteps({ undo: [s("A", 1)], redo: [s("X", 0)] }, [change])).toMatchObject({ undo: [{ at: 1 }, { at: 2 }], redo: [] });
    expect(projectSteps({ undo: [s("A", 1), s("B", 2)], redo: [] }, [change, undo])).toEqual({ undo: [s("A", 1)], redo: [s("B", 2)] });
    expect(projectSteps({ undo: [s("A", 1)], redo: [s("B", 2)] }, [undo])).toEqual({ undo: [s("A", 1)], redo: [s("B", 2)] });
  });
});
