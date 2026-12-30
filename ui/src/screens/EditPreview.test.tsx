import { FX } from "../lib/fxFixture";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Edit, EditSettings, EditView, EngineEvent, Project, Shot, SyncResult } from "../api/types";
import { ProgramOverlay, programState } from "../components/ProgramMonitor";
import { analysisData, ready } from "../test/analysisFixtures";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../lib/edit", async (orig) => {
  const actual = await orig<typeof import("../lib/edit")>();
  return { ...actual, shotGeometry: vi.fn(actual.shotGeometry) };
});
vi.mock("../api/client", async (orig) => {
  const actual = await orig<typeof import("../api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getProject: vi.fn(), projectJobs: vi.fn(), health: vi.fn(), waveform: vi.fn(), getAnalysis: vi.fn(),
      getEdit: vi.fn(), generateEdit: vi.fn(), patchEditSettings: vi.fn(), patchShots: vi.fn(),
    },
    subscribe: vi.fn(),
  };
});

import { api, ApiError, subscribe } from "../api/client";
import { shotGeometry } from "../lib/edit";
import App from "../App";

const a = vi.mocked(api);
let emit: (e: EngineEvent) => void = () => {};
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number, over: Partial<SyncResult> = {}): SyncResult => ({ ...sync("ok", 0.97), offset_s, ...over });

/**
 * Master 2000 s. Cam 1 (Wide): GX010021 in /CardA at 100..1100 and, in /CardB, a second GX010021 at 1200..1600
 * (the same name twice: the folder tells them apart). Cam 2 (DJ face): GX010044 at 50..550. Cam 3: not synced.
 */
const set012 = (over: Partial<Project> = {}) =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam(
        "Cam 1",
        [
          rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 1000 }),
          rec("r5", { files: ["/Volumes/CardB/GX010021.MP4"], duration_s: 400 }),
        ],
        "c1",
      ),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 500 })], "c2"), role: "dj_face" },
      { ...cam("Cam 3", [rec("r4", { files: ["/Volumes/T7/012/GX010051.MP4"] })], "c3"), role: "crowd" },
    ],
    sync: { r1: placed(100), r5: placed(1200), r2: placed(50), r4: sync("manual_required", 0) },
    ...over,
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string | null, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : camera_id === "c2" ? "r2" : null,
  locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/** px (1 px = 2 s): 100–400 → 50/150, 400–500 → 200/50, 500–1000 → 250/250, 1000–1200 → 500/100 (no footage), 1200–1600 → 600/200 (CardB) */
const SHOTS: Shot[] = [
  shot(100, 400, "c1"),
  shot(400, 500, "c2", { locked: true, cut: "drop" }),
  shot(500, 1000, "c1"),
  shot(1000, 1200, null, { flags: ["no_footage"] }),
  shot(1200, 1600, "c1", { recording_id: "r5" }),
];
const mkEdit = (shots: Shot[] = SHOTS): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: [] }, notes: [],
});
const mkView = (over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(), settings, effects: FX, footage: {}, blocked_reason: null, warning: null, ...over,
});

/** Cuts: the song map's details panel and the Edit panel (Drops has its own panel since Phase 4a, DropsPanel.test). */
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
  seeStepTours(); // the Cuts, Motion and Clips tours hold the keys while open; their tests are in TimelineScreen.test
  vi.mocked(subscribe).mockImplementation((cb) => {
    emit = cb;
    return () => {};
  });
  a.getProject.mockResolvedValue(set012());
  a.projectJobs.mockResolvedValue([]);
  a.waveform.mockResolvedValue({ peaks: [0, 0] });
  a.getAnalysis.mockResolvedValue({ status: "pending", job_id: "a1", progress: 0, message: "" });
  a.getEdit.mockResolvedValue(mkView());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const shotButtons = async () => within(await editLane()).getAllByRole("button", { name: /^Cut \d+, / });
const masterAudio = () => document.querySelector("audio") as HTMLAudioElement;
const tile = (id: string) => screen.getByTestId(`tile-${id}`);
const onAir = () => ["c1", "c2", "c3"].filter((id) => tile(id).classList.contains("on-air"));
/** pointer press and release on the tracks at x px (a click that seeks) */
const seekPx = (x: number) => {
  fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: x, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: x, pointerId: 1 });
};
/** a press, optional moves and a release on the edit lane */
const press = async (x: number, opts: { shift?: boolean; to?: number } = {}) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1, shiftKey: opts.shift });
  if (opts.to !== undefined) fireEvent.pointerMove(window, { clientX: opts.to, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: opts.to ?? x, pointerId: 1 });
};

describe("EDIT lane", () => {
  it("draws one button per shot at its time, named with the camera and the span", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots).toHaveLength(SHOTS.length);
    expect(shots[0]).toHaveStyle({ left: "50px", width: "150px" });
    expect(shots[2]).toHaveStyle({ left: "250px", width: "250px" });
    expect(shots[0]).toHaveAccessibleName(/^Cut 1, Cam 1 Wide from CardA, 1:40.0 to 6:40.0/);
    expect(shots[1]).toHaveAccessibleName(/^Cut 2, Cam 2 DJ face, 6:40.0 to 8:20.0.*cut on a drop.*locked/);
    expect(shots[0]).toHaveTextContent("Cam 1"); // camera chip and label
    expect(shots[0].querySelector(".cam-chip")).toHaveTextContent("1");
    expect(shots[1].querySelector(".cam-chip")).toHaveTextContent("2");
    expect(shots[1]).not.toHaveTextContent("Cam 2"); // 50 px: the chip only
  });

  it("sits between the master lane and the first camera lane, and drop lines run through it", async () => {
    a.getAnalysis.mockResolvedValue(ready(analysisData()));
    renderScreen();
    const lane = await editLane();
    const master = screen.getByTestId("master-lane");
    const cam1 = screen.getByRole("group", { name: "Cam 1 lane" });
    expect(master.compareDocumentPosition(lane) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(lane.compareDocumentPosition(cam1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(master.querySelectorAll(".drop-line").length).toBeGreaterThan(0));
    expect(lane.querySelectorAll(".drop-line")).toHaveLength(master.querySelectorAll(".drop-line").length);
  });

  it("tells two recordings with the same name apart with the folder (.rec-suffix)", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots[0].querySelector(".rec-suffix")).toHaveTextContent("CardA");
    expect(shots[4].querySelector(".rec-suffix")).toHaveTextContent("CardB");
    expect(shots[0]).toHaveAccessibleName(/Cam 1 Wide from CardA/);
    // the other cameras' names are unique: no suffix
    expect(shots[1].querySelector(".rec-suffix")).toBeNull();
  });

  it("marks locked and no-footage shots in words and shape, not color alone", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots[1]).toHaveClass("locked");
    expect(shots[1].querySelector("svg")).not.toBeNull();
    expect(shots[3]).toHaveClass("no-footage");
    expect(shots[3]).toHaveTextContent("No footage");
    expect(shots[3]).toHaveAccessibleName(/no footage from 16:40.0 to 20:00.0/);
    expect(shots[0]).not.toHaveClass("locked");
  });

  it("marks held-through-unsure over the unsure stretch only, and camera 7+ with the pattern class", async () => {
    const d = analysisData();
    d.grid = { ...d.grid, unsure: [[600, 700]] };
    a.getAnalysis.mockResolvedValue(ready(d));
    const many = set012();
    for (let i = 4; i <= 7; i++) many.cameras.push(cam(`Cam ${i}`, [rec(`rx${i}`)], `cx${i}`));
    a.getProject.mockResolvedValue(many);
    a.getEdit.mockResolvedValue(
      mkView({ edit: mkEdit([shot(100, 400, "c1"), shot(500, 1000, "c1", { flags: ["held_unsure"] }), shot(1000, 1200, "cx7", { recording_id: "rx7" })]) }),
    );
    renderScreen();
    const shots = await shotButtons();
    await waitFor(() => expect(shots[1].querySelector(".shot-held")).not.toBeNull());
    expect(shots[1]).toHaveClass("held-unsure");
    expect(shots[1].querySelector(".shot-held")).toHaveStyle({ left: "50px", width: "50px" }); // 600..700 s inside a 250 px shot at 500 s
    expect(shots[2]).toHaveClass("reuse");
  });

  it("click selects one shot and seeks to the point clicked", async () => {
    renderScreen();
    const shots = await shotButtons();
    await press(125); // 250 s
    expect(shots[0]).toHaveAttribute("aria-current", "true");
    expect(shots[1]).not.toHaveAttribute("aria-current");
    expect(masterAudio().currentTime).toBeCloseTo(250);
  });

  it("a drag selects a range snapped to whole shots and does not move the playhead", async () => {
    renderScreen();
    const shots = await shotButtons();
    await press(100, { to: 230 }); // 200 s (shot 1) to 460 s (shot 2)
    expect(shots[0]).toHaveAttribute("aria-pressed", "true");
    expect(shots[1]).toHaveAttribute("aria-pressed", "true");
    expect(shots[2]).not.toHaveAttribute("aria-pressed");
    const range = within(await editLane()).getByTestId("shot-range");
    expect(range).toHaveStyle({ left: "50px", width: "200px" });
    expect(masterAudio().currentTime).toBe(0);
  });

  it("⇧-click extends the selection to a range of whole shots", async () => {
    renderScreen();
    const shots = await shotButtons();
    await press(125);
    await press(300, { shift: true }); // 600 s: shot 3
    for (const i of [0, 1, 2]) expect(shots[i]).toHaveAttribute("aria-pressed", "true");
    expect(shots[3]).not.toHaveAttribute("aria-pressed");
  });

  it("selecting a shot with the keys: . and , go to the next and previous cut, ⇧. extends, Esc clears", async () => {
    renderScreen();
    const shots = await shotButtons();
    fireEvent.keyDown(window, { code: "Period", key: "." });
    expect(masterAudio().currentTime).toBeCloseTo(100);
    expect(shots[0]).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(window, { code: "Period", key: "." });
    expect(masterAudio().currentTime).toBeCloseTo(400);
    expect(shots[1]).toHaveAttribute("aria-current", "true");
    fireEvent.keyDown(window, { code: "Comma", key: "," });
    expect(masterAudio().currentTime).toBeCloseTo(100);
    fireEvent.keyDown(window, { code: "Period", key: ">", shiftKey: true });
    expect(shots[0]).toHaveAttribute("aria-pressed", "true");
    expect(shots[1]).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(shots[0]).not.toHaveAttribute("aria-pressed");
    expect(shots[0]).not.toHaveAttribute("aria-current");
  });
});

describe("EDIT lane keyboard", () => {
  it("is one tab stop: the selected shot (else the first) is tabbable, and , . move focus with the selection", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    await press(225); // shot 2
    expect(shots.map((b) => b.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
    expect(shots[1]).toHaveAccessibleName(/, selected\.$/);
    act(() => shots[1].focus());
    fireEvent.keyDown(shots[1], { code: "Period", key: "." });
    expect(shots[2]).toHaveAttribute("aria-current", "true");
    expect(document.activeElement).toBe(shots[2]);
    fireEvent.keyDown(shots[2], { code: "Comma", key: "," });
    expect(document.activeElement).toBe(shots[1]);
    // a range: its members are pressed and named selected; the first is the tab stop
    await press(100, { to: 330 });
    expect(shots[0]).toHaveAttribute("aria-pressed", "true");
    expect(shots[0]).toHaveAccessibleName(/, selected\.$/);
    expect(shots[0]).not.toHaveAttribute("aria-selected");
    expect(shots.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1, -1]);
  });

  it("focus does not jump into the lane when , . are pressed elsewhere", async () => {
    renderScreen();
    const shots = await shotButtons();
    fireEvent.keyDown(window, { code: "Period", key: "." });
    expect(shots[0]).toHaveAttribute("aria-current", "true");
    expect(shots).not.toContain(document.activeElement);
  });
});

describe("EDIT lane rendering", () => {
  it("a tick of the playhead does not render the lane again; a selection does", async () => {
    renderScreen();
    await shotButtons();
    const geometry = vi.mocked(shotGeometry);
    const before = geometry.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    seekPx(125);
    seekPx(225);
    seekPx(400);
    expect(geometry.mock.calls.length).toBe(before);
    await press(125);
    expect(geometry.mock.calls.length).toBeGreaterThan(before);
  });
});

describe("EDIT lane states", () => {
  it("no edit yet: the lane says so, there is no toggle", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "none", edit: null }));
    renderScreen();
    const lane = await editLane();
    expect(within(lane).getByText("No cuts yet")).toBeInTheDocument();
    expect(screen.getByTestId("edit-head")).toHaveTextContent("No cuts yet.");
    expect(screen.queryByRole("radiogroup", { name: "Video view" })).toBeNull();
    expect(screen.getByRole("region", { name: "Cameras" })).toBeInTheDocument();
  });

  it("blocked: the lane says No cuts yet.", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "blocked", edit: null, blocked_reason: "no_analysis" }));
    renderScreen();
    const lane = await editLane();
    expect(within(lane).getByText("No cuts yet.")).toBeInTheDocument();
  });

  it("footage check running: the head says so", async () => {
    a.getEdit.mockResolvedValue(mkView({ footage: { r1: "running", r2: "done" } }));
    renderScreen();
    await editLane();
    expect(screen.getByTestId("edit-head")).toHaveTextContent("Checking footage…");
  });

  it("stale: Out of date in the head, the shots stay at full strength and selectable", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "stale" }));
    renderScreen();
    const shots = await shotButtons();
    expect(within(screen.getByTestId("edit-head")).getByText("Out of date").parentElement).toHaveClass("lane-dot", "review");
    expect(shots).toHaveLength(SHOTS.length);
    await press(125);
    expect(shots[0]).toHaveAttribute("aria-current", "true");
  });

  it("head: how many cuts, the locked ones read out; liveliness in the tooltip; quiet when saved", async () => {
    renderScreen();
    await editLane();
    const head = screen.getByTestId("edit-head");
    expect(head).toHaveTextContent(/^5 cuts/);
    expect(head).not.toHaveTextContent("Liveliness");
    expect(head).not.toHaveTextContent("Saved");
    expect(within(head).getByText("5 cuts")).toHaveAttribute("title", "1 locked · Liveliness 64");
    expect(within(head).getByText("1 locked")).toHaveClass("sr-only");
  });

  it("unreadable edit.json says how to recover", async () => {
    a.getEdit.mockResolvedValue(
      mkView({ status: "none", edit: null, warning: { code: "edit_unreadable", text: "x" } }),
    );
    renderScreen();
    const lane = await editLane();
    expect(within(lane).getByText("The saved cuts couldn't be read. Make cuts to start again.")).toBeInTheDocument();
  });

  it("a failed load reads Couldn't load your cuts. Try again in the head, and Retry asks the engine again", async () => {
    renderScreen();
    const shots = await shotButtons();
    expect(shots).toHaveLength(5);
    a.getEdit.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    await act(async () => emit({ type: "reconnected" }));
    const head = screen.getByTestId("edit-head");
    await waitFor(() => expect(head).toHaveTextContent("Couldn't load your cuts. Try again"));
    expect(head).not.toHaveTextContent("Not saved");
    a.getEdit.mockResolvedValue(mkView());
    fireEvent.click(within(head).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(head).not.toHaveTextContent("Couldn't load"));
  });

  it("a change the engine refused reads Not saved. Try again; a failed re-cut is said once, in the panel or (folded) on the row", async () => {
    renderScreen();
    await shotButtons();
    const head = screen.getByTestId("edit-head");
    a.patchShots.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    await press(75);
    fireEvent.keyDown(window, { code: "KeyL", key: "L", shiftKey: true });
    await waitFor(() => expect(head).toHaveTextContent("Not saved. Try again"));
    await waitFor(() => expect(screen.getByTestId("tl-live")).toHaveTextContent("Not saved. Try again."));

    a.generateEdit.mockRejectedValueOnce(new ApiError(500, "internal", "boom"));
    // a cut is selected: the Cuts panel shows that cut; Re-cut all is on the whole set
    fireEvent.click(within(screen.getByRole("navigation", { name: "Editing level" })).getByRole("button", { name: "Whole set" }));
    fireEvent.click(within(await screen.findByRole("region", { name: "Edit controls" })).getByRole("button", { name: "Re-cut all" }));
    const panel = screen.getByRole("region", { name: "Edit controls" });
    expect(await within(panel).findByText("Couldn't make the cuts.")).toBeInTheDocument();
    expect(head).not.toHaveTextContent("Couldn't make the cuts");
    expect(head).not.toHaveTextContent("Not saved");
    // folded away, the panel can't say it: the row does
    fireEvent.click(screen.getByRole("button", { name: /^Collapse Cuts · / }));
    await waitFor(() => expect(head).toHaveTextContent("Couldn't make the cuts. Try again"));
    a.generateEdit.mockResolvedValueOnce(mkView());
    fireEvent.click(within(head).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenLastCalledWith("p1", { reroll: "all" }));
    await waitFor(() => expect(head).not.toHaveTextContent("Couldn't make the cuts"));
    fireEvent.click(screen.getByRole("button", { name: /^Show Cuts · / }));

    // a failed re-cut followed by a failed save reads as the save, not the old generate
    a.generateEdit.mockRejectedValueOnce(new ApiError(500, "internal", "boom"));
    fireEvent.click(within(await screen.findByRole("region", { name: "Edit controls" })).getByRole("button", { name: "Re-cut all" }));
    expect(await screen.findByText("Couldn't make the cuts.")).toBeInTheDocument();
    a.patchShots.mockRejectedValueOnce(new ApiError(0, "network", "down"));
    fireEvent.keyDown(window, { code: "KeyL", key: "L", shiftKey: true });
    await waitFor(() => expect(head).toHaveTextContent("Not saved. Try again"));
    expect(head).not.toHaveTextContent("Couldn't make the cuts");
  });

  it("a failed re-cut with the To check list in the panel's place is said on the row", async () => {
    renderScreen();
    await shotButtons();
    fireEvent.click(await screen.findByRole("button", { name: /to check$/ }));
    expect(await screen.findByRole("region", { name: "To check" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Edit controls" })).toBeNull();
    a.generateEdit.mockRejectedValueOnce(new ApiError(500, "internal", "boom"));
    const head = screen.getByTestId("edit-head");
    fireEvent.click(within(head).getByRole("button", { name: "Cuts row actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Re-cut all" }));
    await waitFor(() => expect(head).toHaveTextContent("Couldn't make the cuts. Try again"));
  });

  it("master unset: no edit lane and no toggle", async () => {
    a.getProject.mockResolvedValue(set012({ master_audio: null }));
    renderScreen();
    await screen.findByText(/Add the music on Import/);
    expect(screen.queryByRole("group", { name: "Cuts" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Video view" })).toBeNull();
  });
});

describe("Program monitor", () => {
  it("shows the camera of the shot at the playhead and hides the others with visibility, never unmounting them", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    const videos = Array.from(document.querySelectorAll("video"));
    expect(videos.length).toBeGreaterThanOrEqual(3);
    seekPx(125); // 250 s: shot 1, Cam 1
    expect(onAir()).toEqual(["c1"]);
    expect(tile("c1").style.visibility).not.toBe("hidden");
    expect(tile("c2").style.visibility).toBe("hidden");
    expect(tile("c3").style.visibility).toBe("hidden");
    seekPx(225); // 450 s: shot 2, Cam 2
    expect(onAir()).toEqual(["c2"]);
    expect(tile("c1").style.visibility).toBe("hidden");
    expect(Array.from(document.querySelectorAll("video"))).toEqual(videos); // the same elements, still mounted
  });

  it("captions the picture: chip, camera, role, folder when names repeat, Locked", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    seekPx(125);
    const cap = document.querySelector(".program-overlay .tile-cap") as HTMLElement;
    expect(cap).toHaveTextContent("Cam 1 · Wide");
    expect(cap.querySelector(".cam-chip")).toHaveTextContent("1");
    expect(cap.querySelector(".rec-suffix")).toHaveTextContent("CardA");
    expect(cap).not.toHaveTextContent("Locked");
    seekPx(225);
    expect(cap).toHaveTextContent("Cam 2 · DJ face");
    expect(cap).toHaveTextContent("Locked");
  });

  it("switches at the boundary while playing, on the clock tick (fake clock), without any video event", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    seekPx(125); // 250 s
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    const audio = masterAudio();
    fireEvent(audio, new Event("playing"));
    const tickTo = (s: number) => {
      audio.currentTime = s;
      act(() => {
        const cb = frames.shift();
        cb?.(performance.now());
      });
    };
    const writes = { n: 0 };
    for (const label of ["Cam 1, Wide", "Cam 2, DJ face"]) {
      const v = document.querySelector(`video[aria-label="${label}"]`) as HTMLVideoElement;
      let cur = v.currentTime;
      Object.defineProperty(v, "currentTime", { get: () => cur, set: (x: number) => ((cur = x), writes.n++), configurable: true });
    }
    tickTo(399.9);
    expect(onAir()).toEqual(["c1"]);
    const before = writes.n;
    tickTo(400.0);
    expect(onAir()).toEqual(["c2"]);
    expect(writes.n).toBe(before); // the switch moved no follower
    tickTo(500.0);
    expect(onAir()).toEqual(["c1"]);
    expect(audio.currentTime).toBe(500); // no seek was needed to switch
  });

  it("a no_footage shot shows the slate and no camera", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    seekPx(550); // 1100 s: shot 4, no camera
    expect(onAir()).toEqual([]);
    expect(within(screen.getByRole("region", { name: "Program" })).getByText("No camera has footage here.")).toBeInTheDocument();
    for (const id of ["c1", "c2", "c3"]) expect(tile(id).style.visibility).toBe("hidden");
  });

  it("outside the edit shows its own slate", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    seekPx(25); // 50 s: before the first shot
    expect(within(screen.getByRole("region", { name: "Program" })).getByText("No cuts here. Your video starts at 0:00.")).toBeInTheDocument();
    expect(onAir()).toEqual([]);
  });

  it("Program is the first view once an edit exists; the toggle and P switch to Cameras and back, followers stay mounted", async () => {
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    const group = screen.getByRole("radiogroup", { name: "Video view" });
    expect(within(group).getByRole("radio", { name: "Program" })).toBeChecked();
    const videos = Array.from(document.querySelectorAll("video"));
    fireEvent.click(within(group).getByRole("radio", { name: "Cameras" }));
    expect(await screen.findByRole("region", { name: "Cameras" })).toBeInTheDocument();
    expect(onAir()).toEqual([]);
    expect(Array.from(document.querySelectorAll("video"))).toEqual(videos);
    for (const id of ["c1", "c2", "c3"]) expect(tile(id).style.visibility).not.toBe("hidden");
    fireEvent.keyDown(window, { code: "KeyP", key: "p" });
    expect(await screen.findByRole("region", { name: "Program" })).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll("video"))).toEqual(videos);
  });

  it("arrow keys on the toggle move between Program and Cameras and keep focus", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => (cb(0), 1));
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    const program = screen.getByRole("radio", { name: "Program" });
    program.focus();
    fireEvent.keyDown(program, { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Cameras" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Cameras" })).toHaveFocus();
  });

  it("pausing says where it stopped; scrubbing while playing says nothing", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    seekPx(225); // 450 s: Cam 2
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    fireEvent(masterAudio(), new Event("playing"));
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 225, pointerId: 1 }); // a scrub pauses, silently
    expect(screen.getByTestId("tl-live")).not.toHaveTextContent("Paused");
    fireEvent.pointerUp(window, { clientX: 225, pointerId: 1 }); // and resumes
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByTestId("tl-live")).toHaveTextContent("Paused on Cam 2, DJ face.");
  });

  it("remembers the choice per project in localStorage", async () => {
    const first = renderScreen();
    await screen.findByRole("region", { name: "Program" });
    fireEvent.click(screen.getByRole("radio", { name: "Cameras" }));
    expect(localStorage.getItem("boothsync:view:p1")).toBe("cameras");
    first.unmount();
    renderScreen();
    await screen.findByRole("region", { name: "Cameras" });
    expect(within(await screen.findByRole("radiogroup", { name: "Video view" })).getByRole("radio", { name: "Cameras" })).toBeChecked(); // the edit loads after the Cameras grid
  });

  it("works with storage that throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    renderScreen();
    await screen.findByRole("region", { name: "Program" });
    fireEvent.click(screen.getByRole("radio", { name: "Cameras" }));
    expect(screen.getByRole("region", { name: "Cameras" })).toBeInTheDocument();
  });

  it("the toggle appears when the first edit does, and switches to Program once", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "none", edit: null }));
    // the first cut makes itself on arrival; held here so the screen can be seen before it lands
    let land: (v: ReturnType<typeof mkView>) => void = () => {};
    a.generateEdit.mockReturnValue(new Promise((r) => (land = r)));
    renderScreen();
    await editLane();
    expect(screen.queryByRole("radiogroup", { name: "Video view" })).toBeNull();
    a.getEdit.mockResolvedValue(mkView());
    await act(async () => land(mkView()));
    await screen.findByRole("region", { name: "Program" });
    fireEvent.click(screen.getByRole("radio", { name: "Cameras" }));
    await act(async () => emit({ type: "project_changed", project_id: "p1" }));
    expect(screen.getByRole("region", { name: "Cameras" })).toBeInTheDocument(); // not forced back
  });
});

describe("programState", () => {
  const p = set012();
  const active = (over: Record<string, string | null> = {}) => ({ c1: null, c2: null, c3: null, ...over });
  it("puts the shot's camera on air when it has footage at the playhead", () => {
    const s = programState(SHOTS, p, active({ c1: "r1" }), 250);
    expect(s.cameraId).toBe("c1");
    expect(s.slate).toBeNull();
  });
  it("a no_footage shot with a camera: the picture where that camera covers, a slate over the rest", () => {
    const partial = [shot(100, 400, "c1", { recording_id: null, flags: ["no_footage"], locked: true })];
    expect(programState(partial, p, active({ c1: "r1" }), 150)).toMatchObject({ cameraId: "c1", slate: null });
    expect(programState(partial, p, active(), 150)).toMatchObject({
      cameraId: null,
      slate: "Cam 1 has no footage here. The cut is locked to it.",
    });
  });
  it("a held frame shows its still, never a slate or black", () => {
    const held = [shot(100, 400, "c1", { recording_id: "r1", cut: "hold", hold: 12.5, flags: ["held_frame"] })];
    const s = programState(held, p, active(), 150);
    expect(s).toMatchObject({ cameraId: null, slate: null, still: { recId: "r1", t: 12.5 } });
    render(<ProgramOverlay state={s} projectId="p1" />);
    expect(screen.getByRole("img", { name: "Held frame" }).getAttribute("src")).toBe("/api/projects/p1/proxies/r1/still?t=12.500");
    expect(screen.getByText("Held frame", { selector: "span" })).toBeTruthy();
  });
  it("a held frame that can't be read says there is no picture, never a broken one", () => {
    const held = [shot(100, 400, "c1", { recording_id: "r1", cut: "hold", hold: 12.5, flags: ["held_frame"] })];
    render(<ProgramOverlay state={programState(held, p, active(), 150)} projectId="p1" />);
    fireEvent.error(screen.getByRole("img", { name: "Held frame" }));
    expect(screen.queryByRole("img", { name: "Held frame" })).toBeNull();
    expect(screen.getByText("No picture here")).toBeInTheDocument();
  });
  it("is empty outside the edit", () => {
    expect(programState(SHOTS, p, active(), 50)).toMatchObject({ shot: null, cameraId: null, slate: "No cuts here. Your video starts at 0:00." });
    expect(programState(SHOTS, p, active(), 99999).slate).toBe("No cuts here. Your video ends before this.");
  });
});
