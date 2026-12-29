import { FX } from "../lib/fxFixture";
import { clockWords } from "../lib/editPanel";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CameraShare, Edit, EditSettings, EditView, Project, Shot, SyncResult } from "../api/types";
import { ready } from "../test/analysisFixtures";
import { quiet } from "../test/quiet";
import type { EngineEvent } from "../api/types";
import { cam, media, project, rec, seeStepTours, sync } from "../test/fixtures";

vi.mock("../lib/editPanel", async (orig) => {
  const actual = await orig<typeof import("../lib/editPanel")>();
  return { ...actual, mixReason: vi.fn(actual.mixReason) };
});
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
import { mixReason } from "../lib/editPanel";

let emit: (e: EngineEvent) => void = () => {};

const a = vi.mocked(api);
const TRACK_W = 1000; // master 2000 s: 1 px = 2 s

const placed = (offset_s: number): SyncResult => ({ ...sync("ok", 0.97), offset_s });

/** Master 2000 s. Cam 1 (Wide) and Cam 2 (DJ face) are synced, Cam 3 is not. */
const set012 = (over: Partial<Project> = {}) =>
  project({
    master_audio: { ...media("/Volumes/T7/012/master.wav"), duration_s: 2000 },
    cameras: [
      cam("Cam 1", [rec("r1", { files: ["/Volumes/CardA/GX010021.MP4"], duration_s: 1500 })], "c1"),
      { ...cam("Cam 2", [rec("r2", { files: ["/Volumes/T7/012/GX010044.MP4"], duration_s: 1500 })], "c2"), role: "dj_face" },
      { ...cam("Cam 3", [rec("r4", { files: ["/Volumes/T7/012/GX010051.MP4"] })], "c3"), role: "crowd" },
    ],
    sync: { r1: placed(100), r2: placed(50), r4: sync("manual_required", 0) },
    ...over,
  });

const settings: EditSettings = { energy: 1, ratios: {}, part_overrides: [], kind_overrides: {}, song_overrides: [] };
const shot = (start: number, end: number, camera_id: string | null, over: Partial<Shot> = {}): Shot => ({
  start, end, camera_id, recording_id: camera_id === "c1" ? "r1" : camera_id === "c2" ? "r2" : null,
  locked: false, part_id: null, cut: "beat", alive: 0.5, flags: [], effects: [], ...over,
});
/** px: 100–400 → 50/150, 400–500 → 200/50 (locked), 500–1000 → 250/250, 1000–1200 → no footage, 1200–1600 */
const SHOTS: Shot[] = [
  shot(100, 400, "c1"),
  shot(400, 500, "c2", { locked: true, cut: "drop" }),
  shot(500, 1000, "c1"),
  shot(1000, 1200, null, { flags: ["no_footage"] }),
  shot(1200, 1600, "c1"),
];
const SHARES: CameraShare[] = [
  { camera_id: "c1", target: 0.5, actual: 0.5, no_footage_s: 0 },
  { camera_id: "c2", target: 0.5, actual: 0.5, no_footage_s: 0 },
];
const mkEdit = (shots: Shot[] = SHOTS, over: Partial<Edit> = {}): Edit => ({
  schema_version: 1, created_at: "2026-01-01T00:00:00Z", seed: 1, inputs_hash: "h", settings, shots,
  stats: { alive: 64, shots: shots.length, median_shot_beats: 8, shares: SHARES }, notes: [], ...over,
});
const mkView = (over: Partial<EditView> = {}): EditView => ({
  status: "ready", edit: mkEdit(), settings, effects: FX, footage: {}, blocked_reason: null, warning: null, ...over,
});
const none = (over: Partial<EditView> = {}) => mkView({ status: "none", edit: null, ...over });
/** the view after `change` is applied to the shots */
const withShots = (change: (s: Shot, i: number) => Shot, over: Partial<EditView> = {}) => mkView({ edit: mkEdit(SHOTS.map(change)), ...over });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
    localStorage.setItem("boothsync:cuts:fine-tune", "true"); // open: these tests use the rows under it
    localStorage.setItem("boothsync:motion:fine-tune", "true");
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
  a.getAnalysis.mockResolvedValue(ready());
  a.getEdit.mockResolvedValue(mkView());
  a.patchOverrides.mockResolvedValue(ready());
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(TRACK_W);
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const panel = async () => screen.findByRole("region", { name: "Edit controls" });
/** a cut or a range of cuts is a level of the Cuts panel (Phase 4b): it replaced the Shot details inspector on Cuts */
const inspector = () => screen.getByRole("region", { name: "Edit controls" });
/** back up the ladder to the whole set */
const wholeSet = () => fireEvent.click(within(screen.getByRole("navigation", { name: "Editing level" })).getByRole("button", { name: "Whole set" }));
const editLane = async () => screen.findByRole("group", { name: "Cuts" });
const shotButtons = async () => within(await editLane()).getAllByRole("button", { name: /^Cut \d+, / });
const live = () => screen.getByTestId("tl-live");
const press = async (x: number, opts: { shift?: boolean; to?: number } = {}) => {
  const lane = await editLane();
  fireEvent.pointerDown(lane, { clientX: x, pointerId: 1, shiftKey: opts.shift });
  if (opts.to !== undefined) fireEvent.pointerMove(window, { clientX: opts.to, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: opts.to ?? x, pointerId: 1 });
};
const key = (code: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { code, key: init.key ?? code.replace(/^Key|^Digit/, ""), ...init });
const lockKey = () => key("KeyL", { key: "L", shiftKey: true });
const rerollKey = () => key("KeyR", { key: "R", shiftKey: true });
const undoKey = (shift = false) => key("KeyZ", { key: "z", metaKey: true, shiftKey: shift });
/** the engine goes away and the screen notices (3 s) */
const lose = () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  act(() => {
    emit({ type: "disconnected" } as EngineEvent);
    vi.advanceTimersByTime(3100);
  });
  vi.useRealTimers();
};
const slider = (name: string) => screen.getByRole("slider", { name });

describe("Edit panel: generate", () => {
  it("the step bar ticks Cuts and Motion once the edit exists, not before", async () => {
    a.getEdit.mockResolvedValue(none());
    const res = deferred<EditView>();
    a.generateEdit.mockReturnValue(res.promise);
    renderScreen();
    const p = within(await panel());
    // the panel is on Cuts (the current step); Motion shows the tick, and Cuts does once you move on
    expect(screen.getByRole("link", { name: "Cuts" })).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("link", { name: "Motion, done" })).toBeNull();
    // the first cut makes itself on arrival: no click
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(1));
    expect(p.getByRole("button", { name: "Making cuts…" })).toBeDisabled();
    await act(async () => res.resolve(mkView()));
    expect(await screen.findByRole("link", { name: "Motion, done" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Clips" }));
    expect(await screen.findByRole("link", { name: "Cuts, done" })).toBeInTheDocument();
  });

  it("the first cut makes itself once: not on Drops, and not again after a failure", async () => {
    a.getEdit.mockResolvedValue(none());
    a.generateEdit.mockRejectedValue(new Error("boom"));
    const first = render(
      <MemoryRouter initialEntries={["/p/p1/drops"]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole("region", { name: "Drops" });
    expect(a.generateEdit).not.toHaveBeenCalled();
    first.unmount();
    renderScreen();
    const p = within(await panel());
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(1));
    // it failed: the panel's own button is how to try again, and nothing loops
    expect(await p.findByRole("button", { name: "Make cuts" })).toBeEnabled();
    expect(a.generateEdit).toHaveBeenCalledTimes(1);
  });

  it("generates from the empty state: Making cuts… while it runs, then the controls and an announcement", async () => {
    a.getEdit.mockResolvedValue(none());
    const res = deferred<EditView>();
    a.generateEdit.mockReturnValue(res.promise);
    renderScreen();
    const p = within(await panel());
    // Energy and the camera bar first, then Generate edit with one quiet line (the old sentence is its tooltip)
    expect(p.getByRole("radiogroup", { name: "Energy" })).toBeInTheDocument();
    expect(p.getByRole("slider", { name: /target$/ })).toBeInTheDocument();
    expect(p.queryByRole("button", { name: "Change" })).toBeNull();
    expect(p.getByText("From 2 cameras, on the beat")).toHaveAttribute("title", "Cuts on the beat, faster into drops, from 2 cameras in time with the music.");
    expect(p.queryByRole("button", { name: "Re-cut all" })).toBeNull();
    // it starts by itself on arrival
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", {}));
    expect(p.getByRole("button", { name: "Making cuts…" })).toBeDisabled();
    await act(async () => res.resolve(mkView()));
    expect(await p.findByRole("button", { name: "Re-cut all" })).toBeEnabled();
    expect(p.queryByRole("button", { name: "Make cuts" })).toBeNull();
    await waitFor(() => expect(live()).toHaveTextContent("Your cut is ready: 5 cuts."));
  });

  it("is disabled with its reason as text while there is no analysis or no synced camera", async () => {
    a.getEdit.mockResolvedValue(none({ status: "blocked", blocked_reason: "no_analysis" }));
    a.getAnalysis.mockResolvedValue({ status: "running", job_id: "a1", progress: 0.42, message: "" });
    const { unmount } = renderScreen();
    let p = within(await panel());
    const btn = p.getByRole("button", { name: "Make cuts" });
    expect(btn).toBeDisabled();
    expect(p.getByText("Waiting for the music analysis (42%).")).toBeInTheDocument();
    const reason = document.getElementById(btn.getAttribute("aria-describedby") ?? "");
    expect(reason).toHaveTextContent("Waiting for the music analysis");
    unmount();

    a.getEdit.mockResolvedValue(none({ status: "blocked", blocked_reason: "no_synced_camera" }));
    a.getAnalysis.mockResolvedValue(ready());
    renderScreen();
    p = within(await panel());
    expect(p.getByRole("button", { name: "Make cuts" })).toBeDisabled();
    expect(p.getByText("No camera is in time with the music yet.")).toBeInTheDocument();
    expect(p.getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
  });

  it("says when the saved edit couldn't be read and offers Make cuts", async () => {
    a.getEdit.mockResolvedValue(none({ warning: { code: "edit_unreadable", text: "x" } }));
    renderScreen();
    const p = within(await panel());
    expect(p.getAllByText("The saved cuts couldn't be read. Make cuts to start again.").length).toBeGreaterThan(0);
    expect(p.getByRole("button", { name: "Make cuts" })).toBeEnabled();
  });

  it("keeps the last edit and offers Retry when a re-cut fails", async () => {
    a.generateEdit.mockRejectedValueOnce(new ApiError(500, "internal", "boom")).mockResolvedValue(mkView());
    renderScreen();
    const p = within(await panel());
    fireEvent.click(await p.findByRole("button", { name: "Re-cut all" }));
    expect(await p.findByText("Couldn't make the cuts.")).toBeInTheDocument();
    // the rest under Details
    expect(p.getByText("Your last cuts are unchanged.").closest("details")).not.toBeNull();
    expect(p.getByText("Why: boom").closest("details")).not.toBeNull();
    expect((await shotButtons()).length).toBe(5);
    fireEvent.click(p.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(p.queryByText(/Couldn't make the cuts/)).toBeNull());
  });
});

describe("Edit panel: stale, one camera, footage check", () => {
  it("stale: badge, notice, and Update cuts keeps the seed", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "stale" }));
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    const p = within(await panel());
    expect(p.getByText("Out of date")).toBeInTheDocument();
    expect(p.getByText("The song map or sync changed")).toBeInTheDocument();
    expect(p.getByText(/songs, drops, sections, sync or the footage check changed since these cuts/)).toHaveClass("sr-only");
    expect(p.getByRole("button", { name: "Update cuts" })).toHaveAttribute("title", "Locked cuts stay.");
    expect(document.querySelector(".stale-dim")).not.toBeNull(); // the controls under it are dimmed, still usable
    fireEvent.click(p.getByRole("button", { name: "Update cuts" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { keep_seed: true }));
    // the lane stays at full strength
    expect((await shotButtons()).length).toBe(5);
  });

  it("one camera: nothing to cut between, Energy and the mix are disabled with their reason", async () => {
    const note = { code: "one_camera", text: "One camera: nothing to cut between. Sync another camera to get cuts.", camera_id: null };
    // the engine's rule (one camera with usable footage), not the number of shares: a second camera without footage still has a share
    const shares = [SHARES[0], { camera_id: "c2", target: 0.5, actual: 0, no_footage_s: 0 }];
    a.getEdit.mockResolvedValue(mkView({ edit: mkEdit([shot(100, 1600, "c1")], { notes: [note], stats: { alive: 58, shots: 1, median_shot_beats: 4, shares } }) }));
    renderScreen();
    const p = within(await panel());
    expect(p.getAllByText("One camera: nothing to cut between. Sync another camera to get cuts.")).toHaveLength(1);
    expect(p.getByText("Needs two cameras with footage.")).toBeInTheDocument();
    for (const r of p.getAllByRole("radio")) expect(r).toBeDisabled();
    expect(p.queryAllByRole("slider")).toHaveLength(0);
    expect(p.queryByText(/A cut about every/)).toBeNull(); // one shot: nothing is cut
  });

  it("says how often it cuts in whole beats, and nothing where no beat was found", async () => {
    const stats = { alive: 58, shots: 5, median_shot_beats: 7.96, shares: SHARES };
    a.getEdit.mockResolvedValue(mkView({ edit: mkEdit(SHOTS, { stats }) }));
    const { unmount } = renderScreen();
    expect(within(await panel()).getByText(/^A cut about every 8 beats/)).toHaveAttribute("title", "Liveliness 58 of 100: how much moves on screen.");
    unmount();
    const none: Edit["notes"][number] = { code: "no_cuts", text: "No safe place to cut: no confident beats or kick hits.", camera_id: null };
    a.getEdit.mockResolvedValue(mkView({ edit: mkEdit(SHOTS, { stats, notes: [none] }) }));
    renderScreen();
    expect(within(await panel()).queryByText(/A cut about every/)).toBeNull();
  });

  it("while the footage check runs: progress and the note, and Generate is still allowed", async () => {
    a.getEdit.mockResolvedValue(mkView({ footage: { r1: "done", r2: "running", r4: "pending" } }));
    renderScreen();
    const p = within(await panel());
    expect(p.getByText("Checking footage")).toBeInTheDocument();
    expect(p.getByText("1 of 3")).toBeInTheDocument();
    expect(p.getByText(/Black or blocked footage isn't skipped yet/)).toHaveClass("sr-only");
    expect(p.getByRole("button", { name: "Re-cut all" })).toBeEnabled();
  });

  it("footage check failed / no proxy: a note per recording", async () => {
    a.getEdit.mockResolvedValue(mkView({ footage: { r1: "failed", r2: "no_proxy" } }));
    renderScreen();
    const p = within(await panel());
    expect(p.getByText("Footage check failed for Cam 1 GX010021. Its footage counts as usable. Try again from the jobs list.")).toBeInTheDocument();
    expect(p.getByText("Cam 2 GX010044 has no preview yet, so it isn't checked.")).toBeInTheDocument();
  });
});

describe("Edit panel: Energy and the camera mix", () => {
  it("Energy commits on click; the Section types show the drop cut rate it gives", async () => {
    a.patchEditSettings.mockResolvedValue(mkView({ settings: { ...settings, energy: 2 } }));
    renderScreen();
    const p = within(await panel());
    expect(p.queryByText(/How often it cuts/)).toBeNull();
    expect(p.getByRole("button", { name: "Drop 4 beats" })).toBeInTheDocument();
    fireEvent.click(p.getByRole("radio", { name: "Faster" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { energy: 2 }));
    expect(await p.findByRole("button", { name: "Drop 2 beats" })).toBeInTheDocument();
  });

  it("a divider moves share between its two cameras and commits on release; the bar shows the actual share it gives", async () => {
    const after = { ...settings, ratios: { c1: 40, c2: 60 } };
    const view = mkView({
      settings: after,
      edit: mkEdit(SHOTS, { settings: after, stats: { alive: 64, shots: 5, median_shot_beats: 8, shares: [{ camera_id: "c1", target: 0.4, actual: 0.38, no_footage_s: 0 }, { camera_id: "c2", target: 0.6, actual: 0.62, no_footage_s: 0 }] } }),
    });
    a.patchEditSettings.mockResolvedValue(view);
    renderScreen();
    const p = within(await panel());
    // two cameras: one divider, named for the camera on its left; no number boxes, no totals
    expect(p.getAllByRole("slider")).toHaveLength(1);
    expect(p.queryByRole("spinbutton")).toBeNull();
    expect(p.queryByText(/Total/)).toBeNull();
    const s1 = slider("Cam 1 Wide target");
    expect(s1).toHaveValue("50");
    fireEvent.pointerDown(s1);
    fireEvent.change(s1, { target: { value: "40" } });
    expect(a.patchEditSettings).not.toHaveBeenCalled(); // never per pixel
    fireEvent.pointerUp(s1);
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { ratios: { c1: 40, c2: 60 } }));
    // 38% is within 3 of the 40% asked: only the ask shows (the share is in the slider's value text)
    await waitFor(() => expect(slider("Cam 1 Wide target")).toHaveAttribute("aria-valuetext", "40 percent, actual 38 percent"));
    expect(p.queryByText(/in the cut now/)).toBeNull();
  });

  it("a mix that doesn't add up to 100 shows as its shares of 100; a share far off the ask says so", async () => {
    const st = { ...settings, ratios: { c1: 40, c2: 60 } };
    const shares = [{ camera_id: "c1", target: 0.4, actual: 0.3, no_footage_s: 0 }, { camera_id: "c2", target: 0.6, actual: 0.7, no_footage_s: 0 }];
    a.getEdit.mockResolvedValue(mkView({ settings: { ...settings, ratios: { c1: 20, c2: 30 } }, edit: mkEdit(SHOTS, { settings: st, stats: { alive: 64, shots: 5, median_shot_beats: 8, shares } }) }));
    renderScreen();
    const p = within(await panel());
    expect(slider("Cam 1 Wide target")).toHaveValue("40");
    expect(slider("Cam 1 Wide target")).toHaveAttribute("aria-valuetext", "40 percent, actual 30 percent");
    expect(p.getByText("Cam 1 in the cut now: 30%")).toBeInTheDocument();
    // one quiet line for every camera, the per-camera figures for screen readers and the tooltip
    const line = document.querySelector(".mix-now-line")!;
    expect(line).toHaveTextContent("In the cut: 30, 70%");
    expect(line.getAttribute("title")).toContain("Cam 1: 30% in the cut");
    expect(p.getByText("Cam 1 in the cut now: 30%").closest(".sr-only")).not.toBeNull();
    expect(document.querySelectorAll(".mix-now-line")).toHaveLength(1);
    // each segment carries "n" and its share, so a narrow segment can drop the share (CSS container query)
    const seg = p.getByTestId("mix-c1");
    expect(seg.querySelector(".mix-seg-label")).toHaveTextContent("1 · 40%");
    expect(seg.querySelector(".mix-seg-pct")).toHaveTextContent("· 40%");
  });

  it("an arrow-key change commits 400 ms after the last key", async () => {
    a.patchEditSettings.mockResolvedValue(mkView());
    renderScreen();
    await panel();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const s1 = slider("Cam 1 Wide target");
    fireEvent.change(s1, { target: { value: "55" } });
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.change(s1, { target: { value: "60" } });
    act(() => void vi.advanceTimersByTime(300));
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(150));
    expect(a.patchEditSettings).toHaveBeenCalledTimes(1);
    expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { ratios: { c1: 60, c2: 40 } });
    vi.useRealTimers();
  });

  it("explains an off-target share (coverage); resetting the mix lives in the ⋯ menu", async () => {
    const shares = [{ camera_id: "c1", target: 0.5, actual: 0.7, no_footage_s: 0 }, { camera_id: "c2", target: 0.5, actual: 0.3, no_footage_s: 0 }];
    a.getEdit.mockResolvedValue(mkView({ settings: { ...settings, ratios: { c1: 50, c2: 50 } }, edit: mkEdit(SHOTS, { stats: { alive: 64, shots: 5, median_shot_beats: 8, shares } }) }));
    renderScreen();
    const p = within(await panel());
    // Cam 2 has footage from 50 s to 1550 s of 2000 s: 75%
    const reason = p.getAllByText("Has footage for 75% of the set.").find((el) => el.closest(".mix-reason"));
    expect(reason).toBeTruthy();
    expect(reason!.closest(".mix-reason")).toHaveAttribute("id");
    expect(p.queryByRole("button", { name: "Reset camera mix" })).toBeNull();
  });
});

describe("Shot inspector, lock and re-cut", () => {
  it("shows the shot: time, beats, why it cut, camera and recording", async () => {
    renderScreen();
    await press(75);
    const s = within(inspector());
    expect(s.getByRole("button", { name: "Cut 1" })).toHaveAttribute("aria-current");
    expect(s.getByRole("button", { name: /^Cam 1/ })).toHaveAttribute("aria-pressed", "true");
    expect(s.getByText(/1:40\.0 – 6:40\.0/)).toBeInTheDocument();
    expect(s.getByText(/Why here: On the beat$/)).toHaveTextContent(/300\.00 s · Liveliness 50 · Why here/);
    expect(s.getByText(/· on the beat$/)).toBeInTheDocument();
    expect(s.getByText(/Recording GX010021/)).toBeInTheDocument();
    expect(s.getByText("Choosing a camera locks the cut.")).toBeInTheDocument();
    expect(s.getByRole("button", { name: "Lock" })).toHaveAttribute("aria-pressed", "false");
  });

  it("lock, then Re-cut all keeps the locked shot", async () => {
    a.patchShots.mockResolvedValue(withShots((s, i) => (i === 0 ? { ...s, locked: true } : s)));
    const rolled = withShots((s, i) => (i === 0 ? { ...s, locked: true } : i === 2 ? { ...s, camera_id: "c2", recording_id: "r2" } : s));
    a.generateEdit.mockResolvedValue(rolled);
    renderScreen();
    const p = within(await panel());
    await press(75);
    lockKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "lock", start: 100, end: 400 }]));
    await waitFor(() => expect(live()).toHaveTextContent("Locked 1 cut."));
    wholeSet();
    expect(await p.findByText("2 locked cuts stay.")).toBeInTheDocument();
    fireEvent.click(p.getByRole("button", { name: "Re-cut all" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: "all" }));
    await waitFor(() => expect(live()).toHaveTextContent("Re-cut 3 cuts. 2 locked cuts kept."));
    const shots = await shotButtons();
    expect(shots[0]).toHaveAccessibleName(/Cam 1 Wide.*locked/);
    expect(shots[2]).toHaveAccessibleName(/Cam 2 DJ face/);
  });

  it("⇧L unlocks when everything selected is locked; Unlock does too", async () => {
    a.patchShots.mockResolvedValue(withShots((s, i) => (i === 1 ? { ...s, locked: false } : s)));
    renderScreen();
    await press(225); // the locked shot
    const s = within(inspector());
    expect(s.getByRole("button", { name: "Unlock" })).toHaveAttribute("aria-pressed", "true");
    expect(s.getByText("Locked")).toBeInTheDocument(); // locked, not changed by hand
    lockKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "unlock", start: 400, end: 500 }]));
  });

  it("a range re-cut sends only that range", async () => {
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    await press(75, { to: 225 });
    const s = within(inspector());
    expect(s.getByText(/^Applies to \d+ sections?$/)).toBeInTheDocument();
    expect(s.getByText("1 locked cut stays.")).toBeInTheDocument();
    fireEvent.click(s.getByRole("button", { name: "Re-cut this range" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: { start: 100, end: 500 } }));
    await waitFor(() => expect(live()).toHaveTextContent("Re-cut 1 cut. 1 locked cut kept."));
  });

  it("⇧R re-cuts the selection; with nothing selected it says what to do", async () => {
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    await shotButtons();
    rerollKey();
    expect(live()).toHaveTextContent("Select cuts to re-cut, or use Re-cut all.");
    expect(a.generateEdit).not.toHaveBeenCalled();
    await press(75);
    rerollKey();
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: { start: 100, end: 400 } }));
  });

  it("choosing a camera sends set_camera, locks the shot and says so", async () => {
    a.patchShots.mockResolvedValue(withShots((s, i) => (i === 0 ? { ...s, camera_id: "c2", recording_id: "r2", locked: true } : s)));
    renderScreen();
    await press(75);
    const s = within(inspector());
    expect(s.getByRole("button", { name: /^Cam 3/ })).toBeInTheDocument(); // every camera is a tile
    fireEvent.click(s.getByRole("button", { name: /^Cam 2/ }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 100, camera_id: "c2" }]));
    await waitFor(() => expect(live()).toHaveTextContent("Cam 2 on cut at 1:40, locked."));
    expect((await shotButtons())[0]).toHaveAccessibleName(/Cam 2 DJ face.*locked/);
  });

  it("a camera with no footage in the cut isn't offered: its tile says so, and its number key says why", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await press(75);
    const s = within(inspector());
    // Cam 3 is not synced: no footage at all, so it would never be on screen in this cut
    const tile = s.getByRole("button", { name: /^Cam 3/ });
    expect(tile).toBeDisabled();
    expect(within(tile).getByText("No footage in this cut")).toBeInTheDocument();
    key("Digit3", { key: "3" });
    await waitFor(() => expect(live()).toHaveTextContent("Cam 3 has no footage in this cut."));
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("a number puts that camera on the shot at the playhead", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await shotButtons();
    fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: 75, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 75, pointerId: 1 });
    key("Digit2", { key: "2" });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 100, camera_id: "c2" }]));
    key("Digit6", { key: "6" }); // there is no camera 6
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  /** as many cameras, each with footage all through the first cut */
  const many = (n: number) => {
    const ids = Array.from({ length: n }, (_, i) => i + 1);
    return set012({ cameras: ids.map((i) => cam(`Cam ${i}`, [rec(`r${i}`, { duration_s: 1500 })], `c${i}`)), sync: Object.fromEntries(ids.map((i) => [`r${i}`, placed(50)])) });
  };
  it("7 to 9 as well; one past the last camera is said", async () => {
    a.getProject.mockResolvedValue(many(8));
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await shotButtons();
    await press(75);
    key("Digit8", { key: "8" });
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 100, camera_id: "c8" }]));
    await waitFor(() => expect(live()).toHaveTextContent("Cam 8 on cut")); // said once it has landed: later, it would talk over the next
    key("Digit9", { key: "9" });
    await waitFor(() => expect(live()).toHaveTextContent("There is no camera 9."));
  });

  it("Timeline › Camera in the Mac menu: a camera past the ninth goes on the cut at the playhead, from another step too", async () => {
    let choose: (id: string) => void = () => {};
    window.boothsync = { isApp: true, onMenu: (cb: typeof choose) => ((choose = cb), () => {}), setMenuState: vi.fn() } as unknown as typeof window.boothsync;
    try {
      a.getProject.mockResolvedValue(many(12));
      a.patchShots.mockResolvedValue(mkView());
      renderScreen();
      await shotButtons();
      await press(75);
      fireEvent.click(screen.getByRole("link", { name: /^Motion/ }));
      await act(async () => choose("tl.camera12"));
      await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "set_camera", t: 100, camera_id: "c12" }]), { timeout: 3000 });
      expect(screen.getByRole("link", { name: /^Cuts/ })).toHaveAttribute("aria-current", "page");
      await waitFor(() => expect(window.boothsync!.setMenuState).toHaveBeenLastCalledWith(expect.objectContaining({ cameras: 12, cameraNames: many(12).cameras.map((c) => c.label) })));
    } finally {
      delete window.boothsync;
    }
  });

  it("disabled controls say why in text", async () => {
    a.getEdit.mockResolvedValue(withShots((s) => ({ ...s, locked: true })));
    renderScreen();
    const p = within(await panel());
    const all = p.getByRole("button", { name: "Re-cut all" });
    expect(all).toBeDisabled();
    expect(p.getByText("Every cut is locked. Unlock some to re-cut.")).toBeInTheDocument();
    expect(document.getElementById(all.getAttribute("aria-describedby") ?? "")).toHaveTextContent("Every cut is locked");
    await press(75);
    const s = within(inspector());
    expect(s.getByRole("button", { name: "Re-cut" })).toBeDisabled();
    expect(s.getByText("Unlock it to re-cut.")).toBeInTheDocument();
  });

  it("flags in words: no footage, held, only footage", async () => {
    a.getEdit.mockResolvedValue(
      withShots((s, i) => (i === 3 ? { ...s, flags: ["no_footage", "held_unsure", "held_ratio"] } : i === 0 ? { ...s, flags: ["only_footage"] } : s)),
    );
    renderScreen();
    await press(75);
    expect(within(inspector()).getByText("Cam 1 is set to 0% but is the only camera with footage here.")).toBeInTheDocument();
    await press(550);
    const s = within(inspector());
    expect(s.getByText(/No camera has footage from .* to .*\. The picture is blank there\./)).toBeInTheDocument();
    expect(s.getByText("Held through a stretch where the beat is unsure: there's no safe place to cut.")).toBeInTheDocument();
    expect(s.getByText("Held longer to keep the camera mix on target.")).toBeInTheDocument();
  });
});

describe("Shot inspector: no-footage words", () => {
  it("says who has no footage: a chosen camera, a handover without a cut point, or nobody", async () => {
    const at = (over: Partial<Shot>) => withShots((s, i) => (i === 3 ? { ...s, ...over } : s));
    a.getEdit.mockResolvedValue(at({ camera_id: "c1", recording_id: null, locked: true }));
    const { unmount } = renderScreen();
    await press(550);
    let s = within(inspector());
    expect(s.getByText("Cam 1 has no footage here. The cut is locked to it.")).toBeInTheDocument();
    expect(s.queryByText(/No camera has footage/)).toBeNull();
    unmount();

    a.getEdit.mockResolvedValue(at({ camera_id: "c2", recording_id: null }));
    renderScreen();
    await press(550);
    s = within(inspector());
    expect(s.getByText(/^No beat to cut on while Cam 2 hands over: .* has no picture\.$/)).toBeInTheDocument();
    expect(s.queryByText(/No camera has footage/)).toBeNull();
  });

  it("a partial-picture shot names only the stretch its own recording misses", async () => {
    // Cam 2's r2 covers the master from 50 to 1550, so a 1200–1600 shot on it lacks only 1550–1600
    a.getEdit.mockResolvedValue(withShots((s) => (s.start === 1200 ? { ...s, camera_id: "c2", recording_id: "r2", flags: ["no_footage"] } : s)));
    renderScreen();
    await press(1300);
    const s = within(inspector());
    expect(s.getByText(`No beat to cut on while Cam 2 hands over: ${clockWords(1550)}–${clockWords(1600)} has no picture.`)).toBeInTheDocument();
  });
});

describe("Context menu, ⋯ menu, Unlock all", () => {
  it("right-click a shot: Lock, Re-cut, Camera and Play from", async () => {
    a.patchShots.mockResolvedValue(mkView());
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    const shots = await shotButtons();
    fireEvent.contextMenu(shots[0], { clientX: 80, clientY: 40 });
    const menu = screen.getByRole("menu", { name: "Cut actions" });
    for (const n of ["Lock cut", "Try another", "Camera…", "Play from 2 bars before"]) expect(within(menu).getByRole("menuitem", { name: n })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Lock cut" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "lock", start: 100, end: 400 }]));
    fireEvent.contextMenu(shots[2], { clientX: 300, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Camera…" }));
    const tiles = await screen.findByRole("group", { name: "Camera for this shot" });
    expect(within(tiles).getByRole("button", { name: /^Cam 1/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(tiles).getByRole("button", { name: /^Cam 2/ }));
    await waitFor(() => expect(a.patchShots).toHaveBeenLastCalledWith("p1", [{ op: "set_camera", t: 500, camera_id: "c2" }]));
  });

  it("Unlock all asks first (focus on Cancel), then unlocks every shot as one step", async () => {
    a.patchShots.mockResolvedValue(withShots((s) => ({ ...s, locked: false })));
    renderScreen();
    const p = within(await panel());
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    fireEvent.click(p.getByRole("menuitem", { name: "Unlock all cuts…" }));
    const dlg = screen.getByRole("dialog", { name: "Unlock all cuts?" });
    expect(dlg).toHaveTextContent("1 locked cut can then change on the next re-cut. You can undo this.");
    expect(within(dlg).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dlg).getByRole("button", { name: "Unlock all" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "unlock", start: 100, end: 1600 }]));
  });
});

describe("Undo", () => {
  it("⌘Z restores the edit as it was; ⇧⌘Z does it again", async () => {
    a.patchShots.mockResolvedValueOnce(withShots((s, i) => (i === 0 ? { ...s, locked: true } : s))).mockResolvedValueOnce(mkView()).mockResolvedValueOnce(withShots((s, i) => (i === 0 ? { ...s, locked: true } : s)));
    renderScreen();
    await press(75);
    lockKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(live()).toHaveTextContent("Locked 1 cut."));
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    const restore = a.patchShots.mock.calls[1][1][0] as { op: string; edit: Edit };
    expect(restore.op).toBe("restore");
    expect(restore.edit.shots[0].locked).toBe(false);
    await waitFor(() => expect(live()).toHaveTextContent("Undid: Lock 1 cut."));
    undoKey(true);
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
    expect((a.patchShots.mock.calls[2][1][0] as { edit: Edit }).edit.shots[0].locked).toBe(true);
  });

  it("one history: ⌘Z undoes whichever of the song map and the edit changed last", async () => {
    a.patchShots.mockResolvedValue(withShots((s, i) => (i === 0 ? { ...s, locked: true } : s)));
    renderScreen();
    await shotButtons();
    // 1. a song map edit: remove Drop 1
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    key("Backspace", { key: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("song-map-live")).toHaveTextContent(/./));
    // 2. then an edit change
    await press(75);
    lockKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    // the first ⌘Z undoes the lock (newer), the second the song map edit
    undoKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides).toHaveBeenCalledTimes(1);
    undoKey();
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    expect(a.patchOverrides.mock.calls[1][1][0]).toMatchObject({ op: "restore" });
    // the ⋯ menu names the step
    const p = within(await panel());
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    expect(p.getByRole("menuitem", { name: /^Redo / })).toBeInTheDocument();
  });
});

/** On Cuts a section's Cut every and Camera mix are the Cuts panel's Section level (Phase 4b; Drops keeps them in the song map panel). */
describe("Section level (was the part inspector additions)", () => {
  const selectBuild = async () => {
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1, bars 146 to 200/ }));
    return within(await panel());
  };

  it("Cut every: Auto | 2 | 4 | 8 | 16 | 32 with where Auto comes from; a choice is a part override", async () => {
    a.patchEditSettings.mockResolvedValue(mkView());
    renderScreen();
    const s = await selectBuild();
    const group = s.getByRole("radiogroup", { name: "Cut every" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Auto", "2", "4", "8", "16", "32"]);
    expect(within(group).getByRole("radio", { name: "Auto" })).toBeChecked();
    expect(s.getByText("Speed up into the drop: 16 to 2 beats · from whole set · Normal energy")).toBeInTheDocument();
    fireEvent.click(within(group).getByRole("radio", { name: "8" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 355, rate: 8 }] }));
  });

  it("Camera mix: Own mix seeds the section's mix from the project mix; Re-cut this section", async () => {
    a.patchEditSettings.mockResolvedValue(mkView());
    a.generateEdit.mockResolvedValue(mkView());
    renderScreen();
    const s = await selectBuild();
    expect(s.getByRole("radio", { name: "Set mix" })).toBeChecked();
    fireEvent.click(within(s.getByRole("radiogroup", { name: "Camera mix" })).getByRole("radio", { name: "Own mix" }));
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 355, ratios: { c1: 50, c2: 50 } }] }));
    fireEvent.click(s.getByRole("button", { name: "Re-cut this section" }));
    await waitFor(() => expect(a.generateEdit).toHaveBeenCalledWith("p1", { reroll: { start: 300, end: 410 } }));
  });

  it("an existing override shows: the rate selected and the own mix bar", async () => {
    const st = { ...settings, part_overrides: [{ t: 305, rate: 4 as const, ratios: { c1: 70, c2: 30 } }] };
    a.getEdit.mockResolvedValue(mkView({ settings: st, edit: mkEdit(SHOTS, { settings: st }) }));
    renderScreen();
    const s = await selectBuild();
    expect(s.getByRole("radio", { name: "4" })).toBeChecked();
    expect(within(s.getByRole("radiogroup", { name: "Camera mix" })).getByRole("radio", { name: "Own mix" })).toBeChecked();
    expect(s.getByRole("slider", { name: "Cam 1 Wide target" })).toHaveValue("70");
  });
});

describe("Disabled controls name their reason for every control", () => {
  const selectBuild = async () => {
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1, bars 146 to 200/ }));
    return within(await panel());
  };
  const describedBy = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

  it("range: Lock all when all are locked, Unlock all when none are", async () => {
    a.getEdit.mockResolvedValue(withShots((s, i) => ({ ...s, locked: i < 2 })));
    const { unmount } = renderScreen();
    await press(75, { to: 225 });
    let s = within(inspector());
    expect(s.getByRole("button", { name: "Lock all" })).toBeDisabled();
    expect(describedBy(s.getByRole("button", { name: "Lock all" }))).toMatch(/already locked/);
    unmount();
    a.getEdit.mockResolvedValue(withShots((sh) => ({ ...sh, locked: false })));
    renderScreen();
    await press(75, { to: 225 });
    s = within(inspector());
    expect(describedBy(s.getByRole("button", { name: "Unlock all" }))).toMatch(/No cuts here are locked/);
  });

  it("section: every disabled control is linked to a visible reason when the engine is lost, and so is the whole set", async () => {
    renderScreen();
    const s = await selectBuild();
    lose();
    await waitFor(() => expect(s.getByRole("button", { name: "Re-cut this section" })).toBeDisabled());
    for (const el of [s.getByRole("radiogroup", { name: "Cut every" }), s.getByRole("radiogroup", { name: "Camera mix" }), s.getByRole("button", { name: "Re-cut this section" })]) {
      expect(describedBy(el)).toMatch(/Reconnecting/);
    }
    // the whole set too
    wholeSet();
    const p = within(await panel());
    for (const n of ["Re-cut all", "Cam 1 Wide target"]) {
      const el = p.queryByRole("button", { name: n }) ?? p.getByRole("slider", { name: n });
      expect(describedBy(el)).toMatch(/Reconnecting/);
    }
  });

  it("section Camera mix with fewer than two cameras says why", async () => {
    a.getEdit.mockResolvedValue(mkView({ edit: mkEdit([shot(100, 1600, "c1")], { stats: { alive: 58, shots: 1, median_shot_beats: 4, shares: [SHARES[0]] } }) }));
    renderScreen();
    const s = await selectBuild();
    expect(describedBy(s.getByRole("radiogroup", { name: "Camera mix" }))).toBe("Needs two cameras with footage.");
  });

  it("blocked with an edit: Re-cut, lock, Energy and the mix are disabled, linked to the reason", async () => {
    a.getEdit.mockResolvedValue(mkView({ status: "blocked", blocked_reason: "no_synced_camera" }));
    renderScreen();
    const p = within(await panel());
    const reason = "No camera is in time with the music yet.";
    for (const n of ["Re-cut all", "Cam 1 Wide target"]) {
      const el = p.queryByRole("button", { name: n }) ?? p.getByRole("slider", { name: n });
      expect(el).toBeDisabled();
      expect(describedBy(el)).toContain(reason);
    }
    for (const r of p.getAllByRole("radio")) expect(r).toBeDisabled();
    expect(describedBy(p.getByRole("radiogroup", { name: "Energy" }))).toContain(reason);
    expect(p.getByRole("link", { name: "Go to Sync" })).toHaveAttribute("href", "/p/p1/sync");
    expect(within(screen.getByTestId("edit-head")).getByText(reason)).toBeInTheDocument();
    await press(75);
    const s = within(inspector());
    for (const n of ["Lock", "Re-cut", "Split here", /^Cam 2/]) {
      expect(s.getByRole("button", { name: n })).toBeDisabled();
      expect(describedBy(s.getByRole("button", { name: n }))).toContain(reason);
    }
    const length = s.getByRole("radiogroup", { name: "Cut length in beats" });
    for (const r of within(length).getAllByRole("radio")) expect(r).toBeDisabled();
    expect(describedBy(length)).toContain(reason);
    lockKey();
    rerollKey();
    expect(a.patchShots).not.toHaveBeenCalled();
    expect(a.generateEdit).not.toHaveBeenCalled();
  });

  it("the cut's Lock and camera tiles point at the engine wait text", async () => {
    renderScreen();
    await press(75);
    lose();
    const s = within(inspector());
    await waitFor(() => expect(s.getByRole("button", { name: "Lock" })).toBeDisabled());
    expect(describedBy(s.getByRole("button", { name: "Lock" }))).toMatch(/Reconnecting/);
    expect(describedBy(s.getByRole("button", { name: /^Cam 1/ }))).toMatch(/Reconnecting/);
    expect(describedBy(s.getByRole("button", { name: "Re-cut" }))).toMatch(/Reconnecting/);
  });
});

describe("Rendering", () => {
  it("the panel does not re-render for a tick of the playhead", async () => {
    a.getEdit.mockResolvedValue(mkView({ settings: { ...settings, ratios: { c1: 50, c2: 50 } }, edit: mkEdit(SHOTS, { stats: { alive: 64, shots: 5, median_shot_beats: 8, shares: [{ camera_id: "c1", target: 0.5, actual: 0.7, no_footage_s: 0 }, { camera_id: "c2", target: 0.5, actual: 0.3, no_footage_s: 0 }] } }) }));
    renderScreen();
    await panel();
    await screen.findByTestId("mix-c1");
    const before = vi.mocked(mixReason).mock.calls.length;
    expect(before).toBeGreaterThan(0);
    for (const x of [100, 300, 500]) {
      fireEvent.pointerDown(screen.getByTestId("tracks"), { clientX: x, pointerId: 1 });
      fireEvent.pointerUp(window, { clientX: x, pointerId: 1 });
    }
    expect(vi.mocked(mixReason).mock.calls.length).toBe(before);
  });
});

describe("Keys and pending changes", () => {
  it("⇧L with a part selected locks the part's range", async () => {
    a.patchShots.mockResolvedValue(mkView());
    renderScreen();
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1, bars 146 to 200/ }));
    lockKey();
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledWith("p1", [{ op: "lock", start: 300, end: 410 }]));
  });

  it("⇧L on a fully locked range of several shots asks before unlocking", async () => {
    a.getEdit.mockResolvedValue(withShots((s) => ({ ...s, locked: true })));
    renderScreen();
    await press(75, { to: 225 });
    lockKey();
    expect(screen.getByRole("dialog", { name: "Unlock these cuts?" })).toBeInTheDocument();
    expect(a.patchShots).not.toHaveBeenCalled();
  });

  it("an arrow-key change is not lost when its mix goes away", async () => {
    const st = { ...settings, part_overrides: [{ t: 305, ratios: { c1: 70, c2: 30 } }] };
    a.getEdit.mockResolvedValue(mkView({ settings: st, edit: mkEdit(SHOTS, { settings: st }) }));
    a.patchEditSettings.mockResolvedValue(mkView({ settings: st }));
    renderScreen();
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1, bars 146 to 200/ }));
    const side = within(await panel());
    fireEvent.change(side.getByRole("slider", { name: "Cam 1 Wide target" }), { target: { value: "60" } });
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Groove, Song 1/ })); // another part: the mix goes away
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 305, ratios: { c1: 60, c2: 40 } }] }));
  });

  it("a pending mix change commits to its own part when another part with a custom mix is chosen", async () => {
    const st = { ...settings, part_overrides: [{ t: 305, ratios: { c1: 70, c2: 30 } }, { t: 605, ratios: { c1: 20, c2: 80 } }] };
    a.getEdit.mockResolvedValue(mkView({ settings: st, edit: mkEdit(SHOTS, { settings: st }) }));
    a.patchEditSettings.mockResolvedValue(mkView({ settings: st }));
    renderScreen();
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Build, Song 1, bars 146 to 200/ }));
    const side = within(await panel());
    fireEvent.change(side.getByRole("slider", { name: "Cam 1 Wide target" }), { target: { value: "60" } });
    expect(a.patchEditSettings).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Groove, Song 1/ })); // the next part's mix is custom too
    await waitFor(() => expect(a.patchEditSettings).toHaveBeenCalledTimes(1));
    expect(a.patchEditSettings).toHaveBeenCalledWith("p1", { part_overrides: [{ t: 305, ratios: { c1: 60, c2: 40 } }, { t: 605, ratios: { c1: 20, c2: 80 } }] });
    expect(within(await panel()).getByRole("slider", { name: "Cam 1 Wide target" })).toHaveValue("20");
  });

  it("Unlock all confirms once", async () => {
    a.patchShots.mockResolvedValue(withShots((s) => ({ ...s, locked: false })));
    renderScreen();
    const p = within(await panel());
    fireEvent.click(p.getByRole("button", { name: "Panel actions" }));
    fireEvent.click(p.getByRole("menuitem", { name: "Unlock all cuts…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Unlock all" }));
    await waitFor(() => expect(a.patchShots).toHaveBeenCalled());
    expect(a.patchShots).toHaveBeenCalledTimes(1);
  });

  it("the shot's camera opens as tiles, one per camera with its chip", async () => {
    renderScreen();
    const shots = await shotButtons();
    fireEvent.contextMenu(shots[0], { clientX: 80, clientY: 40 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Camera…" }));
    const items = within(await screen.findByRole("group", { name: "Camera for this shot" })).getAllByRole("button");
    expect(items).toHaveLength(3);
    for (const it of items) expect(it.querySelector(".cam-chip")).not.toBeNull();
  });

  it("redo after a new change in the other hook does not bring back an abandoned step", async () => {
    a.patchShots.mockResolvedValue(withShots((s, i) => (i === 0 ? { ...s, locked: true } : s)));
    renderScreen();
    await shotButtons();
    fireEvent.click(within(screen.getByTestId("parts-row")).getByRole("button", { name: /^Drop 1, Song 1/ }));
    key("Backspace", { key: "Backspace" });
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(1));
    undoKey(); // undo M1
    await waitFor(() => expect(a.patchOverrides).toHaveBeenCalledTimes(2));
    await press(75);
    lockKey(); // E1
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(1));
    undoKey(); // undo E1
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(2));
    undoKey(true); // redo: E1, never M1
    await waitFor(() => expect(a.patchShots).toHaveBeenCalledTimes(3));
    undoKey(true);
    await quiet();
    expect(a.patchOverrides).toHaveBeenCalledTimes(2);
  });
});
