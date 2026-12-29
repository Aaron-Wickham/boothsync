/**
 * The Motion step's panel: the editing ladder, from the whole set down to one cut. Where each level's Motion comes
 * from, no silent overwrites (Review Focus 3), a cut's Motion locks it (Review Focus 4), half saves, and the Motion
 * row. The presets here are four plain strengths; the real ones and every number: MotionNumbers.test.tsx.
 * The engine is a small fake: settings and shots live in `state`, each answer reads them.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSetting, EffectSettings, EngineEvent, MotionCatalogue, MotionInfo, Project, Shot, ShotOp, SyncResult } from "../api/types";
import { FX } from "../lib/fxFixture";
import { ready } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(), patchCamera: vi.fn(),
      getMotion: vi.fn(), applyMotionPreset: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import type { MotionCtx } from "../components/motion/levels";
import { RangePlace } from "../components/motion/NumberLevels";
import { NO_SWITCHES, unitNumbers } from "../lib/motionNumbers";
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
const OFF = (intensity = 50): EffectSetting => ({ on: false, intensity });

/** the fake engine's state: what every answer is built from */
let state: { effects: EffectSettings; shots: Shot[] };
const mkEdit = (shots: Shot[]): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const PRESETS = [["Off", OFF()], ["Low", ON(25)], ["Medium", ON(50)], ["High", ON(75)]] as const;
const catalogue = { ...(engine.catalogue as unknown as MotionCatalogue), presets: PRESETS.map(([name, setting]) => ({ id: name.toLowerCase(), name, detail: "", builtin: true, setting })) };
const motionInfo = (): MotionInfo => ({
  preset: { id: "medium", name: "Medium" },
  numbers: unitNumbers({ own: state.effects.motion, below: [], kind: null }, NO_SWITCHES),
  overrides: { kinds: 0, sections: 0, songs: 0, cuts: 0 },
  cameras: [],
  not_carried: [],
});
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
    localStorage.setItem("boothsync:cuts:fine-tune", "true"); // open: these tests use the rows under it
    localStorage.setItem("boothsync:motion:fine-tune", "true");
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
  resetMotionCatalogue();
  a.getMotion.mockResolvedValue(catalogue);
  a.applyMotionPreset.mockImplementation(async (_id, body) => {
    const motion = catalogue.presets.find((p) => p.id === body.preset_id)!.setting;
    state = { ...state, effects: { ...state.effects, motion, ...(body.clear_overrides && { kinds: {}, songs: [], parts: [] }) } };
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
const panel = async () => {
  const p = within(await screen.findByRole("region", { name: "Motion controls" }));
  await p.findByRole("radiogroup", { name: "Motion" }); // the presets are read
  return p;
};
/** The ladder's steps; at the whole set there is nowhere to go back to, so it isn't shown. */
const crumbNames = (p: Q) => {
  const nav = p.queryByRole("navigation", { name: "Editing level" });
  return nav ? within(nav).getAllByRole("button").map((b) => b.textContent) : [];
};
const current = (p: Q) => within(p.getByRole("navigation", { name: "Editing level" })).getByRole("button", { current: true });
const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const live = () => screen.getByTestId("tl-live");
const press = async (x: number, opts: { to?: number } = {}) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1 });
  if (opts.to !== undefined) fireEvent.pointerMove(window, { clientX: opts.to, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: opts.to ?? x, pointerId: 1 });
};
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key|^Digit/, ""), ...init });
const undoKey = () => key("KeyZ", { key: "z", metaKey: true });
const part = (name: RegExp) => within(screen.getByTestId("parts-row")).getByRole("button", { name });
const songButton = (name: RegExp) => within(screen.getByTestId("songs-row")).getByRole("button", { name });
/** the presets, at whatever level is open */
const motionRow = (p: Q) => within(p.getByRole("radiogroup", { name: "Motion" }));
const opt = (p: Q, label: string) => motionRow(p).getByRole("radio", { name: new RegExp(`^${label}`) });
/** a preset click (it commits at once) */
const pick = (p: Q, label: string) => fireEvent.click(opt(p, label));
const openKind = async (kind: string) => {
  const p = await panel();
  fireEvent.click(p.getByRole("button", { name: `All ${kind.toLowerCase()}s` }));
  return p;
};

describe("Motion panel: whole set", () => {
  it("opens on the whole set: the presets, a chip per section type, the eye; no accent of its own", async () => {
    renderScreen();
    const p = await panel();
    expect(crumbNames(p)).toEqual([]);
    expect(p.getByText("Editing")).toBeInTheDocument();
    expect(opt(p, "Medium")).toBeChecked();
    expect(motionRow(p).getAllByRole("radio")).toHaveLength(4);
    const types = within(p.getByRole("region", { name: "One section type" })).getAllByRole("button").map((b) => b.textContent);
    expect(types).toEqual(["All intros", "All grooves", "All builds", "All drops", "All mixes"]);
    expect(p.getByRole("switch", { name: "Show in preview" })).toBeInTheDocument();
    expect(p.queryByRole("button", { name: "Use these settings for new projects" })).toBeNull();
    expect(p.queryAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(0);
    expect(await screen.findByText("Medium motion")).toBeInTheDocument();
  });

  it("no silent overwrites: Keep sends only the whole set; Change it too clears the section; each is one undo step", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(25) } }] });
    renderScreen();
    const p = await panel();
    pick(p, "Off");
    expect(p.getByText("Drop 1 · Song 1 has its own Motion (Low), which wins over this.")).toBeInTheDocument();
    expect(p.getByText("Off · not changed yet")).toBeInTheDocument();
    expect(opt(p, "Off")).toBeChecked(); // the pending value shows
    expect(a.applyMotionPreset).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Keep Drop 1 · Song 1's" }));
    await waitFor(() => expect(a.applyMotionPreset).toHaveBeenCalledWith("p1", { preset_id: "off" }));

    pick(p, "Medium");
    fireEvent.click(await p.findByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(a.applyMotionPreset).toHaveBeenLastCalledWith("p1", { preset_id: "medium", clear_overrides: true }));
    expect(a.patchShots).not.toHaveBeenCalled();

    undoKey();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects.mock.calls[0][1]).toMatchObject({ motion: OFF(50), parts: [{ t: 505, effects: { motion: ON(25) } }] });
    undoKey();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects.mock.calls[1][1]).toMatchObject({ motion: ON(50), parts: [{ t: 505, effects: { motion: ON(25) } }] });
  });

  it("Change them too with a cut beneath sends the settings and the cut's clear together: one ⌘Z puts both back", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ kinds: { groove: ON(25) } }, shots);
    renderScreen();
    const p = await panel();
    pick(p, "High");
    expect(p.getByText("2 settings below have their own Motion.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.applyMotionPreset).toHaveBeenCalledWith("p1", { preset_id: "high", clear_overrides: true });
    expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 550, motion: null }]);
    await waitFor(() => expect(live()).toHaveTextContent("Motion: High."));

    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenCalledTimes(1);
    expect(a.patchEffects.mock.calls[0][1]).toMatchObject({ motion: ON(50), kinds: { groove: ON(25) } });
    const restore = a.patchShots.mock.calls[1][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots.find((s) => s.start === 500)?.motion).toEqual(ON(20));
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Change Motion."));
    // that was the only step: a second ⌘Z sends nothing
    undoKey();
    await quiet();
    expect(a.patchShots).toHaveBeenCalledTimes(2);
    expect(a.patchEffects).toHaveBeenCalledTimes(1);
  });
});

describe("Motion panel: zoom per camera", () => {
  it("the Motion row follows each camera's zoom: an Off camera's cuts have no wedge", async () => {
    const proj = set012();
    proj.cameras = [proj.cameras[0], { ...proj.cameras[1], zoom: "off" }];
    a.getProject.mockResolvedValue(proj);
    renderScreen();
    const row = within(await screen.findByRole("group", { name: "Motion" }));
    const cut4 = await row.findByRole("button", { name: "Cut 4: No zoom · camera set to Off." });
    expect(cut4.querySelector(".motion-wedge")).toBeNull();
    expect(row.getByRole("button", { name: "Cut 3: Zoom in 6% · from Whole set." }).querySelector(".motion-wedge")).not.toBeNull();
  });
});

describe("Motion panel: when it can't change", () => {
  it("a failed save puts the preset back and says what to do", async () => {
    a.applyMotionPreset.mockRejectedValue(new ApiError(0, "network", "down"));
    renderScreen();
    const p = await panel();
    pick(p, "High");
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Not saved. Try again"));
    expect(opt(p, "Medium")).toBeChecked();
  });

  it("without cuts the presets are drawn but off, with the reason in text", async () => {
    a.getEdit.mockImplementation(async () => ({ ...viewNow(), status: "none", edit: null }));
    a.generateEdit.mockRejectedValue(new ApiError(500, "internal", "boom")); // the first cuts couldn't be made
    renderScreen();
    const p = await panel();
    const reason = p.getByText("Make cuts to use Motion.");
    for (const r of motionRow(p).getAllByRole("radio")) expect(r).toBeDisabled();
    expect(p.getByRole("radiogroup", { name: "Motion" })).toHaveAttribute("aria-describedby", reason.id);
    expect(p.getByRole("switch", { name: "Show in preview" })).toBeEnabled();
  });

  it("a stale edit says Motion already follows the song map, and still changes", async () => {
    a.getEdit.mockImplementation(async () => ({ ...viewNow(), status: "stale" }));
    renderScreen();
    const p = await panel();
    expect(p.getByText("Motion already follows the song map. Cuts update when you click Update cuts.")).toBeInTheDocument();
    expect(opt(p, "High")).toBeEnabled();
  });

  it("the engine being away turns the presets off, with its reason", async () => {
    renderScreen();
    const p = await panel();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    act(() => {
      emit({ type: "disconnected" } as EngineEvent);
      vi.advanceTimersByTime(3100);
    });
    vi.useRealTimers();
    await waitFor(() => expect(opt(p, "High")).toBeDisabled());
    expect(screen.getAllByText("Reconnecting…").length).toBeGreaterThan(0);
    expect(p.getByRole("radiogroup", { name: "Motion" }).getAttribute("aria-describedby")).toBeTruthy();
  });
});

describe("Motion panel: a section type", () => {
  it("shows the whole set's preset until changed; a change stores the preset; Reset falls back", async () => {
    renderScreen();
    const p = await openKind("Build");
    expect(crumbNames(p)).toEqual(["Whole set", "All builds"]);
    expect(opt(p, "Medium")).toBeChecked();
    expect(p.getByText("From Whole set: Medium")).toBeInTheDocument();
    pick(p, "Off");
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { kinds: { build: OFF(50) } }));
    expect(await p.findByText("Custom for all builds · Whole set: Medium")).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent("All builds: Still."));
    fireEvent.click(p.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { kinds: {} }));
    expect(await p.findByText("From Whole set: Medium")).toBeInTheDocument();
  });

  it("Keep theirs sends only the kind; Change them too also clears its sections and cuts, as one undo step", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] }, shots);
    renderScreen();
    const p = await openKind("Drop");
    pick(p, "High");
    expect(p.getByText("2 settings below have their own Motion.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Keep theirs" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { kinds: { drop: ON(75) } }));
    expect(a.patchShots).not.toHaveBeenCalled();

    pick(p, "Low");
    fireEvent.click(await p.findByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { kinds: { drop: ON(25) }, parts: [] });
    expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 550, motion: null }]);
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", expect.objectContaining({ kinds: { drop: ON(75) }, parts: [{ t: 505, effects: { motion: ON(30) } }] }));
    expect((a.patchShots.mock.calls[1][1][0] as { edit: Edit }).edit.shots.find((s) => s.start === 500)?.motion).toEqual(ON(20));
  });
});

describe("Motion panel: precedence through the UI (Review Focus 2)", () => {
  it("each level reads the most specific value; on/off follows it", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ kinds: { drop: ON(25) }, songs: [{ t: 505, motion: ON(75) }], parts: [{ t: 505, effects: { motion: OFF(50) } }] }, shots);
    renderScreen();
    await editLane();
    // a section switched off beats its kind switched on
    fireEvent.click(part(/^Drop, Song 1/));
    let p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1"]);
    expect(opt(p, "Off")).toBeChecked();
    expect(p.getByText("Custom for Drop 1 · All drops: Low")).toBeInTheDocument();
    // a cut's own Motion beats its section
    await press(275); // 550 s: Cut 4
    p = await panel();
    expect(current(p)).toHaveTextContent("Cut 4");
    expect(opt(p, "Off")).not.toBeChecked();
    expect(p.getByText("Custom for Cut 4 · Drop 1: Still")).toBeInTheDocument();
    // a section without its own: the song's preset (its zoom × the groove's factor)
    fireEvent.click(part(/^Groove, Song 1/));
    p = await panel();
    expect(opt(p, "High")).toBeChecked();
    expect(p.getByText("From Song 1: High")).toBeInTheDocument();
    // a song with its own
    fireEvent.click(songButton(/^Song 1,/));
    p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "Song 1"]);
    expect(p.getByText("Custom for Song 1 · Whole set: Medium")).toBeInTheDocument();
  });

  it("a song asks when a section type beneath wins: the question says it changes every song", async () => {
    begin({ kinds: { drop: ON(25) } });
    renderScreen();
    await editLane();
    fireEvent.click(songButton(/^Song 1,/));
    const p = await panel();
    pick(p, "Off");
    expect(p.getByText("All drops have their own Motion (Low), which wins over a song's setting.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Keep theirs" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { songs: [{ t: 505, motion: OFF(50) }] }));
    pick(p, "Medium");
    fireEvent.click(await p.findByRole("button", { name: "Change all drops too, in every song" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { songs: [{ t: 505, motion: ON(50) }], parts: [], kinds: {} });
  });
});

describe("Motion panel: a range", () => {
  it("across sections: one preset shows as itself; a change writes to every section in one request", async () => {
    renderScreen();
    await press(160, { to: 260 }); // the build to the drop's second cut
    const p = await panel();
    expect(p.getByText("Applies to 2 sections")).toBeInTheDocument();
    expect(opt(p, "Medium")).toBeChecked();
    pick(p, "Off");
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [{ t: 355, effects: { motion: OFF(50) } }, { t: 505, effects: { motion: OFF(50) } }] });
  });

  it("inside one section: writes to the cuts, which lock", async () => {
    renderScreen();
    await press(575, { to: 750 }); // 1150 s to 1500 s: Cuts 7 and 8, both in the last groove
    const p = await panel();
    expect(p.getByText("Applies to 2 cuts")).toBeInTheDocument();
    expect(p.getByText("Changing Motion locks these cuts.")).toBeInTheDocument();
    pick(p, "Off");
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.patchShots).toHaveBeenCalledWith("p1", [
      { op: "set_motion", t: 1250, motion: OFF(50) },
      { op: "set_motion", t: 1550, motion: OFF(50) },
    ]);
    expect(a.patchEffects).not.toHaveBeenCalled();
  });
});

describe("Motion panel: one cut (Review Focus 4)", () => {
  it("Motion on this cut locks it, survives a re-cut, and undo puts it back", async () => {
    renderScreen();
    await press(230); // 460 s: Cut 3
    let p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1", "Cut 3"]);
    expect(opt(p, "Off")).not.toBeChecked();
    expect(p.getByText("From Whole set: Medium")).toBeInTheDocument();
    expect(p.getByText("Changing Motion locks the cut.")).toBeInTheDocument();
    expect(p.queryByRole("button", { name: "Use the section's Motion" })).toBeNull();
    pick(p, "Low");
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 455, motion: ON(25) }]));
    expect(a.patchEffects).not.toHaveBeenCalled();
    expect(await p.findByText("Custom for Cut 3 · Whole set: Medium")).toBeInTheDocument();
    expect(state.shots[2]).toMatchObject({ locked: true, motion: ON(25) });
    // the accent dot on the cut
    const lane = await editLane();
    await waitFor(() => expect(within(lane).getByRole("button", { name: /^Cut 3,.*has its own setting/ })).toBeInTheDocument());

    // a re-cut keeps the locked cut and its Motion (Re-cut all is a Cuts action: the Motion panel has none of them)
    fireEvent.click(screen.getByRole("link", { name: /^Cuts/ }));
    fireEvent.click(within(await screen.findByRole("region", { name: "Edit controls" })).getByRole("button", { name: "Panel actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Re-cut all" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("link", { name: /^Motion/ }));
    p = await panel();
    await waitFor(() => expect(p.getByText("Custom for Cut 3 · Whole set: Medium")).toBeInTheDocument());

    // undo the re-cut, then the Motion: the cut is back as it was
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
    const restore = a.patchShots.mock.calls[2][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots[2].locked).toBe(false);
    expect(restore.edit.shots[2].motion ?? null).toBeNull();
    expect(await p.findByText("From Whole set: Medium")).toBeInTheDocument();
  });

  it("Use the section's Motion clears the cut's own; the cut stays locked", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(25) } }] }, SHOTS.map((s) => (s.start === 410 ? { ...s, motion: OFF(20), locked: true } : s)));
    renderScreen();
    await press(230);
    const p = await panel();
    expect(opt(p, "Off")).toBeChecked();
    expect(p.getByText("Custom for Cut 3 · Drop 1: Low")).toBeInTheDocument();
    expect(p.queryByText("A re-cut replaces this cut's Motion.")).toBeNull();
    fireEvent.click(p.getByRole("button", { name: "Use the section's Motion" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 455, motion: null }]));
    expect(await p.findByText("From Drop 1: Low")).toBeInTheDocument();
    expect(state.shots[2].locked).toBe(true);
  });

  it("an unlocked cut with its own Motion says a re-cut replaces it", async () => {
    begin({}, SHOTS.map((s) => (s.start === 410 ? { ...s, motion: ON(20) } : s)));
    renderScreen();
    await press(230);
    const p = await panel();
    expect(p.getByText("Changing Motion locks the cut. A re-cut replaces this cut's Motion.")).toBeInTheDocument();
  });
});

describe("Motion panel: the timeline", () => {
  it("clicking empty timeline goes to the whole set", async () => {
    renderScreen();
    await editLane();
    fireEvent.click(part(/^Drop, Song 1/));
    const p = await panel();
    expect(current(p)).toHaveTextContent("Drop 1 · Song 1");
    const tracks = screen.getByTestId("tracks");
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(crumbNames(p)).toEqual([]);
    fireEvent.click(p.getByRole("button", { name: "All drops" }));
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(crumbNames(p)).toEqual([]);
  });

  it("custom dots show Motion marks on the Motion step (not the Cuts step's)", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] });
    renderScreen();
    await editLane();
    await waitFor(() => expect(part(/^Drop, Song 1/)).toHaveAccessibleName(/, has its own setting\.$/));
    expect(part(/^Build, Song 1/)).not.toHaveAccessibleName(/has its own setting/);
  });

  it("the Motion row: each cut's wedge says what it zooms and where from; a click selects the cut as the Motion level", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ kinds: { intro: OFF(50) } }, shots);
    renderScreen();
    const row = within(await screen.findByRole("group", { name: "Motion" }));
    const cut3 = await row.findByRole("button", { name: "Cut 3: Zoom in 6% · from Whole set." });
    expect(cut3).toHaveAttribute("title", "Zoom in 6% · from Whole set");
    expect(row.getByRole("button", { name: "Cut 1: Motion off · from All intros." })).toBeInTheDocument();
    const cut4 = row.getByRole("button", { name: "Cut 4: Zoom in 2% · this cut's own, has its own Motion." });
    expect(cut4.querySelector(".custom-dot")).not.toBeNull();
    expect(cut3.querySelector(".custom-dot")).toBeNull();
    // the wedge's height is the zoom over the biggest a preset reaches (High on a drop, 9%): 6% is two thirds
    expect(cut3.querySelector<HTMLElement>(".motion-wedge")?.style.height).toBe("67%");
    expect(row.getByRole("button", { name: /^Cut 1:/ }).querySelector(".motion-wedge")).toBeNull();
    // focus shows the same words
    await waitFor(() => {
      fireEvent.focus(cut3); // again if cuts or a width that landed since took the tip away
      expect(screen.getByTestId("motion-tip")).toHaveTextContent("Zoom in 6% · from Whole set");
    });
    fireEvent.blur(cut3);
    await waitFor(() => expect(screen.queryByTestId("motion-tip")).toBeNull());

    fireEvent.click(cut3);
    const p = await panel();
    expect(current(p)).toHaveTextContent("Cut 3");
    expect(row.getByRole("button", { name: /^Cut 3:.*, selected\.$/ })).toHaveAttribute("aria-current", "true");
    // the same cut is selected on the Cuts row
    expect(within(await editLane()).getByRole("button", { name: /^Cut 3,.*selected/ })).toBeInTheDocument();
  });

  it("the Motion row follows a change at once: a stronger preset grows every wedge", async () => {
    renderScreen();
    const row = within(await screen.findByRole("group", { name: "Motion" }));
    await row.findByRole("button", { name: "Cut 3: Zoom in 6% · from Whole set." });
    pick(await panel(), "High");
    expect(await row.findByRole("button", { name: "Cut 3: Zoom in 9% · from Whole set." })).toBeInTheDocument();
  });

  it("the Drops step's part inspector has no Motion of its own any more", async () => {
    renderScreen("/p/p1/drops");
    await editLane();
    fireEvent.click(part(/^Drop, Song 1/));
    const side = within(await screen.findByRole("region", { name: "Song map details" }));
    expect(side.queryByText("Motion here")).toBeNull();
    expect(side.queryByText("Effects here")).toBeNull();
  });
});

describe("Motion panel: review follow-ups", () => {
  it("half saved: the settings took but the cuts' clears failed — it says so, one undo step, and asks the engine again", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 || s.start === 1400 ? { ...s, motion: ON(20), locked: true } : s));
    begin({}, shots);
    renderScreen();
    const p = await panel();
    a.patchShots.mockRejectedValueOnce(new ApiError(500, "boom"));
    const gets = a.getEdit.mock.calls.length;
    pick(p, "High");
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Motion changed, but 2 cuts kept their own. Try again"));
    expect(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    await waitFor(() => expect(live()).toHaveTextContent("Motion changed, but 2 cuts kept their own. Try again."));
    await waitFor(() => expect(a.getEdit.mock.calls.length).toBeGreaterThan(gets));
    // one undo step puts the settings back (the cuts never changed, so there is nothing to restore there); a second sends nothing
    undoKey();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects.mock.calls[0][1]).toMatchObject({ motion: ON(50) });
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Change Motion."));
    undoKey();
    await quiet();
    expect(a.patchEffects).toHaveBeenCalledTimes(1);
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  it("Try again after a half save sends the cuts' clears again (one undo step) from the fresh view", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 || s.start === 1400 ? { ...s, motion: ON(20), locked: true } : s));
    begin({}, shots);
    renderScreen();
    const p = await panel();
    a.patchShots.mockRejectedValueOnce(new ApiError(500, "boom"));
    pick(p, "High");
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Motion changed, but 2 cuts kept their own. Try again"));
    fireEvent.click(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    const sent = a.patchShots.mock.calls[1][1] as ShotOp[];
    expect(sent.map((o) => o.op === "set_motion" && o.motion)).toEqual([null, null]);
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Saved"));
    expect(state.shots.filter((s) => s.motion != null)).toHaveLength(0);
  });

  it("Try again with no fresh view says nothing was saved and keeps the half-saved message", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 || s.start === 1400 ? { ...s, motion: ON(20), locked: true } : s));
    begin({}, shots);
    renderScreen();
    const p = await panel();
    a.patchShots.mockRejectedValueOnce(new ApiError(500, "boom"));
    pick(p, "High");
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Motion changed, but 2 cuts kept their own. Try again"));
    let down!: (e: unknown) => void;
    a.getEdit.mockReturnValueOnce(new Promise((_, reject) => (down = reject)));
    fireEvent.click(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByTestId("fx-save")).toBeNull()); // it is reading the cuts again
    down(new ApiError(500, "down"));
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Motion changed, but 2 cuts kept their own. Try again"));
    expect(live()).not.toHaveTextContent("Motion changed for every cut");
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  it("a half save forgotten: a later failed save's Try again sends no set_motion clears", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 || s.start === 1400 ? { ...s, motion: ON(20), locked: true } : s));
    begin({}, shots);
    renderScreen();
    const p = await panel();
    a.patchShots.mockRejectedValueOnce(new ApiError(500, "boom"));
    pick(p, "High");
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Motion changed, but 2 cuts kept their own"));
    a.applyMotionPreset.mockRejectedValueOnce(new ApiError(500, "nope"));
    pick(p, "Low");
    fireEvent.click(await p.findByRole("button", { name: /^Keep/ })); // the cuts still have their own Motion: keep them
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Not saved"));
    expect(screen.getByTestId("fx-save")).toHaveAttribute("role", "alert"); // at the top of the panel, by what was clicked
    const reads = a.getEdit.mock.calls.length;
    fireEvent.click(within(screen.getByTestId("fx-save")).getByRole("button", { name: "Try again" }));
    // it reads the cuts again, then sends the change that failed
    await waitFor(() => expect(screen.getByTestId("fx-save")).toHaveTextContent("Saved"));
    expect(a.getEdit.mock.calls.length).toBeGreaterThan(reads);
    const sent = a.applyMotionPreset.mock.calls;
    expect(sent.at(-1)).toEqual(sent.at(-2));
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  it("the lane head says cuts on the Motion step; Unlock all and its dialog are on Cuts", async () => {
    begin({}, SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s)));
    renderScreen();
    await editLane();
    expect(screen.getByTestId("edit-head")).toHaveTextContent(/9 cuts/);
    // Motion's panel holds no Cuts actions: Unlock all cuts is on Cuts, where the cut is edited
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    expect(screen.queryByRole("menuitem", { name: "Unlock all cuts…" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Re-cut all" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("link", { name: /^Cuts/ }));
    fireEvent.click(within(await screen.findByRole("region", { name: "Edit controls" })).getByRole("button", { name: "Panel actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unlock all cuts…" }));
    expect(screen.getByRole("dialog", { name: "Unlock all cuts?" })).toBeInTheDocument();
  });

  it("a range with no sections and no cuts says there is nothing to change", () => {
    const view = viewNow();
    const c = { view, fx: view.effects, data: ready(), edit: view.edit, shots: SHOTS, disabled: false, onLevel: () => {} } as unknown as MotionCtx;
    // after the last section and the last cut (1990 s): nothing there
    render(<RangePlace c={c} range={{ start: 1992, end: 1998 }} />);
    expect(screen.getByText("Nothing to change here.")).toBeInTheDocument();
    expect(screen.queryByText(/Applies to/)).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });
});
