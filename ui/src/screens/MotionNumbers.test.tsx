/**
 * The Motion panel's numbers: the presets, every control's request, what is off and why,
 * the sharp limit, and settings of their own below the whole set. The presets, fields and numbers are the engine's
 * own (test/motionEngine.json). The levels, the questions and the timeline's Motion row: MotionPanel.test.tsx.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { within } from "../test/rows";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSetting, EffectSettings, EngineEvent, MotionCatalogue, MotionInfo, MotionPreset, Project, Shot, ShotOp, SyncResult } from "../api/types";
import { FX } from "../lib/fxFixture";
import { ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(), patchCamera: vi.fn(),
      getMotion: vi.fn(), saveMotionPreset: vi.fn(), renameMotionPreset: vi.fn(), deleteMotionPreset: vi.fn(), applyMotionPreset: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import { NO_SWITCHES, presetOf, unitNumbers } from "../lib/motionNumbers";
import { resetMotionCatalogue } from "../lib/useMotionCatalogue";
import { resetFxPreview } from "../lib/useProgramEffects";
import engine from "../test/motionEngine.json";

let emit: (e: EngineEvent) => void = () => {};
const a = vi.mocked(api);
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number): SyncResult => ({ ...sync("ok", 0.97), offset_s });
const set012 = (): Project =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 2000 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 2000 })], "c2"), role: "dj_face" },
    ],
    sync: { r1: placed(0), r2: placed(0) },
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/**
 * The analysis fixture's sections (px = t / 2): intro 10–300, build 300–410, drop 410–600 (Cuts 3 and 4),
 * groove 600–900, mix 900–1100 (Song 2), groove 1100–1990 (Cuts 7, 8, 9). Song 1 is 10–1000.
 */
const SHOTS: Shot[] = [
  shot(10, 300, "c1", { part_id: "p1", cut: "start" }),
  shot(300, 410, "c2", { part_id: "p2" }),
  shot(410, 500, "c1", { part_id: "p3", cut: "drop" }),
  shot(500, 600, "c2", { part_id: "p3" }),
  shot(600, 900, "c1", { part_id: "p4" }),
  shot(900, 1100, "c2", { part_id: "p5" }),
  shot(1100, 1400, "c1", { part_id: "p6" }),
  shot(1400, 1700, "c2", { part_id: "p6" }),
  shot(1700, 1990, "c1", { part_id: "p6" }),
];
const ON = (intensity: number): EffectSetting => ({ on: true, intensity });

/** the fake engine's state: what every answer is built from */
let state: { effects: EffectSettings; shots: Shot[] };
const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const catalogue = engine.catalogue as unknown as MotionCatalogue;
const MINE: MotionPreset = { id: "user-1", name: "Friday", detail: "", builtin: false, setting: { on: true, intensity: 50, params: { ...catalogue.presets[3].setting.params, shake: 20 } } };
const byId = (id: string) => catalogue.presets.find((p) => p.id === id)!;
let sharp: number | null;
const motionInfo = (): MotionInfo => {
  const u = { own: state.effects.motion, below: [], kind: null };
  const p = presetOf(u, NO_SWITCHES, catalogue.presets);
  return {
    preset: p ? { id: p.id, name: p.name } : { id: "custom", name: "Custom" }, numbers: unitNumbers(u, NO_SWITCHES), overrides: { kinds: 0, sections: 0, songs: 0, cuts: 0 },
    cameras: [{ id: "c1", motion_pct: 100, sharp_zoom_pct: 38.3 }, { id: "c2", motion_pct: 100, sharp_zoom_pct: sharp }],
    not_carried: state.effects.motion.params?.split_pct ? [{ effect: "split", name: "Color split", count: 3 }] : [],
  };
};
const viewNow = (): EditView => ({ motion: motionInfo(), status: "ready", edit: mkEdit(state.shots), settings, effects: state.effects, footage: {}, blocked_reason: null, warning: null });
const begin = (effects: Partial<EffectSettings> = {}, shots: Shot[] = SHOTS) => {
  state = { effects: { ...FX, ...effects }, shots };
};
const inShot = (s: Shot, t: number) => s.start <= t + 1e-6 && t < s.end - 1e-6;

function renderScreen(path = "/p/p1/motion") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  try {
    localStorage.clear();
  } catch {
    /* none */
  }
  seeStepTours();
  resetFxPreview();
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  begin();
  sharp = 12;
  resetMotionCatalogue();
  a.getMotion.mockImplementation(async () => ({ ...catalogue, presets: [...catalogue.presets, MINE] }));
  a.applyMotionPreset.mockImplementation(async (_id, body) => {
    const all = [...catalogue.presets, MINE];
    state = { ...state, effects: { ...state.effects, motion: all.find((p) => p.id === body.preset_id)!.setting, ...(body.clear_overrides && { kinds: {}, songs: [], parts: [] }) } };
    return viewNow();
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockImplementation(async () => viewNow());
  a.patchEffects.mockImplementation(async (_id, patch) => {
    state = { ...state, effects: { ...state.effects, ...patch } };
    return viewNow();
  });
  a.patchShots.mockImplementation(async (_id, ops: ShotOp[]) => {
    for (const op of ops) {
      if (op.op === "set_motion") state = { ...state, shots: state.shots.map((s) => (inShot(s, op.t) ? { ...s, motion: op.motion, locked: true } : s)) };
      else if (op.op === "restore") state = { ...state, shots: op.edit.shots };
    }
    return viewNow();
  });
  // a re-cut keeps locked cuts as they are (their Motion too) and replaces the others
  a.generateEdit.mockImplementation(async () => {
    state = { ...state, shots: state.shots.map((s) => (s.locked ? s : { ...s, motion: undefined, camera_id: s.camera_id === "c1" ? "c2" : "c1" })) };
    return viewNow();
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  void emit;
});


type Q = ReturnType<typeof within>;
const panel = async () => within(await screen.findByRole("region", { name: "Motion controls" }));
const ready_ = async (p: Q) => within(await p.findByRole("radiogroup", { name: "Motion" }));
const tile = (g: Q, name: string) => g.getByRole("radio", { name: new RegExp(`^${name}`) });
/** a drag let go: the browser's own change event */
const drag = (el: HTMLElement, v: number) => {
  fireEvent.pointerDown(el);
  fireEvent.change(el, { target: { value: String(v) } });
};
const lastPatch = () => a.patchEffects.mock.calls.at(-1)![1];
const openKind = async (p: Q, kind: string) => fireEvent.click(within(p.getByRole("region", { name: "One section type" })).getByRole("button", { name: `All ${kind.toLowerCase()}s` }));

describe("presets", () => {
  it("shows every preset, the set's own lit, and applies one with one request", async () => {
    renderScreen();
    const g = await ready_(await panel());
    expect(g.getAllByRole("radio")).toHaveLength(9);
    expect(tile(g, "Subtle")).toBeChecked();
    fireEvent.click(tile(g, "Club"));
    expect(tile(g, "Club")).toBeChecked(); // at once
    await waitFor(() => expect(a.applyMotionPreset).toHaveBeenCalledWith("p1", { preset_id: "club" }));
    expect(a.patchShots).not.toHaveBeenCalled();
    expect(await screen.findByText("Club motion")).toBeInTheDocument();
    fireEvent.keyDown(window, { code: "KeyZ", key: "z", metaKey: true });
    await waitFor(() => expect(lastPatch()).toMatchObject({ motion: ON(50) }));
    await waitFor(() => expect(tile(g, "Subtle")).toBeChecked());
  });

  it("asks before it covers settings of their own, and clears them when told to", async () => {
    begin({ kinds: { build: byId("hype").setting } }, SHOTS.map((s, i) => (i === 7 ? { ...s, motion: ON(75), locked: true } : s)));
    renderScreen();
    const p = await panel();
    fireEvent.click(tile(await ready_(p), "Bounce"));
    expect(a.applyMotionPreset).not.toHaveBeenCalled();
    fireEvent.click(await p.findByRole("button", { name: /^Change (them|it)/ }));
    await waitFor(() => expect(a.applyMotionPreset).toHaveBeenCalledWith("p1", { preset_id: "bounce", clear_overrides: true }));
    await waitFor(() => expect(a.patchShots.mock.calls.at(-1)![1]).toMatchObject([{ op: "set_motion", motion: null }]));
  });

  it("numbers changed by hand are Custom, and can be saved under a name", async () => {
    a.saveMotionPreset.mockImplementation(async (name, setting) => ({ id: "user-2", name, detail: "", builtin: false, setting }));
    renderScreen();
    const p = await panel();
    const g = await ready_(p);
    expect(p.queryByRole("button", { name: "Save as my preset" })).toBeNull();
    drag(p.getByRole("slider", { name: "Handheld" }), 35);
    expect(await p.findByText("Custom")).toBeInTheDocument();
    for (const r of g.getAllByRole("radio")) expect(r).not.toBeChecked();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalled());
    fireEvent.click(p.getByRole("button", { name: "Save as my preset" }));
    fireEvent.change(p.getByLabelText("Preset name"), { target: { value: "  My   set " } });
    fireEvent.click(p.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.saveMotionPreset).toHaveBeenCalledWith("My set", expect.objectContaining({ on: true, params: expect.objectContaining({ shake: 35, punch_pct: 0 }) })));
    await waitFor(() => expect(tile(g, "My set")).toBeChecked());
    expect(screen.getByText("My set", { selector: ".step-note *" })).toBeInTheDocument(); // his own name, no "motion" after it
  });

  it("says why a name was refused", async () => {
    a.saveMotionPreset.mockRejectedValue(new ApiError(400, "invalid_name", "Club is one of the app's own presets. Pick another name."));
    begin({ motion: { on: true, intensity: 50, params: { shake: 9 } } });
    renderScreen();
    const p = await panel();
    await ready_(p);
    fireEvent.click(p.getByRole("button", { name: "Save as my preset" }));
    fireEvent.change(p.getByLabelText("Preset name"), { target: { value: "friday" } });
    expect(p.getByText("Replaces your Friday.")).toBeInTheDocument();
    fireEvent.change(p.getByLabelText("Preset name"), { target: { value: "Club" } });
    fireEvent.click(p.getByRole("button", { name: "Save" }));
    expect(await p.findByRole("alert")).toHaveTextContent("Pick another name.");
  });

  it("deletes one of the user's own, after asking; the app's have no Delete", async () => {
    a.deleteMotionPreset.mockResolvedValue({ ok: true });
    renderScreen();
    const p = await panel();
    const g = await ready_(p);
    expect(p.getAllByRole("button", { name: /^Actions for/ })).toHaveLength(1);
    fireEvent.click(p.getByRole("button", { name: "Actions for Friday" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
    expect(a.deleteMotionPreset).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(a.deleteMotionPreset).toHaveBeenCalledWith("user-1"));
    await waitFor(() => expect(g.getAllByRole("radio")).toHaveLength(8));
  });

  it("renames one of the user's own, in place, and says why a name was refused", async () => {
    a.renameMotionPreset.mockRejectedValueOnce(new ApiError(400, "invalid_name", "Club is one of the app's own presets. Pick another name."));
    a.renameMotionPreset.mockImplementation(async (id, name) => ({ ...MINE, id, name }));
    renderScreen();
    const p = await panel();
    const g = await ready_(p);
    fireEvent.click(p.getByRole("button", { name: "Actions for Friday" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
    const field = p.getByLabelText("Preset name");
    expect(field).toHaveValue("Friday");
    fireEvent.change(field, { target: { value: "Club" } });
    fireEvent.click(p.getByRole("button", { name: "Save" }));
    expect(await p.findByRole("alert")).toHaveTextContent("Pick another name.");
    fireEvent.change(p.getByLabelText("Preset name"), { target: { value: "Peak hour" } });
    fireEvent.click(p.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(a.renameMotionPreset).toHaveBeenLastCalledWith("user-1", "Peak hour"));
    expect(await g.findByRole("radio", { name: /Peak hour/ })).toBeInTheDocument();
    expect(g.queryByRole("radio", { name: /Friday/ })).toBeNull();
    expect(p.queryByLabelText("Preset name")).toBeNull();
  });

  it("a list that didn't load can be asked for again", async () => {
    a.getMotion.mockRejectedValueOnce(new ApiError(500, "boom"));
    renderScreen();
    const p = await panel();
    expect(await p.findByText("Couldn't load the Motion presets.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    expect(await p.findByRole("radiogroup", { name: "Motion" })).toBeInTheDocument();
  });
});

describe("every number's request, at the whole set", () => {
  it.each([
    ["Punch", 12, { punch_pct: 12 }],
    ["Pulse", 4, { pulse_pct: 4 }],
    ["Handheld", 60, { shake: 60 }],
    ["Slow pan", 3, { pan_pct: 3 }],
    ["Color split", 80, { split_pct: 80 }],
  ])("%s", async (name, v, params) => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    drag(p.getByRole("slider", { name }), v);
    await waitFor(() => expect(lastPatch()).toEqual({ motion: { on: true, intensity: 50, params } }));
    expect(a.patchEffects).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Punch length", 2, { punch_beats: 2 }],
    ["Sway speed", 1.5, { shake_speed: 1.5 }],
    ["Way in lasts", 0.5, { drop_in_s: 0.5 }],
    ["Brightness", 30, { light_pct: 30 }],
    ["Lights last", 2, { light_beats: 2 }],
  ])("%s, once what it needs is on", async (name, v, params) => {
    const on = { punch_pct: 5, shake: 10, drop_in: "flash" as const, light: "flash" as const };
    begin({ motion: { on: true, intensity: 50, params: on } });
    renderScreen();
    const p = await panel();
    await ready_(p);
    drag(p.getByRole("slider", { name }), v);
    await waitFor(() => expect(lastPatch().motion?.params).toEqual({ ...on, ...params }));
  });

  it.each([
    ["Direction", "Take turns", { direction: "alternate" }],
    ["Feel", "Snap", { ease: "snap" }],
    ["Way in", "Whip", { drop_in: "whip" }],
    ["Lights", "Strobe", { light: "strobe" }],
    ["Aim", "Center", { aim: "centre" }],
  ])("%s: %s", async (row, option, params) => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    fireEvent.click(within(p.getByRole("radiogroup", { name: row })).getByRole("radio", { name: option }));
    await waitFor(() => expect(lastPatch()).toEqual({ motion: { on: true, intensity: 50, params } }));
  });

  it("the pulse: how often, and in which sections (only those in the song map)", async () => {
    begin({ motion: { on: true, intensity: 50, params: { pulse_pct: 4 } } });
    renderScreen();
    const p = await panel();
    await ready_(p);
    const chips = within(p.getByRole("group", { name: "Pulse in" }));
    expect(chips.getByRole("button", { name: "Drop" })).toHaveAttribute("aria-pressed", "true");
    expect(chips.queryByRole("button", { name: "Hook" })).toBeNull();
    fireEvent.click(chips.getByRole("button", { name: "Groove" }));
    await waitFor(() => expect(new Set(lastPatch().motion?.params?.pulse_kinds)).toEqual(new Set(["drop", "groove"])));
    fireEvent.click(within(p.getByRole("radiogroup", { name: "Pulse on" })).getByRole("radio", { name: "Every bar" }));
    await waitFor(() => expect(lastPatch().motion?.params).toMatchObject({ pulse_every: 4, pulse_pct: 4 }));
    expect(lastPatch().motion?.params?.pulse_kinds).toHaveLength(2);
  });

  it("a zoom typed as a number: kept in range and on its steps, Esc puts it back", async () => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    const box = p.getByRole("textbox", { name: "Drop zoom, number" });
    expect(box).toHaveValue("6");
    fireEvent.change(box, { target: { value: "9" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveValue("6");
    fireEvent.change(box, { target: { value: "12.3" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(lastPatch().motion?.params?.zoom).toMatchObject({ drop: 12.5, build: 5, other: 3 }));
    const sent = a.patchEffects.mock.calls.length;
    for (const words of ["abc", "-", "  "]) {
      fireEvent.change(box, { target: { value: words } });
      fireEvent.keyDown(box, { key: "Enter" });
      expect(box).toHaveValue("12.5"); // no number in it: the old one stays
    }
    expect(a.patchEffects.mock.calls).toHaveLength(sent);
    fireEvent.change(box, { target: { value: "500%" } });
    fireEvent.blur(box);
    await waitFor(() => expect(lastPatch().motion?.params?.zoom).toMatchObject({ drop: 30 }));
  });

  it("two quick changes both stay", async () => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    drag(p.getByRole("slider", { name: "Handheld" }), 40);
    drag(p.getByRole("slider", { name: "Punch" }), 10);
    await waitFor(() => expect(lastPatch().motion?.params).toEqual({ shake: 40, punch_pct: 10 }));
  });

  it("a row that needs another one is off, and says what to do", async () => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    for (const [name, why] of [["Punch length", "Turn up Punch first."], ["Way in lasts", "Pick Flash or Whip first."], ["Brightness", "Pick Flash or Strobe first."], ["Sway speed", "Turn up Handheld first."]]) {
      const s = p.getByRole("slider", { name });
      expect(s).toBeDisabled();
      expect(s).toHaveAccessibleDescription(why);
    }
    expect(p.getAllByText("Pick Flash or Strobe first.")).toHaveLength(1);
    drag(p.getByRole("slider", { name: "Punch" }), 10);
    await waitFor(() => expect(p.getByRole("slider", { name: "Punch length" })).toBeEnabled());
  });

  it("color split says it is only in the MP4", async () => {
    begin({ motion: { on: true, intensity: 50, params: { split_pct: 40 } } });
    renderScreen();
    const p = await panel();
    await ready_(p);
    expect(p.getByText("Saved MP4 only")).toBeInTheDocument();
    expect(p.getByText("Color split shows only in the saved MP4.")).toBeInTheDocument();
  });
});

describe("staying sharp", () => {
  it("a camera with no spare pixels: said, with the way out", async () => {
    sharp = 0;
    renderScreen();
    const p = await panel();
    await ready_(p);
    expect(p.getByText("Cam 2 has no spare pixels, so it stays still.")).toBeInTheDocument();
    expect(p.getByText("This camera has no spare pixels, so it stays still. Turn off Keep sharp to move it.")).toBeInTheDocument();
    expect(p.getByText("Stays sharp up to 38% zoom")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Turn off Keep sharp" }));
    await waitFor(() => expect(lastPatch()).toEqual({ keep_sharp: false }));
    await waitFor(() => expect(p.queryByText("Cam 2 has no spare pixels, so it stays still.")).toBeNull());
    fireEvent.click(p.getByRole("switch", { name: "Keep the picture sharp" }));
    await waitFor(() => expect(lastPatch()).toEqual({ keep_sharp: true }));
  });
  it("a camera just the video's size moves a little: said over the presets once the Motion asks for more", async () => {
    sharp = 4;
    begin({ motion: byId("club").setting });
    renderScreen();
    const p = await panel();
    await ready_(p);
    const note = p.getByText("Cam 2 has no spare pixels, so it zooms 4% at most.");
    expect(note.compareDocumentPosition(p.getByRole("radio", { name: /Still/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(p.getByText("No spare pixels: zooms 4% at most")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Turn off Keep sharp" }));
    await waitFor(() => expect(p.queryByText("Cam 2 has no spare pixels, so it zooms 4% at most.")).toBeNull());
    expect(p.getByText("No spare pixels: more than 4% zoom softens it")).toBeInTheDocument();
  });
  it("nothing is said while the Motion asks for no more than it gets", async () => {
    sharp = 4;
    begin({ motion: { on: true, intensity: 100, params: { zoom_pct: 3 } } });
    renderScreen();
    const p = await panel();
    await ready_(p);
    expect(p.queryByRole("button", { name: "Turn off Keep sharp" })).toBeNull();
  });
  it("each camera's share is saved on the camera", async () => {
    a.patchCamera.mockResolvedValue({} as never);
    renderScreen();
    const p = await panel();
    await ready_(p);
    drag(p.getByRole("slider", { name: "Cam 2 motion" }), 35);
    await waitFor(() => expect(a.patchCamera).toHaveBeenCalledWith("p1", "c2", { motion_pct: 35 }));
    expect(a.patchEffects).not.toHaveBeenCalled();
  });
});

describe("below the whole set", () => {
  it("a section type: one number of its own, the rest followed, and back again", async () => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    await openKind(p, "Drop");
    await waitFor(() => expect(p.getByRole("slider", { name: "Zoom" })).toBeInTheDocument());
    drag(p.getByRole("slider", { name: "Handheld" }), 25);
    await waitFor(() => expect(lastPatch()).toEqual({ kinds: { drop: { on: true, intensity: 50, inherit_zoom: true, params: { shake: 25 } } } }));
    fireEvent.click(await p.findByRole("button", { name: "Reset Handheld" }));
    await waitFor(() => expect(lastPatch()).toEqual({ kinds: {} }));
    drag(p.getByRole("slider", { name: "Zoom" }), 20);
    await waitFor(() => expect(lastPatch()).toEqual({ kinds: { drop: { on: true, intensity: 50, params: { zoom_pct: 20 } } } }));
  });

  it("the whole set lists what has its own, and Clear all puts it back in one step", async () => {
    begin({ kinds: { build: byId("hype").setting } }, SHOTS.map((s, i) => (i === 7 ? { ...s, motion: byId("still").setting, locked: true } : s)));
    renderScreen();
    const p = await panel();
    await ready_(p);
    const own = within(p.getByRole("region", { name: "Own Motion" }));
    expect(own.getByRole("button", { name: "Own Motion" })).toHaveAccessibleDescription("2");
    fireEvent.click(own.getByRole("button", { name: "Own Motion" }));
    expect(own.getByText("Hype")).toBeInTheDocument();
    fireEvent.click(own.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(lastPatch()).toMatchObject({ kinds: {} }));
    await waitFor(() => expect(a.patchShots.mock.calls.at(-1)![1]).toMatchObject([{ op: "set_motion", motion: null }]));
    expect(await own.findByText("Pick a song, section or cut on the timeline to give it its own.")).toBeInTheDocument();
  });

  it("one cut: a preset locks it, and \"Use the section's Motion\" takes it back", async () => {
    renderScreen();
    const p = await panel();
    await ready_(p);
    fireEvent.keyDown(window, { code: "Period", key: "." });
    await waitFor(() => expect(p.getByRole("navigation", { name: "Editing level" })).toHaveTextContent(/Cut 2$/));
    fireEvent.click(tile(await ready_(p), "Bounce"));
    await waitFor(() => expect(a.patchShots.mock.calls.at(-1)![1]).toMatchObject([{ op: "set_motion", motion: byId("bounce").setting }]));
    fireEvent.click(await p.findByRole("button", { name: "Use the section's Motion" }));
    await waitFor(() => expect(a.patchShots.mock.calls.at(-1)![1]).toMatchObject([{ op: "set_motion", motion: null }]));
  });
});
