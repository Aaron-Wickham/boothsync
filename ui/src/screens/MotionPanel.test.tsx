/**
 * The Motion step's panel (Phase 4c Task 5): the editing ladder for Motion, from the whole set down to
 * one cut. Each level: Motion on/off, strength, the zoom line and where the value comes from, ↺ Reset
 * where the level has its own; no silent overwrites (Review Focus 3); a cut's Motion locks it (Review
 * Focus 4). The engine is a small fake: settings and shots live in `state`, each answer reads them.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSetting, EffectSettings, EngineEvent, Project, Shot, ShotOp, SyncResult } from "../api/types";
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
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(), saveDefaultsFromProject: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, subscribe } from "../api/client";
import App from "../App";
import { resetFxPreview } from "../lib/useProgramEffects";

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
 * The analysis fixture's sections (px = t / 2): calm 10–300, build 300–410, drop 410–600 (Cuts 3 and 4),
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
const viewNow = (): EditView => ({ status: "ready", edit: mkEdit(state.shots), settings, effects: state.effects, footage: {}, blocked_reason: null, warning: null });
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
  // a re-roll keeps locked cuts as they are (their Motion too) and replaces the others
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
const crumbNames = (p: Q) => within(p.getByRole("navigation", { name: "Editing level" })).getAllByRole("button").map((b) => b.textContent);
const current = (p: Q) => within(p.getByRole("navigation", { name: "Editing level" })).getByRole("button", { current: true });
const editLane = async () => screen.findByRole("group", { name: "Edit" });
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
const motionSwitch = (p: Q, name = "Motion") => p.getByRole("switch", { name });
const slider = (p: Q) => p.getByRole("slider", { name: "Motion strength" });
/** a slider release at `v` (the commit rule: on release) */
const slide = (p: Q, v: number) => {
  const s = slider(p);
  fireEvent.pointerDown(s);
  fireEvent.change(s, { target: { value: String(v) } });
  fireEvent.pointerUp(window);
};
const openKind = async (name: RegExp) => {
  const p = await panel();
  fireEvent.click(p.getByRole("button", { name }));
  return p;
};

describe("Motion panel: whole set", () => {
  it("opens on the whole set: switch, strength, the zoom line, Section types, Show in preview, new-project settings; no amber of its own", async () => {
    renderScreen();
    const p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set"]);
    expect(p.getByText("Editing")).toBeInTheDocument();
    expect(motionSwitch(p)).toHaveAttribute("aria-checked", "true");
    expect(slider(p)).toHaveValue("50");
    expect(p.getByText("Zoom in up to 6% on drops")).toBeInTheDocument();
    const types = within(p.getByRole("list", { name: "Section types" })).getAllByRole("button").map((b) => b.textContent);
    expect(types).toEqual(["All drops · zoom in 6%", "All builds · zoom in 5%", "All grooves · zoom in 4%", "All calm · zoom in 2%", "All mixes · zoom in 3%"]);
    expect(p.getByRole("switch", { name: "Show in preview" })).toBeInTheDocument();
    expect(p.getByRole("button", { name: "Use these settings for new projects" })).toBeInTheDocument();
    expect(p.queryAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(0);
    // the strip's copy is unchanged
    expect(screen.getByText("Motion zooms in and out on every cut, bigger on drops.")).toBeInTheDocument();
  });

  it("with nothing beneath, a strength change is sent at once as one effects patch", async () => {
    renderScreen();
    const p = await panel();
    slide(p, 70);
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: ON(70) }));
    expect(a.patchShots).not.toHaveBeenCalled();
    await waitFor(() => expect(p.getByText("Zoom in up to 8% on drops")).toBeInTheDocument());
  });

  it("no silent overwrites: Keep sends only the whole set; Change it too clears the section; each is one undo step", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] });
    renderScreen();
    const p = await panel();
    fireEvent.click(motionSwitch(p));
    expect(p.getByText("Drop 1 · Song 1 has its own Motion (30), which wins over this.")).toBeInTheDocument();
    expect(p.getByText("Motion off · not changed yet")).toBeInTheDocument();
    expect(motionSwitch(p)).toHaveAttribute("aria-checked", "false"); // the pending value shows
    expect(a.patchEffects).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Keep Drop 1 · Song 1's" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: OFF(50) }));

    fireEvent.click(motionSwitch(p));
    fireEvent.click(await p.findByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { motion: ON(50), kinds: {}, songs: [], parts: [] });
    expect(a.patchShots).not.toHaveBeenCalled();

    undoKey();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(3));
    expect(a.patchEffects.mock.calls[2][1]).toMatchObject({ motion: OFF(50), parts: [{ t: 505, effects: { motion: ON(30) } }] });
    undoKey();
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(4));
    expect(a.patchEffects.mock.calls[3][1]).toMatchObject({ motion: ON(50), parts: [{ t: 505, effects: { motion: ON(30) } }] });
  });

  it("Change them too with a cut beneath sends the settings and the cut's clear together: one ⌘Z puts both back", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ kinds: { groove: ON(40) } }, shots);
    renderScreen();
    const p = await panel();
    slide(p, 60);
    expect(p.getByText("2 settings below have their own Motion.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { motion: ON(60), kinds: {}, songs: [], parts: [] });
    expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 550, motion: null }]);
    await waitFor(() => expect(live()).toHaveTextContent("Motion strength 60."));

    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenCalledTimes(2);
    expect(a.patchEffects.mock.calls[1][1]).toMatchObject({ motion: ON(50), kinds: { groove: ON(40) } });
    const restore = a.patchShots.mock.calls[1][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots.find((s) => s.start === 500)?.motion).toEqual(ON(20));
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Change Motion."));
    // that was the only step: a second ⌘Z sends nothing
    undoKey();
    await new Promise((r) => setTimeout(r, 20));
    expect(a.patchShots).toHaveBeenCalledTimes(2);
    expect(a.patchEffects).toHaveBeenCalledTimes(2);
  });
});

describe("Motion panel: a section type", () => {
  it("shows the whole set × its factor until changed; a change stores an absolute value; ↺ Reset falls back", async () => {
    renderScreen();
    const p = await openKind(/^All builds/);
    expect(crumbNames(p)).toEqual(["Whole set", "All builds"]);
    expect(p.getByText("Zoom in 5%")).toBeInTheDocument();
    expect(p.getByText("Motion: zoom in 5% · from Whole set")).toBeInTheDocument();
    fireEvent.click(motionSwitch(p));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { kinds: { build: OFF(43) } }));
    expect(await p.findByText("Custom for all builds · Whole set: 43")).toBeInTheDocument();
    expect(p.getByText("Motion off")).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent("All builds: Motion off."));
    fireEvent.click(p.getByRole("button", { name: "↺ Reset" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { kinds: {} }));
    expect(await p.findByText("Motion: zoom in 5% · from Whole set")).toBeInTheDocument();
  });

  it("Keep theirs sends only the kind; Change them too also clears its sections and cuts, as one undo step", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] }, shots);
    renderScreen();
    const p = await openKind(/^All drops/);
    slide(p, 80);
    expect(p.getByText("2 settings below have their own Motion.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Keep theirs" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { kinds: { drop: ON(80) } }));
    expect(a.patchShots).not.toHaveBeenCalled();

    slide(p, 90);
    fireEvent.click(await p.findByRole("button", { name: "Change them too" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { kinds: { drop: ON(90) }, parts: [] });
    expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 550, motion: null }]);
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", expect.objectContaining({ kinds: { drop: ON(80) }, parts: [{ t: 505, effects: { motion: ON(30) } }] }));
    expect((a.patchShots.mock.calls[1][1][0] as { edit: Edit }).edit.shots.find((s) => s.start === 500)?.motion).toEqual(ON(20));
  });
});

describe("Motion panel: precedence through the UI (Review Focus 2)", () => {
  it("each level reads the most specific value; on/off follows it", async () => {
    const shots = SHOTS.map((s) => (s.start === 500 ? { ...s, motion: ON(20), locked: true } : s));
    begin({ kinds: { drop: ON(40) }, songs: [{ t: 505, motion: ON(80) }], parts: [{ t: 505, effects: { motion: OFF(50) } }] }, shots);
    renderScreen();
    await editLane();
    // a section switched off beats its kind switched on
    fireEvent.click(part(/^Drop, Song 1/));
    let p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1"]);
    expect(motionSwitch(p)).toHaveAttribute("aria-checked", "false");
    expect(p.getByText("Custom for Drop 1 · All drops: 40")).toBeInTheDocument();
    // a cut's own Motion beats its section
    await press(275); // 550 s: Cut 4
    p = await panel();
    expect(current(p)).toHaveTextContent("Cut 4");
    expect(motionSwitch(p, "Motion on this cut")).toHaveAttribute("aria-checked", "true");
    expect(p.getByText("Zoom in 2%")).toBeInTheDocument();
    expect(p.getByText("Custom for Cut 4 · Drop 1: off")).toBeInTheDocument();
    // a section without its own: the song (× the groove's factor)
    fireEvent.click(part(/^Groove, Song 1/));
    p = await panel();
    expect(p.getByText("Motion: zoom in 6% · from Song 1")).toBeInTheDocument();
    // a song with its own
    fireEvent.click(songButton(/^Song 1,/));
    p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "Song 1"]);
    expect(p.getByText("Zoom in up to 10% on drops")).toBeInTheDocument();
    expect(p.getByText("Custom for Song 1 · Whole set: 50")).toBeInTheDocument();
  });

  it("a song asks when a section type beneath wins: the question says it changes every song", async () => {
    begin({ kinds: { drop: ON(40) } });
    renderScreen();
    await editLane();
    fireEvent.click(songButton(/^Song 1,/));
    const p = await panel();
    fireEvent.click(motionSwitch(p));
    expect(p.getByText("All drops has its own Motion (40), which wins over a song's setting.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Keep All drops'" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { songs: [{ t: 505, motion: OFF(50) }] }));
    fireEvent.click(motionSwitch(p));
    fireEvent.click(await p.findByRole("button", { name: "Change All drops too — every song" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(2));
    expect(a.patchEffects).toHaveBeenLastCalledWith("p1", { songs: [{ t: 505, motion: ON(50) }], parts: [], kinds: {} });
  });
});

describe("Motion panel: a range", () => {
  it("across sections: writes to every section it covers in one request, each keeping its strength on a switch", async () => {
    renderScreen();
    await press(160, { to: 260 }); // the build to the drop's second cut
    const p = await panel();
    expect(p.getByRole("heading", { name: "Applies to 2 sections" })).toBeInTheDocument();
    expect(p.getByText("Mixed")).toBeInTheDocument();
    fireEvent.click(motionSwitch(p));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledTimes(1));
    expect(a.patchEffects).toHaveBeenCalledWith("p1", { parts: [{ t: 355, effects: { motion: OFF(43) } }, { t: 505, effects: { motion: OFF(50) } }] });
  });

  it("inside one section: writes to the cuts, which lock", async () => {
    renderScreen();
    await press(575, { to: 750 }); // 1150 s to 1500 s: Cuts 7 and 8, both in the last groove
    const p = await panel();
    expect(p.getByRole("heading", { name: "Applies to 2 cuts" })).toBeInTheDocument();
    expect(p.getByText("Changing Motion locks these cuts.")).toBeInTheDocument();
    fireEvent.click(motionSwitch(p));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect(a.patchShots).toHaveBeenCalledWith("p1", [
      { op: "set_motion", t: 1250, motion: OFF(30) },
      { op: "set_motion", t: 1550, motion: OFF(30) },
    ]);
    expect(a.patchEffects).not.toHaveBeenCalled();
  });
});

describe("Motion panel: one cut (Review Focus 4)", () => {
  it("Motion on this cut locks it, survives a re-roll, and undo puts it back", async () => {
    renderScreen();
    await press(230); // 460 s: Cut 3
    const p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1", "Cut 3"]);
    expect(p.getByRole("heading", { name: "Cut 3" })).toBeInTheDocument();
    expect(motionSwitch(p, "Motion on this cut")).toHaveAttribute("aria-checked", "true");
    expect(p.getByText("Motion: zoom in 6% · from Whole set")).toBeInTheDocument();
    expect(p.getByText("Changing Motion locks the cut.")).toBeInTheDocument();
    expect(p.queryByRole("button", { name: "↺ Use the section's Motion" })).toBeNull();
    slide(p, 25);
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 455, motion: ON(25) }]));
    expect(a.patchEffects).not.toHaveBeenCalled();
    expect(await p.findByText("Custom for Cut 3 · Whole set: 50")).toBeInTheDocument();
    expect(state.shots[2]).toMatchObject({ locked: true, motion: ON(25) });
    // the amber dot on the cut
    const lane = await editLane();
    await waitFor(() => expect(within(lane).getByRole("button", { name: /^Shot 3,.*has its own setting/ })).toBeInTheDocument());

    // a re-roll keeps the locked cut and its Motion
    fireEvent.click(p.getByRole("button", { name: "Edit actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Re-roll all" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(p.getByText("Custom for Cut 3 · Whole set: 50")).toBeInTheDocument());

    // undo the re-roll, then the Motion: the cut is back as it was
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
    const restore = a.patchShots.mock.calls[2][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots[2].locked).toBe(false);
    expect(restore.edit.shots[2].motion ?? null).toBeNull();
    expect(await p.findByText("Motion: zoom in 6% · from Whole set")).toBeInTheDocument();
  });

  it("↺ Use the section's Motion clears the cut's own; the cut stays locked", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] }, SHOTS.map((s) => (s.start === 410 ? { ...s, motion: OFF(20), locked: true } : s)));
    renderScreen();
    await press(230);
    const p = await panel();
    expect(motionSwitch(p, "Motion on this cut")).toHaveAttribute("aria-checked", "false");
    expect(p.getByText("Custom for Cut 3 · Drop 1: 30")).toBeInTheDocument();
    expect(p.queryByText("A re-roll replaces this cut's Motion.")).toBeNull();
    fireEvent.click(p.getByRole("button", { name: "↺ Use the section's Motion" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_motion", t: 455, motion: null }]));
    expect(await p.findByText("Motion: zoom in 4% · from Drop 1")).toBeInTheDocument();
    expect(state.shots[2].locked).toBe(true);
  });

  it("an unlocked cut with its own Motion says a re-roll replaces it", async () => {
    begin({}, SHOTS.map((s) => (s.start === 410 ? { ...s, motion: ON(20) } : s)));
    renderScreen();
    await press(230);
    const p = await panel();
    expect(p.getByText("A re-roll replaces this cut's Motion.")).toBeInTheDocument();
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
    expect(crumbNames(p)).toEqual(["Whole set"]);
    fireEvent.click(p.getByRole("button", { name: /^All drops/ }));
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(crumbNames(p)).toEqual(["Whole set"]);
  });

  it("custom dots show Motion marks on the Motion step (not the Cuts step's)", async () => {
    begin({ parts: [{ t: 505, effects: { motion: ON(30) } }] });
    renderScreen();
    await editLane();
    await waitFor(() => expect(part(/^Drop, Song 1/)).toHaveAccessibleName(/, has its own setting\.$/));
    expect(part(/^Build, Song 1/)).not.toHaveAccessibleName(/has its own setting/);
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
