import { FX } from "./fxFixture";
import { describe, expect, it } from "vitest";
import type { Camera, Edit, Shot } from "../api/types";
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

describe("camera colour", () => {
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
  it("a removed camera gets a neutral colour and no number", () => {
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
    expect(opsLabel([{ op: "lock", start: 0, end: 20 }], shots)).toBe("Lock 2 shots");
    expect(opsLabel([{ op: "lock", start: 0, end: 10 }], shots)).toBe("Lock 1 shot");
    expect(opsLabel([{ op: "unlock", start: 0, end: 30 }], shots)).toBe("Unlock 3 shots");
    expect(opsLabel([{ op: "set_camera", t: 5, camera_id: "b" }], shots)).toBe("Set camera");
  });
  it("labels settings by what changed", () => {
    expect(settingsLabel({ energy: 2 })).toBe("Change Energy");
    expect(settingsLabel({ ratios: { a: 50 } })).toBe("Change camera mix");
    expect(settingsLabel({ part_overrides: [] })).toBe("Change part cut rate");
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
  it("settings patches reach the view and the edit", () => {
    const next = applySettingsOptimistic(v([shot(0, 10)]), { energy: 2 });
    expect([next.settings.energy, next.edit!.settings.energy]).toEqual([2, 2]);
  });
});
