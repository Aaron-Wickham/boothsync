/**
 * Cut features and Motion styles in the panels, Shuffle with choices, and their marks on the rows: the Cuts
 * panel's Style group (four switches, no punch-ins), the Motion panel's Style group (four switches and Into
 * the drop), Shuffle… (three choices side by side, Use this keeps one through the undo history, Cancel keeps
 * nothing), a "continue" piece that reads as part of its cut, and a Motion style's mark on the Motion row.
 */
import { FX } from "../lib/fxFixture";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EffectSettings, Project, Shot, ShuffleResult, SyncResult } from "../api/types";
import { ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(), patchEffects: vi.fn(),
    },
    shuffleEdit: vi.fn(),
    applyShuffle: vi.fn(),
    subscribe: vi.fn(),
  };
});

import { api, applyShuffle, shuffleEdit, subscribe } from "../api/client";
import App from "../App";

const a = vi.mocked(api);
const shuffle = vi.mocked(shuffleEdit);
const apply = vi.mocked(applyShuffle);
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number): SyncResult => ({ ...sync("ok", 0.97), offset_s });
const set012 = (): Project =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 2000 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 2000 })], "c2"), role: "dj_face" },
    ],
    sync: { r1: placed(0), r2: placed(5) },
  });

const base: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
const aimed = (start: number, end: number) => ({
  kind: "motion" as const, start, end, amount: 0.06, scale_from: 1, scale_to: 1.06, style: "aim" as const,
  keys: [{ t: start, scale: 1, x: 0.5, y: 0.5 }, { t: end, scale: 1.06, x: 0.45, y: 0.47 }],
});
/** px = t / 2: Cut 3 (410–500) is aimed at the DJ */
const SHOTS: Shot[] = [
  shot(10, 300, "c1", { part_id: "p1", cut: "start" }),
  shot(300, 410, "c2", { part_id: "p2" }),
  shot(410, 500, "c1", { part_id: "p3", cut: "drop", effects: [aimed(410, 500)] }),
  shot(500, 600, "c2", { part_id: "p3" }),
  shot(600, 900, "c1", { part_id: "p4" }),
  shot(900, 1100, "c2", { part_id: "p5" }),
  shot(1100, 1990, "c1", { part_id: "p6" }),
];
const mkEdit = (shots: Shot[], settings: EditSettings): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
let state: { settings: EditSettings; effects: EffectSettings; shots: Shot[] };
const viewNow = (): EditView => ({ status: "ready", edit: mkEdit(state.shots, state.settings), settings: state.settings, effects: state.effects, footage: {}, blocked_reason: null, warning: null });

function renderScreen(path = "/p/p1/cuts") {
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
  vi.mocked(subscribe).mockImplementation(() => () => {});
  state = { settings: base, effects: FX, shots: SHOTS };
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockImplementation(async () => viewNow());
  a.patchEditSettings.mockImplementation(async (_id, patch) => {
    state = { ...state, settings: { ...state.settings, ...patch } };
    return viewNow();
  });
  a.patchEffects.mockImplementation(async (_id, patch) => {
    state = { ...state, effects: { ...state.effects, ...patch } };
    return viewNow();
  });
  a.patchShots.mockImplementation(async (_id, ops) => {
    for (const op of ops) if (op.op === "restore") state = { ...state, shots: op.edit.shots, settings: op.edit.settings };
    return viewNow();
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const cutsPanel = async () => within(await screen.findByRole("region", { name: "Edit controls" }));
const motionPanel = async () => within(await screen.findByRole("region", { name: "Motion controls" }));
const live = () => screen.getByTestId("tl-live");
const undoKey = () => fireEvent.keyDown(window, { code: "KeyZ", key: "z", metaKey: true });
const style = (p: ReturnType<typeof within>) => within(p.getByRole("region", { name: "Style" }));
const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const press = async (x: number) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: x, pointerId: 1 });
};

describe("Cuts panel: Style", () => {
  it("has no punch-ins: the same camera never jumps", async () => {
    renderScreen();
    const s = style(await cutsPanel());
    expect(s.queryByRole("radiogroup")).toBeNull();
    expect(s.queryByText(/punch/i)).toBeNull();
  });

  it.each([
    ["Hero camera on drops", "hero_drops", true],
    ["Strobe into drops", "strobe", false],
    ["Pace follows the music", "pace_from_energy", true],
    ["Camera rules", "role_rules", true],
  ] as const)("%s is a switch (default %s → %s) that saves its setting", async (label, key, def) => {
    renderScreen();
    const s = style(await cutsPanel());
    const sw = s.getByRole("switch", { name: label });
    expect(sw).toHaveAttribute("aria-checked", String(def));
    fireEvent.click(sw);
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { [key]: !def }));
    await waitFor(() => expect(s.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", String(!def)));
  });

  it("one undo step: ⌘Z puts the switch back", async () => {
    renderScreen();
    const s = style(await cutsPanel());
    fireEvent.click(s.getByRole("switch", { name: "Strobe into drops" }));
    await waitFor(() => expect(live()).toHaveTextContent("Strobe into drops on."));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    const restore = a.patchShots.mock.calls[0][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.settings.strobe).toBeUndefined();
  });

  it("a help line only where the name doesn't say it", async () => {
    renderScreen();
    const s = style(await cutsPanel());
    expect(s.getByRole("switch", { name: "Pace follows the music" })).not.toHaveAttribute("aria-describedby");
    expect(s.getByRole("switch", { name: "Hero camera on drops" })).toHaveAccessibleDescription("Each drop opens on the DJ.");
  });

  it("Cut every reads as an average: shots now run half to twice the rate", async () => {
    renderScreen();
    const p = await cutsPanel();
    expect(p.getByRole("list", { name: "Cut about every" })).toBeInTheDocument();
  });
});

describe("Motion panel: Style", () => {
  it.each([
    ["Aim at the DJ", "aim_at_dj", true],
    ["Slow pans on wide shots", "pan_wides", true],
    ["Snap zoom on the drop", "snap_on_drop", false],
    ["Beat pulse on drops", "beat_pulse", false],
  ] as const)("%s is a switch that saves its Motion setting", async (label, key, def) => {
    renderScreen("/p/p1/motion");
    const s = style(await motionPanel());
    const sw = s.getByRole("switch", { name: label });
    expect(sw).toHaveAttribute("aria-checked", String(def));
    fireEvent.click(sw);
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { [key]: !def }));
    await waitFor(() => expect(s.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", String(!def)));
  });

  it("Into the drop: Off / Flash / Whip, Off by default", async () => {
    renderScreen("/p/p1/motion");
    const s = style(await motionPanel());
    const group = s.getByRole("radiogroup", { name: "Into the drop" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Off", "Flash", "Whip"]);
    expect(within(group).getByRole("radio", { name: "Off" })).toBeChecked();
    fireEvent.click(within(group).getByRole("radio", { name: "Whip" }));
    await waitFor(() => expect(a.patchEffects).toHaveBeenCalledWith("p1", { drop_in: "whip" }));
    await waitFor(() => expect(live()).toHaveTextContent("Into the drop: whip."));
  });
});

const CHOICES: ShuffleResult = {
  start: 600,
  end: 900,
  choices: [
    { seed: 11, shots: [shot(600, 750, "c2"), shot(750, 900, "c1")] },
    { seed: 22, shots: [shot(600, 900, "c2")] },
    { seed: 33, shots: [shot(600, 700, "c1"), shot(700, 800, "c2"), shot(800, 850, "c1"), shot(850, 900, "c1", { cut: "continue" })] },
  ],
};

describe("Shuffle with choices", () => {
  const openCut5 = async () => {
    renderScreen();
    await cutsPanel();
    await press(350); // Cut 5, 600–900
    const p = await cutsPanel();
    await waitFor(() => expect(p.getByRole("button", { name: "Shuffle…" })).toBeEnabled());
    return p;
  };

  it("Shuffle… shows the choices side by side as small filmstrips; nothing is saved", async () => {
    shuffle.mockResolvedValue(CHOICES);
    const p = await openCut5();
    fireEvent.click(p.getByRole("button", { name: "Shuffle…" }));
    const d = within(await screen.findByRole("dialog", { name: "Shuffle" }));
    await waitFor(() => expect(shuffle).toHaveBeenCalledWith("p1", 600, 900, null));
    const list = await d.findByRole("list", { name: "Choices" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items.map((i) => within(i).getByRole("button").getAttribute("aria-label"))).toEqual(["Use choice 1", "Use choice 2", "Use choice 3"]);
    // frames: each shot's recording at its middle (Cam 2 sits 5 s later on the master)
    const imgs = within(items[0]).getAllByRole("img");
    expect(imgs.map((i) => i.getAttribute("src"))).toEqual(["/api/projects/p1/proxies/r2/still?t=670.000", "/api/projects/p1/proxies/r1/still?t=825.000"]);
    expect(within(items[1]).getByRole("img", { name: "Cam 2" })).toBeInTheDocument();
    // a "continue" piece is part of the cut before it
    expect(within(items[2]).getByTestId("choice-meta")).toHaveTextContent(/^3 cuts · 2 cameras$/);
    expect(apply).not.toHaveBeenCalled();
    expect(a.generateEdit).not.toHaveBeenCalled();
  });

  it("Use this keeps that choice as one undo step", async () => {
    shuffle.mockResolvedValue(CHOICES);
    apply.mockImplementation(async (_id, _s, _e, seed) => {
      state = { ...state, shots: [...SHOTS.slice(0, 4), ...CHOICES.choices.find((c) => c.seed === seed)!.shots, ...SHOTS.slice(5)] };
      return viewNow();
    });
    const p = await openCut5();
    fireEvent.click(p.getByRole("button", { name: "Shuffle…" }));
    const d = within(await screen.findByRole("dialog", { name: "Shuffle" }));
    fireEvent.click(await d.findByRole("button", { name: "Use choice 2" }));
    await waitFor(() => expect(apply).toHaveBeenCalledWith("p1", 600, 900, 22, null));
    expect(screen.queryByRole("dialog", { name: "Shuffle" })).toBeNull();
    await waitFor(() => expect(live()).toHaveTextContent("Shuffled: 1 cut here now."));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    const restore = a.patchShots.mock.calls[0][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots.map((s) => [s.start, s.end])).toEqual(SHOTS.map((s) => [s.start, s.end]));
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Shuffle 1 cut."));
  });

  it("Cancel keeps nothing; a stretch with no other way says so", async () => {
    shuffle.mockResolvedValue({ start: 600, end: 900, choices: [] });
    const p = await openCut5();
    fireEvent.click(p.getByRole("button", { name: "Shuffle…" }));
    const d = within(await screen.findByRole("dialog", { name: "Shuffle" }));
    expect(await d.findByText("No other way to cut this stretch.")).toBeInTheDocument();
    fireEvent.click(d.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Shuffle" })).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it("a failed shuffle says so, with Try again", async () => {
    shuffle.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce(CHOICES);
    const p = await openCut5();
    fireEvent.click(p.getByRole("button", { name: "Shuffle…" }));
    const d = within(await screen.findByRole("dialog", { name: "Shuffle" }));
    fireEvent.click(await d.findByRole("button", { name: "Try again" }));
    expect(await d.findAllByRole("listitem")).toHaveLength(3);
  });

  it("a locked cut can't be shuffled (Re-cut beside it says why)", async () => {
    state = { ...state, shots: SHOTS.map((s) => (s.start === 600 ? { ...s, locked: true } : s)) };
    renderScreen();
    await cutsPanel();
    await press(350);
    const p = await cutsPanel();
    await waitFor(() => expect(p.getByRole("button", { name: "Shuffle…" })).toBeDisabled());
    expect(p.getByText("Unlock it to re-cut.")).toBeInTheDocument();
  });
});

describe("marks on the rows", () => {
  it("a \"continue\" piece (the same camera's next file) reads as part of the cut before it", async () => {
    state = { ...state, shots: [...SHOTS.slice(0, 5), shot(900, 1000, "c1", { part_id: "p5", cut: "continue" }), ...SHOTS.slice(5).map((s) => (s.start === 900 ? { ...s, start: 1000 } : s))] };
    renderScreen();
    const lane = within(await editLane());
    const piece = lane.getByRole("button", { name: /^Cut 5 continued, / });
    expect(piece.getAttribute("aria-label")).toContain("same camera, next file");
    expect(piece).toHaveClass("continue");
    expect(within(piece).queryByText("Cam 1")).toBeNull();
    expect(lane.getByRole("button", { name: /^Cut 5, / })).toHaveClass("continued");
    // the cut after it is still Cut 6
    expect(lane.getByRole("button", { name: /^Cut 6, .*Cam 2/ })).toBeInTheDocument();
  });

  it("a Motion style shows as a mark on the Motion row, its words in the cut's name", async () => {
    renderScreen("/p/p1/motion");
    const lane = within(await screen.findByTestId("motion-lane"));
    const cut3 = lane.getByRole("button", { name: /^Cut 3/ });
    expect(cut3.getAttribute("aria-label")).toContain("aimed at the DJ");
    expect(within(cut3).getByTestId("style-mark")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("a cut over two files of its camera", () => {
  const withPiece = () => [...SHOTS.slice(0, 5), shot(900, 1000, "c2", { part_id: "p5" }), shot(1000, 1100, "c2", { part_id: "p5", cut: "continue" }), SHOTS[6]];
  it("selecting either piece highlights the whole shot", async () => {
    state = { ...state, shots: withPiece() };
    renderScreen();
    await editLane();
    await press(525); // t = 1050: the second piece
    const lane = within(await editLane());
    await waitFor(() => expect(lane.getByRole("button", { name: /^Cut 6, .*selected\.$/ })).toBeInTheDocument());
    expect(lane.getByRole("button", { name: /^Cut 6 continued, .*selected\.$/ })).toBeInTheDocument();
    await press(460); // t = 920: the first piece
    await waitFor(() => expect(lane.getByRole("button", { name: /^Cut 6 continued, .*selected\.$/ })).toBeInTheDocument());
    expect(lane.getByRole("button", { name: /^Cut 6, .*selected\.$/ })).toBeInTheDocument();
  });
});

describe("Cuts: things to look at and recordings waiting for sync", () => {
  it("lists what the continuity check found in the panel; a row jumps the playhead there", async () => {
    a.getEdit.mockImplementation(async () => ({
      ...viewNow(),
      issues: [{ kind: "sliver" as const, t: 600, end: 600.3, text: "A cut too short to see.", camera_id: "c1" }],
    }));
    renderScreen();
    const p = await cutsPanel();
    expect(await p.findByRole("heading", { name: "1 thing to look at" })).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "10:00 A cut too short to see." }));
    await waitFor(() => expect(screen.getByRole("slider", { name: "Playhead" })).toHaveAttribute("aria-valuenow", "600"));
  });

  it("the strip says how many recordings wait for sync, with a link to Sync", async () => {
    a.getEdit.mockImplementation(async () => ({ ...viewNow(), waiting_sync: 2 }));
    renderScreen();
    const strip = within(await screen.findByRole("region", { name: "Next step" }));
    expect(await strip.findByText(/2 recordings wait for sync\./)).toBeInTheDocument();
    expect(strip.getByRole("link", { name: "Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("nothing waits: no line", async () => {
    renderScreen();
    await cutsPanel();
    expect(screen.queryByText(/wait for sync/)).toBeNull();
  });
});
