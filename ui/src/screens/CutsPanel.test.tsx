import { FX } from "../lib/fxFixture";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { within } from "../test/rows";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EngineEvent, Project, Shot, SyncResult } from "../api/types";
import { ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(), patchOverrides: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import App from "../App";
import { quiet } from "../test/quiet";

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

const base: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : "r2", locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/**
 * The analysis fixture's sections, one or two cuts each (px = t / 2): intro 10–300, build 300–410,
 * drop 410–600 (two cuts), groove 600–900, mix 900–1100 (Song 2), groove 1100–1990.
 */
const SHOTS: Shot[] = [
  shot(10, 300, "c1", { part_id: "p1", cut: "start" }),
  shot(300, 410, "c2", { part_id: "p2", rate: 16, level: "set" }),
  shot(410, 500, "c1", { part_id: "p3", cut: "drop" }),
  shot(500, 600, "c2", { part_id: "p3", rate: 8, level: "set" }),
  shot(600, 900, "c1", { part_id: "p4", rate: 8, level: "set" }),
  shot(900, 1100, "c2", { part_id: "p5", rate: 16, level: "set" }),
  shot(1100, 1990, "c1", { part_id: "p6", rate: 8, level: "set" }),
];
const mkEdit = (shots: Shot[] = SHOTS, settings: EditSettings = base): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const mkView = (settings: EditSettings = base, shots: Shot[] = SHOTS): EditView => ({
  status: "ready", edit: mkEdit(shots, settings), settings, effects: FX, footage: {}, blocked_reason: null, warning: null,
});

function renderScreen() {
  return render(
    <MemoryRouter initialEntries={["/p/p1/cuts"]}>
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
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue(mkView());
  a.patchOverrides.mockResolvedValue(ready());
  a.patchEditSettings.mockImplementation(async (_id, patch) => mkView({ ...base, ...patch }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  void emit;
});

const panel = async () => within(await screen.findByRole("region", { name: "Edit controls" }));
/** The ladder's steps; at the whole set there is nowhere to go back to, so it isn't shown. */
const crumbNames = (p: ReturnType<typeof within>) => {
  const nav = p.queryByRole("navigation", { name: "Editing level" });
  return nav ? within(nav).getAllByRole("button").map((b) => b.textContent) : [];
};
const current = (p: ReturnType<typeof within>) => within(p.getByRole("navigation", { name: "Editing level" })).getByRole("button", { current: true });
const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const shotButtons = async () => within(await editLane()).getAllByRole("button", { name: /^Cut \d+, / });
const live = () => screen.getByTestId("tl-live");
const playheadAt = () => Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"));
const press = async (x: number, opts: { shift?: boolean; to?: number } = {}) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1, shiftKey: opts.shift });
  if (opts.to !== undefined) fireEvent.pointerMove(window, { clientX: opts.to, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: opts.to ?? x, pointerId: 1 });
};
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key|^Digit/, ""), ...init });
const undoKey = (shift = false) => key("KeyZ", { key: "z", metaKey: true, shiftKey: shift });
const part = (name: RegExp) => within(screen.getByTestId("parts-row")).getByRole("button", { name });
const radio = (p: ReturnType<typeof within>, group: string, name: string) => within(p.getByRole("radiogroup", { name: group })).getByRole("radio", { name });

describe("Cuts panel: whole set", () => {
  it("opens on the whole set: Energy, the mix, Section types and Re-cut all; the strip keeps the one accent", async () => {
    renderScreen();
    const p = await panel();
    expect(crumbNames(p)).toEqual([]);
    expect(p.getByText("Editing")).toBeInTheDocument();
    expect(p.getByRole("radiogroup", { name: "Energy" })).toBeInTheDocument();
    expect(p.getByRole("slider", { name: "Cam 1 Wide target" })).toBeInTheDocument();
    // the section types are rows: a name and its value
    const tiles = within(p.getByRole("list", { name: "Cut about every" })).getAllByRole("button");
    expect(tiles.map((b) => b.textContent?.replace(/\s+/g, " ").trim())).toEqual(["Intro 16 beats", "Groove 8 beats", "Build 16 to 2 beats", "Drop 4 beats", "Mix 16 beats"]);
    // one quiet footer: cuts and about how often they come; the liveliness score is its tooltip and for screen readers, never a bare number on screen
    const foot = p.getByText(/^A cut about every \d+ beats/);
    expect(foot).toHaveAttribute("title", expect.stringMatching(/^Liveliness \d+ of 100: how much moves on screen\.$/));
    expect(within(foot).getByText(/liveliness \d+ of 100/)).toHaveClass("sr-only");
    expect(p.queryByText(/how much moves on screen/i)).toBeNull();
    expect(p.getByRole("button", { name: "Re-cut all" })).toBeEnabled();
    // the panel has no accent of its own while an edit is ready: the strip's ▶ Watch Drop is it
    expect(p.queryAllByRole("button").filter((b) => b.classList.contains("primary"))).toHaveLength(0);
    expect(document.querySelectorAll(".btn.primary")).toHaveLength(1);
  });

  it("Shot plan: a project without one reads Even; Standard sends the plan alone and says what it does", async () => {
    renderScreen();
    const p = await panel();
    const plan = p.getByRole("radiogroup", { name: "Shot plan" });
    expect(within(plan).getByRole("radio", { name: "Even" })).toBeChecked();
    // what each plan does is its option's tooltip, not a line under it
    expect(within(plan).getByRole("radio", { name: "Even" })).toHaveAttribute("title", expect.stringMatching(/Every camera by the mix alone/));
    expect(within(plan).getByRole("radio", { name: "Standard" })).toHaveAttribute("title", expect.stringMatching(/Drops open on the DJ, then the crowd leads/));
    fireEvent.click(within(plan).getByRole("radio", { name: "Standard" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { plan: "club" }));
    // the cameras have roles, so the plan works as it says: no warning line
    expect(p.queryByText(/No camera has a role yet/)).toBeNull();
  });

  it("a plan that can't do what it says (no camera has a role) is one short note, the full reason its tooltip", async () => {
    const p0 = set012();
    a.getProject.mockResolvedValue({ ...p0, cameras: p0.cameras.map((c) => ({ ...c, role: "other" })) });
    a.getEdit.mockResolvedValue(mkView({ ...base, plan: "club" }));
    renderScreen();
    const p = await panel();
    const note = await p.findByText("Works like Even: no roles yet");
    expect(note.closest("p")).toHaveAttribute("title", "No camera has a role yet, so this works like Even. Set roles on Import.");
    expect(p.getByText(/No camera has a role yet/)).toHaveClass("sr-only");
    expect(p.getByRole("radiogroup", { name: "Shot plan" })).toHaveAttribute("aria-describedby", note.closest("p")!.id);
  });

  it("a Section types row opens that kind; the Whole set crumb goes back", async () => {
    renderScreen();
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Drop 4 beats" }));
    expect(crumbNames(p)).toEqual(["Whole set", "All drops"]);
    expect(current(p)).toHaveTextContent("All drops");
    expect(p.getByText("1 drop · 2 cuts")).toHaveAttribute("title", "Changes here apply to every drop.");
    expect(p.queryByText("null")).toBeNull();
    fireEvent.click(p.getByRole("button", { name: "Whole set" }));
    expect(crumbNames(p)).toEqual([]);
  });

  it("a camera mix change asks first when a section has its own mix; Change them too clears it in one request", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, part_overrides: [{ t: 410, ratios: { c1: 80, c2: 20 } }] }));
    renderScreen();
    const p = await panel();
    const bar = p.getByRole("slider", { name: "Cam 1 Wide target" });
    fireEvent.change(bar, { target: { value: "70" } });
    fireEvent.keyDown(bar, { key: "Enter" });
    expect(await p.findByText("Drop 1 · Song 1 has its own setting (80 / 20).")).toBeInTheDocument();
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    // the row holds open while the question waits: pressing it doesn't hide the answer buttons
    fireEvent.click(p.getByRole("button", { name: "Camera mix" }));
    expect(p.getByRole("button", { name: "Camera mix" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(p.getByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledTimes(1));
    expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { ratios: { c1: 70, c2: 30 }, kind_overrides: {}, song_overrides: [], part_overrides: [] });
  });
});

describe("Cuts panel: a kind", () => {
  const openDrops = async () => {
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Drop / }));
    return p;
  };

  it("Cut every with no settings beneath is sent at once, as one undo step named for the kind", async () => {
    renderScreen();
    const p = await openDrops();
    expect(radio(p, "Cut every", "4")).toBeChecked();
    expect(p.getByText("Cut every 4 beats · from whole set · Normal energy")).toBeInTheDocument();
    fireEvent.click(radio(p, "Cut every", "8"));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: { drop: { rate: 8 } } }));
    await waitFor(() => expect(live()).toHaveTextContent("Changed all drops."));
    expect(await p.findByText("Custom for all drops · Whole set: 4 beats")).toBeInTheDocument();
  });

  it("no silent overwrites: Keep theirs sends only the kind; Change it too also clears the section; Esc sends nothing", async () => {
    const own = { ...base, part_overrides: [{ t: 410, rate: 16 as const }] };
    a.getEdit.mockResolvedValue(mkView(own));
    a.patchEditSettings.mockImplementation(async (_id, patch) => mkView({ ...own, ...patch }));
    renderScreen();
    const p = await openDrops();
    fireEvent.click(radio(p, "Cut every", "8"));
    // the control shows the pending value and the question sits under it; nothing is sent
    expect(radio(p, "Cut every", "8")).toBeChecked();
    expect(p.getByText("every 8 beats · not changed yet")).toBeInTheDocument();
    expect(p.getByText("Drop 1 · Song 1 has its own setting (every 16 beats).")).toBeInTheDocument();
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(p.queryByText(/has its own setting/)).toBeNull();
    expect(radio(p, "Cut every", "4")).toBeChecked();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops"]); // Esc closed the question, not the level

    fireEvent.click(radio(p, "Cut every", "8"));
    fireEvent.click(p.getByRole("button", { name: "Keep Drop 1 · Song 1's" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: { drop: { rate: 8 } } }));

    fireEvent.click(radio(p, "Cut every", "2"));
    fireEvent.click(await p.findByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledTimes(2));
    expect(a.patchEditSettings).toHaveBeenLastCalledWith("p1", { kind_overrides: { drop: { rate: 2 } }, part_overrides: [] });
  });

  it("Change them too is one undo step: ⌘Z puts the section's own value back", async () => {
    const own = { ...base, part_overrides: [{ t: 410, rate: 16 as const }] };
    a.getEdit.mockResolvedValue(mkView(own));
    a.patchEditSettings.mockImplementation(async (_id, patch) => mkView({ ...own, ...patch }));
    a.patchShots.mockResolvedValue(mkView(own));
    renderScreen();
    const p = await openDrops();
    fireEvent.click(radio(p, "Cut every", "8"));
    fireEvent.click(p.getByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(live()).toHaveTextContent("Changed all drops."));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    const restore = a.patchShots.mock.calls[0][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.settings.part_overrides).toEqual([{ t: 410, rate: 16 }]);
    expect(restore.edit.settings.kind_overrides).toEqual({});
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Change all drops."));
  });

  it("clicking elsewhere cancels the question", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, part_overrides: [{ t: 410, rate: 16 }] }));
    renderScreen();
    const p = await openDrops();
    fireEvent.click(radio(p, "Cut every", "8"));
    expect(p.getByText(/has its own setting/)).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    // still there under the press: it going would move what is being clicked out from under the pointer
    expect(p.getByText(/has its own setting/)).toBeInTheDocument();
    fireEvent.pointerUp(document.body);
    await waitFor(() => expect(p.queryByText(/has its own setting/)).toBeNull());
    expect(a.patchEditSettings).not.toHaveBeenCalled();
  });

  it("a build's two rows say once why 32 is off", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, energy: 2 }));
    renderScreen();
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Build / }));
    expect(p.getAllByText(/Set Energy to Normal for 32/)).toHaveLength(1);
    for (const l of ["Start", "End"]) expect(p.getByRole("radiogroup", { name: l })).toHaveAccessibleDescription(/Set Energy to Normal for 32/);
  });

  it("builds speed up into the drop: Start and End; Re-cut all builds re-cuts each build", async () => {
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Build / }));
    expect(p.getByText("Speed up into the drop")).toBeInTheDocument();
    expect(radio(p, "Start", "16")).toBeChecked();
    expect(radio(p, "End", "2")).toBeChecked();
    fireEvent.click(radio(p, "End", "4"));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: { build: { ramp: [16, 4] } } }));
    fireEvent.click(p.getByRole("button", { name: "Re-cut all builds" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: { start: 300, end: 410 } }));
  });

  it("Reset goes back to the level above (Review Focus 1)", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, kind_overrides: { drop: { rate: 8 } } }));
    renderScreen();
    const p = await openDrops();
    expect(p.getByText("Custom for all drops · Whole set: 4 beats")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Reset Cut about every" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: {} }));
  });

  it("the default speed is set, not cleared, when a song has its own: clearing would leave the song's", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, song_overrides: [{ t: 505, rate: 16 }] }));
    renderScreen();
    const p = await openDrops();
    fireEvent.click(radio(p, "Cut every", "4"));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: { drop: { rate: 4 } } }));
  });

  it("Cut every: a changed row has a dot and its own reset back to Auto; Auto rows have none", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, kind_overrides: { drop: { rate: 8 } } }));
    renderScreen();
    const p = await panel();
    const list = within(p.getByRole("list", { name: "Cut about every" }));
    expect(list.getByRole("button", { name: "Drop Changed 8 beats" })).toBeInTheDocument();
    expect(list.getAllByRole("button", { name: /^Reset / })).toHaveLength(1);
    fireEvent.click(list.getByRole("button", { name: "Reset Drop" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { kind_overrides: {} }));
  });
});

describe("Cuts panel: a song and a section", () => {
  it("a song: its counts, Auto; a section type beneath wins, and the question says changing it changes every song", async () => {
    const own = { ...base, kind_overrides: { drop: { rate: 2 as const } } };
    a.getEdit.mockResolvedValue(mkView(own));
    a.patchEditSettings.mockImplementation(async (_id, patch) => mkView({ ...own, ...patch }));
    renderScreen();
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("songs-row")).getByRole("button", { name: /^Song 1,/ }));
    const p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "Song 1"]);
    expect(p.getByText(/^4 sections · \d+ cuts$/)).toBeInTheDocument();
    expect(radio(p, "Cut every", "Auto")).toBeChecked();
    fireEvent.click(radio(p, "Cut every", "16"));
    expect(p.getByText("All drops have their own setting (every 2 beats), which wins over a song's setting.")).toBeInTheDocument();
    // Keep sends only the song's value
    fireEvent.click(p.getByRole("button", { name: "Keep theirs" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { song_overrides: [{ t: 505, rate: 16 }] }));
    // Change all drops too: the kind's rate goes, in every song (no pins)
    fireEvent.click(radio(p, "Cut every", "8"));
    fireEvent.click(await p.findByRole("button", { name: "Change all drops too, in every song" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledTimes(2));
    expect(a.patchEditSettings).toHaveBeenLastCalledWith("p1", { song_overrides: [{ t: 505, rate: 8 }], part_overrides: [], kind_overrides: {} });
  });

  it("a section: crumbs up through its kind, Cut every with its source, Reset; Add as clip stays in the song map panel", async () => {
    renderScreen();
    await shotButtons();
    fireEvent.click(part(/^Drop, Song 1/));
    const p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1"]);
    expect(radio(p, "Cut every", "Auto")).toBeChecked();
    expect(p.getByText("Cut every 4 beats · from whole set · Normal energy")).toBeInTheDocument();
    fireEvent.click(radio(p, "Cut every", "8"));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 505, rate: 8 }] }));
    expect(await p.findByText("Custom for Drop 1 · Whole set: 4 beats")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Reset Cut about every" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenLastCalledWith("p1", { part_overrides: [] }));
    // the part's own Cut every is the panel's now; the song map panel keeps Add as clip
    const side = within(screen.getByRole("region", { name: "Song map details" }));
    expect(side.queryByRole("radiogroup", { name: "Cut every" })).toBeNull();
    expect(side.getByRole("button", { name: /Add as clip/ })).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "All drops" }));
    expect(current(p)).toHaveTextContent("All drops");
  });

  it("a section with its own setting carries the accent dot", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, part_overrides: [{ t: 410, rate: 8 }] }));
    renderScreen();
    await shotButtons();
    expect(part(/^Drop, Song 1/)).toHaveAccessibleName(/, has its own setting\.$/);
    expect(part(/^Drop, Song 1/).querySelector(".custom-dot")).not.toBeNull();
    expect(part(/^Build, Song 1/)).not.toHaveAccessibleName(/has its own setting/);
  });
});

describe("Cuts panel: a range", () => {
  it("writes to every section it covers in one request", async () => {
    renderScreen();
    await press(160, { to: 260 }); // the build to the second drop cut
    const p = await panel();
    expect(p.getByText("Applies to 2 sections")).toBeInTheDocument();
    fireEvent.click(radio(p, "Cut every", "8"));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledTimes(1));
    expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 355, rate: 8 }, { t: 505, rate: 8 }] });
    fireEvent.click(p.getByRole("button", { name: "Re-cut this range" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: { start: 300, end: 600 } }));
  });
});

describe("Cuts panel: one cut", () => {
  it("shows the cut: crumbs, time and beats, why, length, camera tiles", async () => {
    renderScreen();
    await press(230); // 460 s: the drop's first cut
    const p = await panel();
    expect(crumbNames(p)).toEqual(["Whole set", "All drops", "Drop 1 · Song 1", "Cut 3"]);
    expect(current(p)).toHaveTextContent("Cut 3");
    expect(p.getByText("6:50.0 – 8:20.0")).toBeInTheDocument();
    // one short fact line; the full one (seconds, liveliness, why) is its tooltip and screen-reader text
    expect(p.getByText("180 beats · on the drop")).toBeInTheDocument();
    expect(p.getByText(/^180 beats · 90\.00 s · Liveliness \d+ · Why here: On the drop$/)).toHaveClass("sr-only");
    expect(radio(p, "Cut length in beats", "180")).toHaveAttribute("aria-checked", "true");
    expect(p.getByRole("button", { name: /^Cam 1/ })).toHaveAttribute("aria-pressed", "true");
    expect(p.getByRole("button", { name: /^Cam 2/ })).toHaveAttribute("aria-pressed", "false");
    expect(p.getByText("Choosing a camera locks the cut.")).toBeInTheDocument();
    expect(p.getByRole("button", { name: "Lock" })).toHaveAttribute("aria-pressed", "false");
    expect(p.getByTestId("shot-effects").closest(".ui-row")).toHaveTextContent(/^Motion/);
    expect(p.getByRole("button", { name: "Split here" })).not.toHaveClass("primary");
    fireEvent.click(p.getByRole("button", { name: "Drop 1 · Song 1" }));
    expect(current(p)).toHaveTextContent("Drop 1 · Song 1");
  });

  it("a length preset sends set_length and the cut reads Locked: set by hand (Review Focus 3)", async () => {
    a.patchShots.mockResolvedValue(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, end: 500.5, locked: true, cut: "drop" } : i === 3 ? { ...s, start: 500.5, cut: "hand" } : s))));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(radio(p, "Cut length in beats", "16"));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_length", t: 455, beats: 16 }]));
    expect(await p.findByText("Locked: set by hand")).toBeInTheDocument();
    expect(radio(p, "Cut length in beats", "181")).toHaveAttribute("aria-checked", "true");
    expect(p.getByRole("button", { name: "Unlock" })).toHaveAttribute("aria-pressed", "true");
    expect(p.getByRole("button", { name: "Re-cut" })).toBeDisabled();
    expect(p.getByText("Unlock it to re-cut.")).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent("Cut 3: 16 beats, locked."));
    // the locked cut carries the dot on the Cuts row
    expect((await shotButtons())[2]).toHaveAccessibleName(/has its own setting, selected\.$/);
  });

  it("a refused op shows the engine's reason under the control, not Not saved; the next action clears it", async () => {
    a.patchShots.mockRejectedValueOnce(new ApiError(400, "invalid_op", "The next cut would be shorter than a beat.", "The next cut would be shorter than a beat."));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(radio(p, "Cut length in beats", "16"));
    expect(await p.findByRole("alert")).toHaveTextContent("The next cut would be shorter than a beat.");
    expect(screen.getByTestId("edit-head")).not.toHaveTextContent("Not saved");
    a.patchShots.mockResolvedValueOnce(mkView());
    fireEvent.click(p.getByRole("button", { name: "Lock" }));
    await waitFor(() => expect(p.queryByRole("alert")).toBeNull());
  });

  it("Split here uses the playhead and says why when it's outside; Merge with next is off on the last cut", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230); // selects and seeks to 460 s
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "split", t: 460 }]));
    fireEvent.click(p.getByRole("button", { name: "Merge with next" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "merge_next", t: 455 }]));
    await press(980); // the last cut
    expect(p.getByRole("button", { name: "Merge with next" })).toBeDisabled();
    expect(p.getByText("This is the last cut.")).toBeInTheDocument();
  });

  it("Split here is off when the playhead is outside the cut", async () => {
    renderScreen();
    await press(230);
    const p = await panel();
    // move the playhead without changing the selection
    act(() => {
      key("End");
    });
    await waitFor(() => expect(p.getByRole("button", { name: "Split here" })).toBeDisabled());
    expect(p.getByText("Move the playhead inside this cut.")).toBeInTheDocument();
  });

  it("choosing a camera tile sends set_camera and locks; 1–6 and ⇧L still work", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Cam 2/ }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 410, camera_id: "c2" }]));
    key("KeyL", { key: "L", shiftKey: true });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "lock", start: 410, end: 500 }]));
    key("Digit2", { key: "2" });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
  });

  it("Locked: set by hand does not outlive an undo: change the length, undo, Lock it, and it reads Locked", async () => {
    const lockedCut = mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, end: 500.5, locked: true, cut: "drop" } : i === 3 ? { ...s, start: 500.5 } : s)));
    a.patchShots.mockResolvedValueOnce(lockedCut).mockResolvedValueOnce(mkView()).mockResolvedValueOnce(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s))));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(radio(p, "Cut length in beats", "16"));
    expect(await p.findByText("Locked: set by hand")).toBeInTheDocument();
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(p.getByRole("button", { name: "Lock" })).toHaveAttribute("aria-pressed", "false"));
    fireEvent.click(p.getByRole("button", { name: "Lock" }));
    expect(await p.findByText("Locked")).toBeInTheDocument();
    expect(p.queryByText("Locked: set by hand")).toBeNull();
  });

  it("a hand change is one undo step", async () => {
    a.patchShots.mockResolvedValueOnce(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s)))).mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Merge with next" }));
    await waitFor(() => expect(live()).toHaveTextContent("Merged Cut 3 with the next cut, locked."));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect((a.patchShots.mock.calls[1][1][0] as { op: string }).op).toBe("restore");
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Merge Cut 3 with next."));
  });

  it("re-cut leaves locked cuts and says how many stay", async () => {
    a.getEdit.mockResolvedValue(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s))));
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    const p = await panel();
    expect(p.getByText("1 locked cut stays.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Drop 4 beats" }));
    expect(p.getByText("1 locked cut stays.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Re-cut all drops" }));
    await waitFor(() => expect(live()).toHaveTextContent("Re-cut 1 cut. 1 locked cut kept."));
  });
});

describe("Cuts panel: review fixes", () => {
  it("a crumb's level stays after a settings change made from it", async () => {
    // the answer moves the selected cut's end: re-creating the selection from the new shots would drop the crumb
    a.patchEditSettings.mockImplementation(async (_id, patch) =>
      mkView({ ...base, ...patch }, SHOTS.map((s, i) => (i === 2 ? { ...s, end: 480 } : i === 3 ? { ...s, start: 480 } : s))),
    );
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "All drops" }));
    fireEvent.click(radio(p, "Cut every", "8"));
    await waitFor(() => expect(live()).toHaveTextContent("Changed all drops."));
    expect(current(p)).toHaveTextContent("All drops");
    expect(crumbNames(p)).toEqual(["Whole set", "All drops"]);
  });

  it("clicking empty timeline goes to the whole set; clicking a cut selects it and seeks there", async () => {
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "All drops" }));
    expect(current(p)).toHaveTextContent("All drops");
    const tracks = screen.getByTestId("tracks");
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(crumbNames(p)).toEqual([]);
    expect((await shotButtons()).some((b) => /selected\.$/.test(b.getAttribute("aria-label") ?? ""))).toBe(false);
    // a Section types row, then empty timeline: back to the whole set too
    fireEvent.click(p.getByRole("button", { name: /^Drop / }));
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 700, pointerId: 1 });
    expect(crumbNames(p)).toEqual([]);
    // a drag is a scrub, not a click: the level stays
    await press(230);
    fireEvent.pointerDown(tracks, { clientX: 700, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 760, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 760, pointerId: 1 });
    expect(current(p)).toHaveTextContent("Cut 3");
    // a cut: selected, and the playhead goes where it was clicked (so Split here works)
    await press(240);
    expect(current(p)).toHaveTextContent("Cut 3");
    expect(p.getByRole("button", { name: "Split here" })).toBeEnabled();
  });

  it("Faster: a kind can't reach 32, and says why; Calmer: not 2", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, energy: 2 }));
    const { unmount } = renderScreen();
    let p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Drop / }));
    expect(radio(p, "Cut every", "32")).toBeDisabled();
    expect(radio(p, "Cut every", "16")).toBeEnabled();
    expect(p.getByText("Faster energy tops out at every 16 beats. Set Energy to Normal for 32.")).toBeInTheDocument();
    unmount();
    a.getEdit.mockResolvedValue(mkView({ ...base, energy: 0.5 }));
    renderScreen();
    p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Build / }));
    expect(radio(p, "End", "2")).toBeDisabled();
    expect(radio(p, "Start", "2")).toBeDisabled();
    expect(p.getAllByText("Calmer energy starts at every 4 beats. Set Energy to Normal for 2.").length).toBe(1);
  });

  it("a cut's beats are the grid's beats in it, across a tempo change, and its length shows as a choice", async () => {
    const data = ready();
    const grid = data.grid!;
    // 0.25 s beats from 450 to 500: the drop's first cut (410–500) holds 80 + 200 beats
    const fast = [];
    for (let t = 450; t < 500 - 1e-9; t += 0.25) fast.push({ t, bar: 1, beat_in_bar: 1, confidence: 0.9 });
    grid.beats = [...grid.beats.filter((b) => b.t < 450 || b.t >= 500), ...fast].sort((x, y) => x.t - y.t);
    a.getAnalysis.mockResolvedValue(data);
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    const p = await panel();
    expect(radio(p, "Cut length in beats", "280")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(radio(p, "Cut length in beats", "8"));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_length", t: 455, beats: 8 }]));
  });

  it("the ⋯ menu's Reset camera mix asks like the panel's", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, ratios: { c1: 60, c2: 40 }, part_overrides: [{ t: 410, ratios: { c1: 80, c2: 20 } }] }));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Reset camera mix" }));
    expect(await p.findByText("Drop 1 · Song 1 has its own setting (80 / 20).")).toBeInTheDocument();
    expect(crumbNames(p)).toEqual([]);
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    fireEvent.click(p.getByRole("button", { name: "Change it too" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { ratios: {}, kind_overrides: {}, song_overrides: [], part_overrides: [] }));
  });

  it("a timeline key cancels a pending question and then acts", async () => {
    a.getEdit.mockResolvedValue(mkView({ ...base, part_overrides: [{ t: 410, rate: 16 }] }));
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "All drops" }));
    fireEvent.click(radio(p, "Cut every", "8"));
    expect(p.getByText(/has its own setting/)).toBeInTheDocument();
    key("Digit2", { key: "2" });
    expect(p.queryByText(/has its own setting/)).toBeNull();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 410, camera_id: "c2" }]));
    expect(a.patchEditSettings).not.toHaveBeenCalled();
  });

  it("Re-cut all grooves is one undo step even when the second request fails", async () => {
    a.generateEdit.mockResolvedValueOnce(mkView()).mockRejectedValueOnce(new ApiError(500, "internal", "boom"));
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: /^Groove / }));
    fireEvent.click(p.getByRole("button", { name: "Re-cut all grooves" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(2));
    expect(await p.findByText("Couldn't make the cuts.")).toBeInTheDocument();
    expect(p.getByText("Your last cuts are unchanged.").closest("details")).not.toBeNull();
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    expect((a.patchShots.mock.calls[0][1][0] as { op: string }).op).toBe("restore");
  });

  it("a cut locked with Lock reads Locked; one changed by hand reads Locked: set by hand", async () => {
    const locked = SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s));
    a.patchShots.mockResolvedValueOnce(mkView(base, locked)).mockResolvedValueOnce(mkView(base, locked));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Lock" }));
    expect(await p.findByText("Locked")).toBeInTheDocument();
    expect(p.queryByText("Locked: set by hand")).toBeNull();
    fireEvent.click(p.getByRole("button", { name: /^Cam 2/ }));
    expect(await p.findByText("Locked: set by hand")).toBeInTheDocument();
  });
});

describe("Cuts row: drag a cut's edges; why it cut", () => {
  const handle = (name: "Start of cut" | "End of cut") => within(screen.getByRole("group", { name: "Cuts" })).getByRole("separator", { name });
  const drag = (el: HTMLElement, from: number, to: number) => {
    fireEvent.pointerDown(el, { clientX: from, pointerId: 1, button: 0 });
    fireEvent.pointerMove(window, { clientX: to, pointerId: 1 });
  };

  const deferred = () => {
    let resolve: (v: EditView) => void = () => {};
    let reject: (e: unknown) => void = () => {};
    const promise = new Promise<EditView>((y, n) => {
      resolve = y;
      reject = n;
    });
    return { promise, resolve, reject };
  };

  const edgeAt = (t: number) => mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, end: t, locked: true } : i === 3 ? { ...s, start: t } : s)));

  it("a selected cut shows a handle on each edge; the first cut has no start handle, the last no end handle", async () => {
    renderScreen();
    await editLane();
    expect(within(await editLane()).queryByRole("separator")).toBeNull();
    await press(230);
    expect(handle("Start of cut")).toBeInTheDocument();
    expect(handle("End of cut")).toBeInTheDocument();
    expect(handle("End of cut")).not.toHaveClass("primary");
    // a screen reader says where the edge is
    expect(handle("End of cut")).toHaveAttribute("aria-valuetext", "8:20.0");
    // they cover a narrow cut whole, so a right-click on one opens the cut's menu too
    fireEvent.contextMenu(handle("End of cut"), { clientX: 200, clientY: 40 });
    expect(screen.getByRole("menu", { name: "Cut actions" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await press(50); // the first cut
    expect(within(await editLane()).queryByRole("separator", { name: "Start of cut" })).toBeNull();
    expect(handle("End of cut")).toBeInTheDocument();
    await press(990); // the last cut
    expect(within(await editLane()).queryByRole("separator", { name: "End of cut" })).toBeNull();
  });

  it("dragging the end edge snaps to a beat, reads {n} beats, and release sends move_edge", async () => {
    a.patchShots.mockResolvedValue(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, end: 520, locked: true } : i === 3 ? { ...s, start: 520, cut: "hand" } : s))));
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 260.1); // 520.2 s: snaps to 520
    expect(screen.getByTestId("edge-readout")).toHaveTextContent("220 beats");
    // the playhead sits on the dragged edge, so the picture shows the frame there
    expect(Number(screen.getByRole("slider", { name: "Playhead" }).getAttribute("aria-valuenow"))).toBe(520);
    expect(screen.getByTestId("drag-guide")).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 260.1, pointerId: 1 });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "move_edge", t: 500, to: 520 }]));
    expect(screen.queryByTestId("edge-readout")).toBeNull();
    await waitFor(() => expect(live()).toHaveTextContent("Cut moved, locked."));
    // the moved cut stays selected
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Cut \d+, / })[2]).toHaveAccessibleName(/selected\.$/));
  });

  it("an edge can't cross the next cut's edge: it stops two beats short, the shortest cut", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 400); // 800 s, past the next cut's end (600)
    expect(screen.getByTestId("edge-readout")).toHaveTextContent("378 beats");
    fireEvent.pointerUp(window, { clientX: 400, pointerId: 1 });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "move_edge", t: 500, to: 599 }]));
  });

  it("dragging the start edge moves it; the same cut stays selected", async () => {
    a.patchShots.mockResolvedValue(mkView(base, SHOTS.map((s, i) => (i === 1 ? { ...s, end: 420 } : i === 2 ? { ...s, start: 420, locked: true, cut: "hand" } : s))));
    renderScreen();
    await press(230);
    drag(handle("Start of cut"), 205, 210); // 420 s
    expect(screen.getByTestId("edge-readout")).toHaveTextContent("160 beats");
    fireEvent.pointerUp(window, { clientX: 210, pointerId: 1 });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "move_edge", t: 410, to: 420 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Cut moved, locked."));
    const shots = await shotButtons();
    expect(shots[2]).toHaveAccessibleName(/selected\.$/);
    expect(shots[1]).not.toHaveAccessibleName(/selected\.$/);
  });

  it("Esc cancels a drag and keeps the selection; a drag of no beats sends nothing", async () => {
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 270);
    expect(screen.getByTestId("edge-readout")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    expect(screen.queryByTestId("edge-readout")).toBeNull();
    expect(screen.queryByTestId("drag-guide")).toBeNull();
    expect(playheadAt()).toBe(460); // back to where it was, not left where the drag was
    fireEvent.pointerUp(window, { clientX: 270, pointerId: 1 });
    expect((await shotButtons())[2]).toHaveAccessibleName(/selected\.$/);
    // back to where it was: nothing to send
    drag(handle("End of cut"), 250, 250.1);
    fireEvent.pointerUp(window, { clientX: 250.1, pointerId: 1 });
    await act(async () => {});
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("Esc during a range drag puts the selection back, and the moves after it select nothing", async () => {
    renderScreen();
    await press(230);
    const picked = async () => (await shotButtons()).map((b, i) => (/selected\.$/.test(b.getAttribute("aria-label") ?? "") ? i : -1)).filter((i) => i >= 0);
    expect(await picked()).toEqual([2]);
    drag(await editLane(), 230, 400);
    expect((await picked()).length).toBeGreaterThan(1);
    fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    fireEvent.pointerMove(window, { clientX: 450, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 450, pointerId: 1 });
    expect(await picked()).toEqual([2]);
  });

  it("held at the view's edge, a cut edge, a range and a scrub pan the view while the mouse is still", async () => {
    renderScreen();
    await press(520); // the mix, 900..1100 s; the cut after it ends at 1990
    for (let i = 0; i < 2; i++) key("Equal", { key: "=" }); // 500 s in view, around the playhead at 1040
    const ruler = () => screen.getByTestId("ruler").textContent;
    const pans = async (el: HTMLElement, from: number) => {
      const was = ruler();
      drag(el, from, 995);
      await waitFor(() => expect(ruler()).not.toBe(was));
      const then = ruler();
      await waitFor(() => expect(ruler()).not.toBe(then));
      fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
    };
    const end = handle("End of cut");
    await pans(end, parseFloat(end.style.left));
    await pans(await editLane(), 300);
    await pans(screen.getByTestId("ruler"), 300);
  });

  it("a refused move says the engine's reason", async () => {
    a.patchShots.mockRejectedValueOnce(new ApiError(400, "invalid_op", "A cut can't cross a song's start.", "A cut can't cross a song's start."));
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 260);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    await waitFor(() => expect(live()).toHaveTextContent("A cut can't cross a song's start."));
    expect(screen.getByTestId("edit-head")).not.toHaveTextContent("Not saved");
  });

  it("⌥← ⌥→ move the selected cut's end one beat", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "move_edge", t: 500, to: 500.5 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Cut moved, locked."));
    await quiet(); // the edge is let go of once the answer is drawn: until then a step goes on from where it is held
    key("ArrowLeft", { key: "ArrowLeft", altKey: true });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "move_edge", t: 500, to: 499.5 }]));
  });

  it("⌥→ on the last cut says so and sends nothing", async () => {
    renderScreen();
    await press(990);
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(live()).toHaveTextContent("That's the last cut."));
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("an edge dragged while another change of the cut saves goes after it, from where that left the edge", async () => {
    const d = deferred();
    a.patchShots.mockReturnValueOnce(d.promise).mockResolvedValue(edgeAt(520));
    renderScreen();
    await press(230);
    const p = await panel();
    fireEvent.click(radio(p, "Cut length in beats", "16"));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    drag(handle("End of cut"), 250, 260);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    expect(handle("End of cut").style.left).toBe("260px");
    expect(a.patchShots).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve(edgeAt(480)));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchShots.mock.calls[1][1]).toEqual([{ op: "move_edge", t: 480, to: 520 }]);
  });

  it("a second quick drag, of the same edge or the other, is queued behind the first", async () => {
    const [one, two] = [deferred(), deferred()];
    a.patchShots.mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise).mockResolvedValue(edgeAt(540));
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 260);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    drag(handle("End of cut"), 260, 270);
    fireEvent.pointerUp(window, { clientX: 270, pointerId: 1 });
    drag(handle("Start of cut"), 205, 210);
    fireEvent.pointerUp(window, { clientX: 210, pointerId: 1 });
    expect([handle("Start of cut").style.left, handle("End of cut").style.left]).toEqual(["210px", "270px"]);
    await act(async () => one.resolve(edgeAt(520)));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    await act(async () => two.resolve(edgeAt(540)));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
    expect(a.patchShots.mock.calls.map((c) => c[1])).toEqual([[{ op: "move_edge", t: 500, to: 520 }], [{ op: "move_edge", t: 520, to: 540 }], [{ op: "move_edge", t: 410, to: 420 }]]);
  });

  it("a refused drag doesn't take the one of the other edge with it", async () => {
    const one = deferred();
    a.patchShots.mockReturnValueOnce(one.promise).mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 260);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    drag(handle("Start of cut"), 205, 210);
    fireEvent.pointerUp(window, { clientX: 210, pointerId: 1 });
    await act(async () => one.reject(new ApiError(400, "invalid_op", "", "A cut can't cross a song's start.")));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchShots.mock.calls[1][1]).toEqual([{ op: "move_edge", t: 410, to: 420 }]);
  });

  it("⌥→ with no cut selected moves nothing", async () => {
    renderScreen();
    await editLane();
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    await act(async () => {});
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("each cut says why it's there: hover title, accessible description, and a tip on focus", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots[2]).toHaveAttribute("title", "On the drop");
    expect(shots[2]).toHaveAccessibleDescription("On the drop");
    expect(shots[3]).toHaveAttribute("title", "Every 8 beats");
    expect(screen.queryByTestId("cut-tip")).toBeNull();
    // cuts, a width or a map that land after the focus take the tip away until the next one: focus until it holds
    await waitFor(async () => {
      const cut = (await shotButtons())[3];
      act(() => cut.blur());
      act(() => cut.focus());
      expect(screen.getByTestId("cut-tip")).toHaveTextContent("Every 8 beats");
    });
    act(() => (document.activeElement as HTMLElement).blur());
    await waitFor(() => expect(screen.queryByTestId("cut-tip")).toBeNull());
  });

  it("quick ⌥→ taps all count: those made while the first saves go in one more save", async () => {
    const d = deferred();
    a.patchShots.mockReturnValueOnce(d.promise).mockResolvedValue(edgeAt(502));
    renderScreen();
    await press(230);
    for (let i = 0; i < 4; i++) key("ArrowRight", { key: "ArrowRight", altKey: true });
    await act(async () => {});
    expect(a.patchShots.mock.calls.map((c) => c[1])).toEqual([[{ op: "move_edge", t: 500, to: 500.5 }]]);
    await act(async () => d.resolve(edgeAt(500.5)));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchShots.mock.calls[1][1]).toEqual([{ op: "move_edge", t: 500.5, to: 502 }]);
    await act(async () => {});
    expect(handle("End of cut").style.left).toBe("251px");
    expect(a.patchShots).toHaveBeenCalledTimes(2);
  });

  it("a refused first step drops the ones waiting on it", async () => {
    let reject: (e: unknown) => void = () => {};
    a.patchShots.mockReturnValueOnce(new Promise<EditView>((_, n) => (reject = n)));
    renderScreen();
    await press(230);
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    await act(async () => reject(new ApiError(409, "invalid_op", "A cut can't cross a song's start.")));
    await act(async () => {});
    expect(a.patchShots).toHaveBeenCalledTimes(1);
    expect(handle("End of cut").style.left).toBe("250px");
  });

  it("a held camera key saves once, and the camera a cut has already saves nothing", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(230);
    const has = SHOTS[2].camera_id === "c1" ? 1 : 2;
    key(`Digit${has}`, { key: String(has) });
    await act(async () => {});
    expect(a.patchShots).not.toHaveBeenCalled();
    const other = 3 - has;
    key(`Digit${other}`, { key: String(other) });
    for (let i = 0; i < 3; i++) key(`Digit${other}`, { key: String(other), repeat: true });
    await act(async () => {});
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  it("holding Space plays once; holding P or T acts once", async () => {
    renderScreen();
    await editLane();
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    key("Space", { key: " " });
    await screen.findByRole("button", { name: "Pause" });
    // a second press would pause: playing calls play() again and again, so its count says nothing
    const m = pause.mock.calls.length;
    key("Space", { key: " ", repeat: true });
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    expect(pause.mock.calls.length).toBe(m);
    expect(play).toHaveBeenCalled();
    const said = live().textContent;
    const program = () => screen.queryByRole("region", { name: "Program" }) !== null;
    const shown = program();
    key("KeyT", { key: "t", repeat: true });
    key("KeyP", { key: "p", repeat: true });
    await act(async () => {});
    expect(live().textContent).toBe(said);
    expect(program()).toBe(shown);
    key("KeyP", { key: "p" });
    await waitFor(() => expect(program()).toBe(!shown));
  });

  it("the dropped edge holds until the engine answers", async () => {
    const d = deferred();
    a.patchShots.mockReturnValueOnce(d.promise);
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 260);
    fireEvent.pointerUp(window, { clientX: 260, pointerId: 1 });
    expect(handle("End of cut").style.left).toBe("260px");
    await act(async () => d.resolve(mkView())); // the engine kept the old edge
    await waitFor(() => expect(handle("End of cut").style.left).toBe("250px"));
  });

  it("after a failed start drag, a split follows the cut's start again", async () => {
    a.patchShots
      .mockRejectedValueOnce(new ApiError(500, "internal", "boom"))
      .mockResolvedValueOnce(mkView(base, SHOTS.flatMap((s, i) => (i === 2 ? [{ ...s, end: 460, locked: true }, { ...s, start: 460, locked: true, cut: "hand" as const }] : [s]))));
    renderScreen();
    await press(230);
    drag(handle("Start of cut"), 205, 210);
    fireEvent.pointerUp(window, { clientX: 210, pointerId: 1 });
    await waitFor(() => expect(screen.getByTestId("edit-head")).toHaveTextContent("Not saved"));
    // the drag left the playhead at the edge; put it back inside the cut
    await press(230);
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Split here" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenLastCalledWith("p1", [{ op: "split", t: 460 }]));
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Cut \d+, / })).toHaveLength(8));
    const shots = await shotButtons();
    await waitFor(() => expect(shots[2]).toHaveAccessibleName(/selected\.$/));
    expect(shots[3]).not.toHaveAccessibleName(/selected\.$/);
  });

  it("a cancelled pointer sends nothing", async () => {
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 270);
    fireEvent.pointerCancel(window, { clientX: 270, pointerId: 1 });
    expect(screen.queryByTestId("edge-readout")).toBeNull();
    await act(async () => {});
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("the readout isn't announced on every snap", async () => {
    renderScreen();
    await press(230);
    drag(handle("End of cut"), 250, 270);
    expect(screen.getByTestId("edge-readout")).toHaveAttribute("aria-live", "off");
  });

  it("⌥→ with a drop selected on Cuts moves the drop, not a cut", async () => {
    renderScreen();
    await press(230);
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    key("ArrowRight", { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledWith("p1", [{ op: "move_drop", t: 410, to: 412 }]));
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("the shortcut sheet lists ⌥← ⌥→ under Cuts", async () => {
    const { CUTS_SHORTCUTS } = await import("../lib/shortcuts");
    expect(CUTS_SHORTCUTS).toContainEqual({ keys: "⌥← ⌥→", action: "Move the cut's end a beat (locks it)", hint: "Move the selected cut's end one beat (locks it)" });
  });
});

describe("Cuts step words and the one-camera menu", () => {
  it("the lane head, Unlock all and its dialog say cuts", async () => {
    a.getEdit.mockResolvedValue(mkView(base, SHOTS.map((s, i) => (i === 2 ? { ...s, locked: true } : s))));
    renderScreen();
    await editLane();
    expect(screen.getByTestId("edit-head")).toHaveTextContent("7 cuts");
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Unlock all cuts…" }));
    const dlg = screen.getByRole("dialog", { name: "Unlock all cuts?" });
    expect(dlg).toHaveTextContent("1 locked cut can then change on the next re-cut. You can undo this.");
    a.patchShots.mockResolvedValue(mkView());
    // it counts what it unlocked, not every cut in the set
    fireEvent.click(within(dlg).getByRole("button", { name: "Unlock all" }));
    await waitFor(() => expect(live()).toHaveTextContent("Unlocked 1 cut."));
  });

  it("other steps count cuts in the lane head too", async () => {
    render(
      <MemoryRouter initialEntries={["/p/p1/drops"]}>
        <App />
      </MemoryRouter>,
    );
    await editLane();
    expect(screen.getByTestId("edit-head")).toHaveTextContent("7 cuts");
    // and the cuts carry no why title or edge handles there
    expect((await shotButtons())[2]).not.toHaveAttribute("title");
  });

  it("a cut picked here is let go on arriving at Export, and is not picked on the way back", async () => {
    renderScreen();
    await press(550);
    await waitFor(async () => expect((await shotButtons()).filter((s) => s.getAttribute("aria-current"))).toHaveLength(1));
    fireEvent.click(screen.getByRole("link", { name: /^Export/ }));
    await waitFor(() => expect(screen.getByRole("link", { name: /^Export/ })).toHaveAttribute("aria-current", "page"));
    fireEvent.click(screen.getByRole("link", { name: /^Cuts/ }));
    await waitFor(async () => expect((await shotButtons()).filter((s) => s.getAttribute("aria-current"))).toHaveLength(0));
  });

  it("on a one-camera edit the ⋯ menu's Reset camera mix is off", async () => {
    const v = mkView({ ...base, ratios: { c1: 60, c2: 40 } });
    v.edit!.notes = [{ code: "one_camera", text: "One camera: nothing to cut between. Sync another camera to get cuts.", camera_id: null }];
    a.getEdit.mockResolvedValue(v);
    renderScreen();
    const p = await panel();
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    expect(screen.getByRole("menuitem", { name: "Reset camera mix" })).toBeDisabled();
  });
});
