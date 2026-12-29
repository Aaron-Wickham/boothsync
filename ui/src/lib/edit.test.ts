// @vitest-environment node
import { FX } from "./fxFixture";
import { describe, expect, it } from "vitest";
import type { AnalysisData, Camera, Edit, EditSettings, Shot } from "../api/types";
import { applyOpsOptimistic, applySettingsOptimistic, cameraColor, cameraNumber, cameraReuses, opsLabel, settingsLabel, shotAt, shotGeometry } from "./edit";

const shot = (start: number, end: number, camera_id: string | null = "a"): Shot => ({
  start,
  end,
  camera_id,
  recording_id: null,
  locked: false,
  part_id: null,
  cut: "beat",
  alive: 0.5,
  flags: [], effects: [],
});
const cam = (id: string, label = id): Camera => ({ id, label, role: "wide", motion: "fixed", recordings: [] }) as unknown as Camera;

describe("shotAt", () => {
  const shots = [shot(0, 10), shot(10, 20), shot(20, 35)];
  it("is start-inclusive, end-exclusive at exact boundaries", () => {
    expect(shotAt(shots, 0)).toBe(shots[0]);
    expect(shotAt(shots, 9.999)).toBe(shots[0]);
    expect(shotAt(shots, 10)).toBe(shots[1]);
    expect(shotAt(shots, 20)).toBe(shots[2]);
    expect(shotAt(shots, 34.999)).toBe(shots[2]);
  });
  it("is null at the end, before the start and outside", () => {
    expect(shotAt(shots, 35)).toBeNull();
    expect(shotAt(shots, -0.001)).toBeNull();
    expect(shotAt(shots, 400)).toBeNull();
    expect(shotAt([], 1)).toBeNull();
  });
  it("finds every shot of a long list", () => {
    const many = Array.from({ length: 500 }, (_, i) => shot(i * 2, i * 2 + 2));
    for (const i of [0, 1, 249, 250, 499]) expect(shotAt(many, i * 2 + 1)).toBe(many[i]);
  });
});

describe("camera color", () => {
  const cams = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => cam(id));
  it("comes from the order in the camera list, never the label", () => {
    const swapped = [cam("b", "Wide"), cam("a", "Alpha")];
    expect(cameraColor(swapped, "b")).toBe("var(--cam-1)");
    expect(cameraColor(swapped, "a")).toBe("var(--cam-2)");
    expect(cameraColor([cam("a", "Zed"), cam("b", "Aaa")], "a")).toBe("var(--cam-1)");
  });
  it("wraps at 7 and marks the reuse pattern", () => {
    expect(cameraColor(cams, "f")).toBe("var(--cam-6)");
    expect(cameraColor(cams, "g")).toBe("var(--cam-1)");
    expect(cameraColor(cams, "h")).toBe("var(--cam-2)");
    expect(cameraReuses(cams, "f")).toBe(false);
    expect(cameraReuses(cams, "g")).toBe(true);
    expect(cameraNumber(cams, "g")).toBe(7);
  });
  it("a removed camera gets a neutral color and no number", () => {
    expect(cameraNumber(cams, "zz")).toBeNull();
    expect(cameraColor(cams, "zz")).toBe("var(--text-muted)");
    expect(cameraColor(cams, null)).toBe("var(--text-muted)");
    expect(cameraReuses(cams, "zz")).toBe(false);
  });
});

describe("shotGeometry", () => {
  it("positions like a coverage block and flags clipping at the view edges", () => {
    const v = { start: 10, end: 20 };
    expect(shotGeometry(shot(12, 15), v, 1000)).toMatchObject({ left: 200, width: 300, clipL: false, clipR: false });
    expect(shotGeometry(shot(5, 15), v, 1000)).toMatchObject({ left: -500, width: 1000, clipL: true, clipR: false });
    expect(shotGeometry(shot(15, 30), v, 1000)).toMatchObject({ clipL: false, clipR: true });
  });
});

describe("undo labels", () => {
  const shots = [shot(0, 10), shot(10, 20), shot(20, 30)];
  it("labels shot ops", () => {
    expect(opsLabel([{ op: "lock", start: 0, end: 20 }], shots)).toBe("Lock 2 cuts");
    expect(opsLabel([{ op: "lock", start: 0, end: 10 }], shots)).toBe("Lock 1 cut");
    expect(opsLabel([{ op: "unlock", start: 0, end: 30 }], shots)).toBe("Unlock 3 cuts");
    expect(opsLabel([{ op: "set_camera", t: 5, camera_id: "b" }], shots)).toBe("Set camera");
  });
  it("labels settings by what changed", () => {
    expect(settingsLabel({ energy: 2 })).toBe("Change Energy");
    expect(settingsLabel({ ratios: { a: 50 } })).toBe("Change camera mix");
    expect(settingsLabel({ part_overrides: [] })).toBe("Change section cut rate");
  });
  it("labels the cut ops by the cut's number", () => {
    expect(opsLabel([{ op: "set_length", t: 12, beats: 4 }], shots)).toBe("Change Cut 2 length");
    expect(opsLabel([{ op: "move_edge", t: 10, to: 11 }], shots)).toBe("Move a cut");
    expect(opsLabel([{ op: "split", t: 25 }], shots)).toBe("Split Cut 3");
    expect(opsLabel([{ op: "merge_next", t: 0 }], shots)).toBe("Merge Cut 1 with next");
    expect(opsLabel([{ op: "split", t: 99 }], shots)).toBe("Split a cut");
  });
  describe("kind, song and section changes, named against the settings before", () => {
    const data = {
      songs: [
        { id: "s1", start: 0, end: 100, bpm: 128, name: null },
        { id: "s2", start: 100, end: 200, bpm: 128, name: null },
      ],
      parts: [
        { id: "d1", kind: "drop", start: 20, end: 50, song_id: "s1", name: null },
        { id: "g1", kind: "groove", start: 50, end: 100, song_id: "s1", name: null },
        { id: "d2", kind: "drop", start: 120, end: 160, song_id: "s2", name: null },
      ],
    } as unknown as AnalysisData;
    const before: EditSettings = { energy: 1, ratios: {}, part_overrides: [{ t: 30, rate: 4 }], kind_overrides: { build: { ramp: [8, 2] } }, song_overrides: [] };
    const ctx = { settings: before, data };
    it("names one kind, one song, one section or counts them", () => {
      expect(settingsLabel({ kind_overrides: { build: { ramp: [8, 2] }, drop: { rate: 4 } } }, ctx)).toBe("Change all drops");
      expect(settingsLabel({ kind_overrides: { drop: { rate: 4 } } }, ctx)).toBe("Change 2 section types");
      expect(settingsLabel({ song_overrides: [{ t: 150, rate: 8 }] }, ctx)).toBe("Change Song 2");
      expect(settingsLabel({ song_overrides: [{ t: 150, rate: 8 }, { t: 10, rate: 8 }] }, ctx)).toBe("Change 2 songs");
      expect(settingsLabel({ part_overrides: [{ t: 30, rate: 4 }, { t: 130, rate: 2 }] }, ctx)).toBe("Change Drop 1 · Song 2");
      expect(settingsLabel({ part_overrides: [{ t: 60, rate: 2 }, { t: 130, rate: 2 }] }, ctx)).toBe("Change 3 sections");
    });
    it("a broad change that clears the ones beneath reads as the broad one", () => {
      expect(settingsLabel({ kind_overrides: { build: { ramp: [8, 2] }, drop: { rate: 16 } }, part_overrides: [] }, ctx)).toBe("Change all drops");
    });
    it("without the settings before, a plain label", () => {
      expect(settingsLabel({ kind_overrides: {} })).toBe("Change section types");
      expect(settingsLabel({ song_overrides: [] })).toBe("Change songs");
    });
  });
});

describe("optimistic ops", () => {
  const edit = (shots: Shot[]) =>
    ({ schema_version: 1, created_at: "", seed: 1, inputs_hash: "h", settings: { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, shots, stats: { alive: 0, shots: 0, median_shot_beats: 0, shares: [] }, notes: [] }) as Edit;
  const v = (shots: Shot[]) => ({ status: "ready" as const, edit: edit(shots), settings: { energy: 1 as const, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] }, effects: FX, footage: {}, blocked_reason: null, warning: null });
  it("lock / unlock touch every overlapping shot, set_camera the shot at t and locks it", () => {
    const base = v([shot(0, 10), shot(10, 20), shot(20, 30)]);
    const locked = applyOpsOptimistic(base, [{ op: "lock", start: 5, end: 10 }]);
    expect(locked.edit!.shots.map((s) => s.locked)).toEqual([true, false, false]);
    expect(applyOpsOptimistic(locked, [{ op: "unlock", start: 0, end: 30 }]).edit!.shots.some((s) => s.locked)).toBe(false);
    const cam = applyOpsOptimistic(base, [{ op: "set_camera", t: 10, camera_id: "x" }]);
    expect(cam.edit!.shots.map((s) => [s.camera_id, s.locked])).toEqual([["a", false], ["x", true], ["a", false]]);
    expect(base.edit!.shots[1].camera_id).toBe("a");
  });
  it("edge ops wait for the engine: the view stays as it is", () => {
    const base = v([shot(0, 10), shot(10, 20)]);
    for (const op of [
      { op: "set_length", t: 5, beats: 4 },
      { op: "move_edge", t: 10, to: 12 },
      { op: "split", t: 5 },
      { op: "merge_next", t: 5 },
    ] as const) {
      expect(applyOpsOptimistic(base, [op]).edit!.shots).toEqual(base.edit!.shots);
    }
  });
  it("settings patches reach the view and the edit", () => {
    const next = applySettingsOptimistic(v([shot(0, 10)]), { energy: 2 });
    expect([next.settings.energy, next.edit!.settings.energy]).toEqual([2, 2]);
  });
});
